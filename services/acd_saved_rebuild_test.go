package services

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"

	"iofabrik/internal/acdpair"
)

// mergedWithoutACD saves the merge of both branches on main with main's ACD. A
// merge commit records both versions, as GitHub does; a squash records one.
func mergedWithoutACD(t *testing.T, squash bool) (string, *GitService) {
	t.Helper()
	repo, s := changedOnBoth(t), newTestIntegrationService(t)
	target := revParse(t, repo, "main")
	review, _ := planRebuild(t, s, repo)
	if result := s.ApplyLocalMergeReview(repo, review.ID, nil); result.State != "applied" {
		t.Fatal(result)
	}
	if !squash {
		runGitCmd(t, repo, "update-ref", "refs/heads/main", strings.TrimSpace(
			runGitOutput(t, repo, "commit-tree", "main^{tree}", "-p", target, "-p", "feature", "-m", "Merge change request")))
	}
	runGitCmd(t, repo, "switch", "main")
	return repo, NewGitService()
}

func TestSavedRebuildIsOneNewCommitAfterTheMerge(t *testing.T) {
	for _, test := range []struct {
		name      string
		squash    bool
		unchecked []string
	}{
		{"merge commit", false, []string{}},
		{"squash", true, []string{uncheckedMissingFiles}},
	} {
		t.Run(test.name, func(t *testing.T) {
			builder := rebuildTestService(t)
			repo, git := mergedWithoutACD(t, test.squash)
			merge := revParse(t, repo, "HEAD")
			plan := git.PlanSavedRebuild(repo, rebuildACD)
			if !plan.Success || len(plan.Projects) != 1 || plan.Projects[0].Blocked != "" || !reflect.DeepEqual(plan.Projects[0].Unchecked, test.unchecked) {
				t.Fatalf("unexpected plan: %+v", plan)
			}
			if result := git.SaveRebuiltACD(repo, plan.Tree, rebuildACD); result.Success || revParse(t, repo, "HEAD") != merge {
				t.Fatalf("saved an ACD that was never built: %+v", result)
			}
			if built := builder.BuildACD(repo, plan.Tree, rebuildACD, newPreviewOperationID()); !built.Success {
				t.Fatal(built)
			}
			if result := git.SaveRebuiltACD(repo, plan.Tree, rebuildACD); !result.Success {
				t.Fatal(result)
			}
			if revParse(t, repo, "HEAD~1") != merge || strings.TrimSpace(runGitOutput(t, repo, "status", "--porcelain")) != "" {
				t.Fatal("the rebuild is not one clean commit after the merge")
			}
			manifest := requireSavedPair(t, repo, "HEAD")
			if data, err := os.ReadFile(filepath.Join(repo, rebuildACD)); err != nil || acdpair.HashBytes(data) != manifest.Source.Digest {
				t.Fatalf("the open project does not contain the new ACD: %v", err)
			}
			if marked := savedMarks(t, git, repo); len(marked) != 0 {
				t.Fatalf("the rebuilt ACD is still marked: %+v", marked)
			}
			if again := git.PlanSavedRebuild(repo, rebuildACD); again.Success {
				t.Fatal("offered to rebuild an ACD that matches")
			}
		})
	}
}

func TestSavedRebuildStopsBeforeItReplacesFiles(t *testing.T) {
	builder := rebuildTestService(t)
	repo, git := mergedWithoutACD(t, false)
	plan := git.PlanSavedRebuild(repo, rebuildACD)
	if built := builder.BuildACD(repo, plan.Tree, rebuildACD, newPreviewOperationID()); !built.Success {
		t.Fatal(built)
	}
	refuse := func(reason string) {
		t.Helper()
		head := revParse(t, repo, "HEAD")
		if result := git.SaveRebuiltACD(repo, plan.Tree, rebuildACD); result.Success || !strings.Contains(result.Error, reason) || revParse(t, repo, "HEAD") != head {
			t.Fatalf("expected %q, got %+v", reason, result)
		}
	}
	saved, err := os.ReadFile(filepath.Join(repo, rebuildACD))
	if err != nil {
		t.Fatal(err)
	}
	writeActionFile(t, repo, rebuildACD, []byte("not saved"))
	refuse("Save or discard your changes")
	if data, err := os.ReadFile(filepath.Join(repo, rebuildACD)); err != nil || string(data) != "not saved" {
		t.Fatal("unsaved work was replaced")
	}
	writeActionFile(t, repo, rebuildACD, saved)
	if runtime.GOOS == "windows" {
		open, err := os.Open(filepath.Join(repo, rebuildACD))
		if err != nil {
			t.Fatal(err)
		}
		refuse("is open in another program")
		_ = open.Close()
	} else {
		// Git replaces the ACD first, then fails on the preview.
		content := filepath.Join(repo, "Line.preview")
		if err := os.Chmod(content, 0500); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chmod(content, 0700) })
		refuse("was not replaced")
		if data, err := os.ReadFile(filepath.Join(repo, rebuildACD)); err != nil || string(data) != string(saved) {
			t.Fatal("a failed save replaced only part of the project")
		}
		if err := os.Chmod(content, 0700); err != nil {
			t.Fatal(err)
		}
	}
	commitFileAt(t, repo, rebuildContent+"Tags/Speed.xml", tagXML("Speed", "3"), "change the project")
	refuse("outdated")
	if changed := git.PlanSavedRebuild(repo, rebuildACD); !changed.Success || changed.Tree == plan.Tree {
		t.Fatalf("the plan does not show that the project changed: %+v", changed)
	} else if !reflect.DeepEqual(changed.Projects[0].Unchecked, []string{uncheckedMissingFiles}) {
		t.Fatal("an edited project was reported as complete")
	}
}

