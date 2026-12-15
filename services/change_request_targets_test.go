package services

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// Use real Git locally; only redirect the GitHub network transport and fake gh.
func changeRequestTargetRepo(t *testing.T) (string, string, string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("Unix fixture executables")
	}
	repo := defaultBranchTestRepo(t)
	if saved := NewRepositorySettingsService().WriteRepoPersonalConfig(repo, RepoPersonalConfig{}); !saved.Success {
		t.Fatal(saved.Error)
	}
	runGitCmd(t, repo, "add", ".gitignore")
	runGitCmd(t, repo, "commit", "-m", "Ignore personal settings")
	for _, branch := range []string{"Release/2026", "release/2026", "work", "other"} {
		runGitCmd(t, repo, "branch", branch)
	}
	remote := createBareRemoteAndLink(t, repo)
	t.Cleanup(func() { os.RemoveAll(remote) })
	runGitCmd(t, repo, "push", "--all", "origin")
	runGitCmd(t, repo, "branch", "--set-upstream-to=origin/Release/2026", "Release/2026")
	runGitCmd(t, repo, "branch", "--set-upstream-to=origin/work", "work")
	runGitCmd(t, repo, "branch", "--set-upstream-to=origin/release/2026", "release/2026")
	runGitCmd(t, repo, "remote", "set-url", "origin", "https://github.com/factory/project.git")
	realGit, err := exec.LookPath("git")
	if err != nil {
		t.Fatal(err)
	}
	fakeGit := filepath.Join(t.TempDir(), "git")
	script := fmt.Sprintf(`#!/usr/bin/python3
import os, sys
args = sys.argv[1:]
if 'ls-remote' in args:
    args = [%q if arg == 'origin' else arg for arg in args]
os.execv(%q, [%q] + args)
`, remote, realGit, realGit)
	if err := os.WriteFile(fakeGit, []byte(script), 0755); err != nil {
		t.Fatal(err)
	}
	log := filepath.Join(t.TempDir(), "gh.log")
	installFakeGh(t, fmt.Sprintf(`#!/bin/sh
printf '%%s\n' "$*" >> %q
case "$1 $2" in
'--version ' ) exit 0 ;;
'repo view')
 [ "$3" = 'factory/project' ] || exit 2
 printf '%%s\n' '{"nameWithOwner":"factory/project","defaultBranchRef":{"name":"Release/2026"}}' ;;
'pr list')
 if [ "$IOFABRIK_TEST_DUPLICATE" = '1' ]; then echo '[{"number":9,"url":"https://github.com/factory/project/pull/9","isCrossRepository":false}]'; else echo '[]'; fi ;;
'pr create') echo 'https://github.com/factory/project/pull/5' ;;
'pr view')
 [ "$IOFABRIK_TEST_NO_DETAIL" = '1' ] && exit 1
 echo '{"number":5,"url":"https://github.com/factory/project/pull/5","isCrossRepository":false}' ;;
*) exit 1 ;;
esac
`, log))
	resolveMu.Lock()
	resolvedGit = fakeGit
	resolveMu.Unlock()
	return repo, remote, log
}

func TestChangeRequestTargetsUseEffectiveIdentityOnly(t *testing.T) {
	for _, scenario := range []string{"unknown", "fallback", "local_only", "cached_github", "missing_github", "exact_case"} {
		t.Run(scenario, func(t *testing.T) {
			repo, _, _ := changeRequestTargetRepo(t)
			settings := NewRepositorySettingsService()
			expected := ""
			switch scenario {
			case "fallback", "local_only", "exact_case":
				branch := "other"
				if scenario == "local_only" {
					branch = "local-only"
					runGitCmd(t, repo, "branch", branch)
				}
				if scenario == "exact_case" {
					branch = "release/2026"
				}
				if saved := settings.SetProjectDefaultBranch(repo, branch, testProjectDefaultOrigin(repo)); !saved.Success {
					t.Fatal(saved.Error)
				}
				if scenario != "local_only" {
					expected = branch
				}
			case "cached_github", "missing_github":
				expected = "Release/2026"
				branch := expected
				if scenario == "missing_github" {
					branch = "Unfetched/Default"
					expected = ""
				}
				if saved := settings.WriteRepoPersonalConfig(repo, RepoPersonalConfig{DefaultBranch: ProjectDefaultBranchPreference{AutomaticBranch: branch, AutomaticOrigin: "factory/project"}}); !saved.Success {
					t.Fatal(saved.Error)
				}
			}
			got := NewGitHubService().ListChangeRequestTargets(repo)
			if !got.Success || got.DefaultBranch != expected {
				t.Fatalf("unexpected targets: %+v", got)
			}
			for _, branch := range got.Branches {
				if branch.IsDefault != (expected != "" && branch.Name == expected) {
					t.Fatalf("wrong default badge: %+v", branch)
				}
				if branch.Name == "local-only" {
					t.Fatal("local-only target advertised")
				}
			}
		})
	}
}

