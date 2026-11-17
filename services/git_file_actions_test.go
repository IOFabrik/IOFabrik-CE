package services

import (
	"bytes"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func writeActionFile(t *testing.T, repo, path string, content []byte) {
	t.Helper()
	destination := filepath.Join(repo, path)
	if err := os.MkdirAll(filepath.Dir(destination), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(destination, content, 0644); err != nil {
		t.Fatal(err)
	}
}

func actionGit(t *testing.T, repo string, args ...string) string {
	t.Helper()
	result := NewCommandRunner().RunGit(repo, args...)
	if !result.Success {
		t.Fatalf("git %v: %s", args, result.Stderr)
	}
	return result.Stdout
}

func TestCommitFiles(t *testing.T) {
	for _, initial := range []bool{false, true} {
		t.Run(map[bool]string{true: "first save", false: "existing snapshot"}[initial], func(t *testing.T) {
			repo := createSaveTestRepo(t)
			defer cleanupTestRepo(t, repo)
			if !initial {
				writeActionFile(t, repo, "selected.txt", []byte("old"))
				writeActionFile(t, repo, "other.txt", []byte("old"))
				runGitCmd(t, repo, "add", ".")
				runGitCmd(t, repo, "commit", "-m", "base")
			}
			writeActionFile(t, repo, "selected.txt", []byte("selected"))
			writeActionFile(t, repo, "other.txt", []byte("staged"))
			runGitCmd(t, repo, "add", "other.txt")
			writeActionFile(t, repo, "other.txt", []byte("unstaged"))
			writeActionFile(t, repo, "folder/new.txt", []byte("unselected"))
			svc := NewGitService()
			result := svc.CommitFiles(repo, "Selected save", []string{"selected.txt"})
			if !result.Success {
				t.Fatal(result.Error)
			}
			if got := actionGit(t, repo, "show", "HEAD:selected.txt"); got != "selected" {
				t.Fatal(got)
			}
			if got := actionGit(t, repo, "show", ":other.txt"); got != "staged" {
				t.Fatalf("lost staged contents: %q", got)
			}
			content, _ := os.ReadFile(filepath.Join(repo, "other.txt"))
			if string(content) != "unstaged" {
				t.Fatalf("lost working contents: %q", content)
			}
			if got := strings.TrimSpace(actionGit(t, repo, "diff-tree", "--root", "--no-commit-id", "--name-only", "-r", "HEAD")); got != "selected.txt" {
				t.Fatalf("saved unrelated files: %q", got)
			}
			files := svc.Status(repo).ChangedFiles
			if len(files) != 2 {
				t.Fatalf("pending files: %+v", files)
			}
		})
	}
}

func TestSelectedFirstSaveWithoutDefaultPreservesUncheckedWork(t *testing.T) {
	for _, newBranch := range []bool{false, true} {
		t.Run(map[bool]string{false: "here", true: "new branch"}[newBranch], func(t *testing.T) {
			repo := createTestRepo(t)
			defer cleanupTestRepo(t, repo)
			runGitCmd(t, repo, "symbolic-ref", "HEAD", "refs/heads/Imported")
			settings := NewRepositorySettingsService()
			if got := settings.GetProjectDefaultBranch(repo); got.Identity != ProjectDefaultUnknown {
				t.Fatalf("inferred default: %+v", got)
			}
			writeActionFile(t, repo, "selected.txt", []byte("selected"))
			writeActionFile(t, repo, "other.txt", []byte("staged"))
			runGitCmd(t, repo, "add", "other.txt")
			writeActionFile(t, repo, "other.txt", []byte("pending"))
			svc := NewGitService()
			branch := "Imported"
			if newBranch {
				branch = "New/Work"
				if result := svc.StashAndSwitchBranch(repo, branch, true); !result.Success {
					t.Fatal(result.Error)
				}
			}
			if result := svc.CommitFiles(repo, "Selected first save", []string{"selected.txt"}); !result.Success {
				t.Fatal(result.Error)
			}
			if got := strings.TrimSpace(actionGit(t, repo, "branch", "--show-current")); got != branch {
				t.Fatalf("unexpected branch: %q", got)
			}
			if got := strings.TrimSpace(actionGit(t, repo, "ls-tree", "--name-only", "HEAD")); got != "selected.txt" {
				t.Fatalf("saved unchecked files: %q", got)
			}
			if got := actionGit(t, repo, "show", ":other.txt"); got != "staged" {
				t.Fatalf("lost unchecked staged work: %q", got)
			}
			if got, err := os.ReadFile(filepath.Join(repo, "other.txt")); err != nil || string(got) != "pending" {
				t.Fatalf("lost unchecked working contents: %q, %v", got, err)
			}
			if got := settings.GetProjectDefaultBranch(repo); got.Identity != ProjectDefaultUnknown {
				t.Fatalf("Save created default preference: %+v", got)
			}
		})
	}
}

func TestCommitFilesRenameDeleteAndLiteralPaths(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	specialPaths := []string{"literal[1].txt"}
	if runtime.GOOS != "windows" {
		specialPaths = append(specialPaths, "arrow -> name.txt", "line\nbreak.txt")
	}
	for _, path := range append([]string{"before.txt", "deleted.txt", "other.txt", "literal1.txt"}, specialPaths...) {
		writeActionFile(t, repo, path, []byte("old"))
	}
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "base")
	runGitCmd(t, repo, "mv", "before.txt", "after.txt")
	runGitCmd(t, repo, "rm", "deleted.txt")
	for _, path := range append([]string{"other.txt", "literal1.txt", "folder/new.txt"}, specialPaths...) {
		writeActionFile(t, repo, path, []byte("new"))
	}
	svc := NewGitService()
	files := svc.Status(repo).ChangedFiles
	foundRename := false
	for _, file := range files {
		if file.Path == "after.txt" && file.OldPath == "before.txt" {
			foundRename = true
		}
	}
	if !foundRename {
		t.Fatalf("rename missing: %+v", files)
	}
	result := svc.CommitFiles(repo, "Selected changes", append([]string{"after.txt", "deleted.txt", "folder/new.txt"}, specialPaths...))
	if !result.Success {
		t.Fatal(result.Error)
	}
	if got := actionGit(t, repo, "show", "HEAD:other.txt"); got != "old" {
		t.Fatal(got)
	}
	if got := actionGit(t, repo, "show", "HEAD:literal1.txt"); got != "old" {
		t.Fatal(got)
	}
	if got := actionGit(t, repo, "show", "HEAD:literal[1].txt"); got != "new" {
		t.Fatal(got)
	}
	if got := actionGit(t, repo, "ls-tree", "--name-only", "HEAD", "before.txt", "deleted.txt"); got != "" {
		t.Fatalf("old paths remain: %q", got)
	}
}

func TestCommitFilesRejectsEmptyOrStaleSelection(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	writeActionFile(t, repo, "new.txt", []byte("pending"))
	svc := NewGitService()
	for _, paths := range [][]string{nil, {}, {"missing.txt"}, {"new.txt", "missing.txt"}, {"."}, {"*"}} {
		before := actionGit(t, repo, "status", "--porcelain=v1", "-z")
		if result := svc.CommitFiles(repo, "Save", paths); result.Success {
			t.Fatalf("accepted %v", paths)
		}
		if after := actionGit(t, repo, "status", "--porcelain=v1", "-z"); before != after {
			t.Fatal("rejected save changed the index")
		}
	}
}

func TestRestoreFileAtCommit(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	historical := []byte{0, 1, 255, '\r', '\n', 42}
	writeActionFile(t, repo, "target[1].bin", historical)
	writeActionFile(t, repo, "other.txt", []byte("base"))
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "historical")
	revision := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	writeActionFile(t, repo, "target[1].bin", []byte("current"))
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "current")
	head := actionGit(t, repo, "rev-parse", "HEAD")
	writeActionFile(t, repo, "other.txt", []byte("staged"))
	runGitCmd(t, repo, "add", "other.txt")
	writeActionFile(t, repo, "other.txt", []byte("pending"))
	svc := NewGitService()
	result := svc.RestoreFileAtCommit(repo, revision, "target[1].bin")
	if !result.Success {
		t.Fatal(result.Error)
	}
	restored, _ := os.ReadFile(filepath.Join(repo, "target[1].bin"))
	if !bytes.Equal(restored, historical) {
		t.Fatalf("wrong restored bytes: %v", restored)
	}
	if got := actionGit(t, repo, "rev-parse", "HEAD"); got != head {
		t.Fatal("created a save")
	}
	if got := actionGit(t, repo, "show", ":target[1].bin"); got != "current" {
		t.Fatal("changed target index")
	}
	if got := actionGit(t, repo, "show", ":other.txt"); got != "staged" {
		t.Fatal("changed other index")
	}
	other, _ := os.ReadFile(filepath.Join(repo, "other.txt"))
	if string(other) != "pending" {
		t.Fatal("changed other working contents")
	}
	if result := svc.RestoreFileAtCommit(repo, revision, "target[1].bin"); result.Success || !strings.Contains(result.Error, "Save or discard") {
		t.Fatal("did not block dirty target", result)
	}
}