// Large ACDs take time to store, so the engineer can save one in Studio 5000
// after IOFabrik checked the project.
func TestSavedRebuildKeepsAnACDSavedMeanwhile(t *testing.T) {
	builder := rebuildTestService(t)
	repo, git := mergedWithoutACD(t, false)
	head := revParse(t, repo, "HEAD")
	plan := git.PlanSavedRebuild(repo, rebuildACD)
	if built := builder.BuildACD(repo, plan.Tree, rebuildACD, newPreviewOperationID()); !built.Success {
		t.Fatal(built)
	}
	t.Setenv("REBUILD_ACD", filepath.Join(repo, rebuildACD))
	wrapLocalMergeGit(t, `#!/bin/sh
if [ "$1" = commit-tree ]; then printf 'newer ACD' > "$REBUILD_ACD"; fi
exec "$MERGE_REVIEW_GIT" "$@"
`)
	result := git.SaveRebuiltACD(repo, plan.Tree, rebuildACD)
	if result.Success || !strings.Contains(result.Error, "Line.ACD changed") || strings.Contains(result.Error, "Discard all") {
		t.Fatalf("unexpected result: %+v", result)
	}
	if data, err := os.ReadFile(filepath.Join(repo, rebuildACD)); err != nil || string(data) != "newer ACD" {
		t.Fatalf("the ACD that the engineer saved was replaced: %q, %v", data, err)
	}
	if revParse(t, repo, "HEAD") != head || strings.TrimSpace(runGitOutput(t, repo, "status", "--porcelain")) != "M "+rebuildACD {
		t.Fatalf("other files changed: %s", runGitOutput(t, repo, "status", "--porcelain"))
	}
}

// Nobody can tell whether a file changed while another program locks it, so the
// message must not say that it did.
func TestSavedRebuildNamesALockedFile(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("file modes do not stop reads")
	}
	builder := rebuildTestService(t)
	repo, git := mergedWithoutACD(t, false)
	head, acd := revParse(t, repo, "HEAD"), filepath.Join(repo, rebuildACD)
	saved, err := os.ReadFile(acd)
	if err != nil {
		t.Fatal(err)
	}
	plan := git.PlanSavedRebuild(repo, rebuildACD)
	if built := builder.BuildACD(repo, plan.Tree, rebuildACD, newPreviewOperationID()); !built.Success {
		t.Fatal(built)
	}
	t.Setenv("REBUILD_ACD", acd)
	wrapLocalMergeGit(t, `#!/bin/sh
if [ "$1" = commit-tree ]; then chmod 0000 "$REBUILD_ACD"; fi
exec "$MERGE_REVIEW_GIT" "$@"
`)
	result := git.SaveRebuiltACD(repo, plan.Tree, rebuildACD)
	if err := os.Chmod(acd, 0600); err != nil {
		t.Fatal(err)
	}
	if result.Success || !strings.Contains(result.Error, "Close Line.ACD in all programs") {
		t.Fatalf("unexpected result: %+v", result)
	}
	if data, err := os.ReadFile(acd); err != nil || string(data) != string(saved) {
		t.Fatalf("the locked ACD was replaced: %q, %v", data, err)
	}
	if status := strings.TrimSpace(runGitOutput(t, repo, "status", "--porcelain")); revParse(t, repo, "HEAD") != head || status != "" {
		t.Fatalf("other files changed: %s", status)
	}
}

