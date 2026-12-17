# GitHubService

`services/github_service.go` wraps the GitHub CLI, `gh`, for authentication, repository management, and Change Requests. `GitHubService` uses GitHub's device flow so users can sign in through a browser.

## Constructor

```go
func NewGitHubService() *GitHubService {
    return &GitHubService{
        runner: NewCommandRunner(),
    }
}
```

## Authentication, device flow

To sign in, the user visits the verification URL and enters the code shown by the app:

```text
Frontend calls AuthLoginStart()
  → gh auth login --web (starts device flow)
  → Returns GitHubDeviceFlowResult{UserCode, VerificationURL}
  → User opens URL, enters code in browser
  → Frontend polls AuthLoginComplete() until complete
  → AuthStatus() confirms login
```

### Auth methods

| Method | Purpose |
|--------|---------|
| `AuthLoginStart()` | Start or join the device flow and return its code and URL |
| `AuthLoginComplete()` | Check whether the user completed sign-in in the browser |
| `AuthLoginCancel()` | Cancel the current sign-in attempt and wait for its process to exit |
| `AuthLogout()` | Sign out of GitHub CLI |
| `AuthStatus()` | Return the current authentication state |

### Key types

```go
type GitHubDeviceFlowResult struct {
	Cancelled       bool   `json:"cancelled,omitempty"`
	Success         bool   `json:"success"`
	UserCode        string `json:"userCode,omitempty"`        // The one-time code user needs to enter
	VerificationURL string `json:"verificationUrl,omitempty"` // URL to visit for authentication
	Error           string `json:"error,omitempty"`
}

type GitHubAuthStatus struct {
	LoggedIn    bool                         `json:"loggedIn"`
	Username    string                       `json:"username,omitempty"`
	AccountType string                       `json:"accountType,omitempty"` // "user" or "org"
	Protocol    string                       `json:"protocol,omitempty"`    // "https" or "ssh"
	Host        string                       `json:"host,omitempty"`        // e.g., "github.com"
	Token       string                       `json:"token,omitempty"`       // Masked or partial token
	Scopes      string                       `json:"scopes,omitempty"`      // Token scopes
	Error       string                       `json:"error,omitempty"`
	ErrorCode   GitHubChangeRequestErrorCode `json:"errorCode,omitempty"`
}
```

## Repository operations

### List and create repositories

| Method | Purpose |
|--------|---------|
| `RepoList(limit, visibility)` | List repositories for the authenticated user |
| `RepoListForOrg(org, limit)` | List repositories in an organization |
| `RepoCreate(options)` | Create a GitHub repository and optionally clone it |
| `RepoCreateFromLocal(localPath, name, description, private, owner)` | Connect a saved local project to an empty GitHub repository |
| `RepoClone(repo, destPath, shallow)` | Clone a repository to a local folder |
| `ListUserOrganizations()` | List the user's organizations |
| `CheckRepoNameExists(owner, name)` | Check whether the owner already has a repository with that name |

### Connect a local project

`RepoCreateFromLocal` requires a clean working copy with a saved revision
and no existing remote. The operation creates an empty GitHub repository and
connects the local project. If setup fails, check whether GitHub created the
repository before trying again.

To share the branch, choose **Sync** and confirm the first publication.
[ProgressService](ProgressService.md) reports progress during that separate
operation.

## Key types

```go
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

type GitHubOrganization struct {
	Login       string `json:"login"`       // Organization slug/name
	Name        string `json:"name"`        // Display name
	Description string `json:"description"` // Organization description
}
```

## Frontend integration

These frontend components call the service:

- `GitHubDeviceFlowModal` guides the user through sign-in.
- `CloneProjectPage` lists repositories and lets the user clone one.
- `PublishToCloudModal` connects the project to an empty GitHub repository.
- `WelcomeView` shows "Connect to GitHub" when the user is not authenticated.