func TestRestoreFileAtCommitBlocksStagedChangesAndMissingPaths(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	writeActionFile(t, repo, "target.txt", []byte("old"))
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "base")
	revision := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	writeActionFile(t, repo, "target.txt", []byte("staged"))
	runGitCmd(t, repo, "add", ".")
	svc := NewGitService()
	for _, test := range [][2]string{{revision, "target.txt"}, {revision, "missing.txt"}, {"--help", "target.txt"}, {revision, "../outside.txt"}} {
		before := actionGit(t, repo, "status", "--porcelain=v1", "-z")
		if result := svc.RestoreFileAtCommit(repo, test[0], test[1]); result.Success {
			t.Fatal("unexpected restore", test)
		}
		if after := actionGit(t, repo, "status", "--porcelain=v1", "-z"); before != after {
			t.Fatal("changed rejected target")
		}
	}
	actionGit(t, repo, "reset", "--hard", "HEAD")
	actionGit(t, repo, "rm", "target.txt")
	result := svc.RestoreFileAtCommit(repo, revision, "target.txt")
	if result.Success || !strings.Contains(result.Error, "Save or discard") {
		t.Fatal("staged deletion needs save/discard guidance", result)
	}
}

func TestBranchAndSaveSelectedFilesPreservesUnselectedIndex(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	for _, path := range []string{"before.txt", "other.txt"} {
		writeActionFile(t, repo, path, []byte("old"))
	}
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "base")
	runGitCmd(t, repo, "mv", "before.txt", "after.txt")
	writeActionFile(t, repo, "other.txt", []byte("staged"))
	runGitCmd(t, repo, "add", "other.txt")
	writeActionFile(t, repo, "other.txt", []byte("pending"))
	svc := NewGitService()
	if result := svc.StashAndSwitchBranch(repo, "work", true); !result.Success {
		t.Fatal(result.Error)
	}
	if result := svc.CommitFiles(repo, "Rename only", []string{"after.txt"}); !result.Success {
		t.Fatal(result.Error)
	}
	if got := actionGit(t, repo, "show", ":other.txt"); got != "staged" {
		t.Fatal("changed unselected index", got)
	}
	if got := actionGit(t, repo, "show", "HEAD:other.txt"); got != "old" {
		t.Fatal("saved unrelated contents", got)
	}
	if got := actionGit(t, repo, "stash", "list"); got != "" {
		t.Fatal("created stash", got)
	}
}