// Another program can lock a file right after Git replaced it. Nothing can put
// that file back, so the engineer must know that the project is not complete.
func TestSavedRebuildSaysThatFilesStayReplaced(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("file modes do not stop reads")
	}
	for _, test := range []struct{ name, after string }{
		{"locked after Git replaced it", `chmod 0000 "$REBUILD_REPO/Line.ACD"`},
		{"locked beside a file that changed meanwhile", `printf 'newer ACD' > "$REBUILD_REPO/Line.ACD"; chmod 0000 "$REBUILD_REPO/Line.preview/manifest.json"`},
	} {
		t.Run(test.name, func(t *testing.T) {
			builder := rebuildTestService(t)
			repo, git := mergedWithoutACD(t, false)
			head, content := revParse(t, repo, "HEAD"), filepath.Join(repo, "Line.preview")
			plan := git.PlanSavedRebuild(repo, rebuildACD)
			if built := builder.BuildACD(repo, plan.Tree, rebuildACD, newPreviewOperationID()); !built.Success {
				t.Fatal(built)
			}
			// Git replaces the ACD first, then fails on the preview.
			if err := os.Chmod(content, 0500); err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = os.Chmod(content, 0700) })
			t.Setenv("REBUILD_REPO", repo)
			wrapLocalMergeGit(t, `#!/bin/sh
"$MERGE_REVIEW_GIT" "$@"
code=$?
case "$*" in *"merge --ff-only"*) `+test.after+` ;; esac
exit $code
`)
			result := git.SaveRebuiltACD(repo, plan.Tree, rebuildACD)
			if result.Success || revParse(t, repo, "HEAD") != head || !strings.Contains(result.Error, "may already be replaced") || !strings.Contains(result.Error, "Discard all changes") {
				t.Fatalf("the message hides replaced files: %+v", result)
			}
		})
	}
}

// Git needs longer than the default limit to replace a large ACD on a busy
// computer. Stopping it halfway leaves replaced files behind.
func TestSavedRebuildWaitsForASlowGit(t *testing.T) {
	builder := rebuildTestService(t)
	repo, git := mergedWithoutACD(t, false)
	plan := git.PlanSavedRebuild(repo, rebuildACD)
	if built := builder.BuildACD(repo, plan.Tree, rebuildACD, newPreviewOperationID()); !built.Success {
		t.Fatal(built)
	}
	git.runner.Timeout = 5 * time.Second
	wrapLocalMergeGit(t, `#!/bin/sh
case "$*" in *"merge --ff-only"*) sleep 6 ;; esac
exec "$MERGE_REVIEW_GIT" "$@"
`)
	if result := git.SaveRebuiltACD(repo, plan.Tree, rebuildACD); !result.Success {
		t.Fatalf("Git was stopped while it saved the rebuild: %+v", result)
	}
	requireSavedPair(t, repo, "HEAD")
}

// Git moves the branch after it replaced all files, and can still fail then, for
// example in a hook. The rebuild is saved, so nothing may undo it.
func TestSavedRebuildIsSavedWhenGitFailsAfterTheCommit(t *testing.T) {
	for _, test := range []struct {
		name, message string
		project       func(t *testing.T) (string, *GitService)
	}{
		{"ACD in Git", "Rebuilt Line.ACD saved.", func(t *testing.T) (string, *GitService) { return mergedWithoutACD(t, false) }},
		{"ACD outside Git", "Line-rebuilt.ACD", func(t *testing.T) (string, *GitService) {
			repo := newFeatureBranchRepo(t)
			writeActionFile(t, repo, ".gitignore", []byte("*.ACD\n"))
			saveProject(t, repo, "only ACD", map[string]string{"Tags/Speed.xml": tagXML("Speed", "1")})
			commitFileAt(t, repo, rebuildContent+"Tags/Speed.xml", tagXML("Speed", "2"), "merge without a new ACD")
			return repo, NewGitService()
		}},
	} {
		t.Run(test.name, func(t *testing.T) {
			builder := rebuildTestService(t)
			repo, git := test.project(t)
			merge := revParse(t, repo, "HEAD")
			plan := git.PlanSavedRebuild(repo, rebuildACD)
			if built := builder.BuildACD(repo, plan.Tree, rebuildACD, newPreviewOperationID()); !built.Success {
				t.Fatal(built)
			}
			wrapLocalMergeGit(t, `#!/bin/sh
case "$*" in *"merge --ff-only"*) "$MERGE_REVIEW_GIT" "$@"; exit 1 ;; esac
exec "$MERGE_REVIEW_GIT" "$@"
`)
			if result := git.SaveRebuiltACD(repo, plan.Tree, rebuildACD); !result.Success || !strings.Contains(result.Message, test.message) {
				t.Fatalf("a saved rebuild was reported as not saved: %+v", result)
			}
			if status := strings.TrimSpace(runGitOutput(t, repo, "status", "--porcelain")); revParse(t, repo, "HEAD~1") != merge || status != "" {
				t.Fatalf("the saved rebuild was changed: %s", status)
			}
			if plan.Projects[0].InGit {
				requireSavedPair(t, repo, "HEAD")
			} else if _, err := os.Stat(filepath.Join(repo, "Line-rebuilt.ACD")); err != nil {
				t.Fatalf("the new ACD beside the original was removed: %v", err)
			}
		})
	}
}