See [Welcome Feature](../../frontend/features/Feature%20Docs.md#welcome-feature) and [Explorer Feature](../../frontend/features/Explorer%20Feature.md) for frontend details.

## Change requests

GitHubService manages GitHub pull requests under the app's "Change Requests" name. See [Change Requests](../../../product/Change%20Requests.md) for the behavior and safety requirements.

### Create flow methods

| Method | `gh` / `git` Command | Purpose |
|--------|----------------------|---------|
| `ListChangeRequestTargets(repoPath)` | `GetChangeRequestRepository` + `OriginRemoteBranches` | Origin branches a request may target, with the default marked. Symbolic `origin/HEAD` is excluded. |
| `FindOpenChangeRequestForBranch(repoPath, source)` | `gh pr list --head <source> --state open --limit 1 --json ...` | Deterministic duplicate lookup. Results from forks are skipped. |
| `CreateChangeRequest(repoPath, options)` | `gh pr create --base <target> --head <source> ...` | Opens exactly one request after every preflight check passes. |

### Create safety contract

`CreateChangeRequest` does not push the branch or retry creation. It performs these checks in order:

1. Validate title, source, and target; reject when source equals target. A request may use the project default as its source.
2. Acquire `lockChangeRequestRepo`, the backend lock for the repository, so `RepositorySettingsService` timers cannot advance the branch during creation.
3. Use `verifyBranchSyncedForChangeRequest` to recheck that the tree and index are clean, the upstream is `origin/<branch>`, and the local `HEAD` OID equals the `ls-remote origin` OID. Reading the origin OID does not change local refs.
4. Run `FindOpenChangeRequestForBranch`; a match returns `duplicate_request` routed to the existing request.
5. If creation reports HTTP 422 or GitHub's "already exists" message, repeat the lookup and open the existing request. Never retry `gh pr create`.

Each failure returns a stable `GitHubChangeRequestErrorCode` and a user-facing `error` message without raw CLI output. `extractChangeRequestURL` and `changeRequestNumberFromURL` parse successful `gh` output. The service uses the created number to load the full request through `GetChangeRequest`.

### gh CLI field contract

Decode `gh --json` output into the internal `changeRequestJSON` struct before mapping it to exported types. This keeps GitHub field names and nullability separate from the Wails types. All list, detail, and lookup calls use `changeRequestListJSONFields` and `changeRequestDetailJSONFields`. Update these field sets when adding a field.

### Generated bindings

Generated bindings expose `CreateChangeRequest`, `FindOpenChangeRequestForBranch`, `ListChangeRequestTargets`, and the `GitHub*ChangeRequest*` result models to the frontend. After changing an exported signature or model, run `task common:generate:bindings`. Never edit `frontend/bindings/` by hand.

The frontend calls these bindings through the `RepoContext` actions `checkChangeRequestCreateEligibility`, `loadChangeRequestTargets`, `findOpenChangeRequestForBranch`, and `createChangeRequest`. Layout navigation remains outside the repository state machine.

### Diff-ref assumptions

Created requests use the same snapshots as request browsing. Local refs retain the fetched commits. The viewer compares the merge-base and head object IDs so a refresh keeps the displayed revision and file contents in sync. See `services/change_request_snapshot.go`.

The review checks the source and target commits against the request metadata before and after loading the file list. `GitService.PrepareChangeRequestMerge` uses the isolated local merge preparation with these captured commits. It looks up each GitHub row in the result tree, including changes already present on the target. Conflict groups and generated preview files come from the full merge even when GitHub returns a partial list. The request keeps private references to the reviewed commits and result tree until project cleanup.

See [Welcome Feature](../../frontend/features/Feature%20Docs.md#welcome-feature) and the Reviews feature in `frontend/src/features/reviews/` for frontend details.

---

Related: [AuthService](Other%20Services.md#authservice) | [CLI Resolver](../../infrastructure/CLI%20Resolver.md)
