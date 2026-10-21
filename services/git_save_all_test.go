package services

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func TestCommitAllHookFailurePreservesPartiallyStagedIndex(t *testing.T) {
	for _, licensed := range []bool{false, true} {
		t.Run(map[bool]string{false: "unlicensed", true: "licensed"}[licensed], func(t *testing.T) {
			SetLDSDKLicenseProvider(func() bool { return licensed })
			t.Cleanup(func() { SetLDSDKLicenseProvider(nil) })
			repo := createSaveTestRepo(t)
			t.Cleanup(func() { cleanupTestRepo(t, repo) })
			writeActionFile(t, repo, "project.txt", []byte("base"))
			runGitCmd(t, repo, "add", ".")
			runGitCmd(t, repo, "commit", "-m", "base")
			writeActionFile(t, repo, "project.txt", []byte("staged"))
			runGitCmd(t, repo, "add", "project.txt")
			writeActionFile(t, repo, "project.txt", []byte("working"))
			hooks := t.TempDir()
			writeActionFile(t, hooks, "pre-commit", []byte("#!/bin/sh\nprintf hook > .git/rejected-save-hook\nexit 1\n"))
			if err := os.Chmod(filepath.Join(hooks, "pre-commit"), 0755); err != nil {
				t.Fatal(err)
			}
			runGitCmd(t, repo, "config", "core.hooksPath", hooks)
			beforeHead := actionGit(t, repo, "rev-parse", "HEAD")
			beforeIndex := actionGit(t, repo, "ls-files", "--stage", "-z")
			if result := NewGitService().CommitAll(repo, "Rejected Save All"); result.Success {
				t.Fatal("Save All bypassed the rejecting user hook")
			}
			if data, err := os.ReadFile(filepath.Join(repo, ".git", "rejected-save-hook")); err != nil || string(data) != "hook" {
				t.Fatalf("user hook did not run: %q, %v", data, err)
			}
			if got := actionGit(t, repo, "show", ":project.txt"); got != "staged" {
				t.Fatalf("rejected Save All replaced partially staged contents: %q", got)
			}
			if got := actionGit(t, repo, "ls-files", "--stage", "-z"); got != beforeIndex {
				t.Fatal("rejected Save All changed the index entries")
			}
			if got := actionGit(t, repo, "rev-parse", "HEAD"); got != beforeHead {
				t.Fatal("rejected Save All advanced the branch")
			}
			if data, err := os.ReadFile(filepath.Join(repo, "project.txt")); err != nil || string(data) != "working" {
				t.Fatalf("rejected Save All changed working contents: %q, %v", data, err)
			}
		})
	}
}

func TestCommitAllRejectsUnfinishedMerge(t *testing.T) {
	for _, licensed := range []bool{false, true} {
		t.Run(map[bool]string{false: "unlicensed", true: "licensed"}[licensed], func(t *testing.T) {
			SetLDSDKLicenseProvider(func() bool { return licensed })
			t.Cleanup(func() { SetLDSDKLicenseProvider(nil) })
			repo := createTextConflictRepo(t, "logic.L5X", []byte("base\n"), []byte("current\n"), []byte("incoming\n"))
			t.Cleanup(func() { cleanupTestRepo(t, repo) })
			svc := NewGitService()
			if state := svc.GetMergeState(repo); !state.InMerge || !state.HasConflicts {
				t.Fatalf("expected unfinished merge: %+v", state)
			}
			beforeHead := actionGit(t, repo, "rev-parse", "HEAD")
			beforeIndex := actionGit(t, repo, "ls-files", "--stage", "-z")
			beforeWork, err := os.ReadFile(filepath.Join(repo, "logic.L5X"))
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Contains(beforeWork, []byte("<<<<<<<")) {
				t.Fatal("expected conflict markers in working file")
			}
			if result := svc.CommitAll(repo, "Must not save conflict markers"); result.Success {
				t.Error("Save All committed unresolved merge contents")
			}
			if got := actionGit(t, repo, "rev-parse", "HEAD"); got != beforeHead {
				t.Error("blocked Save All advanced the branch")
			}
			if got := actionGit(t, repo, "ls-files", "--stage", "-z"); got != beforeIndex {
				t.Error("blocked Save All replaced unmerged index entries")
			}
			if state := svc.GetMergeState(repo); !state.InMerge || !state.HasConflicts {
				t.Errorf("blocked Save All changed merge recovery state: %+v", state)
			}
			if data, err := os.ReadFile(filepath.Join(repo, "logic.L5X")); err != nil || !bytes.Equal(data, beforeWork) {
				t.Fatalf("blocked Save All changed working contents: %v", err)
			}
		})
	}
}

func TestCommitAllRespectsIgnoreAndLFSRules(t *testing.T) {
	if !NewLFSService().IsLFSInstalled() {
		t.Skip("Git LFS is unavailable")
	}
	for _, licensed := range []bool{false, true} {
		t.Run(map[bool]string{false: "unlicensed", true: "licensed"}[licensed], func(t *testing.T) {
			SetLDSDKLicenseProvider(func() bool { return licensed })
			t.Cleanup(func() { SetLDSDKLicenseProvider(nil) })
			repo := createSaveTestRepo(t)
			t.Cleanup(func() { cleanupTestRepo(t, repo) })
			runGitCmd(t, repo, "lfs", "install", "--local")
			runGitCmd(t, repo, "lfs", "track", "*.ACD")
			writeActionFile(t, repo, ".gitignore", []byte("Ignored.ACD\nIgnored.preview/\n"))
			content := []byte{0, 255, 'A', '\n'}
			writeActionFile(t, repo, "Controller.ACD", content)
			writeActionFile(t, repo, "Controller.preview/notes.txt", []byte("edited preview"))
			writeActionFile(t, repo, "Controller.preview/manifest.json", []byte("malformed metadata"))
			writeActionFile(t, repo, "Ignored.ACD", content)
			writeActionFile(t, repo, "Ignored.preview/notes.txt", []byte("ignored preview"))
			if result := NewGitService().CommitAll(repo, "Save optional previews"); !result.Success {
				t.Fatal(result.Error)
			}
			if got := actionGit(t, repo, "show", "HEAD:Controller.ACD"); !isLFSPointer([]byte(got)) {
				t.Fatal("Save All bypassed the configured ACD LFS filter")
			}
			if data, err := os.ReadFile(filepath.Join(repo, "Controller.ACD")); err != nil || !bytes.Equal(data, content) {
				t.Fatalf("Save All changed source bytes: %v", err)
			}
			if got := actionGit(t, repo, "show", "HEAD:Controller.preview/notes.txt"); got != "edited preview" {
				t.Fatalf("Save All changed preview bytes: %q", got)
			}
			if got := actionGit(t, repo, "show", "HEAD:Controller.preview/manifest.json"); got != "malformed metadata" {
				t.Fatalf("Save All repaired preview metadata: %q", got)
			}
			if got := actionGit(t, repo, "ls-files", "--", "Ignored.ACD", "Ignored.preview"); got != "" {
				t.Fatalf("Save All force-added ignored files: %q", got)
			}
			if got := actionGit(t, repo, "status", "--porcelain=v1", "-z"); got != "" {
				t.Fatalf("Save All omitted changed files: %q", got)
			}
		})
	}
}
