package services

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/google/go-github/v84/github"
	"github.com/zalando/go-keyring"
)

const (
	githubHost               = "github.com"
	githubOAuthURL           = "https://github.com"
	iofabrikGitHubClientID   = "Iv23li2qzP5N9RRBGhV1"
	iofabrikGitHubInstallURL = githubOAuthURL + "/apps/iofabrik-desktop/installations/new"
	githubAppKeyring         = "com.iofabrik.desktop.github-app"
	githubOAuthKeyring       = "com.iofabrik.desktop.github-oauth"
	githubRequestTimeout     = 30 * time.Second
)

// GitHubAppClientID is the public client ID of the registered GitHub App.
// Release builds can set it with -X iofabrik/services.GitHubAppClientID.
var GitHubAppClientID string

// GitHubOAuthClientID is the public client ID of the OAuth App.
// Builds can set it with -X iofabrik/services.GitHubOAuthClientID.
var GitHubOAuthClientID string

var (
	errGitHubAuthRequired = errors.New("GitHub authentication required")
	errGitHubKeyring      = errors.New("GitHub credential store unavailable")
	errGitHubOAuthReply   = errors.New("invalid GitHub authorization response")
	errGitHubOAuthScopes  = errors.New("GitHub did not grant required OAuth scopes")
)

// GitHubService provides authenticated GitHub API and Git operations.
type GitHubService struct {
	runner  *CommandRunner
	session *githubAppSession

	authMu      sync.Mutex
	authAttempt *githubAuthAttempt
}

func NewGitHubService() *GitHubService {
	return &GitHubService{runner: NewCommandRunner(), session: defaultGitHubAppSession}
}

func (g *GitHubService) ServiceShutdown() error {
	g.AuthLoginCancel()
	return nil
}

// GitHub refresh tokens rotate on use. A cross-process lock protects the read,
// refresh, and replacement so a credential helper and the app can share them.
type githubAppSession struct {
	clientID   string
	oauthApp   bool
	oauthURL   string
	apiURL     string
	httpClient *http.Client
	lockPath   string
}

var (
	defaultGitHubAppSession = configuredGitHubAppSession()
	githubAppKeyringMu      sync.Mutex
)

func configuredGitHubAppSession() *githubAppSession {
	clientID := strings.TrimSpace(os.Getenv("IOFABRIK_GITHUB_OAUTH_CLIENT_ID"))
	if clientID == "" {
		clientID = strings.TrimSpace(GitHubOAuthClientID)
	}
	oauthApp := clientID != ""
	lockName := "github-oauth.lock"
	if !oauthApp {
		lockName = "github-app.lock"
		clientID = strings.TrimSpace(os.Getenv("IOFABRIK_GITHUB_APP_CLIENT_ID"))
		if clientID == "" {
			clientID = strings.TrimSpace(GitHubAppClientID)
		}
	}
	return &githubAppSession{
		clientID:   clientID,
		oauthApp:   oauthApp,
		oauthURL:   githubOAuthURL,
		httpClient: &http.Client{Timeout: githubRequestTimeout},
		lockPath:   filepath.Join(GetDataLocationsSnapshot().LocalDataDir, lockName),
	}
}

func (g *GitHubService) githubAuthContext() (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.Background(), githubRequestTimeout)
}

func (g *GitHubService) githubClient(ctx context.Context) (*github.Client, error) {
	token, err := g.session.accessToken(ctx)
	if err != nil {
		return nil, err
	}
	httpClient := *g.session.httpClient
	httpClient.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) >= 10 || req.URL.Scheme != via[0].URL.Scheme || req.URL.Host != via[0].URL.Host {
			return http.ErrUseLastResponse
		}
		return nil
	}
	client := github.NewClient(&httpClient).WithAuthToken(token)
	if g.session.apiURL != "" {
		client.BaseURL, err = url.Parse(g.session.apiURL)
		if err != nil {
			return nil, err
		}
	}
	return client, nil
}

type githubAppToken struct {
	AccessToken  string    `json:"access_token"`
	RefreshToken string    `json:"refresh_token,omitempty"`
	ExpiresAt    time.Time `json:"expires_at,omitempty"`
}

