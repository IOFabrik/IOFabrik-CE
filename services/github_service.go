package services

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/google/go-github/v84/github"
)

// Types
// ============================================================================

// GitHubAuthStatus represents the authentication status for GitHub
type GitHubAuthStatus struct {
	LoggedIn            bool                         `json:"loggedIn"`
	RepositoryAccessURL string                       `json:"repositoryAccessUrl,omitempty"`
	Username            string                       `json:"username,omitempty"`
	AccountType         string                       `json:"accountType,omitempty"` // "user" or "org"
	Protocol            string                       `json:"protocol,omitempty"`    // "https" or "ssh"
	Host                string                       `json:"host,omitempty"`        // e.g., "github.com"
	Error               string                       `json:"error,omitempty"`
	ErrorCode           GitHubChangeRequestErrorCode `json:"errorCode,omitempty"`
}

// GitHubChangeRequestErrorCode is the stable error contract for Change Requests.
type GitHubChangeRequestErrorCode string

const (
	GitHubChangeRequestErrorAuthRequired          GitHubChangeRequestErrorCode = "auth_required"
	GitHubChangeRequestErrorHostUnsupported       GitHubChangeRequestErrorCode = "host_unsupported"
	GitHubChangeRequestErrorOriginMissing         GitHubChangeRequestErrorCode = "origin_missing"
	GitHubChangeRequestErrorOriginNotGitHub       GitHubChangeRequestErrorCode = "origin_not_github"
	GitHubChangeRequestErrorRepositoryUnresolved  GitHubChangeRequestErrorCode = "repository_unresolved"
	GitHubChangeRequestErrorPermissionDenied      GitHubChangeRequestErrorCode = "permission_denied"
	GitHubChangeRequestErrorNetworkUnavailable    GitHubChangeRequestErrorCode = "network_unavailable"
	GitHubChangeRequestErrorRateLimited           GitHubChangeRequestErrorCode = "rate_limited"
	GitHubChangeRequestErrorBranchNotSynced       GitHubChangeRequestErrorCode = "branch_not_synced"
	GitHubChangeRequestErrorTargetUnavailable     GitHubChangeRequestErrorCode = "target_unavailable"
	GitHubChangeRequestErrorDuplicateRequest      GitHubChangeRequestErrorCode = "duplicate_request"
	GitHubChangeRequestErrorSnapshotUnavailable   GitHubChangeRequestErrorCode = "snapshot_unavailable"
	GitHubChangeRequestErrorSnapshotStale         GitHubChangeRequestErrorCode = "snapshot_stale"
	GitHubChangeRequestErrorSnapshotUnsupported   GitHubChangeRequestErrorCode = "snapshot_unsupported"
	GitHubChangeRequestErrorContentTooLarge       GitHubChangeRequestErrorCode = "content_too_large"
	GitHubChangeRequestErrorContentLFSUnavailable GitHubChangeRequestErrorCode = "content_lfs_unavailable"
	GitHubChangeRequestErrorFilesTruncated        GitHubChangeRequestErrorCode = "files_truncated"
	GitHubChangeRequestErrorInternal              GitHubChangeRequestErrorCode = "internal_error"
)

type GitHubChangeAuthor struct {
	Login string `json:"login"`
	Name  string `json:"name,omitempty"`
}

type GitHubChangeReviewer struct {
	Login string `json:"login"`
	Name  string `json:"name,omitempty"`
}

type GitHubChangeRequest struct {
	Number            int                    `json:"number"`
	Title             string                 `json:"title"`
	Body              string                 `json:"body,omitempty"`
	URL               string                 `json:"url"`
	State             string                 `json:"state"`
	IsDraft           bool                   `json:"isDraft"`
	Author            GitHubChangeAuthor     `json:"author"`
	HeadRefName       string                 `json:"headRefName"`
	HeadRefOID        string                 `json:"headRefOid"`
	BaseRefName       string                 `json:"baseRefName"`
	BaseRefOID        string                 `json:"baseRefOid"`
	ReviewDecision    string                 `json:"reviewDecision"`
	MergeStateStatus  string                 `json:"mergeStateStatus"`
	IsCrossRepository bool                   `json:"isCrossRepository"`
	CreatedAt         string                 `json:"createdAt"`
	UpdatedAt         string                 `json:"updatedAt"`
	Reviewers         []GitHubChangeReviewer `json:"reviewers"`
}

