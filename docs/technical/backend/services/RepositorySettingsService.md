# RepositorySettingsService

`services/repository_settings_service.go` manages settings for individual repositories. `RepositorySettingsService` also runs background tasks, checks repository health, and provides recovery tools for interrupted Git operations. [SettingsService](SettingsService.md) manages app-wide settings.

## Constructor

```go
func NewRepositorySettingsService() *RepositorySettingsService {
    locations := GetDataLocationsSnapshot()
    return &RepositorySettingsService{
        runner:      NewCommandRunner(),
        settingsDir: locations.RepositorySettingsDir,
    }
}
```

Call `SetApp()` to enable `background-task-completed` events.

## Repository settings

The service derives a repository ID from its path and uses that ID for the settings filename:

```go
// Repo ID = first 16 hex chars of SHA-256(repoPath)
func generateRepoID(repoPath string) string {
    hash := sha256.Sum256([]byte(repoPath))
    return hex.EncodeToString(hash[:8])
}
```

Settings are stored at `<config>/repositories/<repoID>.json`.

### RepositorySettings structure

```go
type RepositorySettings struct {
    RepoPath  string
    RepoID    string
    
    // Background task configs
    FetchTask       BackgroundTaskConfig  // Default: enabled, 5-min interval
    LFSFetchTask    BackgroundTaskConfig  // Default: enabled, 10-min interval
    MaintenanceTask BackgroundTaskConfig  // Default: enabled, 30-min interval
    
    // Detailed settings
    FetchSettings       FetchSettings       // FetchAllRemotes, PruneStaleBranches, FetchTags
    LFSSettings         LFSSettings         // AutoFetch, AutoPrune, retention days
    MaintenanceSettings MaintenanceSettings // CommitGraph, PackRefs, LooseObjects
    
    LocalOnlyMode bool
    CreatedAt, UpdatedAt time.Time
}
```

## Background tasks

Each repository can run these background tasks:

| Task | Default Interval | Git Command | Purpose |
|------|-----------------|-------------|---------|
| `TaskFetchAll` | 5 min | `git fetch --all --prune --tags` | Keep remote refs up to date |
| `TaskLFSFetch` | 10 min | `git lfs fetch --recent` | Pre-download recent LFS objects |
| `TaskMaintenance` | 30 min | `git maintenance run` | Pack refs, commit graph, loose objects |

### Task lifecycle

```text
Repo opened → GetSettings(repoPath)
  → StartBackgroundTasks()
    → For each enabled task:
      → Start goroutine with ticker at configured interval
      → On tick: execute git command, update BackgroundTaskStatus
      → Emit "background-task-completed" event
Repo closed → StopBackgroundTasks()
```

### Task status tracking

```go
type BackgroundTaskStatus struct {
    TaskType   BackgroundTaskType
    IsRunning  bool
    LastRun    *time.Time
    LastResult *OperationResult
    NextRun    *time.Time
    RunCount   int
    ErrorCount int
}
```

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

Discovery runs on project open and explicit refresh, using
a GitHub GraphQL repository query for `nameWithOwner` and `defaultBranchRef`.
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

| Method | Purpose |
|--------|---------|
| `DiagnoseRepository(repoPath)` | Inspect repository state and recovery options |
| `RepairRepository(repoPath)` | Run repository repair checks and maintenance |
| `ResetHard(repoPath, ref, confirm)` | Reset to a chosen revision after confirmation |
| `RemoveStaleLocks(repoPath)` | Remove stale lock files |
| `GetReflog(repoPath, limit)` | Read recovery entries |
| `RecoverToReflogEntry(repoPath, hash, createBranch, branchName)` | Recover a saved revision |

## Gitignore templates

| Method | Purpose |
|--------|---------|
| `GetGitignoreTemplates()` | List available `.gitignore` templates |
| `ApplyGitignoreTemplate(repoPath, templateID)` | Apply a template to the repository |


---

Related: [SettingsService](SettingsService.md) | [GitService](GitService.md) | [FileWatcherService](FileWatcherService.md)