func TestSavedRebuildKeepsASaveMadeMeanwhile(t *testing.T) {
	builder := rebuildTestService(t)
	repo, git := mergedWithoutACD(t, false)
	plan := git.PlanSavedRebuild(repo, rebuildACD)
	if built := builder.BuildACD(repo, plan.Tree, rebuildACD, newPreviewOperationID()); !built.Success {
		t.Fatal(built)
	}
	// Hold the save inside its check of the project, then save in a terminal.
	git.outOfDate.mu.Lock()
	saved := make(chan OperationResult)
	go func() { saved <- git.SaveRebuiltACD(repo, plan.Tree, rebuildACD) }()
	time.Sleep(time.Second)
	commitFileAt(t, repo, "notes.txt", "from a terminal", "terminal")
	terminal := revParse(t, repo, "HEAD")
	git.outOfDate.mu.Unlock()
	// The save can also see the terminal's unsaved file first.
	if result := <-saved; result.Success {
		t.Fatalf("the rebuild was saved on top of a later save: %+v", result)
	}
	if revParse(t, repo, "HEAD") != terminal || strings.TrimSpace(runGitOutput(t, repo, "status", "--porcelain")) != "" {
		t.Fatal("the rebuild changed a save made meanwhile")
	}
}

func TestSavedRebuildKeepsAnACDOutsideGitBesideTheOriginal(t *testing.T) {
	builder, repo, git := rebuildTestService(t), newFeatureBranchRepo(t), NewGitService()
	writeActionFile(t, repo, ".gitignore", []byte("*.ACD\n"))
	saveProject(t, repo, "only ACD", map[string]string{"Tags/Speed.xml": tagXML("Speed", "1")})
	commitFileAt(t, repo, rebuildContent+"Tags/Speed.xml", tagXML("Speed", "2"), "merge without a new ACD")
	merge := revParse(t, repo, "HEAD")
	plan := git.PlanSavedRebuild(repo, rebuildACD)
	if !plan.Success || plan.Projects[0].InGit {
		t.Fatalf("unexpected plan: %+v", plan)
	}
	if built := builder.BuildACD(repo, plan.Tree, rebuildACD, newPreviewOperationID()); !built.Success {
		t.Fatal(built)
	}
	allow := refuseNewFiles(t, repo)
	if result := git.SaveRebuiltACD(repo, plan.Tree, rebuildACD); result.Success || !strings.Contains(result.Error, "could not be saved in the project folder") || revParse(t, repo, "HEAD") != merge {
		t.Fatalf("saved a preview without its ACD: %+v", result)
	}
	allow()
	saved := refuseCommitAndListACDs(t, repo)
	if result := git.SaveRebuiltACD(repo, plan.Tree, rebuildACD); result.Success || revParse(t, repo, "HEAD") != merge {
		t.Fatalf("the hook did not refuse the commit: %+v", result)
	}
	saved()
	if status := runGitOutput(t, repo, "status", "--porcelain"); strings.TrimSpace(status) != "" {
		t.Fatalf("a refused save left changes: %s", status)
	}
	if result := git.SaveRebuiltACD(repo, plan.Tree, rebuildACD); !result.Success || !strings.Contains(result.Message, "Line-rebuilt.ACD") {
		t.Fatal(result)
	}
	for name, prefix := range map[string]string{rebuildACD: "only ACD", "Line-rebuilt.ACD": "built from "} {
		if data, err := os.ReadFile(filepath.Join(repo, name)); err != nil || !strings.HasPrefix(string(data), prefix) {
			t.Fatalf("%s = %q, %v", name, data, err)
		}
	}
	// The files match their record now, but the original ACD is still older.
	requireRebuilt := func(want string) {
		t.Helper()
		if got, err := git.FindRebuiltACD(repo, rebuildACD); err != nil || got != want {
			t.Fatalf("rebuilt ACD = %q, want %q: %v", got, want, err)
		}
	}
	if marked := savedMarks(t, git, repo); len(marked) != 0 {
		t.Fatalf("the rebuilt ACD is still marked: %+v", marked)
	}
	writeActionFile(t, repo, "Line-rebuilt-2.ACD", []byte("an earlier rebuild"))
	requireRebuilt("Line-rebuilt.ACD")
	built, err := os.ReadFile(filepath.Join(repo, "Line-rebuilt.ACD"))
	if err != nil {
		t.Fatal(err)
	}
	writeActionFile(t, repo, rebuildACD, built)
	requireRebuilt("")
	writeActionFile(t, repo, rebuildACD, []byte("only ACD"))
	if err := os.Remove(filepath.Join(repo, "Line-rebuilt.ACD")); err != nil {
		t.Fatal(err)
	}
	requireRebuilt("")
}

