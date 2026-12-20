package services

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/url"
	"strings"

	"github.com/google/go-github/v93/github"
)

const changeRequestListLimit = 100

// Use GraphQL for GitHub's authoritative review decision and merge state.
const changeRequestFields = `
	number title body url state isDraft
	author { login ... on User { name } }
	headRefName headRefOid baseRefName baseRefOid
	reviewDecision mergeStateStatus isCrossRepository createdAt updatedAt
`

const changeRequestPageQuery = `
query ChangeRequestPage($owner: String!, $name: String!, $limit: Int!, $head: String, $after: String) {
	repository(owner: $owner, name: $name) {
		pullRequests(first: $limit, states: [OPEN], headRefName: $head, after: $after, orderBy: {field: CREATED_AT, direction: DESC}) {
			nodes { ` + changeRequestFields + ` }
			pageInfo { hasNextPage endCursor }
		}
	}
}`

const changeRequestDetailQuery = `
query ChangeRequestDetail($owner: String!, $name: String!, $number: Int!) {
	repository(owner: $owner, name: $name) {
		pullRequest(number: $number) {
			` + changeRequestFields + `
			changedFiles
			reviewRequests(first: 100) {
				nodes {
					requestedReviewer {
						... on User { login name }
						... on Bot { login }
						... on Mannequin { login }
						... on Team { login: slug name }
					}
				}
			}
		}
	}
}`

type changeRequestPage struct {
	Nodes    []*GitHubChangeRequest
	PageInfo struct {
		HasNextPage bool
		EndCursor   string
	}
}

type githubGraphQLError struct {
	Type string `json:"type"`
}

func (e githubGraphQLError) Error() string {
	return "GitHub GraphQL request failed"
}

func queryGitHubGraphQL(ctx context.Context, client *github.Client, query string, variables map[string]any, result any) error {
	request, err := client.NewRequest(ctx, http.MethodPost, "graphql", map[string]any{
		"query": query, "variables": variables,
	})
	if err != nil {
		return err
	}
	response := struct {
		Data   any
		Errors []githubGraphQLError
	}{Data: result}
	if _, err := client.Do(request, &response); err != nil {
		return err
	}
	if len(response.Errors) > 0 {
		return response.Errors[0]
	}
	return nil
}

// GetChangeRequestRepository verifies that origin points directly at a
// github.com repository and returns its authoritative GitHub metadata.
func (g *GitHubService) GetChangeRequestRepository(repoPath string) GitHubChangeRequestRepositoryResult {
	ctx, cancel := g.githubAuthContext()
	defer cancel()
	_, result := g.changeRequestRepository(ctx, repoPath)
	return result
}

// changeRequestRepository resolves GitHub's canonical name once per operation.
func (g *GitHubService) changeRequestRepository(ctx context.Context, repoPath string) (*github.Client, GitHubChangeRequestRepositoryResult) {
	remoteURL, err := (&GitService{runner: g.runner}).OriginRemoteURL(repoPath)
	if err != nil {
		return nil, GitHubChangeRequestRepositoryResult{
			Error:     "This project needs an origin GitHub connection before Change Requests are available.",
			ErrorCode: GitHubChangeRequestErrorOriginMissing,
		}
	}

	host, isGitHubRemote := changeRequestRemoteHost(remoteURL)
	if !isGitHubRemote {
		return nil, GitHubChangeRequestRepositoryResult{
			Error:     "Change Requests are currently available only for GitHub-connected projects.",
			ErrorCode: GitHubChangeRequestErrorOriginNotGitHub,
		}
	}
	if host != "github.com" {
		return nil, GitHubChangeRequestRepositoryResult{
			Error:     "Change Requests currently support github.com projects only.",
			ErrorCode: GitHubChangeRequestErrorHostUnsupported,
		}
	}

	owner, name, ok := strings.Cut(originGitHubRepository(remoteURL), "/")
	if !ok {
		return nil, GitHubChangeRequestRepositoryResult{
			Error:     "Check this project's origin GitHub connection and try again.",
			ErrorCode: GitHubChangeRequestErrorRepositoryUnresolved,
		}
	}
	client, err := g.githubClient(ctx)
	if err != nil {
		message, code := githubChangeRequestAPIError(err)
		return nil, GitHubChangeRequestRepositoryResult{Error: message, ErrorCode: code}
	}
	repository, response, err := client.Repositories.Get(ctx, owner, name)
	if (response != nil && response.StatusCode == http.StatusNotFound) || (err == nil && !validGitHubRepositoryName(repository.GetFullName())) {
		return nil, GitHubChangeRequestRepositoryResult{
			Error:     "GitHub could not identify this project's primary repository. Check the project's connection and the app's repository access.",
			ErrorCode: GitHubChangeRequestErrorRepositoryUnresolved,
		}
	}
	if err != nil {
		message, code := githubChangeRequestAPIError(err)
		return nil, GitHubChangeRequestRepositoryResult{Error: message, ErrorCode: code}
	}
	return client, GitHubChangeRequestRepositoryResult{
		Success: true,
		Repository: GitHubChangeRequestRepository{
			NameWithOwner: repository.GetFullName(),
			DefaultBranch: repository.GetDefaultBranch(),
			URL:           repository.GetHTMLURL(),
		},
	}
}

