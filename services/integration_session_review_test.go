package services

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"iofabrik/internal/acdpair"
)

func chooseAndFinishReview(t *testing.T, service *IntegrationSessionService, id, name, side string) OperationResult {
	t.Helper()
	review := service.GetSessionReview(id)
	if review.Error != "" {
		t.Fatal(review.Error)
	}
	if result := service.SaveSessionChoice(id, review.Revision, name, side, ""); !result.Success {
		t.Fatal(result.Error)
	}
	return service.FinishSession(id, side)
}

func TestSessionReviewChoicesSurviveRestartWithoutWriting(t *testing.T) {
	service := newTestIntegrationService(t)
	f := newDefaultSyncFixture(t, true)
	before, remote := f.createConflict(t)
	commitFileAt(t, f.peer, "clean.txt", "clean\n", "clean change")
	runGitCmd(t, f.peer, "push", "origin", "release")
	remote = revParse(t, f.remote, "release")
	index := runGitOutput(t, f.local, "ls-files", "--stage")
	if result := NewProgressService(service).syncCurrentBranch(f.local, "review", false, false); result.Outcome != syncOutcomeNeedsDecisions {
		t.Fatal(result)
	}
	id := service.ListSessions(f.local)[0].SessionID
	if mergeInProgress(service.git, f.local) || runGitOutput(t, f.local, "status", "--porcelain") != "" ||
		runGitOutput(t, f.local, "ls-files", "--stage") != index {
		t.Fatal("opening Sync changed the worktree or index")
	}
	review := service.GetSessionReview(id)
	if review.Error != "" || len(review.Files) != 2 || review.SelectedPath != "shared.txt" || !review.Files[0].Conflicted || review.Files[1].Conflicted {
		t.Fatalf("bad review: %+v", review)
	}
	previous := ""
	for _, choice := range []string{"current", "", "incoming"} {
		if result := service.SaveSessionChoice(id, review.Revision, "shared.txt", choice, previous); !result.Success {
			t.Fatal(result.Error)
		}
		previous = choice
		if snapshot := service.ListSessions(f.local)[0]; (snapshot.State == integrationStateReady) != (choice != "") {
			t.Fatalf("readiness for choice %q: %+v", choice, snapshot)
		}
	}
	if service.SaveSessionChoice(id, review.Revision, "clean.txt", "current", "").Success || service.SaveSessionChoice(id, "other", "shared.txt", "current", "").Success {
		t.Fatal("unreviewed choice accepted")
	}
	if !service.SaveSessionChoice(id, review.Revision, "clean.txt", "select", "").Success {
		t.Fatal("selection failed")
	}
	if !service.RecoverSessions().Success {
		t.Fatal("restart failed")
	}
	restored := service.GetSessionReview(id)
	if restored.SelectedPath != "clean.txt" || restored.Files[0].Choice != "incoming" || restored.Error != "" || runGitOutput(t, f.local, "ls-files", "--stage") != index || revParse(t, f.local, "HEAD") != before {
		t.Fatalf("draft changed the project or was lost: %+v", restored)
	}
	if service.FinishSession(id, "current").Success || revParse(t, f.local, "HEAD") != before {
		t.Fatal("an old review committed a different choice")
	}
	if r := service.FinishSession(id, "incoming"); !r.Success {
		t.Fatal(r.Error)
	}
	head := revParse(t, f.local, "HEAD")
	if head == before || revParse(t, f.remote, "release") != remote || service.FinishSession(id).Success || revParse(t, f.local, "HEAD") != head {
		t.Fatal("local save was missing, repeated, or shared")
	}
	if runGitOutput(t, f.local, "show", "HEAD:shared.txt") != "incoming\n" || runGitOutput(t, f.local, "show", "HEAD:clean.txt") != "clean\n" {
		t.Fatal("wrong saved content")
	}
	if !service.CancelSession(id, "saved").Success || revParse(t, f.local, "HEAD") != head || revParse(t, f.remote, "release") != remote {
		t.Fatal("Keep local changed saved work")
	}
}

func TestSessionReviewRefusesExternalChanges(t *testing.T) {
	for _, stage := range []bool{false, true} {
		service, old, _ := newRetiredMergeFixture(t)
		if !service.RecoverSessions().Success {
			t.Fatal("startup failed")
		}
		review := service.GetSessionReview(old.SessionID)
		if !service.SaveSessionChoice(old.SessionID, review.Revision, "second.txt", "incoming", "").Success {
			t.Fatal("choice failed")
		}
		file := filepath.Join(old.OpenProjectPath, "second.txt")
		if err := os.WriteFile(file, []byte("external\n"), 0644); err != nil {
			t.Fatal(err)
		}
		if stage {
			runGitCmd(t, old.OpenProjectPath, "add", "second.txt")
		}
		if !service.RecoverSessions().Success || service.GetSessionReview(old.SessionID).Error == "" || service.CancelSession(old.SessionID, "restore").Success || service.FinishSession(old.SessionID).Success {
			t.Fatal("external changes were not protected")
		}
		if actual, _ := os.ReadFile(file); string(actual) != "external\n" {
			t.Fatal("external edit overwritten")
		}
	}
}

func TestSyncRequiresSavedWorkBeforeFirstPublish(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	runGitCmd(t, f.local, "checkout", "-b", "feature")
	if err := os.WriteFile(filepath.Join(f.local, "new.txt"), []byte("pending"), 0644); err != nil {
		t.Fatal(err)
	}
	if result := NewProgressService(newTestIntegrationService(t)).syncCurrentBranch(f.local, "publish", false, false); result.Success {
		t.Fatal("published despite unsaved work")
	}
	if _, err := runGitAllowFail(t, f.remote, "rev-parse", "--verify", "refs/heads/feature"); err == nil {
		t.Fatal("published a new branch")
	}
}