func TestSavedRebuildIsNotOfferedWhenItCannotBeSaved(t *testing.T) {
	repo, git := mergedWithoutACD(t, false)
	runGitCmd(t, repo, "switch", "--detach", "--quiet")
	if plan := git.PlanSavedRebuild(repo, rebuildACD); plan.Success || !strings.Contains(plan.Error, "Switch to a branch") {
		t.Fatalf("offered a rebuild without a branch: %+v", plan)
	}
	runGitCmd(t, repo, "switch", "--quiet", "main")
	git.runner.projectWrite = func(string) (func(), error) { return nil, errors.New("a review is waiting") }
	if plan := git.PlanSavedRebuild(repo, rebuildACD); plan.Success || plan.Error != "a review is waiting" {
		t.Fatalf("offered a rebuild during a Sync review: %+v", plan)
	}
}

// The ACD was saved in Studio 5000 after the merge, so no project file contains
// its latest changes.
func TestSavedRebuildNamesChangesThatOnlyTheACDContains(t *testing.T) {
	repo, git := mergedWithoutACD(t, false)
	commitFileAt(t, repo, rebuildACD, "later save", "save the ACD only")
	plan := git.PlanSavedRebuild(repo, rebuildACD)
	if !plan.Success || !reflect.DeepEqual(plan.Projects[0].Unchecked, []string{uncheckedNewerACD}) {
		t.Fatalf("unexpected plan: %+v", plan)
	}
}

// One merged branch saved its ACD again without a new preview. Its last change to
// the project files still matches the older ACD, so only the merged tip shows it.
func TestSavedRebuildChecksTheMergedVersions(t *testing.T) {
	repo, git := mergedWithoutACD(t, true)
	runGitCmd(t, repo, "switch", "--quiet", "feature")
	commitFileAt(t, repo, rebuildACD, "later save", "save the ACD only")
	runGitCmd(t, repo, "update-ref", "refs/heads/main", strings.TrimSpace(
		runGitOutput(t, repo, "commit-tree", "main^{tree}", "-p", "main~1", "-p", "feature", "-m", "Merge change request")))
	runGitCmd(t, repo, "switch", "--quiet", "main")
	plan := git.PlanSavedRebuild(repo, rebuildACD)
	if !plan.Success || !reflect.DeepEqual(plan.Projects[0].Unchecked, []string{uncheckedMissingFiles}) {
		t.Fatalf("changes that only a merged ACD contains were not named: %+v", plan)
	}
}

func TestSavedRebuildFindsAFileThatTheMergeLost(t *testing.T) {
	repo, git := mergedWithoutACD(t, false)
	runGitCmd(t, repo, "rm", "-q", rebuildContent+"Tags/Level.xml")
	runGitCmd(t, repo, "commit", "--amend", "-m", "merge that lost a file")
	plan := git.PlanSavedRebuild(repo, rebuildACD)
	if !plan.Success || !strings.HasPrefix(plan.Projects[0].Blocked, "Tags/Level.xml is missing") {
		t.Fatalf("unexpected plan: %+v", plan)
	}
	if result := git.SaveRebuiltACD(repo, plan.Tree, rebuildACD); result.Success {
		t.Fatal("saved an ACD for an incomplete project")
	}
}