type GitHubChangeRequestFile struct {
	Path         string `json:"path"`
	PreviousPath string `json:"previousPath,omitempty"`
	Status       string `json:"status"`
	Additions    int    `json:"additions"`
	Deletions    int    `json:"deletions"`
}

type GitHubChangeRequestRepository struct {
	NameWithOwner string `json:"nameWithOwner"`
	DefaultBranch string `json:"defaultBranch"`
	URL           string `json:"url"`
}

type GitHubChangeRequestRepositoryResult struct {
	Success    bool                          `json:"success"`
	Repository GitHubChangeRequestRepository `json:"repository,omitempty"`
	Message    string                        `json:"message,omitempty"`
	Error      string                        `json:"error,omitempty"`
	ErrorCode  GitHubChangeRequestErrorCode  `json:"errorCode"`
}

type GitHubChangeRequestListResult struct {
	Success              bool                          `json:"success"`
	Repository           GitHubChangeRequestRepository `json:"repository,omitempty"`
	ChangeRequests       []GitHubChangeRequest         `json:"changeRequests"`
	OmittedExternalCount int                           `json:"omittedExternalCount"`
	MayHaveMore          bool                          `json:"mayHaveMore"`
	Message              string                        `json:"message,omitempty"`
	Error                string                        `json:"error,omitempty"`
	ErrorCode            GitHubChangeRequestErrorCode  `json:"errorCode"`
}

type GitHubAuthenticatedUser struct {
	Login string `json:"login"`
	ID    string `json:"id"`
	Type  string `json:"type"`
	Name  string `json:"name,omitempty"`
}

type GitHubAuthenticatedUserResult struct {
	Success   bool                         `json:"success"`
	User      GitHubAuthenticatedUser      `json:"user,omitempty"`
	Message   string                       `json:"message,omitempty"`
	Error     string                       `json:"error,omitempty"`
	ErrorCode GitHubChangeRequestErrorCode `json:"errorCode"`
}

type GitHubChangeRequestFilesResult struct {
	Success     bool                         `json:"success"`
	Files       []GitHubChangeRequestFile    `json:"files"`
	TotalFiles  int                          `json:"totalFiles"`
	IsTruncated bool                         `json:"isTruncated"`
	Message     string                       `json:"message,omitempty"`
	Error       string                       `json:"error,omitempty"`
	ErrorCode   GitHubChangeRequestErrorCode `json:"errorCode"`
}

type GitHubChangeRequestDetailResult struct {
	Success       bool                         `json:"success"`
	ChangeRequest GitHubChangeRequest          `json:"changeRequest,omitempty"`
	TotalFiles    int                          `json:"totalFiles"`
	Message       string                       `json:"message,omitempty"`
	Error         string                       `json:"error,omitempty"`
	ErrorCode     GitHubChangeRequestErrorCode `json:"errorCode"`
}

// GitHubChangeRequestBranch is a target-branch option for the create dialog.
type GitHubChangeRequestBranch struct {
	Name      string `json:"name"`
	IsDefault bool   `json:"isDefault"`
}

// GitHubChangeRequestTargetsResult reports the selectable target branches and
// the repository default that the create dialog should preselect.
type GitHubChangeRequestTargetsResult struct {
	Success       bool                         `json:"success"`
	Branches      []GitHubChangeRequestBranch  `json:"branches"`
	DefaultBranch string                       `json:"defaultBranch"`
	Message       string                       `json:"message,omitempty"`
	Error         string                       `json:"error,omitempty"`
	ErrorCode     GitHubChangeRequestErrorCode `json:"errorCode"`
}

