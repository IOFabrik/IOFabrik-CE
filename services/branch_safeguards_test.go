package services

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestBranchManagementDefaultIdentity(t *testing.T) {
	for _, operation := range []string{"rename", "delete"} {
		for _, scenario := range []struct {
			name, branch, defaultBranch string
			cached, unknown             bool
		}{
			{"custom_default", "Release/2026", "Release/2026", false, false},
			{"conventional_default", "master", "master", false, false},
			{"case_is_exact", "release/2026", "Release/2026", true, false},
			{"decoy_main", "main", "Release/2026", false, false},
			{"decoy_master", "master", "Release/2026", false, false},
			{"unfetched_github", "work", "Unfetched/Default", true, false},
			{"unknown_work", "work", "", false, true},
			{"unknown_main", "main", "", false, true},
		} {
			t.Run(operation+"/"+scenario.name, func(t *testing.T) {
				repo := defaultBranchTestRepo(t)
				svc := NewGitService()
				for _, branch := range []string{scenario.branch, scenario.defaultBranch} {
					if branch != "" && !(scenario.cached && branch == scenario.defaultBranch) && !svc.localBranchExists(repo, branch) {
						runGitCmd(t, repo, "branch", branch)
					}
				}
				runGitCmd(t, repo, "checkout", "-b", "current")
				settings := NewRepositorySettingsService()
				if scenario.cached {
					runGitCmd(t, repo, "remote", "add", "origin", "https://github.com/factory/project.git")
					if saved := settings.WriteRepoPersonalConfig(repo, RepoPersonalConfig{DefaultBranch: ProjectDefaultBranchPreference{AutomaticBranch: scenario.defaultBranch, AutomaticOrigin: "factory/project"}}); !saved.Success {
						t.Fatal(saved.Error)
					}
				} else if !scenario.unknown {
					if saved := settings.SetProjectDefaultBranch(repo, scenario.defaultBranch, ""); !saved.Success {
						t.Fatal(saved.Error)
					}
				}
				before := runGitOutput(t, repo, "show-ref")
				var result OperationResult
				if operation == "rename" {
					result = svc.RenameBranch(repo, scenario.branch, "renamed", true)
				} else {
					result = svc.DeleteBranch(repo, scenario.branch, true)
				}
				blocked := scenario.unknown || scenario.branch == scenario.defaultBranch
				if result.Success == blocked {
					t.Fatalf("unexpected result: %+v", result)
				}
				if blocked {
					if after := runGitOutput(t, repo, "show-ref"); before != after {
						t.Fatal("blocked action changed refs")
					}
					expected := "protected"
					if scenario.unknown {
						expected = "Repository Settings"
					}
					if !strings.Contains(result.Error, expected) {
						t.Fatalf("missing recovery: %+v", result)
					}
				}
			})
		}
	}
}

func TestBranchManagementRevalidatesSettings(t *testing.T) {
	for _, change := range []string{"clear", "disappear", "origin", "github_takeover"} {
		t.Run(change, func(t *testing.T) {
			repo := defaultBranchTestRepo(t, "fallback", "work")
			runGitCmd(t, repo, "remote", "add", "origin", "https://github.com/factory/project.git")
			svc := NewGitService()
			settings := NewRepositorySettingsService()
			if saved := settings.SetProjectDefaultBranch(repo, "fallback", testProjectDefaultOrigin(repo)); !saved.Success {
				t.Fatal(saved.Error)
			}
			// The UI saw an eligible work branch. Change the identity before its call.
			switch change {
			case "clear":
				settings.ClearProjectDefaultFallback(repo, testProjectDefaultOrigin(repo))
			case "disappear":
				runGitCmd(t, repo, "branch", "-D", "fallback")
			case "origin":
				runGitCmd(t, repo, "remote", "set-url", "origin", "https://github.com/other/project.git")
			case "github_takeover":
				fakeProjectDefault(t, "factory/project", "work")
				settings.RefreshProjectDefaultBranch(repo)
			}
			before := runGitOutput(t, repo, "show-ref")
			if result := svc.RenameBranch(repo, "work", "renamed", true); result.Success {
				t.Fatal("stale rename bypassed protection")
			}
			if result := svc.DeleteBranch(repo, "work", true); result.Success {
				t.Fatal("stale delete bypassed protection")
			}
			if before != runGitOutput(t, repo, "show-ref") {
				t.Fatal("blocked actions changed refs")
			}
		})
	}
}

