package services

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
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

func TestGitHubManagedRepositoryOwner(t *testing.T) {
	for _, owner := range []string{"mona-cat_abc", "mona_01234567", strings.Repeat("x", 35) + "_123"} {
		name := owner + "/project"
		if !validGitHubRepositoryName(name) || originGitHubRepository("https://github.com/"+name+".git") != name {
			t.Errorf("managed owner rejected: %q", owner)
		}
	}
	for _, owner := range []string{"_octo", "mona_ab", "mona_123456789", "mona_abc_def", "mona_../x", strings.Repeat("x", 36) + "_123"} {
		if validGitHubRepositoryName(owner + "/project") {
			t.Errorf("invalid owner accepted: %q", owner)
		}
	}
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
			if query := r.URL.Query(); query.Get("visibility") != "private" || query.Get("affiliation") != "owner" ||
				query.Get("per_page") != "2" || query.Get("sort") != "pushed" || query.Get("direction") != "desc" {
				t.Errorf("unexpected list filters %s", r.URL.RawQuery)
			}
			if r.URL.Query().Get("page") == "2" {
				fmt.Fprint(w, `[{"name":"second","full_name":"factory/second","private":true}]`)
				return
			}
			w.Header().Set("Link", fmt.Sprintf("<http://%s/user/repos?page=2>; rel=\"next\"", r.Host))
			fmt.Fprint(w, `[{"name":"first","full_name":"factory/first","private":true,"default_branch":"main","updated_at":"2025-01-02T03:04:05Z"}]`)
		case "/orgs/team/repos":
			if query := r.URL.Query(); query.Get("per_page") != "1" || query.Get("sort") != "pushed" || query.Get("direction") != "desc" {
				t.Errorf("unexpected organization list filters %s", r.URL.RawQuery)
			}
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

func TestGitHubAuthStatusMatchesRepositorySetupToRegistration(t *testing.T) {
	for _, test := range []struct {
		name     string
		clientID string
		want     string
	}{
		{name: "IOFabrik Desktop", clientID: iofabrikGitHubClientID, want: iofabrikGitHubInstallURL},
		{name: "custom registration", clientID: "custom-client"},
	} {
		t.Run(test.name, func(t *testing.T) {
			service := useTestGitHub(t, func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/user" {
					t.Errorf("unexpected request %s", r.URL.Path)
					http.NotFound(w, r)
					return
				}
				fmt.Fprint(w, `{"login":"factory","id":1,"type":"User"}`)
			})
			service.session.clientID = test.clientID
			if err := service.session.saveToken(githubAppToken{AccessToken: "fixture-token", ExpiresAt: time.Now().Add(time.Hour)}); err != nil {
				t.Fatal(err)
			}
			status := service.AuthStatus()
			if !status.LoggedIn || status.RepositoryAccessURL != test.want {
				t.Fatalf("got login %t with setup URL %q; want login and URL %q", status.LoggedIn, status.RepositoryAccessURL, test.want)
			}
		})
	}
}

func TestGitHubRepoListAccessibleFollowsEveryPage(t *testing.T) {
	type repository struct {
		Name     string `json:"name"`
		FullName string `json:"full_name"`
		CloneURL string `json:"clone_url"`
		Private  bool   `json:"private"`
	}
	makeRepository := func(owner, name string, private bool) repository {
		fullName := owner + "/" + name
		return repository{Name: name, FullName: fullName, CloneURL: "https://github.com/" + fullName + ".git", Private: private}
	}
	personal := make([]repository, 100)
	for index := range personal {
		personal[index] = makeRepository("factory", fmt.Sprintf("project-%03d", index+1), index != 0)
	}
	collaborator := makeRepository("outside-team", "shared-project", true)
	organization := makeRepository("factory-team", "plant-project", true)
	pages := map[string][]repository{
		"":  personal,
		"2": {collaborator},
		"3": {organization},
	}
	nextPages := map[string]string{"": "2", "2": "3"}
	service := useTestGitHub(t, func(w http.ResponseWriter, r *http.Request) {
		query := r.URL.Query()
		if r.Method != http.MethodGet || r.URL.Path != "/user/repos" ||
			r.Header.Get("Authorization") != "Bearer fixture-token" ||
			query.Get("affiliation") != "owner,collaborator,organization_member" ||
			query.Get("per_page") != "100" || query.Get("visibility") != "" ||
			query.Get("sort") != "full_name" || query.Get("direction") != "asc" {
			t.Errorf("unexpected accessible repository request %s %s", r.Method, r.URL)
			http.NotFound(w, r)
			return
		}
		page := query.Get("page")
		repositories, ok := pages[page]
		if !ok {
			t.Errorf("unexpected accessible repository page %q", page)
			http.NotFound(w, r)
			return
		}
		if next := nextPages[page]; next != "" {
			w.Header().Set("Link", fmt.Sprintf("<http://%s/user/repos?page=%s>; rel=\"next\"", r.Host, next))
		}
		if err := json.NewEncoder(w).Encode(repositories); err != nil {
			t.Errorf("encode repositories: %v", err)
		}
	})

	result := service.RepoListAccessible()
	want := append(personal, collaborator, organization)
	if !result.Success || result.Error != "" || len(result.Repos) != len(want) {
		t.Fatalf("accessible repository query yielded %d results with success=%t and error=%q", len(result.Repos), result.Success, result.Error)
	}
	for index, expected := range want {
		got := result.Repos[index]
		if got.FullName != expected.FullName || got.CloneURL != expected.CloneURL || got.Private != expected.Private {
			t.Fatalf("repository %d was %+v, want %+v", index+1, got, expected)
		}
	}
}