// GitHubFindChangeRequestResult reports whether an open Change Request already
// exists for a source branch. Found is false when the branch has none.
type GitHubFindChangeRequestResult struct {
	Success       bool                         `json:"success"`
	Found         bool                         `json:"found"`
	ChangeRequest GitHubChangeRequest          `json:"changeRequest,omitempty"`
	Message       string                       `json:"message,omitempty"`
	Error         string                       `json:"error,omitempty"`
	ErrorCode     GitHubChangeRequestErrorCode `json:"errorCode"`
}

// GitHubCreateChangeRequestOptions carries the create dialog's inputs.
type GitHubCreateChangeRequestOptions struct {
	SourceBranch string `json:"sourceBranch"`
	TargetBranch string `json:"targetBranch"`
	Title        string `json:"title"`
	Body         string `json:"body"`
}

// GitHubCreateChangeRequestResult reports the outcome of creating a request.
// When IsDuplicate is true, ChangeRequest is the existing open request the user
// should be routed to instead of a newly created one.
type GitHubCreateChangeRequestResult struct {
	Success       bool                         `json:"success"`
	ChangeRequest GitHubChangeRequest          `json:"changeRequest,omitempty"`
	URL           string                       `json:"url,omitempty"`
	IsDuplicate   bool                         `json:"isDuplicate"`
	Message       string                       `json:"message,omitempty"`
	Error         string                       `json:"error,omitempty"`
	ErrorCode     GitHubChangeRequestErrorCode `json:"errorCode"`
}

// GitHubRepo represents a GitHub repository
type GitHubRepo struct {
	Name            string `json:"name"`
	FullName        string `json:"fullName"` // owner/repo format
	Description     string `json:"description"`
	URL             string `json:"url"`
	SSHURL          string `json:"sshUrl"`
	CloneURL        string `json:"cloneUrl"`
	Private         bool   `json:"private"`
	Fork            bool   `json:"fork"`
	Archived        bool   `json:"archived"`
	DefaultBranch   string `json:"defaultBranch"`
	Language        string `json:"language"`
	StargazersCount int    `json:"stargazersCount"`
	ForksCount      int    `json:"forksCount"`
	UpdatedAt       string `json:"updatedAt"`
	CreatedAt       string `json:"createdAt"`
}

// GitHubRepoListResult reports whether the requested repository list is complete.
// On failure, Error describes the problem. RepoListAccessible keeps repositories
// from successful pages if a later page fails.
type GitHubRepoListResult struct {
	Success bool         `json:"success"`
	Repos   []GitHubRepo `json:"repos"`
	Error   string       `json:"error,omitempty"`
}

// GitHubAuthResult represents the result of an auth operation
type GitHubAuthResult struct {
	Pending bool   `json:"pending,omitempty"`
	Success bool   `json:"success"`
	Message string `json:"message,omitempty"`
	Error   string `json:"error,omitempty"`
}

// GitHubDeviceFlowResult represents the device flow authentication state
type GitHubDeviceFlowResult struct {
	Cancelled       bool   `json:"cancelled,omitempty"`
	Success         bool   `json:"success"`
	UserCode        string `json:"userCode,omitempty"`        // The one-time code user needs to enter
	VerificationURL string `json:"verificationUrl,omitempty"` // URL to visit for authentication
	Error           string `json:"error,omitempty"`
}

// GitHubRepoCreateOptions contains options for creating a new repository
type GitHubRepoCreateOptions struct {
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Private     bool   `json:"private"`
	Clone       bool   `json:"clone"`     // Clone the repo after creation
	ClonePath   string `json:"clonePath"` // Path to clone to (if Clone is true)
	AddReadme   bool   `json:"addReadme"` // Initialize with README
	GitIgnore   string `json:"gitIgnore"` // .gitignore template name
	License     string `json:"license"`   // License template name
}

// GitHubRepoCreateResult represents the result of creating a repository
type GitHubRepoCreateResult struct {
	Success  bool       `json:"success"`
	Repo     GitHubRepo `json:"repo,omitempty"`
	CloneDir string     `json:"cloneDir,omitempty"` // Local path if cloned
	Error    string     `json:"error,omitempty"`
}