func TestSelectedSaveAndRestoreWithLFS(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	if !NewCommandRunner().RunGit(repo, "lfs", "version").Success {
		t.Skip("Git LFS unavailable")
	}
	runGitCmd(t, repo, "lfs", "install", "--local")
	runGitCmd(t, repo, "lfs", "track", "*.bin")
	old := []byte{0, 255, 2, 1, 10}
	writeActionFile(t, repo, "controller.bin", old)
	writeActionFile(t, repo, "unselected.txt", []byte("pending"))
	svc := NewGitService()
	if result := svc.CommitFiles(repo, "First binary", []string{"controller.bin", ".gitattributes"}); !result.Success {
		t.Fatal(result.Error)
	}
	revision := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	if got := actionGit(t, repo, "show", "HEAD:controller.bin"); !strings.Contains(got, "version https://git-lfs.github.com/spec/v1") {
		t.Fatal("binary not saved through LFS")
	}
	writeActionFile(t, repo, "controller.bin", []byte("new contents"))
	if result := svc.CommitFiles(repo, "Update binary", []string{"controller.bin"}); !result.Success {
		t.Fatal(result.Error)
	}
	if result := svc.RestoreFileAtCommit(repo, revision, "controller.bin"); !result.Success {
		t.Fatal(result.Error)
	}
	restored, _ := os.ReadFile(filepath.Join(repo, "controller.bin"))
	if !bytes.Equal(restored, old) {
		t.Fatalf("restored pointer instead of contents: %q", restored)
	}
	if got := actionGit(t, repo, "ls-tree", "--name-only", "HEAD", "unselected.txt"); got != "" {
		t.Fatal("saved unselected file")
	}
}

