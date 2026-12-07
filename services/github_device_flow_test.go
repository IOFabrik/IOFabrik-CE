package services

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/zalando/go-keyring"
)

const githubTestTokenPair = `{"access_token":"ghu_fixture","refresh_token":"ghr_fixture","expires_in":28800}`

func githubAuthFixture(t *testing.T, handler http.HandlerFunc) *GitHubService {
	t.Helper()
	keyring.MockInit()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	g := NewGitHubService()
	g.session = &githubAppSession{
		clientID: "test-app", oauthURL: server.URL, apiURL: server.URL + "/",
		httpClient: server.Client(), lockPath: filepath.Join(t.TempDir(), "credentials.lock"),
	}
	t.Cleanup(func() { g.AuthLoginCancel() })
	return g
}

func TestGitHubDeviceFlowAndSignOut(t *testing.T) {
	var starts, polls atomic.Int32
	g := githubAuthFixture(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/login/device/code":
			starts.Add(1)
			if r.Method != http.MethodPost || r.FormValue("client_id") != "test-app" || r.FormValue("scope") != "offline_access" {
				t.Error("device request missing App client ID or offline access")
			}
			io.WriteString(w, `{"device_code":"private-code","user_code":"ABCD-EFGH","expires_in":10,"interval":1}`)
		case "/login/oauth/access_token":
			if r.Method != http.MethodPost || r.FormValue("grant_type") != "urn:ietf:params:oauth:grant-type:device_code" ||
				r.FormValue("device_code") != "private-code" || r.FormValue("client_id") != "test-app" || r.FormValue("client_secret") != "" {
				t.Error("unexpected device poll parameters")
			}
			if polls.Add(1) == 1 {
				io.WriteString(w, `{"error":"authorization_pending"}`)
				return
			}
			io.WriteString(w, githubTestTokenPair)
		case "/user":
			if r.Header.Get("Authorization") != "Bearer ghu_fixture" {
				t.Error("identity request missing App access token")
			}
			io.WriteString(w, `{"login":"fixture-user","id":123,"name":"Fixture User","type":"User"}`)
		default:
			t.Errorf("unexpected endpoint %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	})

	results := make(chan GitHubDeviceFlowResult, 4)
	for range cap(results) {
		go func() { results <- g.AuthLoginStart() }()
	}
	for range cap(results) {
		if result := <-results; !result.Success || result.UserCode != "ABCD-EFGH" || result.VerificationURL != githubDeviceVerificationURL {
			t.Fatalf("device sign-in did not start: %+v", result)
		}
	}
	for range 4 {
		if got := g.AuthLoginComplete(); !got.Pending {
			t.Fatalf("verification was not pending: %+v", got)
		}
	}
	if got := polls.Load(); got != 0 {
		t.Fatalf("polling started before GitHub's interval: %d calls", got)
	}
	if result := awaitGitHubDeviceFlow(t, g); !result.Success || starts.Load() != 1 || polls.Load() != 2 {
		t.Fatalf("sign-in failed or repeated requests: %+v, %d starts, %d polls", result, starts.Load(), polls.Load())
	}
	if user := g.GetAuthenticatedUser(); !user.Success || user.User.ID != "123" || user.User.Login != "fixture-user" {
		t.Fatalf("unexpected authenticated user: %+v", user)
	}
	if status := g.AuthStatus(); !status.LoggedIn || status.Protocol != "https" || status.AccountType != "user" || status.Host != githubHost {
		t.Fatalf("unexpected sign-in status: %+v", status)
	}
	if result := g.AuthLogout(); !result.Success {
		t.Fatalf("sign-out failed: %+v", result)
	}
	if status := g.AuthStatus(); status.LoggedIn || status.ErrorCode != GitHubChangeRequestErrorAuthRequired {
		t.Fatalf("sign-out retained GitHub credentials: %+v", status)
	}
}

func TestGitHubDeviceFlowCancelDuringStartup(t *testing.T) {
	arrived := make(chan struct{})
	g := githubAuthFixture(t, func(w http.ResponseWriter, r *http.Request) {
		// Parse the form so the transport can associate cancellation with the
		// request while the handler waits to send its response.
		if err := r.ParseForm(); err != nil {
			t.Error(err)
		}
		close(arrived)
		select {
		case <-r.Context().Done():
		case <-time.After(5 * time.Second):
			t.Error("cancellation did not reach device endpoint")
		}
	})
	result := make(chan GitHubDeviceFlowResult, 1)
	go func() { result <- g.AuthLoginStart() }()
	<-arrived
	g.AuthLoginCancel()
	if got := <-result; !got.Cancelled || got.Success {
		t.Fatalf("sign-in did not cancel: %+v", got)
	}
	if _, err := g.session.loadToken(); !errors.Is(err, errGitHubAuthRequired) {
		t.Fatalf("cancelled sign-in stored a session: %v", err)
	}
}

func TestGitHubDeviceFlowTerminalResponses(t *testing.T) {
	for _, tc := range []struct {
		name, reply, wantError string
	}{
		{"declined", `{"error":"access_denied"}`, "declined"},
		{"expired", `{"error":"expired_token"}`, "expired"},
		{"slow down", `{"error":"slow_down","interval":6}`, "expired"},
		{"malformed", `{"access_token":"ghu_fixture"}`, "could not finish"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var polls atomic.Int32
			g := githubAuthFixture(t, func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/login/device/code" {
					io.WriteString(w, `{"device_code":"private-code","user_code":"ABCD-EFGH","expires_in":3,"interval":1}`)
					return
				}
				polls.Add(1)
				io.WriteString(w, tc.reply)
			})
			if got := g.AuthLoginStart(); !got.Success {
				t.Fatalf("failed to start: %+v", got)
			}
			if got := awaitGitHubDeviceFlow(t, g); got.Success || !strings.Contains(got.Error, tc.wantError) || polls.Load() != 1 {
				t.Fatalf("unexpected terminal result: %+v, %d polls", got, polls.Load())
			}
			if _, err := g.session.loadToken(); !errors.Is(err, errGitHubAuthRequired) {
				t.Fatalf("failed sign-in stored a session: %v", err)
			}
		})
	}
}

