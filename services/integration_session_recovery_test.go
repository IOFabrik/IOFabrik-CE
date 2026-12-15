package services

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func newRetiredMergeFixture(t *testing.T) (*IntegrationSessionService, integrationSession, string) {
	t.Helper()
	service := newTestIntegrationService(t)
	repo := newFeatureBranchRepo(t)
	commitFileAt(t, repo, "shared.txt", "current\n", "current")
	before := commitFileAt(t, repo, "second.txt", "current second\n", "current second")
	runGitCmd(t, repo, "checkout", "main")
	commitFileAt(t, repo, "shared.txt", "incoming\n", "incoming")
	incoming := commitFileAt(t, repo, "second.txt", "incoming second\n", "incoming second")
	runGitCmd(t, repo, "checkout", "feature")
	remote := filepath.Join(t.TempDir(), "remote.git")
	runGitCmd(t, repo, "init", "--bare", remote)
	runGitCmd(t, repo, "remote", "add", "origin", remote)
	runGitCmd(t, repo, "push", "-u", "origin", "feature")
	if _, err := runGitAllowFail(t, repo, "merge", "main"); err == nil {
		t.Fatal("expected conflicts")
	}
	// One decision has already been made in the previous build.
	runGitCmd(t, repo, "checkout", "--ours", "shared.txt")
	runGitCmd(t, repo, "add", "shared.txt")
	id, err := newIntegrationSessionID()
	if err != nil {
		t.Fatal(err)
	}
	session := integrationSession{
		SessionID: id, RepositoryCommonDir: repositoryLockKey(service.git, repo), OpenProjectPath: repo,
		UpdateKind: "feature-update", OperationKind: "merge", SourceRef: "refs/heads/feature", SourceOID: before,
		FeatureOIDBeforeMerge: before, DestinationRef: "refs/heads/main", DestinationOID: incoming,
		RemoteDestinationOID: incoming, RemoteName: "origin", ShareRef: "refs/heads/feature",
		State: integrationStateNeedsDecisions,
	}
	if err := service.store.save(session); err != nil {
		t.Fatal(err)
	}
	return service, session, remote
}

func TestRecoveredFeatureMergeFinishesOnOriginalBranchWithoutPublishing(t *testing.T) {
	service, old, remote := newRetiredMergeFixture(t)
	repo := old.OpenProjectPath
	index := runGitOutput(t, repo, "ls-files", "--stage")
	for range 2 { // migration and another startup must preserve staged decisions
		if result := service.RecoverSessions(); !result.Success {
			t.Fatal(result.Error)
		}
		if got := runGitOutput(t, repo, "ls-files", "--stage"); got != index {
			t.Fatal("startup changed existing decisions")
		}
	}
	snapshot := service.GetSessionState(old.SessionID)
	if snapshot.UpdateKind != integrationKindMergeRecovery || snapshot.SourceBranch != "feature" || snapshot.TargetBranch != "main" {
		t.Fatalf("wrong recovery direction: %+v", snapshot)
	}
	conflicts := service.GetSessionConflicts(old.SessionID)
	if len(conflicts.Entries) != 1 || conflicts.Entries[0].Path != "second.txt" {
		t.Fatalf("lost the partially resolved index: %+v", conflicts)
	}
	if service.ShareSession(old.SessionID).Success || service.FinishSession(old.SessionID).Success {
		t.Fatal("unfinished recovery allowed sharing or premature completion")
	}
	// A new explicit-Merge analysis must not redirect the owned recovery.
	if result := service.target.(*GitService).CheckBranchConflicts(repo, "main"); !result.Success {
		t.Fatal(result.Error)
	}
	review := service.GetSessionReview(old.SessionID)
	previous := ""
	for _, choice := range []string{"incoming", ""} {
		if result := service.SaveSessionChoice(old.SessionID, review.Revision, "second.txt", choice, previous); !result.Success {
			t.Fatal(result.Error)
		}
		previous = choice
		if result := service.RecoverSessions(); !result.Success {
			t.Fatal(result.Error)
		}
		if state := service.GetSessionState(old.SessionID).State; (state == integrationStateReady) != (choice != "") {
			t.Fatalf("recovered readiness for choice %q: %s", choice, state)
		}
	}
	if result := chooseAndFinishReview(t, service, old.SessionID, "second.txt", "incoming"); !result.Success {
		t.Fatal(result.Error)
	}
	if snapshot := service.GetSessionState(old.SessionID); snapshot.State != integrationStateCompleted || snapshot.Active {
		t.Fatalf("recovery did not finish: %+v", snapshot)
	}
	if parents := parentsOf(t, repo, revParse(t, repo, "HEAD")); !reflect.DeepEqual(parents, []string{old.FeatureOIDBeforeMerge, old.RemoteDestinationOID}) {
		t.Fatalf("wrong merge direction: %v", parents)
	}
	if got := runGitOutput(t, repo, "show", "HEAD:shared.txt"); got != "current\n" {
		t.Fatal("replaced the existing decision")
	}
	if got := runGitOutput(t, repo, "show", "HEAD:second.txt"); got != "incoming second\n" {
		t.Fatal("resolved the wrong conflict side")
	}
	if revParse(t, repo, "main") != old.DestinationOID || revParse(t, remote, "refs/heads/feature") != old.SourceOID ||
		runGitOutput(t, repo, "branch", "--show-current") != "feature\n" || mergeInProgress(service.git, repo) {
		t.Fatal("recovery moved the destination, published, switched branches, or left a merge")
	}
	if service.ShareSession(old.SessionID).Success {
		t.Fatal("recovery exposed a sharing action")
	}
}