func TestRestoreFileAtCommitBlocksUnsavedDirectoryDeletion(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	writeActionFile(t, repo, "nested/target.txt", []byte("old"))
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "base")
	if err := os.RemoveAll(filepath.Join(repo, "nested")); err != nil {
		t.Fatal(err)
	}
	result := NewGitService().RestoreFileAtCommit(repo, "HEAD", "nested/target.txt")
	if result.Success || !strings.Contains(result.Error, "Save or discard") {
		t.Fatal("missing recovery guidance", result)
	}
}

func TestCommitFilesReusedRenameSourceRetainsSnapshot(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	writeActionFile(t, repo, "old.txt", []byte("original"))
	actionGit(t, repo, "add", ".")
	actionGit(t, repo, "commit", "-m", "base")
	actionGit(t, repo, "mv", "old.txt", "new.txt")
	writeActionFile(t, repo, "old.txt", []byte("unchecked replacement"))
	result := NewGitService().CommitFiles(repo, "Copy only", []string{"new.txt"})
	if !result.Success {
		t.Fatal(result.Error)
	}
	if got := actionGit(t, repo, "show", "HEAD:old.txt"); got != "original" {
		t.Fatal("changed the unselected source snapshot", got)
	}
	if got := actionGit(t, repo, "show", "HEAD:new.txt"); got != "original" {
		t.Fatal(got)
	}
	content, _ := os.ReadFile(filepath.Join(repo, "old.txt"))
	if string(content) != "unchecked replacement" {
		t.Fatal("lost replacement", string(content))
	}
	if got := actionGit(t, repo, "status", "--porcelain"); !strings.Contains(got, "?? old.txt") {
		t.Fatal(got)
	}
}