func validGitHubRepositoryName(fullName string) bool {
	owner, name, ok := strings.Cut(fullName, "/")
	return ok && isValidGitHubOwner(owner) && isValidGitHubRepoName(name)
}

func listOpenChangeRequestPage(ctx context.Context, client *github.Client, repository, branch, cursor string) (changeRequestPage, error) {
	owner, name, _ := strings.Cut(repository, "/")
	variables := map[string]any{"owner": owner, "name": name, "limit": changeRequestListLimit}
	if branch != "" {
		variables["head"] = branch
	}
	if cursor != "" {
		variables["after"] = cursor
	}
	var response struct {
		Repository *struct {
			PullRequests *changeRequestPage
		}
	}
	if err := queryGitHubGraphQL(ctx, client, changeRequestPageQuery, variables, &response); err != nil {
		return changeRequestPage{}, err
	}
	if response.Repository == nil || response.Repository.PullRequests == nil {
		return changeRequestPage{}, errors.New("missing GitHub pull request connection")
	}
	return *response.Repository.PullRequests, nil
}

// ListChangeRequests loads the first page of supported open requests for the
// primary GitHub repository. External requests are deliberately omitted.
func (g *GitHubService) ListChangeRequests(repoPath string) GitHubChangeRequestListResult {
	ctx, cancel := g.githubAuthContext()
	defer cancel()
	client, repository := g.changeRequestRepository(ctx, repoPath)
	result := GitHubChangeRequestListResult{ChangeRequests: []GitHubChangeRequest{}}
	if !repository.Success {
		result.Error, result.ErrorCode = repository.Error, repository.ErrorCode
		return result
	}
	page, err := listOpenChangeRequestPage(ctx, client, repository.Repository.NameWithOwner, "", "")
	if err != nil {
		result.Error, result.ErrorCode = githubChangeRequestAPIError(err)
		return result
	}
	for _, request := range page.Nodes {
		if request == nil {
			continue
		}
		if request.IsCrossRepository {
			result.OmittedExternalCount++
			continue
		}
		request.Reviewers = []GitHubChangeReviewer{}
		result.ChangeRequests = append(result.ChangeRequests, *request)
	}
	result.Success = true
	result.Repository = repository.Repository
	result.MayHaveMore = page.PageInfo.HasNextPage
	return result
}

// GetChangeRequest loads the full review metadata required by the detail view.
func (g *GitHubService) GetChangeRequest(repoPath string, number int) GitHubChangeRequestDetailResult {
	ctx, cancel := g.githubAuthContext()
	defer cancel()
	client, repository := g.changeRequestRepository(ctx, repoPath)
	if !repository.Success {
		return GitHubChangeRequestDetailResult{Error: repository.Error, ErrorCode: repository.ErrorCode}
	}
	return getChangeRequestDetail(ctx, client, repository.Repository.NameWithOwner, number)
}

