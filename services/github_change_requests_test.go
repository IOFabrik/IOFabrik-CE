package services

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestChangeRequestRemoteHost(t *testing.T) {
	tests := []struct {
		remoteURL  string
		wantHost   string
		wantGitHub bool
	}{
		{"git@github.com:iofabrik/plant-project.git", "github.com", true},
		{"https://github.com/iofabrik/plant-project.git", "github.com", true},
		{"ssh://git@github.enterprise.example/iofabrik/plant-project.git", "github.enterprise.example", true},
		{"https://github-mirror.example/iofabrik/plant-project.git", "github-mirror.example", false},
		{"https://gitlab.com/iofabrik/plant-project.git", "gitlab.com", false},
	}
	for _, test := range tests {
		host, isGitHub := changeRequestRemoteHost(test.remoteURL)
		if host != test.wantHost || isGitHub != test.wantGitHub {
			t.Errorf("changeRequestRemoteHost(%q) = (%q, %t), want (%q, %t)", test.remoteURL, host, isGitHub, test.wantHost, test.wantGitHub)
		}
	}
}

func TestCreateChangeRequestValidatesInput(t *testing.T) {
	svc := NewGitHubService()
	cases := []struct {
		name string
		opts GitHubCreateChangeRequestOptions
	}{
		{"missing title", GitHubCreateChangeRequestOptions{SourceBranch: "work", TargetBranch: "main"}},
		{"missing source", GitHubCreateChangeRequestOptions{Title: "Update", TargetBranch: "main"}},
		{"missing target", GitHubCreateChangeRequestOptions{Title: "Update", SourceBranch: "work"}},
		{"same branch", GitHubCreateChangeRequestOptions{Title: "Update", SourceBranch: "work", TargetBranch: "work"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			// Validation returns before any Git or GitHub call, so a bare temp dir is enough.
			result := svc.CreateChangeRequest(t.TempDir(), tc.opts)
			if result.Success || result.ErrorCode != GitHubChangeRequestErrorInternal {
				t.Fatalf("expected internal validation error, got %#v", result)
			}
		})
	}
}

func TestVerifyBranchSyncedForChangeRequest(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skipf("git unavailable: %v", err)
	}
	root := t.TempDir()
	runGitCmd(t, root, "init", "--bare", "-b", "main", "origin.git")
	originPath := filepath.Join(root, "origin.git")
	workPath := filepath.Join(root, "work")
	runGitCmd(t, root, "clone", originPath, "work")
	configureChangeRequestIdentity(t, workPath)
	commitChangeRequestFile(t, workPath, "shared.txt", "base\n", "base commit")
	runGitCmd(t, workPath, "push", "origin", "main")
	runGitCmd(t, workPath, "checkout", "-b", "feature/x")
	commitChangeRequestFile(t, workPath, "logic.txt", "feature\n", "feature commit")
	runGitCmd(t, workPath, "push", "-u", "origin", "feature/x")

	svc := NewGitHubService()
	if _, _, ok := svc.verifyBranchSyncedForChangeRequest(workPath, "feature/x"); !ok {
		t.Fatalf("expected a pushed, synced branch to pass")
	}

	// A local commit that is not pushed leaves the branch ahead of origin.
	commitChangeRequestFile(t, workPath, "ahead.txt", "ahead\n", "ahead commit")
	if code, _, ok := svc.verifyBranchSyncedForChangeRequest(workPath, "feature/x"); ok || code != GitHubChangeRequestErrorBranchNotSynced {
		t.Fatalf("expected branch_not_synced for an unpushed commit, got code=%q ok=%v", code, ok)
	}

	// An uncommitted change is caught before the remote comparison.
	writeChangeRequestFile(t, workPath, "dirty.txt", "dirty\n")
	if code, _, ok := svc.verifyBranchSyncedForChangeRequest(workPath, "feature/x"); ok || code != GitHubChangeRequestErrorBranchNotSynced {
		t.Fatalf("expected branch_not_synced for a dirty working tree, got code=%q ok=%v", code, ok)
	}
}

const changeRequestTestRepository = `{"full_name":"factory/project","html_url":"https://github.com/factory/project","default_branch":"main"}`

