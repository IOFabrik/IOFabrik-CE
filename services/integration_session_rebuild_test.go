package services

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// syncChangedOnBoth shares a base project, then saves one version on each side.
func syncChangedOnBoth(t *testing.T, local, peer map[string]string) defaultSyncFixture {
	t.Helper()
	fixture := newDefaultSyncFixture(t, true)
	saveProject(t, fixture.local, "base ACD", map[string]string{"Tags/Speed.xml": tagXML("Speed", "1"), "Tags/Level.xml": tagXML("Level", "1")})
	runGitCmd(t, fixture.local, "push", "company", "HEAD:release")
	runGitCmd(t, fixture.peer, "pull", "--ff-only")
	if local != nil {
		saveProject(t, fixture.local, "local ACD", local)
	}
	saveProject(t, fixture.peer, "peer ACD", peer)
	runGitCmd(t, fixture.peer, "push", "origin", "release")
	return fixture
}

func syncBoth(t *testing.T) (*IntegrationSessionService, defaultSyncFixture, IntegrationSessionSnapshot) {
	t.Helper()
	service := newTestIntegrationService(t)
	fixture := syncChangedOnBoth(t,
		map[string]string{"Tags/Speed.xml": tagXML("Speed", "2"), "Tags/Level.xml": tagXML("Level", "1")},
		map[string]string{"Tags/Speed.xml": tagXML("Speed", "1"), "Tags/Level.xml": tagXML("Level", "2")})
	before, shared := revParse(t, fixture.local, "HEAD"), revParse(t, fixture.remote, "release")
	result := NewProgressService(service).syncCurrentBranch(fixture.local, "sync")
	if result.Success || result.Outcome != syncOutcomeNeedsDecisions {
		t.Fatalf("Sync did not wait for the ACD: %+v", result)
	}
	if revParse(t, fixture.local, "HEAD") != before || revParse(t, fixture.remote, "release") != shared {
		t.Fatal("Sync saved or shared a merge that waits for a decision")
	}
	session := service.GetProjectSession(fixture.local)
	if !session.CanFinish || session.Outstanding != 0 {
		t.Fatalf("the waiting merge cannot continue: %+v", session)
	}
	return service, fixture, session
}

func planSync(t *testing.T, s *IntegrationSessionService, session IntegrationSessionSnapshot) ACDRebuildPlan {
	t.Helper()
	plan := s.PlanSessionRebuild(session.SessionID)
	if !plan.Success || len(plan.Projects) != 1 || plan.Projects[0].Project != rebuildACD || plan.Projects[0].Blocked != "" {
		t.Fatalf("unexpected rebuild plan: %+v", plan)
	}
	return plan
}

func TestSyncSavesTheRebuiltACDInTheMergeAfterARestart(t *testing.T) {
	builder := rebuildTestService(t)
	first, fixture, session := syncBoth(t)
	plan := planSync(t, first, session)
	if built := builder.BuildACD(fixture.local, plan.Tree, rebuildACD, newPreviewOperationID()); !built.Success {
		t.Fatal(built)
	}
	// Only stored state survives a restart.
	service := NewIntegrationSessionService(NewGitService())
	service.store = first.store
	if result := service.RecoverSessions(); !result.Success {
		t.Fatal(result)
	}
	if again := planSync(t, service, service.GetProjectSession(fixture.local)); again.Tree != plan.Tree {
		t.Fatal("the restart changed the merged files")
	}
	parents := []string{revParse(t, fixture.local, "HEAD"), revParse(t, fixture.remote, "release")}
	if runtime.GOOS == "windows" {
		open, err := os.Open(filepath.Join(fixture.local, rebuildACD))
		if err != nil {
			t.Fatal(err)
		}
		result := service.FinishRebuiltSession(session.SessionID, []string{rebuildACD})
		_ = open.Close()
		if result.Success || !strings.Contains(result.Error, "is open in another program") || strings.TrimSpace(runGitOutput(t, fixture.local, "status", "--porcelain")) != "" {
			t.Fatalf("a locked ACD did not stop the save before it changed files: %+v", result)
		}
	}
	if result := service.FinishRebuiltSession(session.SessionID, []string{rebuildACD}); !result.Success {
		t.Fatal(result)
	}
	merge := revParse(t, fixture.local, "HEAD")
	if got := strings.Fields(runGitOutput(t, fixture.local, "show", "-s", "--format=%P", merge)); len(got) != 2 || got[0] != parents[0] || got[1] != parents[1] {
		t.Fatalf("the merge and ACD are not in one commit: %v", got)
	}
	requireSavedPair(t, fixture.local, merge)
	if marked := savedMarks(t, NewGitService(), fixture.local); len(marked) != 0 {
		t.Fatalf("the rebuilt ACD is marked: %+v", marked)
	}
	if revParse(t, fixture.remote, "release") != parents[1] {
		t.Fatal("the merge was shared before the engineer selected Sync")
	}
	// Saving again must not create another commit, and a failed share keeps this one.
	if result := service.FinishRebuiltSession(session.SessionID, []string{rebuildACD}); result.Success || revParse(t, fixture.local, "HEAD") != merge {
		t.Fatal("the waiting merge was saved twice")
	}
	plantFailingHooks(t, fixture.local, t.TempDir(), "pre-push")
	if result := service.ShareSession(session.SessionID); result.Success {
		t.Fatal("expected the share to fail")
	}
	if err := os.Remove(filepath.Join(fixture.local, ".git", "hooks", "pre-push")); err != nil {
		t.Fatal(err)
	}
	if result := service.ShareSession(session.SessionID); !result.Success {
		t.Fatal(result)
	}
	if revParse(t, fixture.remote, "release") != merge {
		t.Fatal("the retry shared a different commit")
	}
}

