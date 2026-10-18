package services

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSaveUsesSelectedDefaultWithoutRedirectingActiveBranch(t *testing.T) {
	for _, branch := range []string{"trunk", "release/2026", "main", "master", "Release/2026"} {
		t.Run(branch, func(t *testing.T) {
			repo := defaultBranchTestRepo(t, "trunk", "release/2026", "master", "Release/2026")
			settings := NewRepositorySettingsService()
			if result := settings.SetProjectDefaultBranch(repo, branch, testProjectDefaultOrigin(repo)); !result.Success {
				t.Fatal(result.Error)
			}
			// main is deliberately the work branch when another default is selected.
			before := strings.TrimSpace(runGitOutput(t, repo, "rev-parse", "HEAD"))
			if err := os.WriteFile(filepath.Join(repo, "logic.L5X"), []byte("pending work"), 0644); err != nil {
				t.Fatal(err)
			}
			if result := NewGitService().CommitAll(repo, "Save active work"); !result.Success {
				t.Fatal(result.Error)
			}
			if got := strings.TrimSpace(runGitOutput(t, repo, "branch", "--show-current")); got != "main" {
				t.Fatalf("Save switched branches: %s", got)
			}
			if branch != "main" && strings.TrimSpace(runGitOutput(t, repo, "rev-parse", branch)) != before {
				t.Fatal("Save changed the selected default instead of the active branch")
			}
		})
	}
}

func TestSaveWithoutDefaultAndDetachedProtection(t *testing.T) {
	for _, mode := range []string{"unresolved", "deleted", "detached", "case-mismatch"} {
		for _, action := range []string{"CommitAll", "Commit", "CommitFiles"} {
			t.Run(mode+"/"+action, func(t *testing.T) {
				repo := defaultBranchTestRepo(t, "trunk")
				settings := NewRepositorySettingsService()
				if mode != "unresolved" {
					if result := settings.SetProjectDefaultBranch(repo, "trunk", testProjectDefaultOrigin(repo)); !result.Success {
						t.Fatal(result.Error)
					}
				}
				if mode == "deleted" {
					runGitCmd(t, repo, "branch", "-D", "trunk")
				}
				if mode == "detached" {
					runGitCmd(t, repo, "checkout", "--detach")
				}
				if mode == "case-mismatch" {
					runGitCmd(t, repo, "branch", "-m", "trunk", "Trunk")
				}
				file := filepath.Join(repo, "logic.L5X")
				if err := os.WriteFile(file, []byte("pending work"), 0644); err != nil {
					t.Fatal(err)
				}
				if action == "Commit" {
					runGitCmd(t, repo, "add", ".")
				}
				beforeHead := runGitOutput(t, repo, "rev-parse", "HEAD")
				beforeIndex := runGitOutput(t, repo, "diff", "--cached")
				service := NewGitService()
				var result OperationResult
				switch action {
				case "Commit":
					result = service.Commit(repo, "Keep this message")
				case "CommitFiles":
					result = service.CommitFiles(repo, "Keep this message", []string{"logic.L5X"})
				default:
					result = service.CommitAll(repo, "Keep this message")
				}
				if mode == "detached" {
					if result.Success || result.Error == "" {
						t.Fatalf("saved detached work: %+v", result)
					}
					if runGitOutput(t, repo, "rev-parse", "HEAD") != beforeHead || runGitOutput(t, repo, "diff", "--cached") != beforeIndex {
						t.Fatal("blocked Save changed snapshot or index")
					}
				} else {
					if !result.Success {
						t.Fatalf("unknown default blocked Save: %+v", result)
					}
					if runGitOutput(t, repo, "rev-parse", "HEAD") == beforeHead {
						t.Fatal("Save did not create a snapshot")
					}
					if got := strings.TrimSpace(runGitOutput(t, repo, "branch", "--show-current")); got != "main" {
						t.Fatalf("Save switched branch: %s", got)
					}
				}
				if contents, err := os.ReadFile(file); err != nil || string(contents) != "pending work" {
					t.Fatal("blocked Save lost unsaved work")
				}
			})
		}
	}
}