func getChangeRequestDetail(ctx context.Context, client *github.Client, repository string, number int) GitHubChangeRequestDetailResult {
	owner, name, _ := strings.Cut(repository, "/")
	variables := map[string]any{"owner": owner, "name": name, "number": number}
	var response struct {
		Repository *struct {
			PullRequest *struct {
				GitHubChangeRequest
				ChangedFiles   int
				ReviewRequests struct {
					Nodes []struct {
						RequestedReviewer *GitHubChangeReviewer
					}
				}
			}
		}
	}
	if err := queryGitHubGraphQL(ctx, client, changeRequestDetailQuery, variables, &response); err != nil {
		message, code := githubChangeRequestAPIError(err)
		return GitHubChangeRequestDetailResult{Error: message, ErrorCode: code}
	}
	if response.Repository == nil || response.Repository.PullRequest == nil || response.Repository.PullRequest.Number != number || number <= 0 {
		return GitHubChangeRequestDetailResult{
			Error:     "GitHub did not return this Change Request. Refresh and try again.",
			ErrorCode: GitHubChangeRequestErrorInternal,
		}
	}

	raw := response.Repository.PullRequest
	detail := raw.GitHubChangeRequest
	detail.Reviewers = make([]GitHubChangeReviewer, 0, len(raw.ReviewRequests.Nodes))
	for _, review := range raw.ReviewRequests.Nodes {
		if review.RequestedReviewer != nil && review.RequestedReviewer.Login != "" {
			detail.Reviewers = append(detail.Reviewers, *review.RequestedReviewer)
		}
	}
	return GitHubChangeRequestDetailResult{Success: true, ChangeRequest: detail, TotalFiles: raw.ChangedFiles}
}

// ListChangeRequestFiles follows every page and compares the result with
// GitHub's reported count so the caller can detect the API's 3,000-file cap.
func (g *GitHubService) ListChangeRequestFiles(repoPath string, number int) GitHubChangeRequestFilesResult {
	ctx, cancel := g.githubAuthContext()
	defer cancel()
	client, repository := g.changeRequestRepository(ctx, repoPath)
	result := GitHubChangeRequestFilesResult{Files: []GitHubChangeRequestFile{}}
	if !repository.Success {
		result.Error, result.ErrorCode = repository.Error, repository.ErrorCode
		return result
	}

	owner, name, _ := strings.Cut(repository.Repository.NameWithOwner, "/")
	pull, _, err := client.PullRequests.Get(ctx, owner, name, number)
	if err != nil {
		result.Error, result.ErrorCode = githubChangeRequestAPIError(err)
		return result
	}
	if pull.ChangedFiles == nil {
		result.Error = "GitHub did not return the Change Request file count. Refresh and try again."
		result.ErrorCode = GitHubChangeRequestErrorInternal
		return result
	}
	result.TotalFiles = pull.GetChangedFiles()
	options := &github.ListOptions{PerPage: 100}
	for {
		files, page, err := client.PullRequests.ListFiles(ctx, owner, name, number, options)
		if err != nil {
			result.Error, result.ErrorCode = githubChangeRequestAPIError(err)
			result.Files = []GitHubChangeRequestFile{}
			return result
		}
		for _, file := range files {
			result.Files = append(result.Files, GitHubChangeRequestFile{
				Path:         file.GetFilename(),
				PreviousPath: file.GetPreviousFilename(),
				Status:       file.GetStatus(),
				Additions:    file.GetAdditions(),
				Deletions:    file.GetDeletions(),
			})
		}
		if page.NextPage <= options.Page {
			break
		}
		options.Page = page.NextPage
	}
	result.Success = true
	result.IsTruncated = result.TotalFiles > len(result.Files)
	if result.IsTruncated {
		result.Message = "GitHub returned a partial Change Request file list"
		result.ErrorCode = GitHubChangeRequestErrorFilesTruncated
	}
	return result
}

// ListChangeRequestTargets returns the origin branches a Change Request may
// target and the repository default the create dialog should preselect. It
// reads directly from origin so stale local remote-tracking refs cannot appear.
func (g *GitHubService) ListChangeRequestTargets(repoPath string) GitHubChangeRequestTargetsResult {
	repositoryResult := g.GetChangeRequestRepository(repoPath)
	if !repositoryResult.Success {
		return GitHubChangeRequestTargetsResult{
			Branches:  []GitHubChangeRequestBranch{},
			Error:     repositoryResult.Error,
			ErrorCode: repositoryResult.ErrorCode,
		}
	}

	remoteBranches, err := NewGitService().OriginRemoteBranches(repoPath)
	if err != nil {
		return GitHubChangeRequestTargetsResult{
			Branches:  []GitHubChangeRequestBranch{},
			Error:     "IOFabrik could not read the project's GitHub branches.",
			ErrorCode: GitHubChangeRequestErrorInternal,
		}
	}

	identity := (&RepositorySettingsService{runner: g.runner}).GetProjectDefaultBranch(repoPath)
	defaultBranch := ""
	if identity.Identity == ProjectDefaultKnown {
		for _, branch := range remoteBranches {
			if branch.Name == identity.EffectiveBranch {
				defaultBranch = branch.Name
				break
			}
		}
	}
	branches := make([]GitHubChangeRequestBranch, 0, len(remoteBranches))
	for _, branch := range remoteBranches {
		branches = append(branches, GitHubChangeRequestBranch{
			Name:      branch.Name,
			IsDefault: branch.Name == defaultBranch,
		})
	}

	return GitHubChangeRequestTargetsResult{
		Success:       true,
		Branches:      branches,
		DefaultBranch: defaultBranch,
	}
}

