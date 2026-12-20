package services

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
)

// Use real Git locally and redirect network operations to fixtures.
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
	log := filepath.Join(t.TempDir(), "github.log")
	var creates atomic.Int32
	useTestGitHub(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/repos/factory/project":
			fmt.Fprint(w, `{"full_name":"factory/project","html_url":"https://github.com/factory/project","default_branch":"Release/2026"}`)
		case r.URL.Path == "/graphql":
			query, variables := decodeChangeRequestQuery(t, r)
			switch {
			case strings.Contains(query, "query ChangeRequestPage"):
				node := ""
				mode := os.Getenv("IOFABRIK_TEST_DUPLICATE")
				if mode == "1" || mode == "race" && creates.Load() > 0 {
					head, _ := variables["head"].(string)
					node = fmt.Sprintf(`{"number":9,"url":"https://github.com/factory/project/pull/9","headRefName":%q,"isCrossRepository":false}`, head)
				}
				fmt.Fprintf(w, `{"data":{"repository":{"pullRequests":{"nodes":[%s],"pageInfo":{"hasNextPage":false}}}}}`, node)
			case strings.Contains(query, "query ChangeRequestDetail"):
				if os.Getenv("IOFABRIK_TEST_CHANGE_REQUEST_DETAIL_ERROR") == "1" {
					http.Error(w, "detail unavailable", http.StatusServiceUnavailable)
					return
				}
				fmt.Fprint(w, `{"data":{"repository":{"pullRequest":{"number":5,"url":"https://github.com/factory/project/pull/5"}}}}`)
			default:
				t.Errorf("unexpected GitHub query: %s", query)
				http.Error(w, "unexpected query", http.StatusBadRequest)
			}
		case r.Method == http.MethodPost && r.URL.Path == "/repos/factory/project/pulls":
			creates.Add(1)
			var input struct{ Base, Head string }
			if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
				t.Errorf("decode create payload: %v", err)
				http.Error(w, "unexpected payload", http.StatusBadRequest)
				return
			}
			f, err := os.OpenFile(log, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0600)
			if err != nil {
				t.Errorf("record create payload: %v", err)
				http.Error(w, "cannot record payload", http.StatusInternalServerError)
				return
			}
			fmt.Fprintf(f, "create %s %s\n", input.Base, input.Head)
			f.Close()
			if os.Getenv("IOFABRIK_TEST_DUPLICATE") == "race" {
				http.Error(w, `{"message":"Validation Failed","errors":[{"message":"A pull request already exists"}]}`, http.StatusUnprocessableEntity)
				return
			}
			w.WriteHeader(http.StatusCreated)
			fmt.Fprint(w, `{"number":5,"html_url":"https://github.com/factory/project/pull/5"}`)
		default:
			t.Errorf("unexpected GitHub request %s %s", r.Method, r.URL)
			http.NotFound(w, r)
		}
	})
	GitPath() // Initialize the resolver before replacing the Git fixture.
	resolveMu.Lock()
	resolvedGit = fakeGit
	resolveMu.Unlock()
	t.Cleanup(RefreshCLIPaths)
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
			if !strings.Contains(string(calls), "create other "+source) {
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
			if len(calls) != 0 {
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
	if !strings.Contains(string(calls), "create other work") {
		t.Fatalf("target changed: %s", calls)
	}
}

func TestCreateChangeRequestKeepsHandoffWithoutDetail(t *testing.T) {
	repo, _, _ := changeRequestTargetRepo(t)
	t.Setenv("IOFABRIK_TEST_CHANGE_REQUEST_DETAIL_ERROR", "1")
	got := NewGitHubService().CreateChangeRequest(repo, GitHubCreateChangeRequestOptions{
		SourceBranch: "work", TargetBranch: "other", Title: "Review work", Body: "Check the changes.",
	})
	request := got.ChangeRequest
	if !got.Success || request.Number != 5 || request.URL != "https://github.com/factory/project/pull/5" || got.URL != request.URL ||
		request.Title != "Review work" || request.Body != "Check the changes." || request.BaseRefName != "other" || request.HeadRefName != "work" {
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
	if len(calls) != 0 {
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
	if len(calls) != 0 {
		t.Fatal("deleted target reached creation")
	}
}

func TestCreateChangeRequestRecoversFromDuplicateRaceWithoutReposting(t *testing.T) {
	repo, _, log := changeRequestTargetRepo(t)
	t.Setenv("IOFABRIK_TEST_DUPLICATE", "race")
	got := NewGitHubService().CreateChangeRequest(repo, GitHubCreateChangeRequestOptions{
		SourceBranch: "work", TargetBranch: "other", Title: "Reviewed target",
	})
	if !got.Success || !got.IsDuplicate || got.ChangeRequest.Number != 9 {
		t.Fatalf("duplicate race was not recovered: %+v", got)
	}
	if calls, err := os.ReadFile(log); err != nil || string(calls) != "create other work\n" {
		t.Fatalf("expected one create request, got %q (%v)", calls, err)
	}
}