func TestRecoveredFeatureMergeCanFinishStagedDecisionsAfterRestart(t *testing.T) {
	service, old, remote := newRetiredMergeFixture(t)
	runGitCmd(t, old.OpenProjectPath, "checkout", "--theirs", "second.txt")
	runGitCmd(t, old.OpenProjectPath, "add", "second.txt")
	if result := service.RecoverSessions(); !result.Success {
		t.Fatal(result.Error)
	}
	if snapshot := service.GetSessionState(old.SessionID); snapshot.State != integrationStateReady || revParse(t, old.OpenProjectPath, "HEAD") != old.SourceOID {
		t.Fatalf("startup must wait for explicit completion: %+v", snapshot)
	}
	if result := service.FinishSession(old.SessionID); !result.Success {
		t.Fatal(result.Error)
	}
	if revParse(t, remote, "refs/heads/feature") != old.SourceOID {
		t.Fatal("finishing recovery published work")
	}
}

func TestRecoveredFeatureMergeCanCancel(t *testing.T) {
	service, old, _ := newRetiredMergeFixture(t)
	if result := service.RecoverSessions(); !result.Success {
		t.Fatal(result.Error)
	}
	if result := service.CancelSession(old.SessionID, "restore"); !result.Success {
		t.Fatal(result.Error)
	}
	if revParse(t, old.OpenProjectPath, "HEAD") != old.SourceOID || mergeInProgress(service.git, old.OpenProjectPath) ||
		runGitOutput(t, old.OpenProjectPath, "status", "--porcelain") != "" {
		t.Fatal("cancellation did not restore the original work")
	}
	path, _ := service.store.sessionPath(old.SessionID)
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("cancelled recovery still exists")
	}
}

func TestRecoveredFeatureMergeRetriesAfterCommitFailure(t *testing.T) {
	service, old, remote := newRetiredMergeFixture(t)
	if result := service.RecoverSessions(); !result.Success {
		t.Fatal(result.Error)
	}
	hooks := t.TempDir()
	plantFailingHooks(t, old.OpenProjectPath, hooks, "pre-commit")
	if result := chooseAndFinishReview(t, service, old.SessionID, "second.txt", "incoming"); result.Success {
		t.Fatal("expected blocked local save")
	}
	if snapshot := service.GetSessionState(old.SessionID); snapshot.State != integrationStateFailed {
		t.Fatalf("expected commit failure: %+v", snapshot)
	}
	if err := os.Remove(filepath.Join(old.OpenProjectPath, ".git", "hooks", "pre-commit")); err != nil {
		t.Fatal(err)
	}
	if result := service.FinishSession(old.SessionID, "incoming"); !result.Success {
		t.Fatal(result.Error)
	}
	if revParse(t, remote, "refs/heads/feature") != old.SourceOID {
		t.Fatal("retry published work")
	}
}

