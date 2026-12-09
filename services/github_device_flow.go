package services

import (
	"context"
	"errors"
	"net/url"
	"time"
)

const githubDeviceVerificationURL = "https://github.com/login/device"

type githubAuthAttempt struct {
	ctx    context.Context
	cancel context.CancelFunc
	ready  chan struct{}
	done   chan struct{}
	device GitHubDeviceFlowResult // Published by closing ready.
	result GitHubAuthResult       // Published by closing done.
}

type githubDeviceCodeReply struct {
	DeviceCode string `json:"device_code"`
	UserCode   string `json:"user_code"`
	ExpiresIn  int    `json:"expires_in"`
	Interval   int    `json:"interval"`
}

// AuthLoginStart requests a verification code. Concurrent starts share the
// active attempt, and GitHub is polled only at its specified interval.
func (g *GitHubService) AuthLoginStart() GitHubDeviceFlowResult {
	if g.session.clientID == "" {
		return GitHubDeviceFlowResult{Error: "This build does not support GitHub sign-in. Install a release with GitHub sign-in enabled."}
	}
	g.authMu.Lock()
	attempt := g.authAttempt
	if attempt != nil {
		select {
		case <-attempt.done:
			attempt = nil
		default:
		}
	}
	if attempt == nil {
		ctx, cancel := context.WithCancel(context.Background())
		attempt = &githubAuthAttempt{ctx: ctx, cancel: cancel, ready: make(chan struct{}), done: make(chan struct{})}
		g.authAttempt = attempt
		go g.runGitHubDeviceFlow(attempt)
	}
	g.authMu.Unlock()

	<-attempt.ready
	return attempt.device
}

// AuthLoginComplete reports the attempt result. It never issues another poll.
func (g *GitHubService) AuthLoginComplete() GitHubAuthResult {
	g.authMu.Lock()
	attempt := g.authAttempt
	g.authMu.Unlock()
	if attempt == nil {
		return GitHubAuthResult{Error: "Start GitHub sign-in to get a new verification code."}
	}
	select {
	case <-attempt.done:
		return attempt.result
	default:
		return GitHubAuthResult{Pending: true}
	}
}

func (g *GitHubService) AuthLoginCancel() GitHubAuthResult {
	g.authMu.Lock()
	attempt := g.authAttempt
	if attempt != nil {
		g.authAttempt = nil
		attempt.cancel()
	}
	g.authMu.Unlock()
	if attempt != nil {
		<-attempt.done
	}
	return GitHubAuthResult{Success: true}
}

func (g *GitHubService) runGitHubDeviceFlow(attempt *githubAuthAttempt) {
	defer attempt.cancel()
	var code githubDeviceCodeReply
	scope := "offline_access"
	if g.session.oauthApp {
		scope = "repo read:org offline_access"
	}
	ctx, cancel := context.WithTimeout(attempt.ctx, githubRequestTimeout)
	err := g.session.postForm(ctx, "/login/device/code", url.Values{
		"client_id": {g.session.clientID}, "scope": {scope},
	}, &code)
	cancel()
	g.authMu.Lock()
	cancelled := attempt.ctx.Err() != nil || g.authAttempt != attempt
	if err != nil || code.DeviceCode == "" || code.UserCode == "" || code.ExpiresIn <= 0 || code.Interval < 0 || cancelled {
		attempt.device = GitHubDeviceFlowResult{
			Error: "GitHub could not send a verification code. Check your connection and try again.",
		}
		if cancelled {
			attempt.device = GitHubDeviceFlowResult{Cancelled: true}
		}
		attempt.result = GitHubAuthResult{Error: attempt.device.Error}
		close(attempt.done)
		close(attempt.ready)
		g.authMu.Unlock()
		return
	}

	attempt.device = GitHubDeviceFlowResult{Success: true, UserCode: code.UserCode, VerificationURL: githubDeviceVerificationURL}
	close(attempt.ready)
	g.authMu.Unlock()
	defer close(attempt.done)
	ctx, cancel = context.WithTimeout(attempt.ctx, time.Duration(code.ExpiresIn)*time.Second)
	defer cancel()
	attempt.result = g.finishGitHubDeviceFlow(ctx, attempt, code)
}

func (g *GitHubService) finishGitHubDeviceFlow(ctx context.Context, attempt *githubAuthAttempt, code githubDeviceCodeReply) GitHubAuthResult {
	interval := time.Duration(code.Interval) * time.Second
	if interval == 0 {
		interval = 5 * time.Second
	}
	form := url.Values{
		"client_id":   {g.session.clientID},
		"device_code": {code.DeviceCode},
		"grant_type":  {"urn:ietf:params:oauth:grant-type:device_code"},
	}
	timer := time.NewTimer(interval)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return githubDeviceContextResult(ctx.Err())
		case <-timer.C:
		}
		var reply githubOAuthTokenReply
		if err := g.session.postForm(ctx, "/login/oauth/access_token", form, &reply); err != nil {
			if ctx.Err() != nil {
				return githubDeviceContextResult(ctx.Err())
			}
			return GitHubAuthResult{Error: "GitHub sign-in could not finish. Check your connection and try again."}
		}
		switch reply.Error {
		case "authorization_pending":
		case "slow_down":
			interval = max(interval+5*time.Second, time.Duration(reply.Interval)*time.Second)
		case "expired_token":
			return githubDeviceContextResult(context.DeadlineExceeded)
		case "access_denied":
			return GitHubAuthResult{Error: "GitHub sign-in was declined. Connect again to get a new code."}
		case "":
			token, err := reply.token(g.session.oauthApp)
			if err == nil {
				return g.acceptGitHubDeviceToken(ctx, attempt, token)
			}
			if errors.Is(err, errGitHubOAuthScopes) {
				return GitHubAuthResult{Error: "Connect to GitHub again and approve repository and organization access."}
			}
			fallthrough
		default:
			return GitHubAuthResult{Error: "GitHub sign-in could not finish. Try connecting again."}
		}
		timer.Reset(interval)
	}
}

func githubDeviceContextResult(err error) GitHubAuthResult {
	if errors.Is(err, context.DeadlineExceeded) {
		return GitHubAuthResult{Error: "The GitHub verification code expired. Connect again to get a new code."}
	}
	return GitHubAuthResult{Error: "GitHub sign-in was cancelled."}
}

func (g *GitHubService) acceptGitHubDeviceToken(ctx context.Context, attempt *githubAuthAttempt, token githubAppToken) GitHubAuthResult {
	g.authMu.Lock()
	defer g.authMu.Unlock()
	if g.authAttempt != attempt || ctx.Err() != nil {
		return githubDeviceContextResult(ctx.Err())
	}
	unlock, err := g.session.lockToken(ctx)
	if err == nil {
		defer unlock()
		err = g.session.saveToken(token)
	}
	if err != nil {
		return GitHubAuthResult{Error: "GitHub credentials could not be saved. Unlock your system credential store, then connect again."}
	}
	return GitHubAuthResult{Success: true}
}
