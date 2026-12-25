# RepositorySettingsService

`services/repository_settings_service.go` manages settings for individual repositories. `RepositorySettingsService` also runs background tasks, checks repository health, and reports interrupted Git operations. [SettingsService](SettingsService.md) manages app-wide settings.

## Repository settings

Create the service with `services.NewRepositorySettingsService()`. Call
`SetApp()` to enable `background-task-completed` events.

The service hashes the repository path with SHA-256. It uses the first 16
hexadecimal characters as the repository ID and stores the settings at
`<config>/repositories/<repoID>.json`.

## Local maintenance

Local maintenance is the only scheduled task. Opening a project starts
`StartBackgroundTasks(repoPath)`. Closing it calls `StopBackgroundTasks(repoPath)`.
The default schedule updates the commit graph every 30 minutes. Packing
references and loose objects is optional.

`UpdateBackgroundTask` and `RunTaskNow` accept only `TaskMaintenance`.
`GetTaskStatuses` reports the last result, next run, and run and error counts.
Maintenance does not start during an active review. It changes only Git
storage, so it does not stop or discard an ACD preview. It cannot download
missing Git objects.

Project settings cannot schedule branch or LFS downloads. Recreating a
connection leaves shared changes on the server. Choose **Sync** to check
the selected branch. A file review can still request missing LFS content.

## In-Repo config files

The repository contains shared and personal settings:

```text
.iofabrik/
├── config.json    ← Shared (committed): CreatedAt, CreatedBy, AppVersion
└── local.json     ← Personal (gitignored): LocalOnlyMode, DefaultBranch
```

Reads fall back to `.controlzebra/config.json` and `.controlzebra/local.json`
when the corresponding IOFabrik file is absent. Existing IOFabrik files take
precedence. Writes use `.iofabrik/` and add `.iofabrik/local.json` and
`.iofabrik/personal-*.tmp` to `.gitignore` before creating personal files. This
also protects atomic-write temporary files from a simultaneous Save.
The legacy shared files remain available for older clients.

## Project default branch

Repository Settings shows the effective default-branch identity and whether it comes from GitHub, a local fallback, or neither source. A known GitHub default, including a cached identity, takes precedence over the fallback.

Choose fallback is available only when the GitHub default is unknown. Use as fallback confirms the preference in one dialog without changing the checkout or GitHub. Clear fallback removes the preference without requiring a replacement. Cancelled or failed writes keep the previous setting. Settings keeps the exact name of an unavailable fallback.

| Method | Behavior |
| --- | --- |
| `GetProjectDefaultBranch` | Resolve identity locally, reconcile origin and migrate old preferences; no network request. |
| `RefreshProjectDefaultBranch` | Query the GitHub repository explicitly identified by `origin`; persist valid metadata. |
| `SetProjectDefaultBranch` | Store an exact fallback when no authoritative GitHub identity is known. |
| `ClearProjectDefaultFallback` | Remove the fallback, preserving automatic identity and unrelated settings. |

`ProjectDefaultBranchResult.identity` is `known` or `unknown`; `source` is
`github`, `fallback`, or `none`. Identity is independent of `hasLocalRef` and
lookup diagnostics. A GitHub default with no fetched commits remains identified.
Each operation must validate the refs and commits it needs. `fallbackBranch` and
`fallbackStatus` describe the saved preference independently of the active source.
Consumers classify the branch by identity and validate the requirements of each operation. The result no longer has the obsolete `mode` and universal `availability` fields.

**Refresh default branch** queries the GitHub GraphQL API for `nameWithOwner` and `defaultBranchRef`.
GitHub may return a canonical repository name after a rename or transfer. Discovery accepts that response and keeps the cache bound to the requested origin.
Tool/authentication/network failures and malformed, missing, or invalid
metadata retain the last successful same-origin identity. A valid response with
an explicit `defaultBranchRef: null` clears automatic identity, exposing the
fallback or unknown state. Branch names preserve case; neither conventional names
nor other remotes determine the default.

Personal settings in `.iofabrik/local.json` bind the automatic cache and fallback
to origin identity. Equivalent GitHub SSH/HTTPS URLs share an identity. A different
origin invalidates both preferences, including during discovery; switching back
does not restore them. Non-GitHub origins use a digest so remote credentials are
not persisted. Legacy manual selections migrate to fallbacks bound to the stored automatic origin. If that origin is unavailable, migration uses the current origin.
Legacy initialization records are bound to no origin. Writes replace the file
atomically and preserve unrelated personal settings.

App-created repositories record their initialized branch as a fallback before the
first Save. Imported repositories receive no inferred default, but the current
unborn branch is available for explicit selection. A disappeared fallback remains
configured and unavailable; it supplies no effective identity.

`RepoContext` owns the Settings state. Project sessions reject late responses and cancel a previous project's dialog. Selection and clearing include the observed origin identity, so a delayed confirmation cannot change the preference for a new origin.

Operations do not wait for or resume from the Settings selection dialog. When identity is unknown, Save offers choices for that operation without requiring a fallback. Merge uses an explicit target and suggests the default only when it is available. Saving does not start a check for shared changes. Changing the setting does not alter the targets captured by active operations.

## Diagnostics and recovery

`DiagnoseRepository` uses the same working-copy checks as the project write
guard. If an operation is pending, finish or cancel it where it started.
Diagnostics report locks without removing them. The write guard also blocks
maintenance during an active review.

| Method | Purpose |
|--------|---------|
| `DiagnoseRepository(repoPath)` | Inspect repository state and recovery options |
| `RepairRepository(repoPath)` | Run repository repair checks and maintenance |
| `ResetHard(repoPath, ref, confirm)` | Reset to a chosen revision after confirmation |
| `GetReflog(repoPath, limit)` | Read recovery entries |
| `RecoverToReflogEntry(repoPath, hash, createBranch, branchName)` | Recover a saved revision |

## Gitignore templates

| Method | Purpose |
|--------|---------|
| `GetGitignoreTemplates()` | List available `.gitignore` templates |
| `ApplyGitignoreTemplate(repoPath, templateID)` | Apply a template to the repository |


---

Related: [SettingsService](SettingsService.md) | [GitService](GitService.md) | [FileWatcherService](FileWatcherService.md)
