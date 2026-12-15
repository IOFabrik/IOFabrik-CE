package services

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func (s *IntegrationSessionService) checkProjectWrite(repo string) error {
	return projectWriteGuard(s.beginProjectWrite).check(repo)
}

func pausedSync(t *testing.T) (*IntegrationSessionService, defaultSyncFixture, integrationSession) {
	t.Helper()
	s := newTestIntegrationService(t)
	f := newDefaultSyncFixture(t, true)
	f.createConflict(t)
	if r := NewProgressService(s).syncCurrentBranch(f.local, "review"); r.Outcome != syncOutcomeNeedsDecisions {
		t.Fatal(r)
	}
	session, err := s.store.load(s.ListSessions(f.local)[0].SessionID)
	if err != nil {
		t.Fatal(err)
	}
	return s, f, session
}

func TestReviewRejectsAmbiguousOwners(t *testing.T) {
	s, f, session := pausedSync(t)
	path, _ := s.store.sessionPath(session.SessionID)
	original, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	duplicate := session
	duplicate.SessionID, _ = newIntegrationSessionID()
	duplicate.CreatedAt++
	if err := s.store.save(duplicate); err != nil {
		t.Fatal(err)
	}
	otherPath, _ := s.store.sessionPath(duplicate.SessionID)
	if len(s.ListSessions(f.local)) != 0 {
		t.Fatal("listed ambiguous owners as usable reviews")
	}
	for _, id := range []string{session.SessionID, duplicate.SessionID} {
		if s.SaveSessionChoice(id, session.Review.Revision, "shared.txt", "incoming", "").Success ||
			s.CancelSession(id, "draft").Success || s.FinishSession(id, "incoming").Success {
			t.Fatal("an arbitrary review was allowed to write")
		}
	}
	s.RecoverSessions()
	if after, err := os.ReadFile(path); err != nil || !bytes.Equal(original, after) {
		t.Fatal("recovery changed an ambiguous review")
	}
	if err := os.WriteFile(otherPath, original, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.store.load(duplicate.SessionID); err == nil || s.CancelSession(session.SessionID, "draft").Success {
		t.Fatal("filename and embedded identity disagree")
	}
	if err := os.WriteFile(otherPath, []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	if s.CancelSession(session.SessionID, "draft").Success || s.checkProjectWrite(f.local) == nil {
		t.Fatal("an unreadable record was treated as absent")
	}
	if err := os.Remove(otherPath); err != nil {
		t.Fatal(err)
	}
	if !s.CancelSession(session.SessionID, "draft").Success || s.checkProjectWrite(f.local) != nil {
		t.Fatal("valid owner could not close the review")
	}
}

func TestReviewBlocksDirectProjectWrites(t *testing.T) {
	s, f, session := pausedSync(t)
	settings := NewRepositorySettingsService()
	s.GuardProjectWrites(NewFileSystemService(), NewPreviewGenerationService(), NewLFSService(), settings)
	git := s.target
	path := filepath.Join(f.local, "untracked.txt")
	if err := os.WriteFile(path, []byte("my work"), 0600); err != nil {
		t.Fatal(err)
	}
	template := settings.GetGitignoreTemplates()[0].ID
	if settings.ApplyGitignoreTemplate(f.local, template).Success {
		t.Error("settings changed .gitignore during a review")
	}
	if git.DiscardFile(f.local, "untracked.txt", true).Success {
		t.Error("discard bypassed the review")
	}
	if data, err := os.ReadFile(path); err != nil || string(data) != "my work" {
		t.Error("untracked file lost")
	}
	if !s.CancelSession(session.SessionID, "draft").Success || !settings.ApplyGitignoreTemplate(f.local, template).Success {
		t.Fatal("settings remained blocked after closing review")
	}
}

func TestReviewRejectsUnreadableOwnershipWithoutBlockingKnownOtherProjects(t *testing.T) {
	s := newTestIntegrationService(t)
	repo := newFeatureBranchRepo(t)
	id, _ := newIntegrationSessionID()
	if err := os.MkdirAll(s.store.root, 0700); err != nil {
		t.Fatal(err)
	}
	path, _ := s.store.sessionPath(id)
	for _, malformed := range []string{"{", "{}", `{"schemaVersion":8,"repositoryCommonDir":"."}`, `{"schemaVersion":8,"sessionId":"` + id + `"}`} {
		if err := os.WriteFile(path, []byte(malformed), 0600); err != nil {
			t.Fatal(err)
		}
		s.RecoverSessions()
		if s.checkProjectWrite(repo) == nil {
			t.Fatal("unknown ownership allowed a write", malformed)
		}
		if content, err := os.ReadFile(path); err != nil || string(content) != malformed {
			t.Fatal("unknown record was destroyed", malformed)
		}
	}
	foreign := newFeatureBranchRepo(t)
	if err := os.WriteFile(path, []byte(`{"schemaVersion":8,"repositoryCommonDir":"`+strings.ReplaceAll(repositoryLockKey(s.git, foreign), `\`, `\\`)+`"}`), 0600); err != nil {
		t.Fatal(err)
	}
	if s.checkProjectWrite(foreign) == nil || s.checkProjectWrite(repo) != nil {
		t.Fatal("could not isolate an identifiable unsupported record")
	}
}

// A second process has a separate coordinator and a separate store instance.
// Only the OS lock can protect the period before a draft exists on disk.
func TestReviewWriterAcrossProcesses(t *testing.T) {
	const projectEnv = "IOFABRIK_TEST_REVIEW_LINKED"
	const storeEnv = "IOFABRIK_TEST_REVIEW_STORE"
	if linked := os.Getenv(projectEnv); linked != "" {
		s := newTestIntegrationService(t)
		s.store = newIntegrationSessionStore(os.Getenv(storeEnv))
		s.GuardProjectWrites(NewFileSystemService(), NewPreviewGenerationService(), NewLFSService(), NewRepositorySettingsService())
		if release, err := s.beginProjectWrite(linked); err == nil {
			release()
			t.Fatal("second process acquired the review owner's repository")
		} else if err.Error() != reviewBusy {
			t.Fatal(err)
		}
		if result := s.target.CheckoutNewBranch(linked, "competing"); result.Success {
			t.Fatal("a second process changed branches during Sync")
		}
		return
	}
	s := newTestIntegrationService(t)
	f := newLinkedWorktreeRepo(t)
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv(projectEnv, f.linkedWorktree)
	t.Setenv(storeEnv, filepath.Dir(s.store.root))
	release, err := s.beginProjectWrite(f.openProject)
	if err != nil {
		t.Fatal(err)
	}
	result := NewCommandRunner().Run("", executable, "-test.run=^TestReviewWriterAcrossProcesses$")
	release()
	if !result.Success {
		t.Fatalf("second process failed: %s %s %s", result.Error, result.Stdout, result.Stderr)
	}
	if _, err := runGitAllowFail(t, f.openProject, "show-ref", "--verify", "refs/heads/competing"); err == nil {
		t.Fatal("second process created an unexpected branch")
	}
	next, err := s.beginProjectWrite(f.linkedWorktree)
	if err != nil {
		t.Fatal("completed action retained the lock", err)
	}
	next()
}

func TestReviewRejectsStaleChoiceFromAnotherWindow(t *testing.T) {
	s, _, session := pausedSync(t)
	other := newTestIntegrationService(t)
	other.store = newIntegrationSessionStore(filepath.Dir(s.store.root))
	id := session.SessionID
	shown := other.GetSessionReview(id)
	if r := s.SaveSessionChoice(id, shown.Revision, "shared.txt", "incoming", ""); !r.Success {
		t.Fatal(r)
	}
	if other.SaveSessionChoice(id, shown.Revision, "shared.txt", "current", "").Success {
		t.Fatal("stale window overwrote a newer choice")
	}
	if other.GetSessionReview(id).Files[0].Choice != "incoming" {
		t.Fatal("newer choice was lost")
	}
	if r := other.SaveSessionChoice(id, shown.Revision, "shared.txt", "current", "incoming"); !r.Success {
		t.Fatal("could not change the newly displayed choice", r.Error)
	}
}

func TestReviewBlocksSecondSync(t *testing.T) {
	s, f, session := pausedSync(t)
	if r := NewProgressService(s).syncCurrentBranch(f.local, "review"); r.Success {
		t.Fatal("new Sync admitted a second owner")
	}
	if list, err := s.store.list(); err != nil || len(list) != 1 || list[0].SessionID != session.SessionID {
		t.Fatal("new Sync replaced the open review")
	}
}

func TestReviewRecoveryContinuesPastBusyProject(t *testing.T) {
	s, _, first := pausedSync(t)
	_, second, record := interruptedSync(t)
	record.CreatedAt = first.CreatedAt + 1
	// Simulate a crash after Git installed the tree and before the checkpoint.
	runGitCmd(t, second.local, "read-tree", "--reset", "-u", record.PreparedTree)
	if err := s.store.save(record); err != nil {
		t.Fatal(err)
	}
	release, err := s.store.lockWriter(first.RepositoryCommonDir)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	if s.RecoverSessions().Success {
		t.Fatal("startup failed to report the busy project")
	}
	if recovered, err := s.store.load(record.SessionID); err != nil || recovered.PreparedIndex != "" || recovered.Error != "" {
		t.Fatal("busy project blocked an unrelated recovery", err, recovered.State)
	}
}

func TestReviewReusedPathWithOfflineOrRemovedOwner(t *testing.T) {
	s := newTestIntegrationService(t)
	f := newDefaultSyncFixture(t, true)
	f.createConflict(t)
	root := t.TempDir()
	original, moved := filepath.Join(root, "original"), filepath.Join(root, "moved")
	runGitCmd(t, f.local, "switch", "--detach")
	runGitCmd(t, f.local, "worktree", "add", original, "release")
	if result := NewProgressService(s).syncCurrentBranch(original, "linked"); result.Outcome != syncOutcomeNeedsDecisions {
		t.Fatal(result)
	}
	id := s.ListSessions(original)[0].SessionID
	runGitCmd(t, f.local, "worktree", "move", original, moved)
	runGitCmd(t, f.local, "worktree", "add", "-b", "replacement", original)
	before := revParse(t, original, "HEAD")
	if err := os.Rename(moved, moved+"-offline"); err != nil {
		t.Fatal(err)
	}
	if len(s.ListSessions(original)) != 0 || s.GetSessionReview(id).Error == "" || s.GetSessionConflicts(id).SessionID != "" ||
		s.CancelSession(id, "ended").Success || s.checkProjectWrite(original) == nil {
		t.Fatal("a replacement claimed an offline owner's review")
	}
	if err := os.Rename(moved+"-offline", moved); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, f.local, "worktree", "remove", moved)
	if len(s.ListSessions(f.local)) != 1 || !s.GetSessionReview(id).Ended || s.CancelSession(id, "draft").Success ||
		!s.CancelSession(id, "ended").Success || s.checkProjectWrite(original) != nil {
		t.Fatal("could not close just the removed owner's review")
	}
	if revParse(t, original, "HEAD") != before || runGitOutput(t, original, "status", "--porcelain") != "" {
		t.Fatal("closing the review changed the replacement worktree")
	}
}

func TestReviewRepairAndSettingsRespectPendingSave(t *testing.T) {
	s, f, session := pausedSync(t)
	settings := NewRepositorySettingsService()
	s.GuardProjectWrites(NewFileSystemService(), NewPreviewGenerationService(), NewLFSService(), settings)
	// Model an applying checkpoint. Its tree is only referenced by the
	// session record, so pruning unreachable objects would destroy it.
	if err := os.WriteFile(filepath.Join(f.local, "shared.txt"), []byte("interrupted save"), 0600); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, f.local, "add", "shared.txt")
	session.PreparedTree = strings.TrimSpace(runGitOutput(t, f.local, "write-tree"))
	runGitCmd(t, f.local, "restore", "--staged", "--worktree", "shared.txt")
	session.State = integrationStateApplying
	if err := s.store.save(session); err != nil {
		t.Fatal(err)
	}
	for name, action := range map[string]func() OperationResult{
		"repair": func() OperationResult { return settings.RepairRepository(f.local) },
		"config": func() OperationResult { return settings.SetGitConfig(f.local, "remote.company.url", "changed") },
		"remote": func() OperationResult {
			return settings.FixRemoteURL(f.local, "company", filepath.Join(f.local, "changed"))
		},
		"maintenance": func() OperationResult {
			return settings.runMaintenance(f.local, MaintenanceSettings{LooseObjects: true})
		},
	} {
		if result := action(); result.Success || !strings.Contains(result.Error, "review") {
			t.Errorf("%s bypassed review ownership: %+v", name, result)
		}
	}
	if _, err := runGitAllowFail(t, f.local, "cat-file", "-e", session.PreparedTree+"^{tree}"); err != nil {
		t.Fatal("repair pruned the pending tree", err)
	}
}

func TestReviewSwitchRequiresSavedWorkAtEveryEntryPoint(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	git := NewGitService()
	settings := NewRepositorySettingsService()
	runGitCmd(t, f.local, "branch", "other")
	if err := os.WriteFile(filepath.Join(f.local, "pending.txt"), []byte("pending"), 0600); err != nil {
		t.Fatal(err)
	}
	if git.Checkout(f.local, "other").Success || git.StashAndSwitchBranch(f.local, "other", false).Success ||
		settings.RecoverFromDetachedHead(f.local, "", "other").Success {
		t.Fatal("an existing branch accepted unsaved changes")
	}
	if branch, err := git.GetCurrentBranch(f.local); err != nil || branch != "release" || runGitOutput(t, f.local, "stash", "list") != "" {
		t.Fatal("refusal changed the branch or stashed pending work")
	}
}

func TestLiveConflictResolutionHoldsOneReservationThroughStaging(t *testing.T) {
	for _, choice := range []string{"current", "incoming", "content", "decisions"} {
		t.Run(choice, func(t *testing.T) {
			const name = "control.txt"
			repo := createTextConflictRepo(t, name, []byte("base\n"), []byte("local\n"), []byte("remote\n"))
			defer cleanupTestRepo(t, repo)
			g := NewGitService()
			data := g.GetConflictResolutionData(repo, name)
			if len(data.Regions) != 1 {
				t.Fatalf("expected one conflict: %+v", data)
			}
			releases := 0
			g.runner.projectWrite = func(path string) (func(), error) {
				return func() {
					releases++
					if runGitOutput(t, path, "ls-files", "-u", "--", name) != "" {
						t.Error("another window could abort before staging finished")
					}
				}, nil
			}
			var r OperationResult
			switch choice {
			case "current":
				r = g.ResolveConflictKeepOurs(repo, name)
			case "incoming":
				r = g.ResolveConflictKeepTheirs(repo, name)
			case "content":
				r = g.ResolveConflictWithContent(repo, name, data.ResolutionToken, "result\n")
			case "decisions":
				r = g.ResolveConflictWithDecisions(repo, name, data.ResolutionToken, []ConflictDecision{{RegionID: data.Regions[0].ID, Mode: "block", Side: "incoming"}})
			}
			if !r.Success || releases != 1 {
				t.Fatalf("expected one complete write, got %d: %+v", releases, r)
			}
		})
	}
}