func TestCommitFilesFileToDirectory(t *testing.T) {
	for _, selection := range [][]string{{"item", "item/child.txt"}, {"item"}, {"item/child.txt"}} {
		t.Run(strings.Join(selection, "+"), func(t *testing.T) {
			repo := createSaveTestRepo(t)
			defer cleanupTestRepo(t, repo)
			writeActionFile(t, repo, "item", []byte("original"))
			writeActionFile(t, repo, "other.txt", []byte("base"))
			actionGit(t, repo, "add", ".")
			actionGit(t, repo, "commit", "-m", "base")
			os.Remove(filepath.Join(repo, "item"))
			writeActionFile(t, repo, "item/child.txt", []byte("replacement"))
			writeActionFile(t, repo, "other.txt", []byte("staged"))
			actionGit(t, repo, "add", "other.txt")
			head := actionGit(t, repo, "rev-parse", "HEAD")
			result := NewGitService().CommitFiles(repo, "Replace file", selection)
			if len(selection) == 1 && selection[0] == "item/child.txt" {
				if result.Success || !strings.Contains(result.Error, "Select both") {
					t.Fatal(result)
				}
				if got := actionGit(t, repo, "rev-parse", "HEAD"); got != head {
					t.Fatal("saved unchecked deletion")
				}
			} else {
				if !result.Success {
					t.Fatal(result.Error)
				}
				tree := actionGit(t, repo, "ls-tree", "-r", "--name-only", "HEAD")
				if strings.Contains(tree, "item\n") {
					t.Fatal("file not removed", tree)
				}
				if strings.Contains(tree, "item/child.txt") != (len(selection) == 2) {
					t.Fatal("wrong replacement selection", tree)
				}
			}
			if got := actionGit(t, repo, "show", ":other.txt"); got != "staged" {
				t.Fatal("lost unrelated staged work", got)
			}
		})
	}
}

func TestCommitFilesFailurePreservesIndex(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	writeActionFile(t, repo, "selected.txt", []byte("old"))
	actionGit(t, repo, "add", ".")
	actionGit(t, repo, "commit", "-m", "base")
	writeActionFile(t, repo, "selected.txt", []byte("new"))
	writeActionFile(t, repo, "other.txt", []byte("staged"))
	actionGit(t, repo, "add", "other.txt")
	hooks := filepath.Join(repo, "hooks")
	os.MkdirAll(hooks, 0755)
	os.WriteFile(filepath.Join(hooks, "pre-commit"), []byte("#!/bin/sh\nexit 1\n"), 0755)
	actionGit(t, repo, "config", "core.hooksPath", hooks)
	before := actionGit(t, repo, "ls-files", "--stage", "-z")
	if result := NewGitService().CommitFiles(repo, "Rejected", []string{"selected.txt"}); result.Success {
		t.Fatal("hook bypassed")
	}
	if got := actionGit(t, repo, "ls-files", "--stage", "-z"); got != before {
		t.Fatal("failed save changed index")
	}
	if _, err := os.Stat(filepath.Join(repo, ".git", "index.lock")); !os.IsNotExist(err) {
		t.Fatal("left index locked")
	}
}

func TestRestoreFileBlocksHiddenEdits(t *testing.T) {
	for _, flag := range []string{"--assume-unchanged", "--skip-worktree"} {
		t.Run(flag, func(t *testing.T) {
			repo := createSaveTestRepo(t)
			defer cleanupTestRepo(t, repo)
			writeActionFile(t, repo, "target.txt", []byte("old"))
			actionGit(t, repo, "add", ".")
			actionGit(t, repo, "commit", "-m", "base")
			revision := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
			writeActionFile(t, repo, "target.txt", []byte("current"))
			actionGit(t, repo, "add", ".")
			actionGit(t, repo, "commit", "-m", "current")
			actionGit(t, repo, "update-index", flag, "target.txt")
			writeActionFile(t, repo, "target.txt", []byte("UNSAVED"))
			before := actionGit(t, repo, "ls-files", "-v")
			result := NewGitService().RestoreFileAtCommit(repo, revision, "target.txt")
			if result.Success || !strings.Contains(result.Error, "Save or discard") {
				t.Fatal(result)
			}
			content, _ := os.ReadFile(filepath.Join(repo, "target.txt"))
			if string(content) != "UNSAVED" {
				t.Fatal("lost hidden work")
			}
			if got := actionGit(t, repo, "ls-files", "-v"); got != before {
				t.Fatal("changed index flags")
			}
		})
	}
}