func TestSessionReviewRestartsBetweenRestoreAndCommit(t *testing.T) {
	service, old, _ := newRetiredMergeFixture(t)
	repo := old.OpenProjectPath
	if !service.RecoverSessions().Success {
		t.Fatal("startup failed")
	}
	files := NewFileSystemService()
	previews := NewPreviewGenerationService()
	settings := NewRepositorySettingsService()
	service.GuardProjectWrites(files, previews, NewLFSService(), settings)
	if settings.AbortMerge(repo).Success || !mergeInProgress(service.git, repo) {
		t.Fatal("repository troubleshooting bypassed the review")
	}
	if trash := files.MoveToTrash(filepath.Join(repo, "second.txt")); trash.Success || !strings.Contains(trash.Error, "review") {
		t.Fatalf("trash bypassed review guard: %+v", trash)
	}
	if preview := previews.GeneratePreview(repo, "Pump.ACD", "preview"); preview.Success || !strings.Contains(preview.Error, "review") {
		t.Fatal("review allowed competing project writes")
	}
	review := service.GetSessionReview(old.SessionID)
	if !service.SaveSessionChoice(old.SessionID, review.Revision, "second.txt", "incoming", "").Success {
		t.Fatal("choice failed")
	}
	session, err := service.store.load(old.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	g := service.target.(*GitService)
	if g.runner.RunGit(repo, "add", "second.txt").Success || g.runner.RunGit(repo, "merge", "--abort").Success {
		t.Fatal("unrelated project write bypassed review")
	}
	if !g.runner.RunGit(repo, "status", "--short").Success {
		t.Fatal("browsing was blocked")
	}
	tree, err := service.prepareReviewTree(session)
	if err != nil {
		t.Fatal(err)
	}
	session.PreparedTree = tree
	if err := service.store.save(session); err != nil {
		t.Fatal(err)
	}
	if !service.git.RunGit(repo, "read-tree", "--reset", "-u", tree).Success {
		t.Fatal("could not simulate apply")
	}
	if !service.RecoverSessions().Success || revParse(t, repo, "HEAD") != old.SourceOID {
		t.Fatal("startup committed a prepared merge")
	}
	if result := service.FinishSession(old.SessionID, "incoming"); !result.Success || revParse(t, repo, "HEAD^{tree}") != tree {
		t.Fatalf("could not finish the exact staged result: %+v", result)
	}
}

func TestSessionReviewChoiceIncludesOnlyOwnedPreviewFiles(t *testing.T) {
	service := newTestIntegrationService(t)
	f := newDefaultSyncFixture(t, true)
	const source = "Pump.ACD"
	const generated = "Pump.preview/RSLogix5000Content/Routine.xml"
	const other = "Pump.preview/notes.txt"
	for _, dir := range []string{f.local, f.peer} {
		value := "current\n"
		if dir == f.peer {
			value = "incoming\n"
		}
		commitFileAt(t, dir, source, value, "project")
		commitFileAt(t, dir, generated, value, "generated")
	}
	commitFileAt(t, f.local, other, "my notes\n", "notes")
	runGitCmd(t, f.peer, "push", "origin", "release")
	if r := NewProgressService(service).syncCurrentBranch(f.local, "review", false, false); r.Outcome != syncOutcomeNeedsDecisions {
		t.Fatal(r)
	}
	id := service.ListSessions(f.local)[0].SessionID
	review := service.GetSessionReview(id)
	if review.Error != "" || len(review.Files) != 1 || review.SelectedPath != source || !review.Files[0].Conflicted {
		t.Fatalf("expected one project decision: %+v", review)
	}
	if result := chooseAndFinishReview(t, service, id, source, "incoming"); !result.Success {
		t.Fatal(result.Error)
	}
	for name, expected := range map[string]string{source: "incoming\n", generated: "incoming\n", other: "my notes\n"} {
		if got := runGitOutput(t, f.local, "show", "HEAD:"+name); got != expected {
			t.Fatalf("%s = %q", name, got)
		}
	}
}

func TestSessionReviewCanChooseConfirmedDeletion(t *testing.T) {
	service := newTestIntegrationService(t)
	f := newDefaultSyncFixture(t, true)
	commitFileAt(t, f.local, "shared.txt", "my edit\n", "edit")
	runGitCmd(t, f.peer, "rm", "shared.txt")
	runGitCmd(t, f.peer, "commit", "-m", "remove file")
	runGitCmd(t, f.peer, "push", "origin", "release")
	if r := NewProgressService(service).syncCurrentBranch(f.local, "review", false, false); r.Outcome != syncOutcomeNeedsDecisions {
		t.Fatal(r)
	}
	id := service.ListSessions(f.local)[0].SessionID
	if review := service.GetSessionReview(id); len(review.Files) != 1 || review.Files[0].Incoming.State != "absent" {
		t.Fatalf("deletion was not verified: %+v", review)
	}
	if result := chooseAndFinishReview(t, service, id, "shared.txt", "incoming"); !result.Success {
		t.Fatal(result.Error)
	}
	if _, err := os.Stat(filepath.Join(f.local, "shared.txt")); !os.IsNotExist(err) || runGitOutput(t, f.local, "status", "--porcelain") != "" {
		t.Fatal("deleted file remains")
	}
}

func TestSessionReviewSharesOnlyTheSavedBranchAndDestination(t *testing.T) {
	service := newTestIntegrationService(t)
	f := newDefaultSyncFixture(t, true)
	_, remote := f.createConflict(t)
	if r := NewProgressService(service).syncCurrentBranch(f.local, "review", false, false); r.Outcome != syncOutcomeNeedsDecisions {
		t.Fatal(r)
	}
	id := service.ListSessions(f.local)[0].SessionID
	if r := chooseAndFinishReview(t, service, id, "shared.txt", "current"); !r.Success {
		t.Fatal(r.Error)
	}
	saved := revParse(t, f.local, "HEAD")
	expectBlocked := func() {
		t.Helper()
		if !service.RecoverSessions().Success || service.ShareSession(id).Success || revParse(t, f.remote, "release") != remote {
			t.Fatal("shared after the branch, revision or destination changed")
		}
		if s := service.GetSessionState(id); s.State != integrationStateUpdated || !s.HasResult || !strings.Contains(s.Error, "Keep local") {
			t.Fatalf("lost saved result: %+v", s)
		}
	}
	runGitCmd(t, f.local, "checkout", "-b", "other")
	expectBlocked()
	runGitCmd(t, f.local, "checkout", "local-main")
	runGitCmd(t, f.local, "remote", "set-url", "--push", "company", f.peer)
	expectBlocked()
	runGitCmd(t, f.local, "remote", "set-url", "--push", "company", f.remote)
	commitFileAt(t, f.local, "new.txt", "new work\n", "more work")
	expectBlocked()
	if s, err := service.store.load(id); err != nil || s.FeatureOIDAfterMerge != saved {
		t.Fatal("review followed the moved branch")
	}
}

func TestSessionReviewKeepsOneCompleteL5XVersion(t *testing.T) {
	service := newTestIntegrationService(t)
	f := newDefaultSyncFixture(t, true)
	const file = "Pump.L5X"
	const local = "<Controller>\n<Description>Current</Description>\n<Tag Name=\"Local\"/>\n</Controller>\n"
	const incoming = "<Controller>\n<Description>Incoming</Description>\n<Tag Name=\"Shared\"/>\n</Controller>\n"
	commitFileAt(t, f.local, file, local, "local tag")
	commitFileAt(t, f.peer, file, incoming, "shared tag")
	runGitCmd(t, f.peer, "push", "origin", "release")
	if r := NewProgressService(service).syncCurrentBranch(f.local, "review", false, false); r.Outcome != syncOutcomeNeedsDecisions {
		t.Fatal(r)
	}
	id := service.ListSessions(f.local)[0].SessionID
	if service.ResolveSessionConflictWithContent(id, file, "", local+incoming).Success {
		t.Fatal("accepted composed content")
	}
	if r := chooseAndFinishReview(t, service, id, file, "current"); !r.Success {
		t.Fatal(r.Error)
	}
	if got := runGitOutput(t, f.local, "show", "HEAD:"+file); got != local {
		t.Fatalf("mixed L5X changes: %q", got)
	}
}

func TestStartupPullNeverCreatesAnUnownedMerge(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	head, _ := f.createConflict(t)
	runGitCmd(t, f.local, "config", "pull.rebase", "false")
	service := NewGitService()
	if r := service.Pull(f.local); r.Success || mergeInProgress(service.runner, f.local) || revParse(t, f.local, "HEAD") != head {
		t.Fatalf("startup attempted a merge: %+v", r)
	}
}

// Interrupted merges from earlier builds still use their original index.
func openLegacyConflict(t *testing.T, service *IntegrationSessionService, repo string) string {
	t.Helper()
	id, _, err := beginTestSync(t, service, repo)
	if err != nil {
		t.Fatal(err)
	}
	pullExpectingConflict(t, repo)
	if !service.RecoverSessions().Success || service.GetSessionReview(id).Error != "" {
		t.Fatal("could not reopen legacy merge")
	}
	return id
}

func TestSessionReviewCanRetireAnExternalAbortOrCommitWithoutSharing(t *testing.T) {
	for _, externallySaved := range []bool{false, true} {
		service := newTestIntegrationService(t)
		f := newDefaultSyncFixture(t, true)
		_, remote := f.createConflict(t)
		id := openLegacyConflict(t, service, f.local)
		review := service.GetSessionReview(id)
		if service.CancelSession(id, "ended").Success || !service.SaveSessionChoice(id, review.Revision, "shared.txt", "current", "").Success {
			t.Fatal("choice failed")
		}
		if externallySaved {
			runGitCmd(t, f.local, "checkout", "--theirs", "shared.txt")
			runGitCmd(t, f.local, "add", "shared.txt")
			runGitCmd(t, f.local, "commit", "--no-edit")
		} else {
			runGitCmd(t, f.local, "merge", "--abort")
		}
		head := revParse(t, f.local, "HEAD")
		if !service.RecoverSessions().Success || !service.GetSessionReview(id).Ended || service.ShareSession(id).Success || service.FinishSession(id).Success {
			t.Fatal("external action was adopted")
		}
		if !service.CancelSession(id, "ended").Success || len(service.ListSessions(f.local)) != 0 || revParse(t, f.local, "HEAD") != head || revParse(t, f.remote, "release") != remote {
			t.Fatal("could not retire ended review without changing the project")
		}
	}
}

func TestSessionReviewHonorsPartialACDResolution(t *testing.T) {
	service := newTestIntegrationService(t)
	f := newDefaultSyncFixture(t, true)
	const source = "Pump.ACD"
	const generated = "Pump.preview/RSLogix5000Content/Routine.xml"
	for _, dir := range []string{f.local, f.peer} {
		commitFileAt(t, dir, source, dir+"\n", "project")
		commitFileAt(t, dir, generated, dir+"\n", "generated")
	}
	runGitCmd(t, f.peer, "push", "origin", "release")
	id, _, err := beginTestSync(t, service, f.local)
	if err != nil {
		t.Fatal(err)
	}
	pullExpectingConflict(t, f.local)
	session, err := service.store.load(id)
	if err != nil {
		t.Fatal(err)
	}
	session.UpdateKind = integrationKindMergeRecovery
	session.State = integrationStateNeedsDecisions
	session.RemoteDestinationOID = revParse(t, f.local, "MERGE_HEAD")
	runGitCmd(t, f.local, "checkout", "--ours", source)
	runGitCmd(t, f.local, "add", source)
	if err := service.store.save(session); err != nil {
		t.Fatal(err)
	}
	if !service.RecoverSessions().Success {
		t.Fatal("startup failed")
	}
	r := service.GetSessionReview(id)
	if r.Error != "" || len(r.Files) != 1 || r.Files[0].Incoming.State != "unavailable" || service.SaveSessionChoice(id, r.Revision, source, "incoming", "").Success {
		t.Fatalf("allowed replacing a staged choice: %+v", r)
	}
	if result := chooseAndFinishReview(t, service, id, source, "current"); !result.Success {
		t.Fatal(result.Error)
	}
	if got := runGitOutput(t, f.local, "show", "HEAD:"+source); got != f.local+"\n" {
		t.Fatal("existing ACD decision lost")
	}
}

func TestSessionReviewRechecksMissingLFSObjects(t *testing.T) {
	service := newTestIntegrationService(t)
	f := newDefaultSyncFixture(t, true)
	body := []byte("verified payload\n")
	d := acdpair.HashBytes(body)
	pointer := fmt.Sprintf("version https://git-lfs.github.com/spec/v1\noid sha256:%s\nsize %d\n", d.SHA256, d.SizeBytes)
	commitFileAt(t, f.local, "shared.txt", "current\n", "current")
	commitFileAt(t, f.peer, "shared.txt", pointer, "pointer")
	runGitCmd(t, f.peer, "push", "origin", "release")
	if r := NewProgressService(service).syncCurrentBranch(f.local, "review", false, false); r.Outcome != syncOutcomeNeedsDecisions {
		t.Fatal(r)
	}
	id := service.ListSessions(f.local)[0].SessionID
	r := service.GetSessionReview(id)
	if len(r.Files) != 1 || r.Files[0].Incoming.State != "unavailable" || !service.SaveSessionChoice(id, r.Revision, "shared.txt", "current", "").Success {
		t.Fatalf("missing LFS object accepted: %+v", r)
	}
	// Exercise the real, cache-only fetch when Git LFS is installed.
	lfs := NewLFSService()
	service.GuardProjectWrites(NewFileSystemService(), NewPreviewGenerationService(), lfs, NewRepositorySettingsService())
	if lfs.IsLFSInstalled() {
		// The file transport hard-links the payload to the remote. A loopback
		// server gives the cache its own file just like a hosted LFS remote.
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			switch req.URL.Path {
			case "/objects/batch":
				w.Header().Set("Content-Type", "application/vnd.git-lfs+json")
				fmt.Fprintf(w, `{"objects":[{"oid":"%s","size":%d,"actions":{"download":{"href":"http://%s/payload"}}}]}`, d.SHA256, d.SizeBytes, req.Host)
			case "/payload":
				w.Write(body)
			default:
				http.NotFound(w, req)
			}
		}))
		defer server.Close()
		runGitCmd(t, f.local, "config", "lfs.url", server.URL)
		if result := lfs.LFSFetch(f.local, "company", r.Files[0].Incoming.Ref); !result.Success {
			t.Fatal(result.Error)
		}
		if result := lfs.runner.RunGit(f.local, "lfs", "checkout"); result.Success || !strings.Contains(result.Error, "review") {
			t.Fatal("allowed LFS checkout into the review")
		}
	} else {
		object := filepath.Join(f.local, ".git", "lfs", "objects", d.SHA256[:2], d.SHA256[2:4], d.SHA256)
		if err := os.MkdirAll(filepath.Dir(object), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(object, body, 0600); err != nil {
			t.Fatal(err)
		}
	}
	stamp := r.Revision
	r = service.GetSessionReview(id)
	if r.Revision != stamp || r.Error != "" || r.Files[0].Incoming.State != "present" || r.Files[0].Choice != "current" || !service.SaveSessionChoice(id, r.Revision, "shared.txt", "incoming", "current").Success {
		t.Fatalf("did not refresh the original payload: %+v", r)
	}
}