func TestSyncRetriesAnInterruptedSaveWithTheSameACD(t *testing.T) {
	builder := rebuildTestService(t)
	service, fixture, session := syncBoth(t)
	plan := planSync(t, service, session)
	if built := builder.BuildACD(fixture.local, plan.Tree, rebuildACD, newPreviewOperationID()); !built.Success {
		t.Fatal(built)
	}
	plantFailingHooks(t, fixture.local, t.TempDir(), "pre-merge-commit")
	if result := service.FinishRebuiltSession(session.SessionID, []string{rebuildACD}); result.Success {
		t.Fatal("expected the save to stop")
	}
	if retry := service.PlanSessionRebuild(session.SessionID); !retry.Success || len(retry.Projects) != 0 {
		t.Fatalf("an interrupted save asked for another ACD: %+v", retry)
	}
	if err := os.Remove(filepath.Join(fixture.local, ".git", "hooks", "pre-merge-commit")); err != nil {
		t.Fatal(err)
	}
	if result := service.FinishSession(session.SessionID); !result.Success {
		t.Fatal(result)
	}
	requireSavedPair(t, fixture.local, "HEAD")
}

// The files are fixed when a save stops halfway, so a later decision about the
// ACD must not appear to succeed.
func TestSyncRetryKeepsTheFirstDecision(t *testing.T) {
	builder := rebuildTestService(t)
	service, fixture, session := syncBoth(t)
	plan := planSync(t, service, session)
	plantFailingHooks(t, fixture.local, t.TempDir(), "pre-merge-commit")
	if result := service.FinishSession(session.SessionID); result.Success {
		t.Fatal("expected the save to stop")
	}
	if built := builder.BuildACD(fixture.local, plan.Tree, rebuildACD, newPreviewOperationID()); !built.Success {
		t.Fatal(built)
	}
	if err := os.Remove(filepath.Join(fixture.local, ".git", "hooks", "pre-merge-commit")); err != nil {
		t.Fatal(err)
	}
	before := revParse(t, fixture.local, "HEAD")
	if result := service.FinishRebuiltSession(session.SessionID, []string{rebuildACD}); result.Success || revParse(t, fixture.local, "HEAD") != before {
		t.Fatalf("a confirmed ACD was dropped without a message: %+v", result)
	}
	if result := service.FinishSession(session.SessionID); !result.Success {
		t.Fatal(result)
	}
}