func TestCreateChangeRequestFromDefaultAndUnknown(t *testing.T) {
	for _, source := range []string{"Release/2026", "work", "release/2026"} {
		t.Run(source, func(t *testing.T) {
			repo, _, log := changeRequestTargetRepo(t)
			runGitCmd(t, repo, "checkout", source)
			// No discovered identity is needed; the GitHub default itself is a valid source.
			result := NewGitHubService().CreateChangeRequest(repo, GitHubCreateChangeRequestOptions{SourceBranch: source, TargetBranch: "other", Title: "Review work"})
			if !result.Success {
				t.Fatalf("creation failed: %+v", result)
			}
			calls, _ := os.ReadFile(log)
			if !strings.Contains(string(calls), "--base other --head "+source) {
				t.Fatalf("wrong explicit target: %s", calls)
			}
		})
	}
}

func TestCreateChangeRequestRevalidatesExactTarget(t *testing.T) {
	for _, target := range []string{"gone", "OTHER", "work", ""} {
		t.Run(target, func(t *testing.T) {
			repo, _, log := changeRequestTargetRepo(t)
			result := NewGitHubService().CreateChangeRequest(repo, GitHubCreateChangeRequestOptions{SourceBranch: "work", TargetBranch: target, Title: "Review work"})
			if result.Success {
				t.Fatal("invalid target accepted")
			}
			calls, _ := os.ReadFile(log)
			if strings.Contains(string(calls), "pr create") {
				t.Fatal("invalid target reached GitHub creation")
			}
		})
	}
}

func TestCreateChangeRequestKeepsExplicitTargetAfterDefaultChanges(t *testing.T) {
	repo, _, log := changeRequestTargetRepo(t)
	settings := NewRepositorySettingsService()
	if saved := settings.SetProjectDefaultBranch(repo, "other", testProjectDefaultOrigin(repo)); !saved.Success {
		t.Fatal(saved.Error)
	}
	settings.ClearProjectDefaultFallback(repo, testProjectDefaultOrigin(repo))
	result := NewGitHubService().CreateChangeRequest(repo, GitHubCreateChangeRequestOptions{SourceBranch: "work", TargetBranch: "other", Title: "Review work"})
	if !result.Success {
		t.Fatalf("default loss blocked explicit target: %+v", result)
	}
	calls, _ := os.ReadFile(log)
	if !strings.Contains(string(calls), "--base other --head work") {
		t.Fatalf("target changed: %s", calls)
	}
}

func TestCreateChangeRequestKeepsHandoffWithoutDetail(t *testing.T) {
	repo, _, _ := changeRequestTargetRepo(t)
	t.Setenv("IOFABRIK_TEST_NO_DETAIL", "1")
	got := NewGitHubService().CreateChangeRequest(repo, GitHubCreateChangeRequestOptions{
		SourceBranch: "work", TargetBranch: "other", Title: "Review work",
	})
	request := got.ChangeRequest
	if !got.Success || request.Number != 5 || request.URL != "https://github.com/factory/project/pull/5" ||
		request.Title != "Review work" || request.BaseRefName != "other" || request.HeadRefName != "work" {
		t.Fatalf("lost created request: %+v", got)
	}
}

func TestCreateChangeRequestExactCaseAndDuplicate(t *testing.T) {
	repo, _, log := changeRequestTargetRepo(t)
	svc := NewGitHubService()
	opts := GitHubCreateChangeRequestOptions{SourceBranch: "Release/2026", TargetBranch: "release/2026", Title: "Case-sensitive branches"}
	if got := svc.CreateChangeRequest(repo, opts); !got.Success {
		t.Fatalf("distinct case rejected: %+v", got)
	}
	os.WriteFile(log, nil, 0644)
	t.Setenv("IOFABRIK_TEST_DUPLICATE", "1")
	if got := svc.CreateChangeRequest(repo, opts); !got.Success || !got.IsDuplicate || got.ChangeRequest.Number != 9 {
		t.Fatalf("duplicate routing lost: %+v", got)
	}
	calls, _ := os.ReadFile(log)
	if strings.Contains(string(calls), "pr create") {
		t.Fatal("duplicate created another request")
	}
}

func TestCreateChangeRequestDeletedTargetNeedsSelection(t *testing.T) {
	repo, remote, log := changeRequestTargetRepo(t)
	svc := NewGitHubService()
	if targets := svc.ListChangeRequestTargets(repo); !targets.Success {
		t.Fatal(targets.Error)
	}
	runGitCmd(t, remote, "update-ref", "-d", "refs/heads/other")
	got := svc.CreateChangeRequest(repo, GitHubCreateChangeRequestOptions{SourceBranch: "work", TargetBranch: "other", Title: "Reviewed target"})
	if got.Success || got.ErrorCode != GitHubChangeRequestErrorTargetUnavailable {
		t.Fatalf("deleted target accepted: %+v", got)
	}
	calls, _ := os.ReadFile(log)
	if strings.Contains(string(calls), "pr create") {
		t.Fatal("deleted target reached creation")
	}
}