func TestRestoreHistoricalLFSAfterUntracking(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	if !NewCommandRunner().RunGit(repo, "lfs", "version").Success {
		t.Skip("Git LFS unavailable")
	}
	actionGit(t, repo, "lfs", "install", "--local")
	actionGit(t, repo, "lfs", "track", "*.bin")
	old := []byte{0, 255, 1, 2}
	writeActionFile(t, repo, "target.bin", old)
	actionGit(t, repo, "add", ".")
	actionGit(t, repo, "commit", "-m", "base")
	revision := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	actionGit(t, repo, "lfs", "untrack", "*.bin")
	writeActionFile(t, repo, "target.bin", []byte("current"))
	actionGit(t, repo, "add", ".")
	actionGit(t, repo, "commit", "-m", "current")
	before := actionGit(t, repo, "ls-files", "--stage", "-z")
	result := NewGitService().RestoreFileAtCommit(repo, revision, "target.bin")
	if !result.Success {
		t.Fatal(result.Error)
	}
	content, _ := os.ReadFile(filepath.Join(repo, "target.bin"))
	if !bytes.Equal(content, old) {
		t.Fatalf("restored %q instead of binary", content)
	}
	if got := actionGit(t, repo, "ls-files", "--stage", "-z"); got != before {
		t.Fatal("changed index")
	}
}

func TestCommitFilesDirectoryToFile(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	writeActionFile(t, repo, "item/child.txt", []byte("original"))
	actionGit(t, repo, "add", ".")
	actionGit(t, repo, "commit", "-m", "base")
	writeActionFile(t, repo, "item/child.txt", []byte("staged original"))
	actionGit(t, repo, "add", "item/child.txt")
	os.RemoveAll(filepath.Join(repo, "item"))
	writeActionFile(t, repo, "item", []byte("replacement"))
	result := NewGitService().CommitFiles(repo, "Replace directory", []string{"item/child.txt", "item"})
	if !result.Success {
		t.Fatal(result.Error)
	}
	if got := actionGit(t, repo, "show", "HEAD:item"); got != "replacement" {
		t.Fatal(got)
	}
}

func TestRestoreHiddenCleanFileBecomesReviewable(t *testing.T) {
	for _, flag := range []string{"--assume-unchanged", "--skip-worktree"} {
		t.Run(flag, func(t *testing.T) {
			repo := createSaveTestRepo(t)
			defer cleanupTestRepo(t, repo)
			writeActionFile(t, repo, "target.txt", []byte("old"))
			actionGit(t, repo, "add", ".")
			actionGit(t, repo, "commit", "-m", "base")
			revision := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
			writeActionFile(t, repo, "target.txt", []byte("current"))
			actionGit(t, repo, "add", ".")
			actionGit(t, repo, "commit", "-m", "current")
			actionGit(t, repo, "update-index", flag, "target.txt")
			result := NewGitService().RestoreFileAtCommit(repo, revision, "target.txt")
			if !result.Success {
				t.Fatal(result.Error)
			}
			if got := actionGit(t, repo, "status", "--porcelain"); !strings.Contains(got, " M target.txt") {
				t.Fatal("restored file is hidden from review", got)
			}
		})
	}
}