func TestSyncRetryDoesNotNeedTheKeptBuild(t *testing.T) {
	builder := rebuildTestService(t)
	service, fixture, session := syncBoth(t)
	plan := planSync(t, service, session)
	if built := builder.BuildACD(fixture.local, plan.Tree, rebuildACD, newPreviewOperationID()); !built.Success {
		t.Fatal(built)
	}
	plantFailingHooks(t, fixture.local, t.TempDir(), "pre-merge-commit")
	if result := service.FinishRebuiltSession(session.SessionID, []string{rebuildACD}); result.Success {
		t.Fatal("expected the save to stop")
	}
	dir, err := builtDirectory(builder.runner, fixture.local, plan.Tree, rebuildACD)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{dir, filepath.Join(fixture.local, ".git", "hooks", "pre-merge-commit")} {
		if err := os.RemoveAll(name); err != nil {
			t.Fatal(err)
		}
	}
	if result := service.FinishSession(session.SessionID); !result.Success {
		t.Fatal(result)
	}
	requireSavedPair(t, fixture.local, "HEAD")
}

func TestSyncRetrySavesAnACDOutsideGitAfterARestart(t *testing.T) {
	settings := t.TempDir()
	writeActionFile(t, settings, "git/ignore", []byte("*.ACD\n"))
	t.Setenv("XDG_CONFIG_HOME", settings)
	builder := rebuildTestService(t)
	first, fixture, session := syncBoth(t)
	plan := planSync(t, first, session)
	if plan.Projects[0].InGit {
		t.Fatal("the test project tracks its ACD")
	}
	if built := builder.BuildACD(fixture.local, plan.Tree, rebuildACD, newPreviewOperationID()); !built.Success {
		t.Fatal(built)
	}
	plantFailingHooks(t, fixture.local, t.TempDir(), "pre-merge-commit")
	if result := first.FinishRebuiltSession(session.SessionID, []string{rebuildACD}); result.Success {
		t.Fatal("expected the save to stop")
	}
	if err := os.Remove(filepath.Join(fixture.local, ".git", "hooks", "pre-merge-commit")); err != nil {
		t.Fatal(err)
	}
	service := NewIntegrationSessionService(NewGitService())
	service.store = first.store
	if result := service.RecoverSessions(); !result.Success {
		t.Fatal(result)
	}
	stopped, err := service.store.load(session.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	if result := service.FinishSession(session.SessionID); !result.Success || !strings.Contains(result.Message, "Line-rebuilt.ACD") {
		t.Fatalf("the retry lost the new ACD: %+v", result)
	}
	beside := filepath.Join(fixture.local, "Line-rebuilt.ACD")
	requireACD := func() {
		t.Helper()
		if data, err := os.ReadFile(beside); err != nil || !strings.HasPrefix(string(data), "built from ") {
			t.Fatalf("unexpected ACD: %q, %v", data, err)
		}
	}
	requireACD()
	// The app can also stop between the commit and this file, or right after it.
	saved, err := service.store.load(session.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	outside := stopped.OutsideACDs
	stopped = saved
	stopped.State, stopped.FeatureOIDAfterMerge, stopped.OutsideACDs = integrationStateApplying, "", outside
	for _, written := range []bool{false, true} {
		if !written {
			if err := os.Remove(beside); err != nil {
				t.Fatal(err)
			}
		}
		if err := service.store.save(stopped); err != nil {
			t.Fatal(err)
		}
		if result := service.RecoverSessions(); !result.Success {
			t.Fatal(result)
		}
		if recovered := service.GetProjectSession(fixture.local); !recovered.CanShare || recovered.Error != "" || !strings.Contains(recovered.Message, "Line-rebuilt.ACD") {
			t.Fatalf("the saved merge or its new ACD was not reported: %+v", recovered)
		}
		requireACD()
		if files, err := filepath.Glob(filepath.Join(fixture.local, "*-rebuilt*")); err != nil || len(files) != 1 {
			t.Fatalf("the new ACD was saved twice: %v, %v", files, err)
		}
	}
	// IOFabrik can also remove an old build before the file is written. The
	// engineer must see that after a failed share too.
	stopped.OutsideACDs = map[string]string{rebuildACD: filepath.Join(t.TempDir(), "removed.ACD")}
	if err := service.store.save(stopped); err != nil {
		t.Fatal(err)
	}
	if result := service.RecoverSessions(); !result.Success {
		t.Fatal(result)
	}
	plantFailingHooks(t, fixture.local, t.TempDir(), "pre-push")
	if result := service.ShareSession(session.SessionID); result.Success {
		t.Fatal("expected the share to fail")
	}
	if result := service.CancelSession(session.SessionID, "saved"); !result.Success || !strings.Contains(result.Message, "The new ACD of Line.ACD is no longer available.") {
		t.Fatalf("the missing ACD was not reported: %+v", result)
	}
}

// Nothing may be written where a removed working copy was. Another working copy
// can use that folder now.
func TestSyncClosesARemovedWorkingCopyWithoutItsACD(t *testing.T) {
	settings := t.TempDir()
	writeActionFile(t, settings, "git/ignore", []byte("*.ACD\n"))
	t.Setenv("XDG_CONFIG_HOME", settings)
	service := newTestIntegrationService(t)
	fixture := syncChangedOnBoth(t,
		map[string]string{"Tags/Speed.xml": tagXML("Speed", "2"), "Tags/Level.xml": tagXML("Level", "1")},
		map[string]string{"Tags/Speed.xml": tagXML("Speed", "1"), "Tags/Level.xml": tagXML("Level", "2")})
	linked := filepath.Join(t.TempDir(), "linked")
	runGitCmd(t, fixture.local, "switch", "--quiet", "--detach")
	runGitCmd(t, fixture.local, "worktree", "add", linked, "release")
	if result := NewProgressService(service).syncCurrentBranch(linked, "sync"); result.Outcome != syncOutcomeNeedsDecisions {
		t.Fatalf("Sync did not wait for the ACD: %+v", result)
	}
	id := service.GetProjectSession(linked).SessionID
	if result := service.FinishSession(id); !result.Success {
		t.Fatal(result)
	}
	saved, err := service.store.load(id)
	if err != nil {
		t.Fatal(err)
	}
	writeActionFile(t, settings, "built.ACD", []byte("built"))
	saved.OutsideACDs = map[string]string{rebuildACD: filepath.Join(settings, "built.ACD")}
	if err := service.store.save(saved); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, fixture.local, "worktree", "remove", "--force", linked)
	if result := service.CancelSession(id, "ended"); !result.Success || !strings.Contains(result.Message, "The new ACD of Line.ACD was not saved.") {
		t.Fatalf("the review did not close, or the missing ACD was not reported: %+v", result)
	}
	if _, err := os.Stat(linked); !os.IsNotExist(err) {
		t.Fatalf("closing the review created the removed working copy again: %v", err)
	}
	if service.GetProjectSession(fixture.local).BlocksSave {
		t.Fatal("the closed review still blocks the project")
	}
}

// The commit describes the new ACD, so Sync must not share it before the
// project folder contains that ACD.
func TestSyncKeepsAnACDThatCouldNotBeSaved(t *testing.T) {
	settings := t.TempDir()
	writeActionFile(t, settings, "git/ignore", []byte("*.ACD\n"))
	t.Setenv("XDG_CONFIG_HOME", settings)
	builder := rebuildTestService(t)
	service, fixture, session := syncBoth(t)
	plan := planSync(t, service, session)
	if built := builder.BuildACD(fixture.local, plan.Tree, rebuildACD, newPreviewOperationID()); !built.Success {
		t.Fatal(built)
	}
	// Git must still write the merged files, so close the folder after the commit.
	allow := refuseNewFiles(t, fixture.local)
	allow()
	hook := filepath.Join(fixture.local, ".git", "hooks", "post-commit")
	if err := errors.Join(os.MkdirAll(filepath.Dir(hook), 0755), os.WriteFile(hook, []byte("#!/bin/sh\nchmod 0500 .\n"), 0755)); err != nil {
		t.Fatal(err)
	}
	const failure = "could not be saved in the project folder"
	if result := service.FinishRebuiltSession(session.SessionID, []string{rebuildACD}); result.Success || !strings.Contains(result.Error, failure) {
		t.Fatalf("the missing ACD was not reported: %+v", result)
	}
	shared := revParse(t, fixture.remote, "release")
	if waiting := service.GetProjectSession(fixture.local); !waiting.CanShare || !strings.Contains(waiting.Error, failure) {
		t.Fatalf("the missing ACD is no longer visible: %+v", waiting)
	}
	if result := service.ShareSession(session.SessionID); result.Success || !strings.Contains(result.Error, failure) || revParse(t, fixture.remote, "release") != shared {
		t.Fatalf("shared a preview without its ACD: %+v", result)
	}
	if result := service.CancelSession(session.SessionID, "saved"); result.Success || !strings.Contains(result.Error, failure) {
		t.Fatalf("closed a review that still has an unsaved ACD: %+v", result)
	}
	// The folder can stay closed, so the engineer can also give up this ACD.
	waiting, err := service.store.load(session.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	if unsaved := service.GetProjectSession(fixture.local).UnsavedACDs; unsaved != rebuildACD {
		t.Fatalf("unsaved ACDs = %q", unsaved)
	}
	if result := service.CancelSession(session.SessionID, "without-acd"); !result.Success || !strings.Contains(result.Message, "The new ACD of Line.ACD was not saved.") {
		t.Fatalf("the review cannot close without the ACD: %+v", result)
	}
	if service.GetProjectSession(fixture.local).BlocksSave || revParse(t, fixture.remote, "release") != shared {
		t.Fatal("the closed review still blocks the project, or shared the merge")
	}
	if err := service.store.save(waiting); err != nil {
		t.Fatal(err)
	}
	allow()
	if result := service.ShareSession(session.SessionID); !result.Success || !strings.Contains(result.Message, "Line-rebuilt.ACD") {
		t.Fatalf("the retry did not save the ACD: %+v", result)
	}
	if data, err := os.ReadFile(filepath.Join(fixture.local, "Line-rebuilt.ACD")); err != nil || !strings.HasPrefix(string(data), "built from ") {
		t.Fatalf("unexpected ACD: %q, %v", data, err)
	}
	if revParse(t, fixture.remote, "release") != revParse(t, fixture.local, "HEAD") {
		t.Fatal("Sync did not share the merge")
	}
}

// A failed check blocks only the rebuild. The engineer decides what to save.
func TestSyncWaitsWhenTheProjectsCannotBeChecked(t *testing.T) {
	service := newTestIntegrationService(t)
	fixture := syncChangedOnBoth(t,
		map[string]string{"Tags/Speed.xml": tagXML("Speed", "2"), "Tags/Level.xml": tagXML("Level", "1")},
		map[string]string{"Tags/Speed.xml": tagXML("Speed", "1"), "Tags/Level.xml": tagXML("Level", "2")})
	// The merge reads the common version first. Then the ACD check cannot.
	t.Setenv("REBUILD_BASE", strings.TrimSpace(runGitOutput(t, fixture.local, "rev-parse", "HEAD~1")))
	t.Setenv("REBUILD_READ", filepath.Join(t.TempDir(), "read"))
	wrapLocalMergeGit(t, `#!/bin/sh
if [ "$*" = "--no-replace-objects ls-tree -r -z $REBUILD_BASE" ]; then
  if [ -f "$REBUILD_READ" ]; then exit 1; fi
  touch "$REBUILD_READ"
fi
exec "$MERGE_REVIEW_GIT" "$@"
`)
	before := revParse(t, fixture.local, "HEAD")
	if result := NewProgressService(service).syncCurrentBranch(fixture.local, "sync"); result.Outcome != syncOutcomeNeedsDecisions {
		t.Fatalf("Sync did not leave the decision to the engineer: %+v", result)
	}
	session := service.GetProjectSession(fixture.local)
	// Only a review that can still be read names the files to save.
	if plan := service.PlanSessionRebuild(session.SessionID); plan.Success || plan.Tree != "" {
		t.Fatalf("offered to save a review that cannot be read: %+v", plan)
	}
	if err := os.Remove(os.Getenv("REBUILD_READ")); err != nil {
		t.Fatal(err)
	}
	if plan := service.PlanSessionRebuild(session.SessionID); plan.Success || plan.Tree == "" {
		t.Fatalf("a failed check hides the merged files: %+v", plan)
	}
	t.Setenv("REBUILD_BASE", "readable again")
	session = service.GetProjectSession(fixture.local)
	if !session.CanFinish || revParse(t, fixture.local, "HEAD") != before {
		t.Fatalf("the merge is not waiting: %+v", session)
	}
	if result := service.FinishSession(session.SessionID); !result.Success {
		t.Fatal(result)
	}
}