func TestSessionReviewDistinguishesLocalMergeFromOtherTools(t *testing.T) {
	service := newTestIntegrationService(t)
	g := service.target.(*GitService)
	service.GuardProjectWrites(NewFileSystemService(), NewPreviewGenerationService(), NewLFSService(), NewRepositorySettingsService())
	repo := newFeatureBranchRepo(t)
	commitFileAt(t, repo, "shared.txt", "feature\n", "feature")
	runGitCmd(t, repo, "checkout", "main")
	commitFileAt(t, repo, "shared.txt", "main\n", "main")
	runGitCmd(t, repo, "checkout", "feature")
	if r := g.StartMerge(repo, "main", "feature"); !r.Success {
		t.Fatal(r.Error)
	}
	if !NewGitService().GetMergeState(repo).AppOperation {
		t.Fatal("lost the local editor after restart")
	}
	runGitCmd(t, repo, "merge", "--abort")
	if _, err := runGitAllowFail(t, repo, "merge", "feature"); err == nil {
		t.Fatal("expected a conflict")
	}
	if g.GetMergeState(repo).AppOperation || g.ResolveConflictKeepOurs(repo, "shared.txt").Success || g.AbortMerge(repo).Success {
		t.Fatal("adopted another tool's merge")
	}
}

func TestSessionReviewRejectsReplacementMergeOfSameCommits(t *testing.T) {
	service := newTestIntegrationService(t)
	f := newDefaultSyncFixture(t, true)
	commitFileAt(t, f.local, "Pump.ACD", "ours\x00binary", "ours")
	commitFileAt(t, f.peer, "Pump.ACD", "theirs\x00binary", "theirs")
	runGitCmd(t, f.peer, "push", "origin", "release")
	id := openLegacyConflict(t, service, f.local)
	review := service.GetSessionReview(id)
	if !service.SaveSessionChoice(id, review.Revision, "Pump.ACD", "current", "").Success {
		t.Fatal("choice failed")
	}
	index := runGitOutput(t, f.local, "ls-files", "--stage")
	incoming := revParse(t, f.local, "MERGE_HEAD")
	runGitCmd(t, f.local, "merge", "--abort")
	if _, err := runGitAllowFail(t, f.local, "merge", incoming); err == nil || index != runGitOutput(t, f.local, "ls-files", "--stage") {
		t.Fatal("expected the same conflict in a new operation")
	}
	if !service.RecoverSessions().Success || service.GetSessionReview(id).Error == "" ||
		service.FinishSession(id, "current").Success || service.CancelSession(id, "restore").Success || revParse(t, f.local, "MERGE_HEAD") != incoming {
		t.Fatal("adopted the replacement merge")
	}
}