// FindOpenChangeRequestForBranch looks up an open same-repository request for
// the exact source branch. A fork can use the same branch name, so continue
// searching if every result on a page is external.
func (g *GitHubService) FindOpenChangeRequestForBranch(repoPath string, sourceBranch string) GitHubFindChangeRequestResult {
	sourceBranch = strings.TrimSpace(sourceBranch)
	if sourceBranch == "" {
		return GitHubFindChangeRequestResult{
			Error:     "A source branch is required to look up existing Change Requests.",
			ErrorCode: GitHubChangeRequestErrorInternal,
		}
	}
	ctx, cancel := g.githubAuthContext()
	defer cancel()
	client, repository := g.changeRequestRepository(ctx, repoPath)
	if !repository.Success {
		return GitHubFindChangeRequestResult{Error: repository.Error, ErrorCode: repository.ErrorCode}
	}
	return findOpenChangeRequest(ctx, client, repository.Repository.NameWithOwner, sourceBranch)
}

func findOpenChangeRequest(ctx context.Context, client *github.Client, repository, sourceBranch string) GitHubFindChangeRequestResult {
	cursor := ""
	for {
		page, err := listOpenChangeRequestPage(ctx, client, repository, sourceBranch, cursor)
		if err != nil {
			message, code := githubChangeRequestAPIError(err)
			return GitHubFindChangeRequestResult{Error: message, ErrorCode: code}
		}
		for _, request := range page.Nodes {
			if request != nil && !request.IsCrossRepository && request.HeadRefName == sourceBranch {
				request.Reviewers = []GitHubChangeReviewer{}
				return GitHubFindChangeRequestResult{Success: true, Found: true, ChangeRequest: *request}
			}
		}
		if !page.PageInfo.HasNextPage {
			return GitHubFindChangeRequestResult{Success: true}
		}
		if page.PageInfo.EndCursor == "" || page.PageInfo.EndCursor == cursor {
			return GitHubFindChangeRequestResult{
				Error:     "GitHub did not return all open Change Requests. Refresh and try again.",
				ErrorCode: GitHubChangeRequestErrorInternal,
			}
		}
		cursor = page.PageInfo.EndCursor
	}
}

