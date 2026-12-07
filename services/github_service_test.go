package services

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/zalando/go-keyring"
)

// Most callers construct a fresh service, including project refresh and Sync.
func useTestGitHub(t *testing.T, handler http.HandlerFunc) *GitHubService {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	keyring.MockInit()
	previous := defaultGitHubAppSession
	session := &githubAppSession{clientID: "test-client", apiURL: server.URL + "/", httpClient: server.Client()}
	if err := session.saveToken(githubAppToken{AccessToken: "fixture-token", ExpiresAt: time.Now().Add(time.Hour)}); err != nil {
		t.Fatal(err)
	}
	defaultGitHubAppSession = session
	t.Cleanup(func() { defaultGitHubAppSession = previous })
	return NewGitHubService()
}

func TestGitHubRepositoryQueries(t *testing.T) {
	service := useTestGitHub(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer fixture-token" {
			t.Error("API call omitted the app user token")
		}
		switch r.URL.Path {
		case "/user":
			fmt.Fprint(w, `{"login":"factory"}`)
		case "/user/installations":
			if r.URL.Query().Get("page") == "2" {
				fmt.Fprint(w, `{"installations":[{"account":{"login":"team","type":"Organization"}}]}`)
				return
			}
			w.Header().Set("Link", fmt.Sprintf("<http://%s/user/installations?page=2>; rel=\"next\"", r.Host))
			fmt.Fprint(w, `{"installations":[{"account":{"login":"factory","type":"User"}}]}`)
		case "/user/repos":
			if r.URL.Query().Get("visibility") != "private" || r.URL.Query().Get("affiliation") != "owner" {
				t.Errorf("unexpected list filters %s", r.URL.RawQuery)
			}
			if r.URL.Query().Get("page") == "2" {
				fmt.Fprint(w, `[{"name":"second","full_name":"factory/second","private":true}]`)
				return
			}
			w.Header().Set("Link", fmt.Sprintf("<http://%s/user/repos?page=2>; rel=\"next\"", r.Host))
			fmt.Fprint(w, `[{"name":"first","full_name":"factory/first","private":true,"default_branch":"main","updated_at":"2025-01-02T03:04:05Z"}]`)
		case "/orgs/team/repos":
			fmt.Fprint(w, `[{"name":"shared","full_name":"team/shared","clone_url":"https://github.com/team/shared.git","stargazers_count":3}]`)
		case "/repos/factory/first":
			fmt.Fprint(w, `{"name":"first"}`)
		case "/repos/factory/missing":
			http.NotFound(w, r)
		case "/repos/factory/denied":
			http.Error(w, "permission denied", http.StatusForbidden)
		default:
			t.Errorf("unexpected request %s", r.URL)
			http.NotFound(w, r)
		}
	})
	if orgs := service.ListUserOrganizations(); !orgs.Success || orgs.Username != "factory" || len(orgs.Organizations) != 1 || orgs.Organizations[0].Login != "team" {
		t.Fatalf("unexpected installation accounts %+v", orgs)
	}
	if repos := service.RepoList(2, "private"); !repos.Success || len(repos.Repos) != 2 || repos.Repos[0].DefaultBranch != "main" || repos.Repos[0].UpdatedAt != "2025-01-02T03:04:05Z" || repos.Repos[1].Name != "second" {
		t.Fatalf("unexpected repository list %+v", repos)
	}
	if repos := service.RepoListForOrg("team", 1); !repos.Success || len(repos.Repos) != 1 || repos.Repos[0].StargazersCount != 3 || repos.Repos[0].CloneURL == "" {
		t.Fatalf("unexpected organization repositories %+v", repos)
	}
	if got := service.CheckRepoNameExists("", "first"); !got.Exists || got.Error != "" {
		t.Fatalf("expected repository to exist %+v", got)
	}
	if got := service.CheckRepoNameExists("factory", "missing"); got.Exists || got.Error != "" {
		t.Fatalf("expected absent repository %+v", got)
	}
	if got := service.CheckRepoNameExists("factory", "denied"); got.Exists || got.Error == "" {
		t.Fatalf("expected permission error %+v", got)
	}
	if got := service.CheckRepoNameExists("factory", ".."); got.Error == "" {
		t.Fatalf("accepted invalid repository path %+v", got)
	}
}

func TestGitHubOrganizationLookupKeepsPersonalAccountOnFailure(t *testing.T) {
	service := useTestGitHub(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/user":
			fmt.Fprint(w, `{"login":"factory"}`)
		case "/user/installations":
			http.Error(w, "unavailable", http.StatusServiceUnavailable)
		default:
			t.Errorf("unexpected request %s", r.URL)
			http.NotFound(w, r)
		}
	})
	result := service.ListUserOrganizations()
	if !result.Success || result.Username != "factory" || result.Organizations == nil || result.Error == "" {
		t.Fatalf("personal account or partial failure diagnostic was lost: %+v", result)
	}
}
