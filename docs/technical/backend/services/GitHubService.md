# GitHubService

`GitHubService` uses [go-github](https://github.com/google/go-github) for GitHub API requests. It uses [CommandRunner](../../infrastructure/CommandRunner.md) for Git operations. See [GitHub App Setup](../../../onboarding/GitHub%20App%20Setup.md) for registration, permissions, and release validation.

## Authentication

`AuthLoginStart` starts GitHub's device authorization and returns a user code and verification URL. The desktop modal shows the code and opens the browser. The backend polls GitHub at its requested interval. `AuthLoginComplete` checks the result, and `AuthLoginCancel` cancels the attempt.

The backend stores the access token and rotating refresh token in the OS credential store. GitHub App and OAuth App builds use separate credentials. `AuthStatus` and `GetAuthenticatedUser` use GitHub's authenticated user endpoint. `AuthLogout` removes local credentials. Users can revoke the app authorization from GitHub settings.

Git commands use an operation-scoped credential helper for HTTPS on `github.com`. It returns credentials to Git or Git LFS through the Git credential protocol. Existing SSH remotes and other hosts use their configured credentials.

## Repositories

- `RepoList` and `RepoListForOrg` page through repository results up to the requested limit.
- `RepoListAccessible` includes the signed-in user's owned, organization, and collaborator repositories from GitHub's authenticated catalog.
- `ListUserOrganizations` lists organizations available to the signed-in user and app. It uses organization memberships for an OAuth App and installations for a GitHub App.
- `CheckRepoNameExists` looks up a repository the user can see. GitHub checks name availability when the create request runs.
- `RepoCreate` creates a repository with GitHub's REST API. It can also prepare a local copy.
- `RepoCreateFromLocal` checks the working copy, creates an empty GitHub repository, and adds `origin`. Users confirm the first push in **Sync**.
- `RepoClone` runs Git clone.

Repository settings refresh queries the configured GitHub origin for its default branch. It caches the last authoritative result for offline use.

## Change Requests

The service resolves the project's GitHub origin through the repository API. It reads request list and detail from GraphQL to preserve review decisions and merge state. It uses the REST API for changed files, duplicate lookup, and creation.

Creation checks the selected branches and verifies the source branch has been shared. If GitHub reports a possible duplicate, the service looks up the open request and returns it. The request to create is sent once. Failures return the stable `GitHubChangeRequestErrorCode` contract.

If creation succeeds but the detail request fails, Reviews can still show the submitted title, description, branches, request number, and GitHub link while it retries the read.

Review verifies the source and target commits before and after loading the file list. `GitService.PrepareChangeRequestMerge` prepares a local merge from those commits. The full merge supplies conflict groups and preview files even when GitHub returns a partial file list. Private refs keep the reviewed commits and result tree available until cleanup.

See [Change Requests](../../../product/Change%20Requests.md) for the review workflow.