func TestRecoveredFeatureMergeRecognizesCommitBeforeStatusWasSaved(t *testing.T) {
	service, old, _ := newRetiredMergeFixture(t)
	if result := service.RecoverSessions(); !result.Success {
		t.Fatal(result.Error)
	}
	session, err := service.store.load(old.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	session.State = integrationStateCommitting
	if err := service.store.save(session); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, old.OpenProjectPath, "checkout", "--theirs", "second.txt")
	runGitCmd(t, old.OpenProjectPath, "add", "second.txt")
	runGitCmd(t, old.OpenProjectPath, "commit", "--no-edit")
	if result := service.RecoverSessions(); !result.Success {
		t.Fatal(result.Error)
	}
	if snapshot := service.GetSessionState(old.SessionID); snapshot.State != integrationStateCompleted || snapshot.Active {
		t.Fatalf("completed recovery resurfaced: %+v", snapshot)
	}
}

func TestRecoveredFeatureMergeRefusesDifferentOperation(t *testing.T) {
	for _, change := range []string{"branch", "incoming"} {
		t.Run(change, func(t *testing.T) {
			service, old, _ := newRetiredMergeFixture(t)
			if result := service.RecoverSessions(); !result.Success {
				t.Fatal(result.Error)
			}
			if change == "branch" {
				runGitCmd(t, old.OpenProjectPath, "branch", "other")
				runGitCmd(t, old.OpenProjectPath, "symbolic-ref", "HEAD", "refs/heads/other")
			} else {
				path, err := gitAdminPath(service.git, old.OpenProjectPath, "MERGE_HEAD")
				if err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(path, []byte(old.SourceOID+"\n"), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			index := runGitOutput(t, old.OpenProjectPath, "ls-files", "--stage")
			if service.ResolveSessionConflictWithSide(old.SessionID, "second.txt", integrationSideTheirs).Success ||
				service.CancelSession(old.SessionID, "restore").Success || service.FinishSession(old.SessionID).Success {
				t.Fatal("recovery acted on a different merge")
			}
			if runGitOutput(t, old.OpenProjectPath, "ls-files", "--stage") != index || !mergeInProgress(service.git, old.OpenProjectPath) {
				t.Fatal("recovery changed the unrelated index or merge")
			}
		})
	}
}

func TestRecoveredMergeProtectsDirectoryAtMissingConflict(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	service := newTestIntegrationService(t)
	f.createConflict(t)
	repo := f.local
	id, _, err := beginTestSync(t, service, repo)
	if err != nil {
		t.Fatal(err)
	}
	pullExpectingConflict(t, repo)
	old, err := service.store.load(id)
	if err != nil {
		t.Fatal(err)
	}
	old.RemoteDestinationOID = revParse(t, repo, "MERGE_HEAD")
	old.UpdateKind = "feature-update"
	if err := service.store.save(old); err != nil {
		t.Fatal(err)
	}
	name := filepath.Join(repo, "shared.txt")
	if err := os.Remove(name); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, ".git", "info", "exclude"), []byte("/shared.txt/\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if !service.RecoverSessions().Success || service.GetSessionReview(old.SessionID).Error != "" {
		t.Fatalf("could not reopen missing conflict: %+v, %q", service.GetSessionReview(id), runGitOutput(t, repo, "status", "--porcelain"))
	}
	if err := os.Mkdir(name, 0755); err != nil {
		t.Fatal(err)
	}
	private := filepath.Join(name, "private.txt")
	if err := os.WriteFile(private, []byte("my work\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := checkReviewAdditions(service.git, repo, old.SourceOID); err == nil {
		t.Error("did not detect the folder that an abort would replace")
	}
	if service.GetSessionReview(old.SessionID).Error == "" {
		t.Error("a folder was treated as the original missing file")
	}
	if r := service.CancelSession(old.SessionID, "restore"); r.Success {
		t.Error("cancelled over new files")
	}
	if data, err := os.ReadFile(private); err != nil || string(data) != "my work\n" || !mergeInProgress(service.git, repo) {
		t.Fatal("lost outside work or ended the merge")
	}
}