func changeRequestTestRepo(t *testing.T) string {
	t.Helper()
	repoPath := createTestRepo(t)
	t.Cleanup(func() { cleanupTestRepo(t, repoPath) })
	runGitCmd(t, repoPath, "remote", "add", "origin", "https://github.com/factory/project.git")
	return repoPath
}

func decodeChangeRequestQuery(t *testing.T, r *http.Request) (string, map[string]any) {
	t.Helper()
	var input struct {
		Query     string
		Variables map[string]any
	}
	if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
		t.Errorf("decode GitHub query: %v", err)
	}
	return input.Query, input.Variables
}

func TestGitHubServiceListsChangeRequests(t *testing.T) {
	repoPath := changeRequestTestRepo(t)
	service := useTestGitHub(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/factory/project":
			fmt.Fprint(w, changeRequestTestRepository)
		case "/graphql":
			if r.Method != http.MethodPost || r.Header.Get("Authorization") != "Bearer fixture-token" {
				t.Error("GraphQL request omitted its method or credentials")
			}
			query, variables := decodeChangeRequestQuery(t, r)
			if !strings.Contains(query, "states: [OPEN]") || !strings.Contains(query, "reviewDecision mergeStateStatus") ||
				variables["owner"] != "factory" || variables["name"] != "project" || variables["limit"] != float64(changeRequestListLimit) {
				t.Errorf("unexpected list query: %s (%#v)", query, variables)
			}
			fmt.Fprint(w, `{"data":{"repository":{"pullRequests":{"nodes":[
				{"number":42,"author":{"login":"operator"},"reviewDecision":"APPROVED","mergeStateStatus":"CLEAN"},
				{"number":41,"isCrossRepository":true}
			],"pageInfo":{"hasNextPage":true,"endCursor":"second"}}}}}`)
		default:
			t.Errorf("unexpected GitHub request %s %s", r.Method, r.URL)
			http.NotFound(w, r)
		}
	})

	result := service.ListChangeRequests(repoPath)
	if !result.Success || len(result.ChangeRequests) != 1 || result.OmittedExternalCount != 1 || !result.MayHaveMore {
		t.Fatalf("unexpected request list: %#v", result)
	}
	request := result.ChangeRequests[0]
	if request.Number != 42 || request.Author.Login != "operator" || request.ReviewDecision != "APPROVED" ||
		request.MergeStateStatus != "CLEAN" || request.Reviewers == nil || result.Repository.DefaultBranch != "main" {
		t.Fatalf("unexpected request or repository: %#v", result)
	}
}

func TestGitHubServiceLoadsChangeRequestDetailAndFiles(t *testing.T) {
	repoPath := changeRequestTestRepo(t)
	service := useTestGitHub(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/factory/project":
			fmt.Fprint(w, changeRequestTestRepository)
		case "/graphql":
			query, variables := decodeChangeRequestQuery(t, r)
			if !strings.Contains(query, "changedFiles") || variables["number"] != float64(42) {
				t.Errorf("unexpected detail query: %s (%#v)", query, variables)
			}
			fmt.Fprint(w, `{"data":{"repository":{"pullRequest":{
				"number":42,"title":"Update mixer sequence","state":"OPEN",
				"headRefOid":"head-oid","baseRefOid":"base-oid","reviewDecision":null,"mergeStateStatus":"CLEAN",
				"changedFiles":3,"reviewRequests":{"nodes":[{"requestedReviewer":{"login":"reviewer"}}]}
			}}}}`)
		case "/repos/factory/project/pulls/42":
			fmt.Fprint(w, `{"number":42,"changed_files":3}`)
		case "/repos/factory/project/pulls/42/files":
			if r.URL.Query().Get("page") == "2" {
				fmt.Fprint(w, `[{"filename":"config/renamed.json","previous_filename":"config/original.json","status":"renamed","additions":1}]`)
			} else {
				w.Header().Set("Link", `<https://api.github.com/repos/factory/project/pulls/42/files?page=2>; rel="next"`)
				fmt.Fprint(w, `[{"filename":"logic/Mixer.L5X","status":"modified","additions":12,"deletions":4}]`)
			}
		default:
			t.Errorf("unexpected GitHub request %s %s", r.Method, r.URL)
			http.NotFound(w, r)
		}
	})

	detail := service.GetChangeRequest(repoPath, 42)
	request := detail.ChangeRequest
	if !detail.Success || detail.TotalFiles != 3 || request.HeadRefOID != "head-oid" || request.BaseRefOID != "base-oid" ||
		request.ReviewDecision != "" || request.MergeStateStatus != "CLEAN" || len(request.Reviewers) != 1 ||
		request.Reviewers[0].Login != "reviewer" {
		t.Fatalf("unexpected detail result: %#v", detail)
	}

	files := service.ListChangeRequestFiles(repoPath, 42)
	if !files.Success || !files.IsTruncated || files.ErrorCode != GitHubChangeRequestErrorFilesTruncated ||
		files.TotalFiles != 3 || len(files.Files) != 2 || files.Files[1].PreviousPath != "config/original.json" {
		t.Fatalf("unexpected file result: %#v", files)
	}
}