func TestSaveWithCachedAutomaticDefaultIsOffline(t *testing.T) {
	repo := defaultBranchTestRepo(t, "release/2026")
	runGitCmd(t, repo, "remote", "add", "origin", "https://github.com/factory/project.git")
	settings := NewRepositorySettingsService()
	fakeProjectDefault(t, "factory/project", "release/2026")
	assertProjectDefault(t, settings.RefreshProjectDefaultBranch(repo), "release/2026", ProjectDefaultSourceGitHub)
	installFakeGh(t, "#!/bin/sh\nexit 1\n")
	if err := os.WriteFile(filepath.Join(repo, "logic.L5X"), []byte("offline work"), 0644); err != nil {
		t.Fatal(err)
	}
	if result := NewGitService().CommitAll(repo, "Save offline"); !result.Success {
		t.Fatal(result.Error)
	}
	assertProjectDefault(t, settings.GetProjectDefaultBranch(repo), "release/2026", ProjectDefaultSourceGitHub)
}

func TestSaveInitializedUnbornProject(t *testing.T) {
	repo := t.TempDir()
	service := NewGitService()
	if result := service.InitRepo(repo); !result.Success {
		t.Fatal(result.Error)
	}
	runGitCmd(t, repo, "config", "user.name", "Test User")
	runGitCmd(t, repo, "config", "user.email", "test@example.com")
	if result := service.CommitAll(repo, "First Save"); !result.Success {
		t.Fatal(result.Error)
	}
	if got := strings.TrimSpace(runGitOutput(t, repo, "log", "--format=%s")); got != "First Save" {
		t.Fatalf("unexpected first Save: %s", got)
	}
}

func TestSaveImportedUnbornWithoutDefault(t *testing.T) {
	for _, newBranch := range []bool{false, true} {
		t.Run(map[bool]string{false: "here", true: "new-branch"}[newBranch], func(t *testing.T) {
			repo := createTestRepo(t)
			defer cleanupTestRepo(t, repo)
			runGitCmd(t, repo, "symbolic-ref", "HEAD", "refs/heads/Imported")
			settings := NewRepositorySettingsService()
			if got := settings.GetProjectDefaultBranch(repo); got.Identity != ProjectDefaultUnknown {
				t.Fatalf("inferred default: %+v", got)
			}
			for _, name := range []string{"staged.txt", "unstaged.txt"} {
				if err := os.WriteFile(filepath.Join(repo, name), []byte(name), 0644); err != nil {
					t.Fatal(err)
				}
			}
			runGitCmd(t, repo, "add", "staged.txt")
			beforeIndex := runGitOutput(t, repo, "ls-files", "--stage")
			svc := NewGitService()
			branch := "Imported"
			if newBranch {
				if result := svc.StashAndSwitchBranch(repo, "New/Work", true); !result.Success {
					t.Fatal(result.Error)
				}
				if runGitOutput(t, repo, "ls-files", "--stage") != beforeIndex {
					t.Fatal("unborn switch changed index")
				}
				branch = "New/Work"
			}
			if result := svc.CommitAll(repo, "First Save"); !result.Success {
				t.Fatal(result.Error)
			}
			if got := strings.TrimSpace(runGitOutput(t, repo, "branch", "--show-current")); got != branch {
				t.Fatalf("unexpected branch: %s", got)
			}
			for _, name := range []string{"staged.txt", "unstaged.txt"} {
				if got := runGitOutput(t, repo, "show", "HEAD:"+name); got != name {
					t.Fatalf("lost file %s: %q", name, got)
				}
			}
			if got := settings.GetProjectDefaultBranch(repo); got.Identity != ProjectDefaultUnknown {
				t.Fatalf("Save created default preference: %+v", got)
			}
		})
	}
}

func TestUnbornBranchSaveRejectsInvalidNameWithoutChangingWork(t *testing.T) {
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	runGitCmd(t, repo, "symbolic-ref", "HEAD", "refs/heads/Imported")
	if err := os.WriteFile(filepath.Join(repo, "work.txt"), []byte("keep"), 0644); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, repo, "add", "work.txt")
	before := runGitOutput(t, repo, "ls-files", "--stage")
	if result := NewGitService().StashAndSwitchBranch(repo, "invalid..name", true); result.Success {
		t.Fatal("created invalid branch")
	}
	if runGitOutput(t, repo, "ls-files", "--stage") != before || strings.TrimSpace(runGitOutput(t, repo, "symbolic-ref", "HEAD")) != "refs/heads/Imported" {
		t.Fatal("failed branch creation changed work")
	}
}