func awaitGitHubDeviceFlow(t *testing.T, g *GitHubService) GitHubAuthResult {
	t.Helper()
	g.authMu.Lock()
	attempt := g.authAttempt
	g.authMu.Unlock()
	select {
	case <-attempt.done:
		return g.AuthLoginComplete()
	case <-time.After(12 * time.Second):
		t.Fatal("device flow did not finish")
		return GitHubAuthResult{}
	}
}

func TestGitHubRefreshRotatesCredentialPairOnlyOnce(t *testing.T) {
	var refreshes atomic.Int32
	g := githubAuthFixture(t, func(w http.ResponseWriter, r *http.Request) {
		refreshes.Add(1)
		if r.URL.Path != "/login/oauth/access_token" || r.FormValue("grant_type") != "refresh_token" ||
			r.FormValue("refresh_token") != "ghr_old" || r.FormValue("client_id") != "test-app" || r.FormValue("client_secret") != "" {
			t.Error("unexpected token refresh request")
		}
		io.WriteString(w, githubTestTokenPair)
	})
	if err := g.session.saveToken(githubAppToken{AccessToken: "ghu_old", RefreshToken: "ghr_old", ExpiresAt: time.Now().Add(-time.Hour)}); err != nil {
		t.Fatal(err)
	}
	// Independent sessions share only the OS credential store and file lock.
	var requests sync.WaitGroup
	for range 8 {
		requests.Go(func() {
			session := *g.session
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			if token, err := session.accessToken(ctx); err != nil || token != "ghu_fixture" {
				t.Errorf("refresh did not return rotated credential: %v", err)
			}
		})
	}
	requests.Wait()
	if token, err := g.session.loadToken(); err != nil || token.RefreshToken != "ghr_fixture" || !token.usable() || refreshes.Load() != 1 {
		t.Fatalf("refresh did not persist rotated pair: %v, %d refreshes", err, refreshes.Load())
	}
}

func TestGitHubAuthRevokedCredentialsAndKeyringFailure(t *testing.T) {
	g := githubAuthFixture(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/user" {
			w.WriteHeader(http.StatusUnauthorized)
			io.WriteString(w, `{"message":"Bad credentials"}`)
			return
		}
		w.WriteHeader(http.StatusBadRequest)
		io.WriteString(w, `{"error":"bad_refresh_token"}`)
	})
	for _, expiresAt := range []time.Time{time.Now().Add(time.Hour), time.Now().Add(-time.Hour)} {
		if err := g.session.saveToken(githubAppToken{AccessToken: "ghu_revoked", RefreshToken: "ghr_revoked", ExpiresAt: expiresAt}); err != nil {
			t.Fatal(err)
		}
		if status := g.AuthStatus(); status.LoggedIn || status.ErrorCode != GitHubChangeRequestErrorAuthRequired || strings.Contains(status.Error, "ghu_") {
			t.Fatalf("revoked session did not require sign-in: %+v", status)
		}
	}
	keyring.MockInitWithError(errors.New("inaccessible fixture keyring"))
	t.Cleanup(keyring.MockInit)
	if status := g.AuthStatus(); status.LoggedIn || !strings.Contains(status.Error, "credential store") {
		t.Fatalf("inaccessible keyring did not give a recovery action: %+v", status)
	}
}

func TestGitHubCredentialsDoNotFollowCrossOriginRedirects(t *testing.T) {
	var forwarded atomic.Bool
	untrusted := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		forwarded.Store(true)
	}))
	defer untrusted.Close()
	for _, tc := range []struct {
		name string
		path string
	}{
		{"device code", "/login/device/code"},
		{"refresh token", "/login/oauth/access_token"},
		{"access token", "/user"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			g := githubAuthFixture(t, func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != tc.path {
					t.Errorf("unexpected endpoint %s", r.URL.Path)
				}
				http.Redirect(w, r, untrusted.URL, http.StatusTemporaryRedirect)
			})
			session := githubAppToken{AccessToken: "ghu_redirect_fixture", RefreshToken: "ghr_redirect_fixture"}
			if tc.name == "refresh token" {
				session.ExpiresAt = time.Now().Add(-time.Hour)
			}
			if err := g.session.saveToken(session); err != nil {
				t.Fatal(err)
			}
			if tc.name == "device code" {
				if g.AuthLoginStart().Success {
					t.Fatal("device flow accepted redirect")
				}
			} else if g.AuthStatus().LoggedIn {
				t.Fatal("authentication accepted redirect")
			}
			if forwarded.Load() {
				t.Fatal("request was redirected to another origin")
			}
		})
	}
}