func TestFileActionsLinkedWorktreeAndSplitIndex(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	writeActionFile(t, repo, "target.txt", []byte("old"))
	writeActionFile(t, repo, "other.txt", []byte("base"))
	actionGit(t, repo, "add", ".")
	actionGit(t, repo, "commit", "-m", "base")
	revision := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	worktree := filepath.Join(t.TempDir(), "linked")
	actionGit(t, repo, "worktree", "add", "-b", "linked", worktree)
	// The personal default-branch preference is local to each worktree.
	if result := NewRepositorySettingsService().SetProjectDefaultBranch(worktree, "main", testProjectDefaultOrigin(worktree)); !result.Success {
		t.Fatal(result.Error)
	}
	actionGit(t, worktree, "update-index", "--split-index")
	writeActionFile(t, worktree, "target.txt", []byte("new"))
	writeActionFile(t, worktree, "other.txt", []byte("staged"))
	actionGit(t, worktree, "add", "other.txt")
	if result := NewGitService().CommitFiles(worktree, "Selected", []string{"target.txt"}); !result.Success {
		t.Fatal(result.Error)
	}
	if got := actionGit(t, worktree, "show", ":other.txt"); got != "staged" {
		t.Fatal("lost unrelated stage", got)
	}
	if result := NewGitService().RestoreFileAtCommit(worktree, revision, "target.txt"); !result.Success {
		t.Fatal(result.Error)
	}
	content, _ := os.ReadFile(filepath.Join(worktree, "target.txt"))
	if string(content) != "old" {
		t.Fatal("incorrect restore", string(content))
	}
	if got := actionGit(t, repo, "show", "HEAD:target.txt"); got != "old" {
		t.Fatal("changed main worktree", got)
	}
}

func TestRestoreRechecksEditsDuringLFSDownload(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX LFS shim")
	}
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	pointer := "version https://git-lfs.github.com/spec/v1\noid sha256:" + strings.Repeat("0", 64) + "\nsize 3\n"
	writeActionFile(t, repo, "target.bin", []byte(pointer))
	actionGit(t, repo, "add", ".")
	actionGit(t, repo, "commit", "-m", "base")
	revision := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	writeActionFile(t, repo, "target.bin", []byte("current"))
	actionGit(t, repo, "add", ".")
	actionGit(t, repo, "commit", "-m", "current")
	bin := t.TempDir()
	script := "#!/bin/sh\nif [ \"$1\" = version ]; then exit 0; fi\nprintf UNSAVED > target.bin\nprintf old\n"
	if err := os.WriteFile(filepath.Join(bin, "git-lfs"), []byte(script), 0755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	result := NewGitService().RestoreFileAtCommit(repo, revision, "target.bin")
	if result.Success || !strings.Contains(result.Error, "Save or discard") {
		t.Fatal(result)
	}
	content, _ := os.ReadFile(filepath.Join(repo, "target.bin"))
	if string(content) != "UNSAVED" {
		t.Fatal("overwrote edits made during download", string(content))
	}
}

func TestCommitFilesRejectsUnselectedStagedPathCollision(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	writeActionFile(t, repo, "base.txt", []byte("base"))
	actionGit(t, repo, "add", ".")
	actionGit(t, repo, "commit", "-m", "base")
	writeActionFile(t, repo, "folder/child.txt", []byte("unselected staged content"))
	actionGit(t, repo, "add", "folder/child.txt")
	os.RemoveAll(filepath.Join(repo, "folder"))
	writeActionFile(t, repo, "folder", []byte("selected file"))
	head := actionGit(t, repo, "rev-parse", "HEAD")
	before := actionGit(t, repo, "ls-files", "--stage", "-z")
	result := NewGitService().CommitFiles(repo, "Selected file", []string{"folder"})
	if result.Success {
		t.Fatal("accepted overlapping unselected staged path")
	}
	if got := actionGit(t, repo, "rev-parse", "HEAD"); got != head {
		t.Fatal("rejected save still created a commit", result.Error)
	}
	if got := actionGit(t, repo, "ls-files", "--stage", "-z"); got != before {
		t.Fatal("lost unselected index contents")
	}
	result = NewGitService().CommitFiles(repo, "Replace staged file", []string{"folder", "folder/child.txt"})
	if !result.Success {
		t.Fatal(result.Error)
	}
	if got := actionGit(t, repo, "show", "HEAD:folder"); got != "selected file" {
		t.Fatal(got)
	}
}