func (s *githubAppSession) credentialStoreName() string {
	if s.oauthApp {
		return githubOAuthKeyring
	}
	return githubAppKeyring
}

func (s *githubAppSession) loadToken() (githubAppToken, error) {
	if s.clientID == "" {
		return githubAppToken{}, errGitHubAuthRequired
	}
	githubAppKeyringMu.Lock()
	secret, err := keyring.Get(s.credentialStoreName(), s.clientID)
	githubAppKeyringMu.Unlock()
	if errors.Is(err, keyring.ErrNotFound) {
		return githubAppToken{}, errGitHubAuthRequired
	}
	if err != nil {
		return githubAppToken{}, errGitHubKeyring
	}
	var token githubAppToken
	if json.Unmarshal([]byte(secret), &token) != nil || !validGitHubToken(token.AccessToken) {
		return githubAppToken{}, errGitHubAuthRequired
	}
	return token, nil
}

func (s *githubAppSession) saveToken(token githubAppToken) error {
	githubAppKeyringMu.Lock()
	defer githubAppKeyringMu.Unlock()
	encoded, err := json.Marshal(token)
	if err != nil || keyring.Set(s.credentialStoreName(), s.clientID, string(encoded)) != nil {
		return errGitHubKeyring
	}
	return nil
}

func validGitHubToken(token string) bool {
	return token != "" && !strings.ContainsAny(token, " \t\r\n\x00")
}

func (s *githubAppSession) lockToken(ctx context.Context) (func(), error) {
	if s.lockPath == "" { // Tests inject a private, in-memory credential store.
		return func() {}, nil
	}
	clock := time.NewTicker(50 * time.Millisecond)
	defer clock.Stop()
	for {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		unlock, err := acquirePreviewFileLock(s.lockPath, true, false)
		if err == nil {
			return unlock, nil
		}
		if !previewLockBusy(err) {
			return nil, errGitHubKeyring
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-clock.C:
		}
	}
}

func (s *githubAppSession) accessToken(ctx context.Context) (string, error) {
	token, err := s.loadToken()
	if err != nil || token.usable() {
		return token.AccessToken, err
	}
	unlock, err := s.lockToken(ctx)
	if err != nil {
		return "", err
	}
	defer unlock()

	token, err = s.loadToken()
	if err != nil || token.usable() {
		return token.AccessToken, err
	}
	if !validGitHubToken(token.RefreshToken) {
		return "", errGitHubAuthRequired
	}
	var reply githubOAuthTokenReply
	err = s.postForm(ctx, "/login/oauth/access_token", url.Values{
		"client_id":     {s.clientID},
		"grant_type":    {"refresh_token"},
		"refresh_token": {token.RefreshToken},
	}, &reply)
	if err != nil {
		return "", err
	}
	switch reply.Error {
	case "bad_refresh_token", "invalid_grant", "expired_token":
		return "", errGitHubAuthRequired
	case "":
	default:
		return "", errGitHubOAuthReply
	}
	token, err = reply.token(s.oauthApp)
	if errors.Is(err, errGitHubOAuthScopes) {
		return "", errGitHubAuthRequired
	}
	if err != nil {
		return "", err
	}
	if err := s.saveToken(token); err != nil {
		return "", err
	}
	return token.AccessToken, nil
}

func (t githubAppToken) usable() bool {
	return t.ExpiresAt.IsZero() || time.Until(t.ExpiresAt) > time.Minute
}

type githubOAuthTokenReply struct {
	AccessToken  string `json:"access_token"`
	RefreshToken string `json:"refresh_token"`
	ExpiresIn    int    `json:"expires_in"`
	Scope        string `json:"scope"`
	Interval     int    `json:"interval"`
	Error        string `json:"error"`
}

func (r githubOAuthTokenReply) token(oauthApp bool) (githubAppToken, error) {
	if !validGitHubToken(r.AccessToken) || !validGitHubToken(r.RefreshToken) || r.ExpiresIn <= 0 {
		return githubAppToken{}, errGitHubOAuthReply
	}
	if oauthApp && !hasGitHubOAuthScopes(r.Scope) {
		return githubAppToken{}, errGitHubOAuthScopes
	}
	return githubAppToken{
		AccessToken: r.AccessToken, RefreshToken: r.RefreshToken,
		ExpiresAt: time.Now().Add(time.Duration(r.ExpiresIn) * time.Second),
	}, nil
}