// GitHubCloneResult represents the result of cloning a repository
type GitHubCloneResult struct {
	Success  bool   `json:"success"`
	CloneDir string `json:"cloneDir,omitempty"` // Local path where repo was cloned
	Error    string `json:"error,omitempty"`
}

// GitHubOrganization represents a GitHub organization
type GitHubOrganization struct {
	Login       string `json:"login"`       // Organization slug/name
	Name        string `json:"name"`        // Display name
	Description string `json:"description"` // Organization description
}

// GitHubOrganizationsResult represents the result of listing organizations
type GitHubOrganizationsResult struct {
	Success       bool                 `json:"success"`
	Username      string               `json:"username"`      // The authenticated user's username
	Organizations []GitHubOrganization `json:"organizations"` // Organizations the user belongs to
	Error         string               `json:"error,omitempty"`
}

func inferRepoNameFromIdentifier(repo string) string {
	cleaned := strings.TrimSpace(repo)
	if cleaned == "" {
		return ""
	}

	cleaned = strings.TrimSuffix(cleaned, "/")
	cleaned = strings.TrimSuffix(cleaned, ".git")

	if strings.Contains(cleaned, "://") {
		if parsed, err := url.Parse(cleaned); err == nil {
			path := strings.Trim(parsed.Path, "/")
			if path != "" {
				parts := strings.Split(path, "/")
				return strings.TrimSuffix(parts[len(parts)-1], ".git")
			}
		}
	}

	// Handle SCP-like SSH URLs: git@github.com:owner/repo(.git)
	if strings.Contains(cleaned, "@") {
		if idx := strings.LastIndex(cleaned, ":"); idx >= 0 && idx < len(cleaned)-1 {
			cleaned = cleaned[idx+1:]
		}
	}

	cleaned = strings.Trim(cleaned, "/")
	if cleaned == "" {
		return ""
	}

	parts := strings.Split(cleaned, "/")
	return strings.TrimSuffix(parts[len(parts)-1], ".git")
}

// RepoClone clones a GitHub repository to the specified directory
// repo: repository in "owner/repo" format or full URL
// destPath: local directory to clone into (will be created)
// shallow: when true, clone only the latest commit history (depth=1)
func (g *GitHubService) RepoClone(repo string, destPath string, shallow bool) GitHubCloneResult {
	return g.cloneGitHubRepo(repo, destPath, shallow, 1)
}