func TestGitHubRepoListAccessibleReportsLaterPageFailure(t *testing.T) {
	service := useTestGitHub(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("page") == "2" {
			http.Error(w, "fixture diagnostics", http.StatusForbidden)
			return
		}
		w.Header().Set("Link", fmt.Sprintf("<http://%s/user/repos?page=2>; rel=\"next\"", r.Host))
		fmt.Fprint(w, `[{"name":"first","full_name":"factory/first"}]`)
	})

	result := service.RepoListAccessible()
	if result.Success || len(result.Repos) != 1 || result.Repos[0].FullName != "factory/first" ||
		result.Error == "" || strings.Contains(result.Error, "fixture diagnostics") {
		t.Fatalf("expected the first page and a safe error for the incomplete list, got %+v", result)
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

func TestGitHubOAuthOrganizationLookup(t *testing.T) {
	for _, test := range []struct {
		name           string
		failSecondPage bool
		wantLogins     []string
	}{
		{name: "all pages", wantLogins: []string{"team", "partner"}},
		{name: "partial result", failSecondPage: true, wantLogins: []string{"team"}},
	} {
		t.Run(test.name, func(t *testing.T) {
			service := useTestGitHub(t, func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "Bearer oauth-fixture" {
					t.Error("API call omitted the OAuth user token")
				}
				switch r.URL.Path {
				case "/user":
					fmt.Fprint(w, `{"login":"factory"}`)
				case "/user/orgs":
					if r.URL.Query().Get("page") == "2" {
						if test.failSecondPage {
							http.Error(w, "fixture diagnostics", http.StatusForbidden)
							return
						}
						fmt.Fprint(w, `[{"login":"partner"}]`)
						return
					}
					w.Header().Set("Link", fmt.Sprintf("<http://%s/user/orgs?page=2>; rel=\"next\"", r.Host))
					fmt.Fprint(w, `[{"login":"team","description":"Factory team"}]`)
				case "/user/repos":
					if r.URL.Query().Get("affiliation") != "owner,collaborator,organization_member" {
						t.Error("repository catalog omitted a GitHub relationship")
					}
					fmt.Fprint(w, `[{"name":"personal","full_name":"factory/personal","private":true},{"name":"shared","full_name":"team/shared","private":true}]`)
				default:
					t.Errorf("unexpected OAuth request %s", r.URL)
					http.NotFound(w, r)
				}
			})
			service.session.oauthApp = true
			if err := service.session.saveToken(githubAppToken{AccessToken: "oauth-fixture", ExpiresAt: time.Now().Add(time.Hour)}); err != nil {
				t.Fatal(err)
			}

			organizations := service.ListUserOrganizations()
			if !organizations.Success || organizations.Username != "factory" || len(organizations.Organizations) != len(test.wantLogins) ||
				(organizations.Error != "") != test.failSecondPage || strings.Contains(organizations.Error, "fixture diagnostics") {
				t.Fatalf("unexpected OAuth organization accounts %+v", organizations)
			}
			for index, login := range test.wantLogins {
				if organizations.Organizations[index].Login != login {
					t.Fatalf("unexpected OAuth organization accounts %+v", organizations)
				}
			}

			catalog := service.RepoListAccessible()
			if !catalog.Success || len(catalog.Repos) != 2 || catalog.Repos[0].FullName != "factory/personal" || catalog.Repos[1].FullName != "team/shared" {
				t.Fatalf("unexpected OAuth repository catalog %+v", catalog)
			}
		})
	}
}