// CreateChangeRequest opens a Change Request for a pushed, fully synced source
// branch after every preflight check passes. It never pushes implicitly and
// never retries: a duplicate routes the caller to the existing request instead.
func (g *GitHubService) CreateChangeRequest(repoPath string, options GitHubCreateChangeRequestOptions) (createResult GitHubCreateChangeRequestResult) {
	done := LogMethod("GitHubService.CreateChangeRequest", map[string]interface{}{
		"repoPath":     repoPath,
		"sourceBranch": options.SourceBranch,
		"targetBranch": options.TargetBranch,
	})
	defer func() { done(createResult, nil) }()

	title := strings.TrimSpace(options.Title)
	body := strings.TrimSpace(options.Body)
	sourceBranch := strings.TrimSpace(options.SourceBranch)
	targetBranch := strings.TrimSpace(options.TargetBranch)

	if title == "" {
		return GitHubCreateChangeRequestResult{
			Error:     "A title is required to create a Change Request.",
			ErrorCode: GitHubChangeRequestErrorInternal,
		}
	}
	if sourceBranch == "" {
		return GitHubCreateChangeRequestResult{
			Error:     "A source branch is required to create a Change Request.",
			ErrorCode: GitHubChangeRequestErrorInternal,
		}
	}
	if targetBranch == "" {
		return GitHubCreateChangeRequestResult{
			Error:     "A target branch is required to create a Change Request.",
			ErrorCode: GitHubChangeRequestErrorInternal,
		}
	}
	if sourceBranch == targetBranch {
		return GitHubCreateChangeRequestResult{
			Error:     "The source and target branch must be different.",
			ErrorCode: GitHubChangeRequestErrorInternal,
		}
	}

	ctx, cancel := g.githubAuthContext()
	defer cancel()
	client, repositoryResult := g.changeRequestRepository(ctx, repoPath)
	if !repositoryResult.Success {
		return GitHubCreateChangeRequestResult{
			Error:     repositoryResult.Error,
			ErrorCode: repositoryResult.ErrorCode,
		}
	}

	// Acquire the backend per-repository lock so RepositorySettingsService
	// timers cannot advance the branch between the sync check and creation.
	unlock := lockChangeRequestRepo(repoPath)
	defer unlock()

	// Re-verify the branch is fully synced immediately before creation rather
	// than trusting the state that existed when the dialog opened.
	if code, message, ok := g.verifyBranchSyncedForChangeRequest(repoPath, sourceBranch); !ok {
		return GitHubCreateChangeRequestResult{Error: message, ErrorCode: code}
	}

	if !g.runner.RunGit(repoPath, "check-ref-format", "refs/heads/"+targetBranch).Success {
		return GitHubCreateChangeRequestResult{Error: "Choose a valid destination branch.", ErrorCode: GitHubChangeRequestErrorTargetUnavailable}
	}
	targets, err := NewGitService().OriginRemoteBranches(repoPath)
	if err != nil {
		return GitHubCreateChangeRequestResult{Error: "The destination could not be checked. Refresh branches and try again.", ErrorCode: GitHubChangeRequestErrorTargetUnavailable}
	}
	validTarget := false
	for _, target := range targets {
		if target.Name == targetBranch {
			validTarget = true
			break
		}
	}
	if !validTarget {
		return GitHubCreateChangeRequestResult{Error: "The selected destination is no longer available. Refresh branches and choose a destination.", ErrorCode: GitHubChangeRequestErrorTargetUnavailable}
	}

	// Check for an open Change Request before creating one.
	repository := repositoryResult.Repository.NameWithOwner
	existing := findOpenChangeRequest(ctx, client, repository, sourceBranch)
	if !existing.Success {
		return GitHubCreateChangeRequestResult{Error: existing.Error, ErrorCode: existing.ErrorCode}
	}
	if existing.Found {
		return duplicateChangeRequest(existing.ChangeRequest)
	}

	owner, name, _ := strings.Cut(repository, "/")
	created, response, err := client.PullRequests.Create(ctx, owner, name, github.CreatePullRequest{
		Title: &title,
		Head:  sourceBranch,
		Base:  targetBranch,
		Body:  &body,
	})
	if err != nil {
		if response != nil && response.StatusCode == http.StatusUnprocessableEntity {
			// A duplicate can race preflight. Look it up once and never retry creation.
			discovered := findOpenChangeRequest(ctx, client, repository, sourceBranch)
			if discovered.Success && discovered.Found {
				return duplicateChangeRequest(discovered.ChangeRequest)
			}
			return GitHubCreateChangeRequestResult{
				Error:     "GitHub rejected the Change Request. Check that the source has changes to review and try again.",
				ErrorCode: GitHubChangeRequestErrorInternal,
			}
		}
		message, code := githubChangeRequestAPIError(err)
		return GitHubCreateChangeRequestResult{Error: message, ErrorCode: code}
	}

	// Keep the link and submitted details available while Reviews retries
	// a failed detail read.
	result := GitHubCreateChangeRequestResult{
		Success: true, URL: created.GetHTMLURL(), Message: "Change Request created.",
		ChangeRequest: GitHubChangeRequest{
			Number: created.GetNumber(), URL: created.GetHTMLURL(), Title: title, Body: body,
			HeadRefName: sourceBranch, BaseRefName: targetBranch,
		},
	}
	if result.ChangeRequest.Number > 0 {
		detail := getChangeRequestDetail(ctx, client, repository, result.ChangeRequest.Number)
		if detail.Success && detail.ChangeRequest.URL != "" {
			result.ChangeRequest = detail.ChangeRequest
			result.URL = detail.ChangeRequest.URL
		}
	}
	return result
}

func duplicateChangeRequest(request GitHubChangeRequest) GitHubCreateChangeRequestResult {
	return GitHubCreateChangeRequestResult{
		Success:       true,
		IsDuplicate:   true,
		ChangeRequest: request,
		URL:           request.URL,
		Message:       "An open Change Request already exists for this branch.",
		ErrorCode:     GitHubChangeRequestErrorDuplicateRequest,
	}
}