func (g *GitHubService) cloneGitHubRepo(repo, destPath string, shallow bool, attempts int) GitHubCloneResult {
	done := LogMethod("GitHubService.RepoClone", map[string]interface{}{"destPath": destPath, "shallow": shallow})
	defer func() { done(nil, nil) }()

	cloneTarget := strings.TrimSpace(repo)
	if cloneTarget == "" {
		return GitHubCloneResult{
			Success: false,
			Error:   "Repository name or URL is required",
		}
	}
	if !strings.Contains(cloneTarget, "://") && !strings.Contains(cloneTarget, "@") {
		if !validGitHubRepositoryName(strings.TrimSuffix(cloneTarget, ".git")) {
			return GitHubCloneResult{
				Success: false,
				Error:   "Repository must be in owner/repo format or a valid URL",
			}
		}
		cloneTarget = "https://github.com/" + strings.TrimSuffix(cloneTarget, ".git") + ".git"
	}

	runner := g.runner.forGitOperation()

	args := []string{"clone"}
	if shallow {
		args = append(args, "--depth=1")
	}
	args = append(args, "--", cloneTarget)

	repoName := inferRepoNameFromIdentifier(repo)
	cloneDir := repoName
	workDir := ""

	if destPath != "" {
		if err := os.MkdirAll(destPath, 0755); err != nil {
			return GitHubCloneResult{
				Success: false,
				Error:   "Could not create the destination folder. Check the path and try again.",
			}
		}

		workDir = destPath
		if repoName != "" {
			cloneDir = filepath.Join(destPath, repoName)
		} else {
			cloneDir = destPath
		}
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	for attempt := 0; attempt < attempts; attempt++ {
		result := runner.RunWithContext(ctx, workDir, GitPath(), args...)
		if result.Success {
			return GitHubCloneResult{Success: true, CloneDir: cloneDir}
		}
		if result.ExitCode != 128 || attempt+1 == attempts {
			break
		}
		select {
		case <-ctx.Done():
			return GitHubCloneResult{Error: "The clone timed out. Check your connection and try again."}
		case <-time.After(3 * time.Second):
		}
	}
	return GitHubCloneResult{Error: "Could not clone the repository. Check the URL, folder, and GitHub access, then try again."}
}

var (
	validOwnerPattern = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9-]*$`)
	validRepoPattern  = regexp.MustCompile(`^[a-zA-Z0-9._-]+$`)
)

// isValidGitHubOwner validates a GitHub username or organization name
// GitHub usernames: alphanumeric and hyphens, cannot start with hyphen, max 39 chars
func isValidGitHubOwner(owner string) bool {
	return len(owner) <= 39 && validOwnerPattern.MatchString(owner)
}

// isValidGitHubRepoName validates a GitHub repository name
// Repo names: alphanumeric, hyphens, underscores, periods, max 100 chars
func isValidGitHubRepoName(name string) bool {
	return len(name) <= 100 && name != "." && name != ".." && validRepoPattern.MatchString(name)
}

// RepoNameCheckResult reports whether GitHub can see a repository with the given name.
type RepoNameCheckResult struct {
	Exists bool   `json:"exists"`
	Error  string `json:"error,omitempty"`
}

func (g *GitHubService) CheckRepoNameExists(owner, name string) RepoNameCheckResult {
	if !isValidGitHubRepoName(name) || (owner != "" && !isValidGitHubOwner(owner)) {
		return RepoNameCheckResult{Error: "Enter a valid GitHub owner and repository name."}
	}
	ctx, cancel := g.githubAuthContext()
	defer cancel()
	client, err := g.githubClient(ctx)
	if err != nil {
		return RepoNameCheckResult{Error: githubRepoError(err)}
	}
	if owner == "" {
		user, _, err := client.Users.Get(ctx, "")
		if err != nil {
			return RepoNameCheckResult{Error: githubRepoError(err)}
		}
		owner = user.GetLogin()
	}
	_, resp, err := client.Repositories.Get(ctx, owner, name)
	if err == nil {
		return RepoNameCheckResult{Exists: true}
	}
	if resp != nil && resp.StatusCode == http.StatusNotFound {
		// GitHub also returns 404 for private repositories outside the installation.
		// The create request still checks name availability authoritatively.
		return RepoNameCheckResult{}
	}
	return RepoNameCheckResult{Error: githubRepoError(err)}
}

// ListUserOrganizations lists GitHub organizations accessible to the signed-in user and app.
func (g *GitHubService) ListUserOrganizations() GitHubOrganizationsResult {
	ctx, cancel := g.githubAuthContext()
	defer cancel()
	client, err := g.githubClient(ctx)
	if err != nil {
		return GitHubOrganizationsResult{Error: githubRepoError(err)}
	}
	user, _, err := client.Users.Get(ctx, "")
	if err != nil {
		return GitHubOrganizationsResult{Error: githubRepoError(err)}
	}
	result := GitHubOrganizationsResult{Success: true, Username: user.GetLogin(), Organizations: []GitHubOrganization{}}
	if g.session.oauthApp {
		return listOAuthGitHubOrganizations(ctx, client, result)
	}

	opts := &github.ListOptions{PerPage: 100}
	for {
		installations, resp, err := client.Apps.ListUserInstallations(ctx, opts)
		if err != nil {
			// The authenticated account is still available for personal publication.
			result.Error = "Could not load all GitHub organizations. Check the app installation and try again."
			return result
		}
		for _, installation := range installations {
			account := installation.GetAccount()
			if account == nil || account.GetType() != "Organization" || account.GetLogin() == "" || installation.SuspendedAt != nil {
				continue
			}
			result.Organizations = append(result.Organizations, GitHubOrganization{Login: account.GetLogin(), Name: account.GetName(), Description: account.GetBio()})
		}
		if resp.NextPage == 0 {
			break
		}
		opts.Page = resp.NextPage
	}
	return result
}

func listOAuthGitHubOrganizations(ctx context.Context, client *github.Client, result GitHubOrganizationsResult) GitHubOrganizationsResult {
	opts := &github.ListOptions{PerPage: 100}
	for {
		organizations, resp, err := client.Organizations.List(ctx, "", opts)
		if err != nil {
			// The authenticated account is still available for personal publication.
			result.Error = "Could not load all GitHub organizations. Check whether your organization allows IOFabrik Desktop, then try again."
			return result
		}
		for _, org := range organizations {
			if org.GetLogin() != "" {
				result.Organizations = append(result.Organizations, GitHubOrganization{
					Login: org.GetLogin(), Name: org.GetName(), Description: org.GetDescription(),
				})
			}
		}
		if resp.NextPage == 0 {
			return result
		}
		opts.Page = resp.NextPage
	}
}

func (g *GitHubService) RepoList(limit int, visibility string) GitHubRepoListResult {
	if visibility != "public" && visibility != "private" {
		visibility = ""
	}
	return g.listAuthenticatedGitHubRepos(boundedGitHubRepoLimit(limit), github.RepositoryListByAuthenticatedUserOptions{
		Affiliation: "owner", Visibility: visibility, Sort: "pushed", Direction: "desc",
	})
}

// RepoListAccessible lists the signed-in user's owned, organization and collaborator repositories available to the app.
func (g *GitHubService) RepoListAccessible() GitHubRepoListResult {
	return g.listAuthenticatedGitHubRepos(0, github.RepositoryListByAuthenticatedUserOptions{
		Affiliation: "owner,collaborator,organization_member", Sort: "full_name", Direction: "asc",
	})
}

func (g *GitHubService) listAuthenticatedGitHubRepos(limit int, options github.RepositoryListByAuthenticatedUserOptions) GitHubRepoListResult {
	return g.listGitHubRepos(limit, func(ctx context.Context, client *github.Client, page github.ListOptions) ([]*github.Repository, *github.Response, error) {
		options.ListOptions = page
		return client.Repositories.ListByAuthenticatedUser(ctx, &options)
	})
}

func (g *GitHubService) RepoListForOrg(org string, limit int) GitHubRepoListResult {
	if !isValidGitHubOwner(org) {
		return GitHubRepoListResult{Error: "Enter a valid GitHub organization name."}
	}
	return g.listGitHubRepos(boundedGitHubRepoLimit(limit), func(ctx context.Context, client *github.Client, page github.ListOptions) ([]*github.Repository, *github.Response, error) {
		opts := &github.RepositoryListByOrgOptions{Sort: "pushed", Direction: "desc", ListOptions: page}
		return client.Repositories.ListByOrg(ctx, org, opts)
	})
}

const maxGitHubRepoPageSize = 100

func boundedGitHubRepoLimit(limit int) int {
	if limit <= 0 {
		return 30
	}
	return min(limit, maxGitHubRepoPageSize)
}

// A zero limit follows every page. Positive limits retain the caller's result cap.
func (g *GitHubService) listGitHubRepos(limit int, list func(context.Context, *github.Client, github.ListOptions) ([]*github.Repository, *github.Response, error)) GitHubRepoListResult {
	ctx, cancel := g.githubAuthContext()
	defer cancel()
	client, err := g.githubClient(ctx)
	if err != nil {
		return GitHubRepoListResult{Error: githubRepoError(err)}
	}
	pageSize := limit
	if limit == 0 {
		pageSize = maxGitHubRepoPageSize
	}
	repos := make([]GitHubRepo, 0, pageSize)
	page := github.ListOptions{PerPage: pageSize}
	for limit == 0 || len(repos) < limit {
		results, response, err := list(ctx, client, page)
		if err != nil {
			if limit == 0 && len(repos) > 0 {
				return GitHubRepoListResult{Repos: repos, Error: githubRepoError(err)}
			}
			return GitHubRepoListResult{Error: githubRepoError(err)}
		}
		if limit > 0 {
			results = results[:min(len(results), limit-len(repos))]
		}
		for _, repo := range results {
			repos = append(repos, gitHubRepo(repo))
		}
		if response.NextPage == 0 {
			break
		}
		page.Page = response.NextPage
	}
	return GitHubRepoListResult{Success: true, Repos: repos}
}

func gitHubRepo(repo *github.Repository) GitHubRepo {
	result := GitHubRepo{
		Name: repo.GetName(), FullName: repo.GetFullName(), Description: repo.GetDescription(),
		URL: repo.GetHTMLURL(), SSHURL: repo.GetSSHURL(), CloneURL: repo.GetCloneURL(),
		Private: repo.GetPrivate(), Fork: repo.GetFork(), Archived: repo.GetArchived(),
		DefaultBranch: repo.GetDefaultBranch(), Language: repo.GetLanguage(),
		StargazersCount: repo.GetStargazersCount(), ForksCount: repo.GetForksCount(),
	}
	if repo.UpdatedAt != nil {
		result.UpdatedAt = repo.UpdatedAt.Format(time.RFC3339)
	}
	if repo.CreatedAt != nil {
		result.CreatedAt = repo.CreatedAt.Format(time.RFC3339)
	}
	return result
}

// RepoCreate creates a GitHub repository and optionally prepares a local copy.
func (g *GitHubService) RepoCreate(options GitHubRepoCreateOptions) GitHubRepoCreateResult {
	name := options.Name
	owner := ""
	if prefix, suffix, found := strings.Cut(name, "/"); found {
		owner, name = prefix, suffix
	}
	initialized := options.AddReadme || options.GitIgnore != "" || options.License != ""
	repo, message := g.createGitHubRepo(owner, &github.Repository{
		Name: github.Ptr(name), Private: github.Ptr(options.Private), Description: github.Ptr(options.Description),
		AutoInit: github.Ptr(options.AddReadme), GitignoreTemplate: optionalGitHubString(options.GitIgnore),
		LicenseTemplate: optionalGitHubString(options.License),
	})
	if message != "" {
		return GitHubRepoCreateResult{Repo: repo, Error: message}
	}
	result := GitHubRepoCreateResult{Success: true, Repo: repo}
	if !options.Clone {
		return result
	}
	dir := filepath.Join(options.ClonePath, repo.Name)
	if initialized {
		clone := g.cloneGitHubRepo(repo.CloneURL, options.ClonePath, false, 4)
		if clone.Success {
			result.CloneDir = clone.CloneDir
			return result
		}
	} else if init := g.runner.RunGit(options.ClonePath, "init", "--", repo.Name); init.Success {
		if remote := g.runner.RunGit(dir, "remote", "add", "origin", repo.CloneURL); remote.Success {
			result.CloneDir = dir
			return result
		}
	}
	result.Success = false
	result.Error = "The repository was created on GitHub. Clone it into an available folder from Open Project."
	return result
}

// RepoCreateFromLocal publishes an existing repository, retaining origin if its first push fails.
func (g *GitHubService) RepoCreateFromLocal(localPath, name, description string, private bool, owner string) GitHubRepoCreateResult {
	if localPath == "" {
		return GitHubRepoCreateResult{Error: "Choose a local project folder."}
	}
	if name == "" {
		name = strings.TrimSuffix(filepath.Base(filepath.Clean(localPath)), ".git")
	}
	release := sharedRepositoryCoordinator.lockRepo(localPath)
	defer release()
	remotes := g.runner.RunGit(localPath, "remote")
	if !remotes.Success {
		return GitHubRepoCreateResult{Error: "Could not check project remotes. Check the folder and try again."}
	}
	if strings.TrimSpace(remotes.Stdout) != "" {
		return GitHubRepoCreateResult{Error: "This project already has a remote. Use Sync to share saved work, or review the remote in Repository Settings."}
	}
	if committed := g.runner.RunGit(localPath, "rev-parse", "--verify", "HEAD^{commit}"); !committed.Success {
		return GitHubRepoCreateResult{Error: "Save your first changes before publishing this project."}
	}
	bare := g.runner.RunGit(localPath, "rev-parse", "--is-bare-repository")
	if !bare.Success {
		return GitHubRepoCreateResult{Error: "Could not read the local repository. Check the project folder and try again."}
	}
	pushArgs := []string{"push", "--set-upstream", "origin", "HEAD"}
	if strings.TrimSpace(bare.Stdout) == "true" {
		pushArgs = []string{"push", "origin", "--mirror"}
	} else if branch := g.runner.RunGit(localPath, "symbolic-ref", "-q", "HEAD"); !branch.Success {
		return GitHubRepoCreateResult{Error: "Switch to a local branch before publishing this project."}
	}
	repo, message := g.createGitHubRepo(owner, &github.Repository{
		Name: github.Ptr(name), Private: github.Ptr(private), Description: github.Ptr(description),
	})
	if message != "" {
		return GitHubRepoCreateResult{Repo: repo, Error: message}
	}
	if remote := g.runner.RunGit(localPath, "remote", "add", "origin", repo.CloneURL); !remote.Success {
		return GitHubRepoCreateResult{Repo: repo, Error: "GitHub created the repository. Use Git to add its URL as origin, then reopen the project and use Sync."}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	push := g.runner.forGitOperation().RunWithContext(ctx, localPath, GitPath(), pushArgs...)
	if !push.Success {
		return GitHubRepoCreateResult{Repo: repo, Error: "GitHub created the repository and the project is connected. Check the app's repository access, then use Sync to share your work."}
	}
	return GitHubRepoCreateResult{Success: true, Repo: repo}
}

func (g *GitHubService) createGitHubRepo(owner string, options *github.Repository) (GitHubRepo, string) {
	if !isValidGitHubRepoName(options.GetName()) || (owner != "" && !isValidGitHubOwner(owner)) {
		return GitHubRepo{}, "Enter a valid GitHub owner and repository name."
	}
	ctx, cancel := g.githubAuthContext()
	defer cancel()
	client, err := g.githubClient(ctx)
	if err != nil {
		return GitHubRepo{}, githubRepoError(err)
	}
	if owner != "" {
		user, _, err := client.Users.Get(ctx, "")
		if err != nil {
			return GitHubRepo{}, githubRepoError(err)
		}
		if strings.EqualFold(owner, user.GetLogin()) {
			owner = ""
		}
	}
	repo, response, err := client.Repositories.Create(ctx, owner, options)
	if err != nil {
		if response != nil && response.StatusCode == http.StatusUnprocessableEntity {
			return GitHubRepo{}, "GitHub rejected the repository details. Check the name, visibility, and templates, then try again."
		}
		return GitHubRepo{}, githubRepoError(err)
	}
	result := gitHubRepo(repo)
	if !isValidGitHubRepoName(result.Name) || originGitHubRepository(result.CloneURL) == "" || !strings.HasPrefix(result.CloneURL, "https://github.com/") {
		return result, "GitHub created the repository but did not return a usable clone address. Open GitHub to find the repository."
	}
	return result, ""
}

func optionalGitHubString(value string) *string {
	if value == "" {
		return nil
	}
	return &value
}

func githubRepoError(err error) string {
	var response *github.ErrorResponse
	if errors.As(err, &response) && response.Response != nil && response.Response.StatusCode == http.StatusForbidden {
		return "GitHub denied access. Check your repository permissions and whether your account or organization allows IOFabrik Desktop."
	}
	message, _ := githubChangeRequestAPIError(err)
	return message
}