func TestBranchManagementProtectsOriginDefaultUpstream(t *testing.T) {
	repo := defaultBranchTestRepo(t, "trunk", "work")
	remote := createBareRemoteAndLink(t, repo)
	defer os.RemoveAll(remote)
	runGitCmd(t, repo, "push", "origin", "trunk")
	runGitCmd(t, repo, "branch", "--set-upstream-to", "origin/trunk", "work")
	settings := NewRepositorySettingsService()
	if saved := settings.SetProjectDefaultBranch(repo, "trunk", testProjectDefaultOrigin(repo)); !saved.Success {
		t.Fatal(saved.Error)
	}
	svc := NewGitService()
	if result := svc.RenameBranch(repo, "work", "renamed", true); result.Success {
		t.Fatal("rename would delete the remote default")
	}
	if result := svc.DeleteBranch(repo, "work", true); result.Success {
		t.Fatal("delete would delete the remote default")
	}
	if !svc.localBranchExists(repo, "work") || runGitOutput(t, repo, "ls-remote", "--heads", "origin", "trunk") == "" {
		t.Fatal("blocked action changed local or remote refs")
	}
}

func TestBranchManagementRemoteFailurePreservesLocalBranch(t *testing.T) {
	for _, operation := range []string{"rename", "delete"} {
		t.Run(operation, func(t *testing.T) {
			repo := defaultBranchTestRepo(t, "work")
			remote := createBareRemoteAndLink(t, repo)
			defer os.RemoveAll(remote)
			runGitCmd(t, repo, "push", "-u", "origin", "work")
			if saved := NewRepositorySettingsService().SetProjectDefaultBranch(repo, "main", testProjectDefaultOrigin(repo)); !saved.Success {
				t.Fatal(saved.Error)
			}
			if err := os.WriteFile(filepath.Join(remote, "hooks", "pre-receive"), []byte("#!/bin/sh\nexit 1\n"), 0755); err != nil {
				t.Fatal(err)
			}
			svc := NewGitService()
			acquired, released := 0, 0
			svc.runner.projectWrite = func(string) (func(), error) {
				acquired++
				return func() { released++ }, nil
			}
			before := runGitOutput(t, repo, "show-ref")
			var result OperationResult
			if operation == "rename" {
				result = svc.RenameBranch(repo, "work", "renamed", true)
			} else {
				result = svc.DeleteBranch(repo, "work", true)
			}
			if acquired != 1 || released != 1 {
				t.Fatalf("expected one reservation through rollback, acquired %d and released %d", acquired, released)
			}
			if result.Success {
				t.Fatal("remote refusal was ignored")
			}
			if before != runGitOutput(t, repo, "show-ref") {
				t.Fatal("failed operation changed refs")
			}
			if got := svc.getLocalBranchUpstream(repo, "work"); got != "origin/work" {
				t.Fatalf("rollback lost upstream: %s", got)
			}
		})
	}
}

func TestRenameBranchCannotOverwriteAnUnfetchedDefault(t *testing.T) {
	repo := defaultBranchTestRepo(t, "work")
	runGitCmd(t, repo, "remote", "add", "origin", "https://github.com/factory/project.git")
	settings := NewRepositorySettingsService()
	if saved := settings.WriteRepoPersonalConfig(repo, RepoPersonalConfig{DefaultBranch: ProjectDefaultBranchPreference{AutomaticBranch: "Unfetched/Default", AutomaticOrigin: "factory/project"}}); !saved.Success {
		t.Fatal(saved.Error)
	}
	before := runGitOutput(t, repo, "show-ref")
	got := NewGitService().RenameBranch(repo, "work", "Unfetched/Default", true)
	if got.Success || !strings.Contains(got.Error, "protected") {
		t.Fatalf("renamed into default: %+v", got)
	}
	if before != runGitOutput(t, repo, "show-ref") {
		t.Fatal("blocked rename changed refs")
	}
}

func TestRenameBranchRejectsCheckoutShorthandForDefaultDestination(t *testing.T) {
	repo := defaultBranchTestRepo(t, "trunk")
	runGitCmd(t, repo, "checkout", "trunk")
	runGitCmd(t, repo, "checkout", "main")
	runGitCmd(t, repo, "branch", "-D", "trunk")
	runGitCmd(t, repo, "remote", "add", "origin", "https://github.com/factory/project.git")
	settings := NewRepositorySettingsService()
	if saved := settings.WriteRepoPersonalConfig(repo, RepoPersonalConfig{DefaultBranch: ProjectDefaultBranchPreference{AutomaticBranch: "trunk", AutomaticOrigin: "factory/project"}}); !saved.Success {
		t.Fatal(saved.Error)
	}
	before := runGitOutput(t, repo, "show-ref")
	got := NewGitService().RenameBranch(repo, "main", "@{-1}", true)
	if got.Success {
		t.Fatal("checkout shorthand bypassed default destination protection")
	}
	if before != runGitOutput(t, repo, "show-ref") {
		t.Fatal("blocked rename changed refs")
	}
}