func TestSessionReviewAllowsCleanPreviewChangesInRecoveredACDGroup(t *testing.T) {
	service := newTestIntegrationService(t)
	f := newDefaultSyncFixture(t, true)
	const source = "Pump.ACD"
	const localOnly = "Pump.preview/RSLogix5000Content/Local.xml"
	const remoteOnly = "Pump.preview/RSLogix5000Content/Remote.xml"
	commitFileAt(t, f.local, source, "current\n", "project")
	commitFileAt(t, f.peer, source, "incoming\n", "project")
	commitFileAt(t, f.local, localOnly, "local\n", "generated")
	commitFileAt(t, f.peer, remoteOnly, "remote\n", "generated")
	runGitCmd(t, f.peer, "push", "origin", "release")
	id, _, err := beginTestSync(t, service, f.local)
	if err != nil {
		t.Fatal(err)
	}
	pullExpectingConflict(t, f.local)
	session, err := service.store.load(id)
	if err != nil {
		t.Fatal(err)
	}
	session.UpdateKind = integrationKindMergeRecovery
	session.State = integrationStateNeedsDecisions
	session.RemoteDestinationOID = revParse(t, f.local, "MERGE_HEAD")
	if err := service.store.save(session); err != nil {
		t.Fatal(err)
	}
	if !service.RecoverSessions().Success {
		t.Fatal("startup failed")
	}
	r := service.GetSessionReview(id)
	if r.Error != "" || len(r.Files) != 1 || r.Files[0].Incoming.State != "present" || r.Files[0].Current.State != "present" {
		t.Fatalf("treated automatically merged previews as user choices: %+v", r)
	}
	if result := chooseAndFinishReview(t, service, id, source, "incoming"); !result.Success {
		t.Fatal(result.Error)
	}
	if got := runGitOutput(t, f.local, "ls-tree", "-r", "--name-only", "HEAD", "Pump.preview"); got != remoteOnly+"\n" {
		t.Fatalf("mixed preview versions: %q", got)
	}
}