func hasGitHubOAuthScopes(value string) bool {
	var repo, org bool
	for _, scope := range strings.FieldsFunc(value, func(r rune) bool { return r == ',' || unicode.IsSpace(r) }) {
		switch scope {
		case "repo":
			repo = true
		case "read:org", "write:org", "admin:org", "user":
			org = true
		}
	}
	return repo && org
}

func (s *githubAppSession) postForm(ctx context.Context, path string, form url.Values, result any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.oauthURL+path, strings.NewReader(form.Encode()))
	if err != nil {
		return errGitHubOAuthReply
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	// OAuth POST bodies carry device or refresh tokens. Block all redirects.
	client := *s.httpClient
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	// OAuth errors can be structured JSON on a 4xx response. A redirect or
	// server error is a transport failure, regardless of its response body.
	if resp.StatusCode >= 500 || resp.StatusCode >= 300 && resp.StatusCode < 400 {
		return errGitHubOAuthReply
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 64*1024)).Decode(result); err != nil {
		return errGitHubOAuthReply
	}
	return nil
}

func (g *GitHubService) GetAuthenticatedUser() GitHubAuthenticatedUserResult {
	ctx, cancel := g.githubAuthContext()
	defer cancel()
	client, err := g.githubClient(ctx)
	if err == nil {
		var user *github.User
		user, _, err = client.Users.Get(ctx, "")
		if err == nil && user.GetLogin() != "" && user.GetID() > 0 {
			return GitHubAuthenticatedUserResult{Success: true, User: GitHubAuthenticatedUser{
				Login: user.GetLogin(), ID: strconv.FormatInt(user.GetID(), 10), Type: user.GetType(), Name: user.GetName(),
			}}
		}
		if err == nil {
			err = errGitHubOAuthReply
		}
	}
	if errors.Is(err, errGitHubKeyring) {
		return GitHubAuthenticatedUserResult{Error: "Unlock your system credential store, then try again.", ErrorCode: GitHubChangeRequestErrorInternal}
	}
	message, code := githubChangeRequestAPIError(err)
	return GitHubAuthenticatedUserResult{Error: message, ErrorCode: code}
}

func (g *GitHubService) AuthStatus() GitHubAuthStatus {
	viewer := g.GetAuthenticatedUser()
	status := GitHubAuthStatus{
		Host: githubHost, LoggedIn: viewer.Success, Username: viewer.User.Login,
		AccountType: strings.ToLower(viewer.User.Type), Error: viewer.Error, ErrorCode: viewer.ErrorCode,
	}
	if viewer.Success {
		status.Protocol = "https"
		// Custom builds can sign in to a different registration. Direct only
		// the official registration's users to its installation page.
		if !g.session.oauthApp && g.session.clientID == iofabrikGitHubClientID {
			status.RepositoryAccessURL = iofabrikGitHubInstallURL
		}
	}
	return status
}

func (g *GitHubService) AuthLogout() GitHubAuthResult {
	g.authMu.Lock()
	defer g.authMu.Unlock()
	if g.authAttempt != nil {
		g.authAttempt.cancel()
		g.authAttempt = nil
	}
	if g.session.clientID == "" {
		return GitHubAuthResult{Success: true}
	}
	ctx, cancel := g.githubAuthContext()
	defer cancel()
	unlock, err := g.session.lockToken(ctx)
	if err == nil {
		defer unlock()
		githubAppKeyringMu.Lock()
		err = keyring.Delete(g.session.credentialStoreName(), g.session.clientID)
		githubAppKeyringMu.Unlock()
	}
	if err != nil && !errors.Is(err, keyring.ErrNotFound) {
		return GitHubAuthResult{Error: "GitHub could not be disconnected. Unlock your system credential store, then try again."}
	}
	return GitHubAuthResult{Success: true}
}