func TestChangeRequestRepositoryClassifiesHTTPFailures(t *testing.T) {
	repoPath := changeRequestTestRepo(t)
	for _, test := range []struct {
		status int
		want   GitHubChangeRequestErrorCode
	}{
		{http.StatusUnauthorized, GitHubChangeRequestErrorAuthRequired},
		{http.StatusForbidden, GitHubChangeRequestErrorPermissionDenied},
		{http.StatusNotFound, GitHubChangeRequestErrorRepositoryUnresolved},
		{http.StatusTooManyRequests, GitHubChangeRequestErrorRateLimited},
	} {
		t.Run(http.StatusText(test.status), func(t *testing.T) {
			service := useTestGitHub(t, func(w http.ResponseWriter, r *http.Request) {
				http.Error(w, `{"message":"fixture diagnostics"}`, test.status)
			})
			result := service.GetChangeRequestRepository(repoPath)
			if result.Success || result.ErrorCode != test.want || strings.Contains(result.Error, "fixture diagnostics") {
				t.Fatalf("unexpected repository failure: %#v", result)
			}
		})
	}
}

func TestFindOpenChangeRequestForBranch(t *testing.T) {
	repoPath := changeRequestTestRepo(t)
	service := useTestGitHub(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/factory/project":
			fmt.Fprint(w, changeRequestTestRepository)
		case "/graphql":
			_, variables := decodeChangeRequestQuery(t, r)
			if variables["head"] != "feature/x" {
				t.Errorf("unexpected head filter: %#v", variables)
			}
			if variables["after"] == "second" {
				fmt.Fprint(w, `{"data":{"repository":{"pullRequests":{"nodes":[
					{"number":7,"headRefName":"feature/x"}
				],"pageInfo":{"hasNextPage":false}}}}}`)
				return
			}
			fmt.Fprint(w, `{"data":{"repository":{"pullRequests":{"nodes":[
				{"number":9,"headRefName":"feature/x","isCrossRepository":true},
				{"number":8,"headRefName":"Feature/x"}
			],"pageInfo":{"hasNextPage":true,"endCursor":"second"}}}}}`)
		default:
			t.Errorf("unexpected GitHub request %s %s", r.Method, r.URL)
			http.NotFound(w, r)
		}
	})
	if result := service.FindOpenChangeRequestForBranch(t.TempDir(), "  "); result.Success || result.ErrorCode != GitHubChangeRequestErrorInternal {
		t.Fatalf("empty source was not rejected: %#v", result)
	}
	result := service.FindOpenChangeRequestForBranch(repoPath, "feature/x")
	if !result.Success || !result.Found || result.ChangeRequest.Number != 7 {
		t.Fatalf("expected request #7 on next page: %#v", result)
	}
}

func TestListChangeRequestsClassifiesGraphQLPermissionFailure(t *testing.T) {
	repoPath := changeRequestTestRepo(t)
	service := useTestGitHub(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/factory/project":
			fmt.Fprint(w, changeRequestTestRepository)
		case "/graphql":
			fmt.Fprint(w, `{"data":{"repository":null},"errors":[{"type":"FORBIDDEN","message":"fixture diagnostics"}]}`)
		default:
			t.Errorf("unexpected GitHub request %s %s", r.Method, r.URL)
			http.NotFound(w, r)
		}
	})
	result := service.ListChangeRequests(repoPath)
	if result.Success || result.ErrorCode != GitHubChangeRequestErrorPermissionDenied || strings.Contains(result.Error, "fixture diagnostics") {
		t.Fatalf("unexpected GraphQL error: %#v", result)
	}
}