func TestSessionReviewRestoresOnlyAppOwnedReverts(t *testing.T) {
	service := newTestIntegrationService(t)
	g := service.target.(*GitService)
	service.GuardProjectWrites(NewFileSystemService(), NewPreviewGenerationService(), NewLFSService(), NewRepositorySettingsService())
	repo := newFeatureBranchRepo(t)
	middle := commitFileAt(t, repo, "shared.txt", "middle\n", "middle")
	tip := commitFileAt(t, repo, "shared.txt", "latest\n", "latest")
	if r := g.RevertCommit(repo, middle); r.Success || !NewGitService().GetMergeState(repo).AppOperation {
		t.Fatalf("restore conflict was not recoverable: %+v", r)
	}
	if r := g.AbortRevert(repo); !r.Success || revParse(t, repo, "HEAD") != tip {
		t.Fatalf("could not abort the app's restore: %+v", r)
	}
	if _, err := runGitAllowFail(t, repo, "revert", "--no-edit", middle); err == nil ||
		g.GetMergeState(repo).AppOperation || g.AbortRevert(repo).Success {
		t.Fatal("adopted another tool's revert")
	}
}

func TestSessionReviewRejectsHookChangingChosenTree(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	service := newTestIntegrationService(t)
	before, remote := f.createConflict(t)
	if r := NewProgressService(service).syncCurrentBranch(f.local, "hook", false, false); r.Outcome != syncOutcomeNeedsDecisions {
		t.Fatal(r)
	}
	id := service.ListSessions(f.local)[0].SessionID
	hook := filepath.Join(f.local, ".git", "hooks", "pre-commit")
	if err := os.WriteFile(hook, []byte("#!/bin/sh\necho 'changed by hook' > shared.txt\ngit add shared.txt\n"), 0755); err != nil {
		t.Fatal(err)
	}
	if r := chooseAndFinishReview(t, service, id, "shared.txt", "incoming"); r.Success || revParse(t, f.local, "HEAD") != before || revParse(t, f.local, "MERGE_HEAD") != remote {
		t.Fatalf("hook moved the branch away from the reviewed content: %+v", r)
	}
	if data, err := os.ReadFile(filepath.Join(f.local, "shared.txt")); err != nil || string(data) != "changed by hook\n" {
		t.Fatalf("hook did not run or its edits were lost: %q, %v", data, err)
	}
}

func TestSessionReviewDoesNotRequireUnrelatedACDBlob(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	service := newTestIntegrationService(t)
	commitFileAt(t, f.local, "Spare.ACD", "uncached project\n", "add spare")
	runGitCmd(t, f.local, "push", "company", "HEAD:release")
	runGitCmd(t, f.peer, "pull", "--ff-only")
	for _, dir := range []string{f.local, f.peer} {
		commitFileAt(t, dir, "Pump.L5X", strings.Repeat(dir+"\n", 120), "controller")
	}
	runGitCmd(t, f.peer, "push", "origin", "release")
	id, _, err := beginTestSync(t, service, f.local)
	if err != nil {
		t.Fatal(err)
	}
	pullExpectingConflict(t, f.local)
	oid := revParse(t, f.local, "HEAD:Spare.ACD")
	if err := os.Remove(filepath.Join(f.local, ".git", "objects", oid[:2], oid[2:])); err != nil {
		t.Fatal(err)
	}
	if !service.RecoverSessions().Success {
		t.Fatal("could not reopen legacy merge")
	}
	r := service.GetSessionReview(id)
	if r.Error != "" || len(r.Files) != 1 || r.Files[0].Current.State != "present" || r.Files[0].Incoming.State != "present" {
		t.Fatalf("unrelated missing object blocked the controller: %+v", r)
	}
}

