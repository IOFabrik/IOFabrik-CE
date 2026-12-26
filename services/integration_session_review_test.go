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
	if result := NewProgressService(service).syncCurrentBranch(f.local, "review"); result.Outcome != syncOutcomeNeedsDecisions {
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
	clean := review.Files[1].Merged
	if review.Files[0].Merged != nil || clean == nil || clean.Ref == "" || clean.Mode != "100644" ||
		clean.Fingerprint != revParse(t, f.peer, "HEAD:clean.txt") || runGitOutput(t, f.local, "show", clean.Ref+":clean.txt") != "clean\n" {
		t.Fatalf("expected a clean result tree and no conflict markers in preview: %+v", review.Files)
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

// interruptedSync pauses after Git opens the pinned merge and before checkout.
func interruptedSync(t *testing.T) (*IntegrationSessionService, defaultSyncFixture, integrationSession) {
	t.Helper()
	s, f, session := pausedSync(t)
	session.Review.Files[0].Choice = "incoming"
	tree, _, err := s.prepareReviewTree(session)
	if err != nil {
		t.Fatal(err)
	}
	session.PreparedTree, session.State = tree, integrationStateApplying
	session.PreparedFiles, err = pendingReviewFiles(s.git, f.local, tree)
	if err != nil {
		t.Fatal(err)
	}
	session.PreparedIndex = reviewIndexDigest(s.git, f.local)
	if err := s.store.save(session); err != nil {
		t.Fatal(err)
	}
	if err := s.startPreparedMerge(&session); err != nil {
		t.Fatal(err)
	}
	return s, f, session
}

func TestSessionReviewRefusesExternalChanges(t *testing.T) {
	for _, stage := range []bool{false, true} {
		s, f, session := interruptedSync(t)
		file := filepath.Join(f.local, "shared.txt")
		if err := os.WriteFile(file, []byte("external\n"), 0644); err != nil {
			t.Fatal(err)
		}
		if stage {
			runGitCmd(t, f.local, "add", "shared.txt")
		}
		if !s.RecoverSessions().Success || s.GetSessionReview(session.SessionID).Error == "" ||
			s.CancelSession(session.SessionID, "restore").Success || s.FinishSession(session.SessionID, "incoming").Success {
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
	if result := NewProgressService(newTestIntegrationService(t)).syncCurrentBranch(f.local, "publish"); result.Success {
		t.Fatal("published despite unsaved work")
	}
	if _, err := runGitAllowFail(t, f.remote, "rev-parse", "--verify", "refs/heads/feature"); err == nil {
		t.Fatal("published a new branch")
	}
}

func TestSessionReviewRestartsBetweenRestoreAndCommit(t *testing.T) {
	service, f, session := interruptedSync(t)
	repo := f.local
	if !service.RecoverSessions().Success {
		t.Fatal("startup failed")
	}
	files := NewFileSystemService()
	previews := NewPreviewGenerationService()
	settings := NewRepositorySettingsService()
	service.GuardProjectWrites(files, previews, NewLFSService(), settings)
	if trash := files.MoveToTrash(filepath.Join(repo, "shared.txt")); trash.Success || !strings.Contains(trash.Error, "review") {
		t.Fatalf("trash bypassed review guard: %+v", trash)
	}
	if preview := previews.GeneratePreview(repo, "Pump.ACD", "preview"); preview.Success || !strings.Contains(preview.Error, "review") {
		t.Fatal("review allowed competing project writes")
	}
	g := service.target
	if g.runner.RunGit(repo, "add", "shared.txt").Success || g.runner.RunGit(repo, "merge", "--abort").Success {
		t.Fatal("unrelated project write bypassed review")
	}
	if !g.runner.RunGit(repo, "status", "--short").Success {
		t.Fatal("browsing was blocked")
	}
	tree := session.PreparedTree
	if !service.git.RunGit(repo, "read-tree", "--reset", "-u", tree).Success {
		t.Fatal("could not simulate apply")
	}
	if !service.RecoverSessions().Success || revParse(t, repo, "HEAD") != session.SourceOID {
		t.Fatal("startup committed a prepared merge")
	}
	if result := service.FinishSession(session.SessionID, "incoming"); !result.Success || revParse(t, repo, "HEAD^{tree}") != tree {
		t.Fatalf("could not finish the exact staged result: %+v", result)
	}
}

func TestSessionReviewChoosesControllerAndPreviewConflictsSeparately(t *testing.T) {
	service := newTestIntegrationService(t)
	f := newDefaultSyncFixture(t, true)
	const source = "Pump.ACD"
	const generated = "Pump.preview/RSLogix5000Content/Routine.xml"
	const manifest = "Pump.preview/manifest.json"
	const other = "Pump.preview/notes.txt"
	for _, dir := range []string{f.local, f.peer} {
		value := "current\n"
		if dir == f.peer {
			value = "incoming\n"
		}
		commitFileAt(t, dir, source, value, "project")
		commitFileAt(t, dir, generated, value, "generated")
		commitFileAt(t, dir, manifest, value, "manifest")
	}
	commitFileAt(t, f.local, other, "my notes\n", "notes")
	runGitCmd(t, f.peer, "push", "origin", "release")
	if r := NewProgressService(service).syncCurrentBranch(f.local, "review"); r.Outcome != syncOutcomeNeedsDecisions {
		t.Fatal(r)
	}
	id := service.ListSessions(f.local)[0].SessionID
	review := service.GetSessionReview(id)
	if review.Error != "" || len(review.Files) != 3 || review.SelectedPath != source {
		t.Fatalf("expected three independent file decisions: %+v", review)
	}
	choices := []string{"incoming", "current", "incoming"}
	for i, path := range []string{source, generated, manifest} {
		if !review.Files[i].Conflicted || review.Files[i].Path != path {
			t.Fatalf("expected a conflict for %s: %+v", path, review.Files)
		}
		if r := service.SaveSessionChoice(id, review.Revision, path, choices[i], ""); !r.Success {
			t.Fatal(r)
		}
	}
	if result := service.FinishSession(id, choices...); !result.Success {
		t.Fatal(result.Error)
	}
	for name, expected := range map[string]string{source: "incoming\n", generated: "current\n", manifest: "incoming\n", other: "my notes\n"} {
		if got := runGitOutput(t, f.local, "show", "HEAD:"+name); got != expected {
			t.Fatalf("%s = %q", name, got)
		}
	}
}

func TestSessionReviewControllerChoiceCannotReplaceUserDirectory(t *testing.T) {
	s, f := newTestIntegrationService(t), newDefaultSyncFixture(t, true)
	const source = "Pump.ACD"
	const manifest = "Pump.preview/manifest.json"
	const notes = manifest + "/notes.txt"
	commitFileAt(t, f.local, source, "original", "add controller")
	commitFileAt(t, f.local, manifest, "generated", "add preview")
	runGitCmd(t, f.local, "push", "company", "release")
	runGitCmd(t, f.peer, "pull", "--ff-only")
	local := commitFileAt(t, f.local, source, "mine", "update controller")
	commitFileAt(t, f.peer, source, "theirs", "edit controller")
	runGitCmd(t, f.peer, "rm", manifest)
	remote := commitFileAt(t, f.peer, notes, "keep", "project notes")
	runGitCmd(t, f.peer, "push", "origin", "release")
	if result := NewProgressService(s).syncCurrentBranch(f.local, "review"); result.Outcome != syncOutcomeNeedsDecisions {
		t.Fatal(result)
	}
	id := s.ListSessions(f.local)[0].SessionID
	if r := chooseAndFinishReview(t, s, id, source, "current"); !r.Success ||
		revParse(t, f.local, "HEAD:"+source) != revParse(t, f.local, local+":"+source) ||
		runGitOutput(t, f.local, "show", "HEAD:"+notes) != "keep" ||
		revParse(t, f.remote, "release") != remote || runGitOutput(t, f.local, "status", "--porcelain") != "" {
		t.Fatal("controller choice overwrote unrelated work", r)
	}
}

func TestSyncCleanControllerDeletionPreservesGeneratedPreview(t *testing.T) {
	for _, deletedLocally := range []bool{false, true} {
		f := newDefaultSyncFixture(t, true)
		const source = "Pump.ACD"
		const notes = "Pump.preview/notes.txt"
		commitFileAt(t, f.local, source, "original", "add controller")
		runGitCmd(t, f.local, "push", "company", "release")
		runGitCmd(t, f.peer, "pull", "--ff-only")
		removed, generated := f.peer, f.local
		if deletedLocally {
			removed, generated = generated, removed
		}
		runGitCmd(t, removed, "rm", source)
		runGitCmd(t, removed, "commit", "-m", "delete controller")
		commitFileAt(t, generated, notes, "keep", "personal notes")
		commitFileAt(t, generated, "Pump.preview/RSLogix5000Content/Routine.xml", "generated", "generate preview")
		preview := revParse(t, generated, "HEAD:Pump.preview")
		runGitCmd(t, f.peer, "push", "origin", "release")
		if r := NewProgressService(newTestIntegrationService(t)).syncCurrentBranch(f.local, "review"); !r.Success {
			t.Fatal(r)
		}
		if runGitOutput(t, f.remote, "ls-tree", "release", "--", source) != "" || revParse(t, f.remote, "release:Pump.preview") != preview {
			t.Errorf("shared result lost the deletion or changed the preview, deleted locally %t", deletedLocally)
		}
	}
}

func TestSessionReviewControllerDeletionPreservesAllPreviewFiles(t *testing.T) {
	for _, action := range []string{"sync", "restore"} {
		t.Run(action, func(t *testing.T) {
			s := newTestIntegrationService(t)
			f := newDefaultSyncFixture(t, true)
			const source = "Pump.ACD"
			const notes = "Pump.preview/notes.txt"
			commitFileAt(t, f.local, notes, "my notes", "notes")
			commitFileAt(t, f.local, "Pump.preview/manifest.json", "manifest", "manifest")
			commitFileAt(t, f.local, "Pump.preview/RSLogix5000Content/Routine.xml", "generated", "preview")
			selected := commitFileAt(t, f.local, source, "base", "add controller")
			preview := revParse(t, f.local, "HEAD:Pump.preview")
			if action == "sync" {
				runGitCmd(t, f.local, "push", "company", "release")
				runGitCmd(t, f.peer, "pull", "--ff-only")
				runGitCmd(t, f.peer, "rm", source)
				runGitCmd(t, f.peer, "commit", "-m", "remove controller")
				runGitCmd(t, f.peer, "push", "origin", "release")
			}
			commitFileAt(t, f.local, source, "modified", "edit controller")
			if action == "sync" {
				if got := NewProgressService(s).syncCurrentBranch(f.local, "review"); got.Outcome != syncOutcomeNeedsDecisions {
					t.Fatal(got)
				}
			} else if got := s.StartRestore(f.local, selected); !got.Success {
				t.Fatal(got)
			}
			id := s.GetProjectSession(f.local).SessionID
			if saved := chooseAndFinishReview(t, s, id, source, "incoming"); !saved.Success {
				t.Fatal(saved)
			}
			if runGitOutput(t, f.local, "ls-tree", "HEAD", "--", source) != "" ||
				revParse(t, f.local, "HEAD:Pump.preview") != preview || runGitOutput(t, f.local, "status", "--porcelain") != "" {
				t.Fatal("controller deletion should leave the entire preview folder unchanged")
			}
		})
	}
}

func TestSessionReviewAllowsOrphanManifestConflict(t *testing.T) {
	s := newTestIntegrationService(t)
	f := newDefaultSyncFixture(t, true)
	const manifest = "Pump.preview/manifest.json"
	for _, repo := range []string{f.local, f.peer} {
		commitFileAt(t, repo, manifest, filepath.Base(repo), "conflicting manifest")
	}
	runGitCmd(t, f.peer, "push", "origin", "release")
	before := revParse(t, f.local, "HEAD")
	got := NewProgressService(s).syncCurrentBranch(f.local, "review")
	if got.Outcome != syncOutcomeNeedsDecisions || revParse(t, f.local, "HEAD") != before {
		t.Fatal("missing standalone manifest choice", got)
	}
	id := s.GetProjectSession(f.local).SessionID
	if saved := chooseAndFinishReview(t, s, id, manifest, "incoming"); !saved.Success ||
		revParse(t, f.local, "HEAD:"+manifest) != revParse(t, f.peer, "HEAD:"+manifest) {
		t.Fatal("did not save the selected manifest", saved)
	}
}

func TestSessionReviewKeepsCleanMovesAcrossControllerChoices(t *testing.T) {
	const controller = "Pump.ACD"
	const generated = "Pump.preview/RSLogix5000Content/Routine.xml"
	const notes = "notes.xml"
	for _, action := range []string{"sync", "restore"} {
		t.Run(action, func(t *testing.T) {
			s := newTestIntegrationService(t)
			f := newDefaultSyncFixture(t, true)
			commitFileAt(t, f.local, controller, "base\n", "base")
			commitFileAt(t, f.local, generated, "<Routine/>\n", "original routine")
			var selected string
			if action == "sync" {
				runGitCmd(t, f.local, "push", "company", "HEAD:release")
				runGitCmd(t, f.peer, "pull", "--ff-only")
				runGitCmd(t, f.peer, "mv", generated, notes)
				commitFileAt(t, f.peer, controller, "incoming\n", "move out of preview")
				runGitCmd(t, f.peer, "push", "origin", "release")
			} else {
				runGitCmd(t, f.local, "mv", generated, notes)
				selected = commitFileAt(t, f.local, controller, "selected\n", "undo moves into preview")
			}
			tip := commitFileAt(t, f.local, controller, "current\n", "conflicting controller")
			moved, removed := notes, generated
			if action == "sync" {
				if got := NewProgressService(s).syncCurrentBranch(f.local, "review"); got.Outcome != syncOutcomeNeedsDecisions {
					t.Fatal(got)
				}
			} else {
				moved, removed = generated, notes
				if got := s.StartRestore(f.local, selected); !got.Success {
					t.Fatal(got)
				}
			}
			if revParse(t, f.local, "HEAD") != tip || runGitOutput(t, f.local, "status", "--porcelain") != "" {
				t.Fatal("opening review changed the project")
			}
			id := s.GetProjectSession(f.local).SessionID
			if r := chooseAndFinishReview(t, s, id, controller, "current"); !r.Success ||
				runGitOutput(t, f.local, "show", "HEAD:"+controller) != "current\n" ||
				runGitOutput(t, f.local, "show", "HEAD:"+moved) != "<Routine/>\n" ||
				runGitOutput(t, f.local, "ls-tree", "HEAD", "--", removed) != "" {
				t.Fatalf("controller choice split a clean move: %+v", r)
			}
		})
	}
}

func TestSessionReviewCanChooseConfirmedDeletion(t *testing.T) {
	service := newTestIntegrationService(t)
	f := newDefaultSyncFixture(t, true)
	commitFileAt(t, f.local, "shared.txt", "my edit\n", "edit")
	runGitCmd(t, f.peer, "rm", "shared.txt")
	runGitCmd(t, f.peer, "commit", "-m", "remove file")
	runGitCmd(t, f.peer, "push", "origin", "release")
	if r := NewProgressService(service).syncCurrentBranch(f.local, "review"); r.Outcome != syncOutcomeNeedsDecisions {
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
	if r := NewProgressService(service).syncCurrentBranch(f.local, "review"); r.Outcome != syncOutcomeNeedsDecisions {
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
	runGitCmd(t, f.local, "checkout", "release")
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
	if r := NewProgressService(service).syncCurrentBranch(f.local, "review"); r.Outcome != syncOutcomeNeedsDecisions {
		t.Fatal(r)
	}
	id := service.ListSessions(f.local)[0].SessionID
	if service.SaveSessionChoice(id, service.GetSessionReview(id).Revision, file, local+incoming, "").Success {
		t.Fatal("accepted composed content")
	}
	if r := chooseAndFinishReview(t, service, id, file, "current"); !r.Success {
		t.Fatal(r.Error)
	}
	if got := runGitOutput(t, f.local, "show", "HEAD:"+file); got != local {
		t.Fatalf("mixed L5X changes: %q", got)
	}
}

func TestSessionReviewCanRetireAnExternalAbortOrCommitWithoutSharing(t *testing.T) {
	for _, externallySaved := range []bool{false, true} {
		service, f, session := interruptedSync(t)
		id, remote := session.SessionID, session.RemoteDestinationOID
		if service.CancelSession(id, "ended").Success {
			t.Fatal("dismissed an active merge")
		}
		if externallySaved {
			runGitCmd(t, f.local, "restore", "--source=MERGE_HEAD", "--worktree", "shared.txt")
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

func TestSessionReviewRechecksMissingLFSObjects(t *testing.T) {
	service := newTestIntegrationService(t)
	f := newDefaultSyncFixture(t, true)
	body := []byte("verified payload\n")
	d := acdpair.HashBytes(body)
	pointer := fmt.Sprintf("version https://git-lfs.github.com/spec/v1\noid sha256:%s\nsize %d\n", d.SHA256, d.SizeBytes)
	commitFileAt(t, f.local, "shared.txt", "current\n", "current")
	commitFileAt(t, f.peer, "shared.txt", pointer, "pointer")
	runGitCmd(t, f.peer, "push", "origin", "release")
	if r := NewProgressService(service).syncCurrentBranch(f.local, "review"); r.Outcome != syncOutcomeNeedsDecisions {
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
		if result := lfs.runner.RunGit(f.local, "lfs", "fetch", "company", r.Files[0].Incoming.Ref); !result.Success {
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

func TestSessionReviewRejectsReplacementMergeOfSameCommits(t *testing.T) {
	s, f, session := interruptedSync(t)
	index := runGitOutput(t, f.local, "ls-files", "--stage")
	incoming := revParse(t, f.local, "MERGE_HEAD")
	runGitCmd(t, f.local, "merge", "--abort")
	runGitCmd(t, f.local, "merge", "--no-commit", "--no-ff", "-s", "ours", incoming)
	if index != runGitOutput(t, f.local, "ls-files", "--stage") {
		t.Fatal("expected the same index in a new operation")
	}
	if !s.RecoverSessions().Success || s.GetSessionReview(session.SessionID).Error == "" ||
		s.FinishSession(session.SessionID, "incoming").Success || s.CancelSession(session.SessionID, "restore").Success || revParse(t, f.local, "MERGE_HEAD") != incoming {
		t.Fatal("adopted the replacement merge")
	}
}

func TestSessionReviewCheckoutUsesGitHubOAuth(t *testing.T) {
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	t.Setenv("GIT_CONFIG_GLOBAL", filepath.Join(t.TempDir(), "gitconfig"))
	t.Setenv("GIT_CONFIG_COUNT", "0")
	t.Setenv("GIT_CONFIG_PARAMETERS", "")
	t.Setenv("IOFABRIK_TEST_GITHUB_CREDENTIAL_HELPER", "1")
	auth := useTestGitHub(t, http.NotFound)
	auth.session.oauthApp = true
	t.Setenv("IOFABRIK_GITHUB_OAUTH_CLIENT_ID", auth.session.clientID)
	if err := auth.session.saveToken(githubAppToken{AccessToken: gitHubOAuthCredentialFixtureToken}); err != nil {
		t.Fatal(err)
	}

	service, f, session := pausedSync(t)
	// Simulate an LFS download without a network request. Git's real smudge
	// subprocess must get the OAuth fixture from the app's mock keyring.
	attr := filepath.Join(f.local, ".git", "info", "attributes")
	if err := os.WriteFile(attr, []byte("shared.txt filter=lfs -text\n"), 0600); err != nil {
		t.Fatal(err)
	}
	smudge := `printf 'protocol=https\nhost=github.com\n\n' | git credential fill | grep -Fxq 'password=` +
		gitHubOAuthCredentialFixtureToken + `' && sed 's/^/hydrated /'`
	runGitCmd(t, f.local, "config", "filter.lfs.smudge", smudge)
	runGitCmd(t, f.local, "config", "filter.lfs.clean", "sed 's/^hydrated //'")
	runGitCmd(t, f.local, "config", "filter.lfs.required", "true")
	if result := chooseAndFinishReview(t, service, session.SessionID, "shared.txt", "incoming"); !result.Success {
		t.Fatal(result.Error)
	}
	data, err := os.ReadFile(filepath.Join(f.local, "shared.txt"))
	if err != nil || string(data) != "hydrated incoming\n" || runGitOutput(t, f.local, "show", ":shared.txt") != "incoming\n" {
		t.Fatal("expected hydrated worktree content and the original incoming blob in the index", err)
	}
}

func TestSessionReviewKeepsProjectHooksOffTemporaryIndexes(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	service := newTestIntegrationService(t)
	f.createConflict(t)
	if r := NewProgressService(service).syncCurrentBranch(f.local, "review"); r.Outcome != syncOutcomeNeedsDecisions {
		t.Fatal(r)
	}
	id := service.ListSessions(f.local)[0].SessionID
	hook := filepath.Join(f.local, ".git", "hooks", "post-index-change")
	if err := os.WriteFile(hook, []byte("#!/bin/sh\necho \"$GIT_INDEX_FILE\" >> .git/observed-indexes\n"), 0755); err != nil {
		t.Fatal(err)
	}
	if result := chooseAndFinishReview(t, service, id, "shared.txt", "incoming"); !result.Success {
		t.Fatal(result)
	}
	observed, err := os.ReadFile(filepath.Join(f.local, ".git", "observed-indexes"))
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	if strings.Contains(string(observed), "iofabrik-review-") {
		t.Fatalf("project hook ran for a temporary review index: %s", observed)
	}
}

func TestSessionReviewRejectsHookChangingChosenTree(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	service := newTestIntegrationService(t)
	before, remote := f.createConflict(t)
	if r := NewProgressService(service).syncCurrentBranch(f.local, "hook"); r.Outcome != syncOutcomeNeedsDecisions {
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
	if result := NewProgressService(service).syncCurrentBranch(f.local, "missing"); result.Outcome != syncOutcomeNeedsDecisions {
		t.Fatal(result)
	}
	id := service.ListSessions(f.local)[0].SessionID
	oid := revParse(t, f.local, "HEAD:Spare.ACD")
	if err := os.Remove(filepath.Join(f.local, ".git", "objects", oid[:2], oid[2:])); err != nil {
		t.Fatal(err)
	}
	if !service.RecoverSessions().Success {
		t.Fatal("could not reopen Sync")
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
	if r := NewProgressService(service).syncCurrentBranch(f.local, "checkpoint"); r.Outcome != syncOutcomeNeedsDecisions {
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
	session.PreparedTree, _, err = service.prepareReviewTree(session)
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
	if r := NewProgressService(service).syncCurrentBranch(f.local, "settings"); r.Outcome != syncOutcomeNeedsDecisions {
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
	if !service.CancelSession(id, "draft", "").Success || !settings.EnsureIOFabrikDir(f.local).Success {
		t.Fatal("settings did not resume after cancellation")
	}
}

func TestSessionReviewRecoversOnlyAbandonedOwnLock(t *testing.T) {
	service, _, session := interruptedSync(t)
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
		if result := NewProgressService(service).syncCurrentBranch(f.local, "rename"); result.Outcome != syncOutcomeNeedsDecisions {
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
			if result := NewProgressService(service).syncCurrentBranch(f.local, "partial"); result.Outcome != syncOutcomeNeedsDecisions {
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
			session.PreparedTree, _, err = service.prepareReviewTree(session)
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
					snapshot := service.GetProjectSession(f.local)
					if snapshot.CanFinish || snapshot.CanChoose || snapshot.CancelAction != "restore" ||
						snapshot.Review == nil || !strings.Contains(snapshot.Review.Error, "Cancel this Sync") || snapshot.Error != snapshot.Review.Error {
						t.Fatalf("expected only cancellation after upstream moved: %+v", snapshot)
					}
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

func TestSyncIsolatedDraftEditReleasesSaveAfterRestart(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	service := newTestIntegrationService(t)
	before, remote := f.createConflict(t)
	if got := NewProgressService(service).syncCurrentBranch(f.local, "draft"); got.Outcome != syncOutcomeNeedsDecisions {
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
	if !service.RecoverSessions().Success {
		t.Fatal("could not check draft")
	}
	if data, err := os.ReadFile(filepath.Join(f.local, "shared.txt")); err != nil || string(data) != "my later edit\n" {
		t.Fatal("startup changed edited files")
	}
	// The draft must already be gone, even if the original bytes come back
	// before the project opens.
	runGitCmd(t, f.local, "restore", "--", "shared.txt")
	if service.FinishSession(id, "incoming").Success {
		t.Fatal("accepted a choice made before the edit")
	}
	if snap := service.GetProjectSession(f.local); snap.SessionID != "" || snap.BlocksSave || snap.Error != "" {
		t.Fatalf("the stale draft still blocks Save: %+v", snap)
	}
	if release, err := service.beginProjectWrite(f.local); err != nil {
		t.Fatal(err)
	} else {
		release()
	}
	if mergeInProgress(service.git, f.local) || revParse(t, f.local, "HEAD") != before || revParse(t, f.remote, "release") != remote {
		t.Fatal("discarding a draft changed the project")
	}
}

func TestSyncIsolatedDraftRejectsMovedUpstream(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	service := newTestIntegrationService(t)
	before, _ := f.createConflict(t)
	if got := NewProgressService(service).syncCurrentBranch(f.local, "draft"); got.Outcome != syncOutcomeNeedsDecisions {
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
		revParse(t, f.local, "HEAD") != before || mergeInProgress(service.git, f.local) || !service.CancelSession(id, "draft", "incoming").Success {
		t.Fatal("stale draft could change the project or could not be discarded")
	}
}

func TestSyncIsolatedDraftEditTakesPrecedenceOverMovedUpstream(t *testing.T) {
	f, s := newDefaultSyncFixture(t, true), newTestIntegrationService(t)
	f.createConflict(t)
	if got := NewProgressService(s).syncCurrentBranch(f.local, "review"); got.Outcome != syncOutcomeNeedsDecisions {
		t.Fatal(got)
	}
	draft := s.GetProjectSession(f.local)
	if !s.SaveSessionChoice(draft.SessionID, draft.Review.Revision, "shared.txt", "incoming", "").Success {
		t.Fatal("could not save choice")
	}
	writeWorkingFile(t, f.local, "shared.txt", "edited\n")
	commitFileAt(t, f.peer, "new.txt", "shared\n", "advance upstream")
	runGitCmd(t, f.peer, "push", "origin", "release")
	runGitCmd(t, f.local, "fetch", "company")
	if snap := s.GetProjectSession(f.local); snap.SessionID != "" || snap.BlocksSave || snap.Message != errDraftCleared.Error() {
		t.Fatal("a later fetch kept the edited draft alive", snap)
	}
}

func TestSyncIsolatedApplyRestart(t *testing.T) {
	for _, step := range []string{"before-merge", "after-merge", "after-index", "after-commit", "during-cancel", "edit-during-cancel"} {
		t.Run(step, func(t *testing.T) {
			service := newTestIntegrationService(t)
			f := newDefaultSyncFixture(t, true)
			if strings.HasSuffix(step, "during-cancel") {
				commitFileAt(t, f.peer, "new.txt", "added\n", "addition")
			}
			before, remote := f.createConflict(t)
			if r := NewProgressService(service).syncCurrentBranch(f.local, step); r.Outcome != syncOutcomeNeedsDecisions {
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
			session.PreparedTree, _, err = service.prepareReviewTree(session)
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
					if service.CancelSession(id, "draft", "incoming").Success || !mergeInProgress(service.git, f.local) {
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
						if err := service.savePreparedReview(&session); err != nil {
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
			if strings.HasSuffix(step, "during-cancel") {
				checkInterruptedSyncCancellation(t, service, f, id, step == "edit-during-cancel")
				return
			}
			if step == "after-commit" {
				if service.GetSessionState(id).State != integrationStateUpdated || service.FinishSession(id, "incoming").Success {
					t.Fatal("lost or repeated commit")
				}
			} else {
				if head != before || service.SaveSessionChoice(id, service.GetSessionReview(id).Revision, "shared.txt", "current", "").Success {
					t.Fatal("choices not frozen")
				}
				if step != "before-merge" && service.CancelSession(id, "draft", "incoming").Success {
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

func TestSessionReviewExecutableConflict(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	service := newTestIntegrationService(t)
	commitFileAt(t, f.local, "tool", "foo\n", "regular tool")
	commitFileAt(t, f.peer, "tool", "foo\n", "peer tool")
	runGitCmd(t, f.peer, "update-index", "--chmod=+x", "tool")
	runGitCmd(t, f.peer, "commit", "-m", "executable")
	runGitCmd(t, f.peer, "push", "origin", "release")
	if result := NewProgressService(service).syncCurrentBranch(f.local, "tool"); result.Outcome != syncOutcomeNeedsDecisions {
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
	if !service.SaveSessionChoice(id, session.Review.Revision, file.Path, "incoming", "").Success || !service.RecoverSessions().Success {
		t.Fatal("could not resume the saved choice")
	}
	if restored := service.GetSessionReview(id); restored.Error != "" || restored.Files[0].Incoming.Mode != "100755" {
		t.Fatalf("missing mode on resume: %+v", restored)
	}
	if result := service.FinishSession(id, "incoming"); !result.Success || !strings.HasPrefix(runGitOutput(t, f.local, "ls-tree", "HEAD", "--", "tool"), "100755 ") {
		t.Fatalf("did not preserve the executable bit: %+v", result)
	}
}

func TestSessionReviewDraftCancellationRequiresConfirmedChoices(t *testing.T) {
	s, f, session := pausedSync(t)
	id := session.SessionID
	review := s.GetSessionReview(id)
	if !s.SaveSessionChoice(id, review.Revision, "shared.txt", "incoming", "").Success {
		t.Fatal("could not save another window's choice")
	}
	other := newTestIntegrationService(t)
	other.store = newIntegrationSessionStore(filepath.Dir(s.store.root))
	if other.CancelSession(id, "draft", "").Success || other.CancelSession(id, "draft", "current").Success ||
		other.CancelSession(id, "draft").Success || len(s.ListSessions(f.local)) != 1 || s.GetSessionReview(id).Files[0].Choice != "incoming" {
		t.Fatal("an older confirmation discarded newer choices")
	}
	if !other.CancelSession(id, "draft", "incoming").Success {
		t.Fatal("could not discard the confirmed choices")
	}
}