// verifyBranchSyncedForChangeRequest enforces the release's synced-branch rule:
// a clean working tree and index, a branch that tracks its same-named origin
// branch, and a local head that equals the origin head with no ahead or behind
// commits. The origin head is read with ls-remote so no local ref is mutated.
func (g *GitHubService) verifyBranchSyncedForChangeRequest(repoPath string, branch string) (GitHubChangeRequestErrorCode, string, bool) {
	gitSvc := NewGitService()

	hasChanges, err := gitSvc.HasChanges(repoPath)
	if err != nil {
		return GitHubChangeRequestErrorInternal, "IOFabrik could not read this project's status.", false
	}
	if hasChanges {
		return GitHubChangeRequestErrorBranchNotSynced,
			"Save and sync your changes before creating a Change Request.", false
	}

	if _, ok := gitSvc.OriginTrackingUpstream(repoPath, branch); !ok {
		return GitHubChangeRequestErrorBranchNotSynced,
			"Publish this branch to GitHub before creating a Change Request.", false
	}

	remoteResult := g.runner.forGitOperation().RunGit(repoPath, "ls-remote", "origin", "refs/heads/"+branch)
	if !remoteResult.Success {
		return GitHubChangeRequestErrorBranchNotSynced,
			"IOFabrik could not confirm this branch on GitHub. Sync and retry.", false
	}
	remoteFields := strings.Fields(trimOutput(remoteResult.Stdout))
	if len(remoteFields) < 1 || remoteFields[0] == "" {
		return GitHubChangeRequestErrorBranchNotSynced,
			"Publish this branch to GitHub before creating a Change Request.", false
	}
	remoteOID := remoteFields[0]

	localResult := g.runner.RunGit(repoPath, "rev-parse", "--verify", "refs/heads/"+branch)
	if !localResult.Success {
		return GitHubChangeRequestErrorBranchNotSynced,
			"IOFabrik could not read this branch locally.", false
	}
	localOID := trimOutput(localResult.Stdout)

	if !strings.EqualFold(localOID, remoteOID) {
		return GitHubChangeRequestErrorBranchNotSynced,
			"Sync this branch with GitHub before creating a Change Request.", false
	}
	return "", "", true
}

func changeRequestRemoteHost(remoteURL string) (host string, isGitHubRemote bool) {
	remoteURL = strings.TrimSpace(remoteURL)
	if strings.HasPrefix(remoteURL, "git@") {
		remoteURL = "ssh://" + strings.Replace(remoteURL, ":", "/", 1)
	}
	parsed, err := url.Parse(remoteURL)
	if err != nil || parsed.Hostname() == "" {
		return "", false
	}
	host = strings.ToLower(parsed.Hostname())
	return host, host == "github.com" || strings.HasPrefix(host, "github.")
}

func githubChangeRequestAPIError(err error) (string, GitHubChangeRequestErrorCode) {
	var rateLimit *github.RateLimitError
	var abuseLimit *github.AbuseRateLimitError
	var apiError *github.ErrorResponse
	var graphError githubGraphQLError
	var netError net.Error
	switch {
	case errors.Is(err, errGitHubAuthRequired):
		return "Connect to GitHub and try again.", GitHubChangeRequestErrorAuthRequired
	case errors.As(err, &rateLimit), errors.As(err, &abuseLimit):
		return "GitHub is limiting requests. Wait and try again.", GitHubChangeRequestErrorRateLimited
	case errors.As(err, &apiError) && apiError.Response != nil:
		switch apiError.Response.StatusCode {
		case http.StatusUnauthorized:
			return "Connect to GitHub and try again.", GitHubChangeRequestErrorAuthRequired
		case http.StatusForbidden:
			return "GitHub denied access. Check your account and the app's repository access.", GitHubChangeRequestErrorPermissionDenied
		case http.StatusTooManyRequests:
			return "GitHub is limiting requests. Wait and try again.", GitHubChangeRequestErrorRateLimited
		}
	case errors.As(err, &graphError):
		switch graphError.Type {
		case "FORBIDDEN":
			return "GitHub denied access. Check your account and the app's repository access.", GitHubChangeRequestErrorPermissionDenied
		case "RATE_LIMITED":
			return "GitHub is limiting requests. Wait and try again.", GitHubChangeRequestErrorRateLimited
		}
	case errors.Is(err, context.DeadlineExceeded), errors.As(err, &netError):
		return "Could not reach GitHub. Check your connection and try again.", GitHubChangeRequestErrorNetworkUnavailable
	}
	return "Could not complete the GitHub request. Try again.", GitHubChangeRequestErrorInternal
}