func TestSessionReviewRechecksCheckpointBeforeApplying(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	service := newTestIntegrationService(t)
	f.createConflict(t)
	if r := NewProgressService(service).syncCurrentBranch(f.local, "checkpoint", false, false); r.Outcome != syncOutcomeNeedsDecisions {
		t.Fatal(r)
	}
	id := service.ListSessions(f.local)[0].SessionID
	if r := service.SaveSessionChoice(id, service.GetSessionReview(id).Revision, "shared.txt", "current", ""); !r.Success {
		t.Fatal(r)
	}
	session, err := service.store.load(id)
	if err != nil {
		t.Fatal(err)
	}
	session.PreparedTree, err = service.prepareReviewTree(session)
	if err != nil {
		t.Fatal(err)
	}
	if err := service.store.save(session); err != nil {
		t.Fatal(err)
	}
	lock := filepath.Join(f.local, ".git", "index.lock")
	if err := os.WriteFile(lock, []byte("another operation"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := service.applyReviewTree(session, session.PreparedTree); err == nil {
		t.Fatal("ignored another writer")
	}
	if data, err := os.ReadFile(lock); err != nil || string(data) != "another operation" {
		t.Fatalf("removed another lock: %s %v", data, err)
	}
	if err := os.Remove(lock); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(f.local, "shared.txt")
	if err := os.WriteFile(file, []byte("outside edit\n"), 0644); err != nil {
		t.Fatal(err)
	}
	for _, stage := range []bool{false, true} {
		if stage {
			runGitCmd(t, f.local, "add", "shared.txt")
		}
		index := runGitOutput(t, f.local, "ls-files", "--stage")
		if err := service.applyReviewTree(session, session.PreparedTree); err == nil {
			t.Fatal("accepted changes after checkpoint")
		}
		if data, err := os.ReadFile(file); err != nil || string(data) != "outside edit\n" || runGitOutput(t, f.local, "ls-files", "--stage") != index {
			t.Fatalf("lost external edits, staged=%t", stage)
		}
	}
}

func TestSessionReviewDefersProjectSettingsWrites(t *testing.T) {
	f := newDefaultSyncFixture(t, false)
	runGitCmd(t, f.local, "rm", ".gitignore")
	runGitCmd(t, f.local, "commit", "-m", "no personal ignore rules")
	f.createConflict(t)
	service := newTestIntegrationService(t)
	settings := NewRepositorySettingsService()
	service.GuardProjectWrites(NewFileSystemService(), NewPreviewGenerationService(), NewLFSService(), settings)
	if r := NewProgressService(service).syncCurrentBranch(f.local, "settings", false, false); r.Outcome != syncOutcomeNeedsDecisions {
		t.Fatal(r)
	}
	id := service.ListSessions(f.local)[0].SessionID
	settings.RefreshProjectDefaultBranch(f.local)
	if settings.EnsureIOFabrikDir(f.local).Success || settings.WriteRepoPersonalConfig(f.local, RepoPersonalConfig{}).Success ||
		settings.WriteRepoLocalConfig(f.local, RepoLocalConfig{}).Success {
		t.Fatal("settings changed the review")
	}
	if _, err := os.Stat(filepath.Join(f.local, ".gitignore")); !os.IsNotExist(err) || service.GetSessionReview(id).Error != "" {
		t.Fatal("review changed after settings refresh")
	}
	if !service.CancelSession(id, "draft").Success || !settings.EnsureIOFabrikDir(f.local).Success {
		t.Fatal("settings did not resume after cancellation")
	}
}

func TestSessionReviewRecoversOnlyAbandonedOwnLock(t *testing.T) {
	service, old, _ := newRetiredMergeFixture(t)
	if !service.RecoverSessions().Success {
		t.Fatal("recovery failed")
	}
	session, err := service.store.load(old.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	session.PreparedTree = revParse(t, session.OpenProjectPath, "HEAD^{tree}")
	if err := service.store.save(session); err != nil {
		t.Fatal(err)
	}
	name := filepath.Join(session.OpenProjectPath, ".git", "index.lock")
	marker := reviewLockMarker(session)
	if err := os.WriteFile(name, []byte(strings.Repeat("x", len(marker))), 0600); err != nil {
		t.Fatal(err)
	}
	recoverReviewLock(service.git, session)
	if _, err := os.Stat(name); err != nil {
		t.Fatal("reclaimed a foreign lock")
	}
	if err := os.WriteFile(name, []byte(marker), 0600); err != nil {
		t.Fatal(err)
	}
	writer, err := os.OpenFile(name, os.O_RDWR, 0)
	if err != nil {
		t.Fatal(err)
	}
	if err := lockPreviewFile(writer, true, false); err != nil {
		writer.Close()
		t.Fatal(err)
	}
	recoverReviewLock(service.git, session)
	if _, err := os.Stat(name); err != nil {
		writer.Close()
		t.Fatal("reclaimed a live lock")
	}
	writer.Close()
	if !service.RecoverSessions().Success {
		t.Fatal("restart failed")
	}
	if _, err := os.Stat(name); !os.IsNotExist(err) || !service.CancelSession(session.SessionID, "restore").Success {
		t.Fatal("abandoned lock prevented cancellation")
	}
}

func TestSessionReviewRestartsBetweenCheckoutAndIndexInstall(t *testing.T) {
	for _, action := range []string{"finish", "cancel", "edited", "staged"} {
		t.Run(action, func(t *testing.T) {
			service, old, _ := newRetiredMergeFixture(t)
			repo := old.OpenProjectPath
			if !service.RecoverSessions().Success {
				t.Fatal("recovery failed")
			}
			id := old.SessionID
			if r := service.SaveSessionChoice(id, service.GetSessionReview(id).Revision, "second.txt", "incoming", ""); !r.Success {
				t.Fatal(r)
			}
			session, err := service.store.load(id)
			if err != nil {
				t.Fatal(err)
			}
			session.PreparedTree, err = service.prepareReviewTree(session)
			if err != nil {
				t.Fatal(err)
			}
			session.PreparedIndex = reviewIndexDigest(service.git, repo)
			if err := service.store.save(session); err != nil {
				t.Fatal(err)
			}
			runGitCmd(t, repo, "checkout", "--theirs", "second.txt")
			if action == "staged" {
				runGitCmd(t, repo, "add", "shared.txt", "second.txt")
				runGitCmd(t, repo, "restore", "--staged", "second.txt")
			}
			if action == "edited" {
				if err := os.WriteFile(filepath.Join(repo, "second.txt"), []byte("external\n"), 0644); err != nil {
					t.Fatal(err)
				}
			}
			before := runGitOutput(t, repo, "ls-files", "--stage")
			if !service.RecoverSessions().Success || revParse(t, repo, "HEAD") != old.SourceOID || runGitOutput(t, repo, "ls-files", "--stage") != before {
				t.Fatal("startup changed the project")
			}
			switch action {
			case "finish":
				if result := service.FinishSession(id, "incoming"); !result.Success || revParse(t, repo, "HEAD^{tree}") != session.PreparedTree {
					t.Fatalf("could not finish the exact checkout: %+v", result)
				}
			case "cancel":
				if result := service.CancelSession(id, "restore"); !result.Success || runGitOutput(t, repo, "status", "--porcelain") != "" {
					t.Fatalf("failed to restore: %+v", result)
				}
			default:
				if service.GetSessionReview(id).Error == "" || service.FinishSession(id, "incoming").Success || service.CancelSession(id, "restore").Success {
					t.Fatal("adopted external changes")
				}
			}
		})
	}
}

func TestSessionReviewFollowsVerifiedRenameStages(t *testing.T) {
	for _, renameLocal := range []bool{false, true} {
		f := newDefaultSyncFixture(t, true)
		service := newTestIntegrationService(t)
		const oldName = "notes/hmi-handshake.txt"
		const newName = "notes/handshake-timing.txt"
		body := func(value string) string { return "[hmi_handshake]\nack_timeout_ms = " + value + "\nretry_limit = 3\n" }
		commitFileAt(t, f.local, oldName, body("1000"), "base")
		runGitCmd(t, f.local, "push", "company", "HEAD:release")
		runGitCmd(t, f.peer, "pull", "--ff-only")
		renamed, other := f.peer, f.local
		choice := "current"
		if renameLocal {
			renamed, other, choice = f.local, f.peer, "incoming"
		}
		runGitCmd(t, renamed, "mv", oldName, newName)
		commitFileAt(t, renamed, newName, body("1500"), "rename and edit")
		commitFileAt(t, other, oldName, body("2000"), "edit at original name")
		runGitCmd(t, f.peer, "push", "origin", "release")
		if result := NewProgressService(service).syncCurrentBranch(f.local, "rename", false, false); result.Outcome != syncOutcomeNeedsDecisions {
			t.Fatal(result)
		}
		id := service.ListSessions(f.local)[0].SessionID
		r := service.GetSessionReview(id)
		if r.Error != "" || len(r.Files) != 1 || r.Files[0].Path != newName || r.Files[0].Base.Path != oldName || r.Files[0].Current.State != "present" || r.Files[0].Incoming.State != "present" {
			t.Fatalf("lost an original version: %+v", r)
		}
		if result := chooseAndFinishReview(t, service, id, newName, choice); !result.Success || runGitOutput(t, f.local, "show", "HEAD:"+newName) != body("2000") {
			t.Fatalf("unrenamed side did not land at the merged name: %+v", result)
		}
		if _, err := os.Stat(filepath.Join(f.local, oldName)); !os.IsNotExist(err) {
			t.Fatal("restored the old name")
		}
	}
}

func TestSessionReviewResumesPartialCheckoutOnlyWithoutFurtherEdits(t *testing.T) {
	for _, action := range []string{"finish", "cancel", "edited", "edited-addition", "moved-upstream"} {
		t.Run(action, func(t *testing.T) {
			f := newDefaultSyncFixture(t, true)
			service := newTestIntegrationService(t)
			commitFileAt(t, f.local, "second.txt", "local\n", "local addition")
			commitFileAt(t, f.peer, "second.txt", "remote\n", "peer addition")
			commitFileAt(t, f.peer, "added.txt", "from peer\n", "incoming file")
			f.createConflict(t)
			if result := NewProgressService(service).syncCurrentBranch(f.local, "partial", false, false); result.Outcome != syncOutcomeNeedsDecisions {
				t.Fatal(result)
			}
			id := service.ListSessions(f.local)[0].SessionID
			r := service.GetSessionReview(id)
			for _, name := range []string{"shared.txt", "second.txt"} {
				if result := service.SaveSessionChoice(id, r.Revision, name, "incoming", ""); !result.Success {
					t.Fatal(result.Error)
				}
			}
			session, err := service.store.load(id)
			if err != nil {
				t.Fatal(err)
			}
			session.PreparedTree, err = service.prepareReviewTree(session)
			if err != nil {
				t.Fatal(err)
			}
			session.PreparedFiles, err = pendingReviewFiles(service.git, f.local, session.PreparedTree)
			if err != nil {
				t.Fatal(err)
			}
			session.PreparedIndex = reviewIndexDigest(service.git, f.local)
			if err := service.store.save(session); err != nil {
				t.Fatal(err)
			}
			session.State = integrationStateApplying
			if err := service.startPreparedMerge(&session); err != nil {
				t.Fatal(err)
			}
			// The index still belongs to the original branch. Git wrote an
			// addition and a replacement before the second file became locked.
			added := filepath.Join(f.local, "added.txt")
			if err := os.WriteFile(added, []byte("from peer\n"), 0644); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(f.local, "shared.txt"), []byte("incoming\n"), 0644); err != nil {
				t.Fatal(err)
			}
			if !service.RecoverSessions().Success || service.GetSessionReview(id).Error != "" {
				t.Fatal("partial checkout could not resume")
			}
			switch action {
			case "finish":
				if result := service.FinishSession(id, "incoming", "incoming"); !result.Success || revParse(t, f.local, "HEAD^{tree}") != session.PreparedTree {
					t.Fatalf("retry failed: %+v", result)
				}
			case "cancel", "moved-upstream":
				if action == "moved-upstream" {
					commitFileAt(t, f.peer, "later.txt", "later", "new shared work")
					runGitCmd(t, f.peer, "push", "origin", "release")
					runGitCmd(t, f.local, "fetch", "company")
					if service.FinishSession(id, "incoming", "incoming").Success {
						t.Fatal("saved after the upstream moved")
					}
				}
				if result := service.CancelSession(id, "restore"); !result.Success || runGitOutput(t, f.local, "status", "--porcelain") != "" {
					t.Fatalf("cancel failed: %+v", result)
				}
			case "edited", "edited-addition":
				file := filepath.Join(f.local, "second.txt")
				if action == "edited-addition" {
					file = added
				}
				if err := os.WriteFile(file, []byte("external\n"), 0644); err != nil {
					t.Fatal(err)
				}
				if service.CancelSession(id, "restore").Success || service.FinishSession(id, "incoming", "incoming").Success {
					t.Fatal("accepted an outside edit")
				}
				if data, err := os.ReadFile(file); err != nil || string(data) != "external\n" {
					t.Fatal("overwrote the outside edit")
				}
			}
		})
	}
}

func TestSyncIsolatedDraftCancelNeverTouchesProject(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	service := newTestIntegrationService(t)
	before, remote := f.createConflict(t)
	if got := NewProgressService(service).syncCurrentBranch(f.local, "draft", false, false); got.Outcome != syncOutcomeNeedsDecisions {
		t.Fatal(got)
	}
	id := service.ListSessions(f.local)[0].SessionID
	review := service.GetSessionReview(id)
	if !service.SaveSessionChoice(id, review.Revision, "shared.txt", "incoming", "").Success {
		t.Fatal("could not save choice")
	}
	if err := os.WriteFile(filepath.Join(f.local, "shared.txt"), []byte("my later edit\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if !service.RecoverSessions().Success || service.FinishSession(id, "incoming").Success {
		t.Fatal("accepted a changed project")
	}
	if !service.CancelSession(id, "draft").Success || len(service.ListSessions(f.local)) != 0 {
		t.Fatal("could not discard draft independently of local changes")
	}
	if data, err := os.ReadFile(filepath.Join(f.local, "shared.txt")); err != nil || string(data) != "my later edit\n" ||
		mergeInProgress(service.git, f.local) || revParse(t, f.local, "HEAD") != before || revParse(t, f.remote, "release") != remote {
		t.Fatal("discarding a draft changed the project")
	}
}

func TestSyncIsolatedDraftRejectsMovedUpstream(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	service := newTestIntegrationService(t)
	before, _ := f.createConflict(t)
	if got := NewProgressService(service).syncCurrentBranch(f.local, "draft", false, false); got.Outcome != syncOutcomeNeedsDecisions {
		t.Fatal(got)
	}
	id := service.ListSessions(f.local)[0].SessionID
	review := service.GetSessionReview(id)
	if !service.SaveSessionChoice(id, review.Revision, "shared.txt", "incoming", "").Success {
		t.Fatal("choice")
	}
	commitFileAt(t, f.peer, "next.txt", "new change\n", "later")
	runGitCmd(t, f.peer, "push", "origin", "release")
	runGitCmd(t, f.local, "fetch", "company")
	if !service.RecoverSessions().Success || service.GetSessionReview(id).Error == "" || service.FinishSession(id, "incoming").Success ||
		revParse(t, f.local, "HEAD") != before || mergeInProgress(service.git, f.local) || !service.CancelSession(id, "draft").Success {
		t.Fatal("stale draft could change the project or could not be discarded")
	}
}

func TestSyncIsolatedApplyRestart(t *testing.T) {
	for _, step := range []string{"before-merge", "after-merge", "after-index", "after-commit"} {
		t.Run(step, func(t *testing.T) {
			service := newTestIntegrationService(t)
			f := newDefaultSyncFixture(t, true)
			before, remote := f.createConflict(t)
			if r := NewProgressService(service).syncCurrentBranch(f.local, step, false, false); r.Outcome != syncOutcomeNeedsDecisions {
				t.Fatal(r)
			}
			id := service.ListSessions(f.local)[0].SessionID
			if !service.SaveSessionChoice(id, service.GetSessionReview(id).Revision, "shared.txt", "incoming", "").Success {
				t.Fatal("choice")
			}
			session, err := service.store.load(id)
			if err != nil {
				t.Fatal(err)
			}
			session.State = integrationStateApplying
			session.PreparedTree, err = service.prepareReviewTree(session)
			if err != nil {
				t.Fatal(err)
			}
			session.PreparedIndex = reviewIndexDigest(service.git, f.local)
			session.PreparedFiles, err = pendingReviewFiles(service.git, f.local, session.PreparedTree)
			if err != nil {
				t.Fatal(err)
			}
			if err := service.store.save(session); err != nil {
				t.Fatal(err)
			}
			durable := session
			if step != "before-merge" {
				if err := service.startPreparedMerge(&session); err != nil {
					t.Fatal(err)
				}
				if step == "after-merge" {
					if err := service.store.save(durable); err != nil {
						t.Fatal(err)
					}
					if service.CancelSession(id, "draft").Success || !mergeInProgress(service.git, f.local) {
						t.Fatal("discarded the checkpoint for a live merge")
					}
				} else {
					if err := service.applyReviewTree(session, session.PreparedTree); err != nil {
						t.Fatal(err)
					}
					if step == "after-commit" {
						session.PreparedIndex, session.PreparedFiles = "", nil
						session.Review.Revision, err = reviewRevision(service.git, f.local)
						if err != nil {
							t.Fatal(err)
						}
						if err := service.completeOpenProjectMerge(&session); err != nil {
							t.Fatal(err)
						}
					}
				}
			}
			head := revParse(t, f.local, "HEAD")
			if !service.RecoverSessions().Success || !service.RecoverSessions().Success || revParse(t, f.local, "HEAD") != head ||
				revParse(t, f.remote, "release") != remote {
				t.Fatal("startup changed a branch")
			}
			if step == "after-commit" {
				if service.GetSessionState(id).State != integrationStateUpdated || service.FinishSession(id, "incoming").Success {
					t.Fatal("lost or repeated commit")
				}
			} else {
				if head != before || service.SaveSessionChoice(id, service.GetSessionReview(id).Revision, "shared.txt", "current", "").Success {
					t.Fatal("choices not frozen")
				}
				if step != "before-merge" && service.CancelSession(id, "draft").Success {
					t.Fatal("an earlier draft confirmation aborted a live merge")
				}
				if r := service.FinishSession(id, "incoming"); !r.Success {
					t.Fatal(r.Error)
				}
			}
			if got := parentsOf(t, f.local, "HEAD"); len(got) != 2 || got[0] != before || got[1] != remote || revParse(t, f.local, "HEAD^{tree}") != session.PreparedTree || revParse(t, f.remote, "release") != remote {
				t.Fatal("wrong recovery result")
			}
		})
	}
}

func TestStartupPullProtectsTheOpenProject(t *testing.T) {
	for _, progress := range []bool{false, true} {
		for _, scenario := range []string{"ignored", "squash"} {
			t.Run(fmt.Sprintf("%s/progress=%t", scenario, progress), func(t *testing.T) {
				f := newDefaultSyncFixture(t, true)
				before := revParse(t, f.local, "HEAD")
				after := commitFileAt(t, f.peer, "incoming.txt", "incoming\n", "peer addition")
				runGitCmd(t, f.peer, "push", "origin", "release")
				path := filepath.Join(f.local, "incoming.txt")
				if scenario == "ignored" {
					runGitCmd(t, f.local, "config", "core.excludesFile", filepath.Join(f.local, ".git", "info", "exclude"))
					if err := os.WriteFile(filepath.Join(f.local, ".git", "info", "exclude"), []byte("/incoming.txt\n"), 0644); err != nil {
						t.Fatal(err)
					}
					if err := os.WriteFile(path, []byte("my private work\n"), 0644); err != nil {
						t.Fatal(err)
					}
				} else {
					runGitCmd(t, f.local, "config", "branch.local-main.mergeOptions", "--squash")
				}
				if got := runGitOutput(t, f.local, "status", "--porcelain"); got != "" {
					t.Fatalf("fixture is dirty: %s", got)
				}
				var got OperationResult
				if progress {
					got = NewProgressService(newTestIntegrationService(t)).PullWithProgress(f.local, "standalone")
				} else {
					got = NewGitService().Pull(f.local)
				}
				want, contents := after, "incoming\n"
				if scenario == "ignored" {
					want, contents = before, "my private work\n"
				}
				if data, err := os.ReadFile(path); err != nil || string(data) != contents || got.Success != (scenario == "squash") ||
					revParse(t, f.local, "HEAD") != want || runGitOutput(t, f.local, "status", "--porcelain") != "" ||
					externalOperationInProgress(NewCommandRunner(), f.local) {
					t.Fatalf("unsafe update: %+v, data=%q, err=%v", got, data, err)
				}
			})
		}
	}
}

func TestSessionReviewExecutableConflict(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	service := newTestIntegrationService(t)
	commitFileAt(t, f.local, "tool", "foo\n", "regular tool")
	commitFileAt(t, f.peer, "tool", "foo\n", "peer tool")
	runGitCmd(t, f.peer, "update-index", "--chmod=+x", "tool")
	runGitCmd(t, f.peer, "commit", "-m", "executable")
	runGitCmd(t, f.peer, "push", "origin", "release")
	if result := NewProgressService(service).syncCurrentBranch(f.local, "tool", false, false); result.Outcome != syncOutcomeNeedsDecisions {
		t.Fatal(result)
	}
	id := service.ListSessions(f.local)[0].SessionID
	review := service.GetSessionReview(id)
	if review.Error != "" || len(review.Files) != 1 {
		t.Fatalf("expected one conflict: %+v", review)
	}
	file := review.Files[0]
	if file.Current.Fingerprint != file.Incoming.Fingerprint || file.Current.Mode != "100644" || file.Incoming.Mode != "100755" {
		t.Fatalf("missing mode difference: %+v", file)
	}
	session, err := service.store.load(id)
	if err != nil {
		t.Fatal(err)
	}
	// A persisted review from before file modes were displayed.
	session.Review.Files[0].Current.Mode, session.Review.Files[0].Incoming.Mode = "", ""
	session.Review.Files[0].Choice = "incoming"
	if err := service.store.save(session); err != nil {
		t.Fatal(err)
	}
	if restored := service.GetSessionReview(id); restored.Error != "" || restored.Files[0].Incoming.Mode != "100755" {
		t.Fatalf("missing mode on resume: %+v", restored)
	}
	if result := service.FinishSession(id, "incoming"); !result.Success || !strings.HasPrefix(runGitOutput(t, f.local, "ls-tree", "HEAD", "--", "tool"), "100755 ") {
		t.Fatalf("did not preserve the executable bit: %+v", result)
	}
}
