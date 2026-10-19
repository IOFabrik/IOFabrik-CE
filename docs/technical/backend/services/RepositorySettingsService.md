# RepositorySettingsService

> `services/repository_settings_service.go` — ~1,578 lines. Per-repository configuration, background tasks, diagnostics, and recovery tools.

## Overview

RepositorySettingsService manages per-repo settings (separate from app-wide [SettingsService](SettingsService.md)), runs background maintenance tasks, provides diagnostic tools, and offers recovery mechanisms for stuck git states.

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

Requires `SetApp()` for event emission (`background-task-completed`).

## Repository Settings

Each repo gets its own settings file, identified by a unique ID derived from the repo path:

```go
// Repo ID = first 16 hex chars of SHA-256(repoPath)
func generateRepoID(repoPath string) string {
    hash := sha256.Sum256([]byte(repoPath))
    return hex.EncodeToString(hash[:8])
}
```

Settings stored at: `<config>/repositories/<repoID>.json`

### RepositorySettings Structure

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

## Background Tasks

Three types of background tasks run automatically per-repo:

| Task | Default Interval | Git Command | Purpose |
|------|-----------------|-------------|---------|
| `TaskFetchAll` | 5 min | `git fetch --all --prune --tags` | Keep remote refs up to date |
| `TaskLFSFetch` | 10 min | `git lfs fetch --recent` | Pre-download recent LFS objects |
| `TaskMaintenance` | 30 min | `git maintenance run` | Pack refs, commit graph, loose objects |

### Task Lifecycle

```
Repo opened → LoadOrCreateSettings()
  → StartBackgroundTasks()
    → For each enabled task:
      → Start goroutine with ticker at configured interval
      → On tick: execute git command, update BackgroundTaskStatus
      → Emit "background-task-completed" event
Repo closed → StopBackgroundTasks()
```

### Task Status Tracking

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

## In-Repo Config Files

Settings that should be shared with collaborators are stored inside the repo:

```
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

## Project Default Branch

Repository Settings shows the effective identity and its source: GitHub, local
fallback, or unknown. GitHub's default (including cached identity) is authoritative
and cannot be overridden. **Choose fallback** is available only without a known
GitHub default. **Use as fallback** confirms the preference in a single dialog;
it changes neither the checkout nor GitHub. **Clear fallback** removes the
preference without requiring a replacement. Cancelled and failed writes retain
the previous setting. An unavailable fallback keeps its exact name in Settings.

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
The obsolete `mode` and universal `availability` fields have been removed.
Consumers use identity for classification and validate each operation's own
requirements independently.

Discovery runs on project open and explicit refresh, using
`gh repo view <origin-repository> --json nameWithOwner,defaultBranchRef`.
GitHub may return a canonical repository name after a rename or transfer; discovery
accepts that response and keeps the cache bound to the explicitly requested origin.
Tool/authentication/network failures and malformed, missing, or invalid
metadata retain the last successful same-origin identity. A valid response with
an explicit `defaultBranchRef: null` clears automatic identity, exposing the
fallback or unknown state. Branch names preserve case; neither conventional names
nor other remotes determine the default.

Personal settings in `.iofabrik/local.json` bind the automatic cache and fallback
to origin identity. Equivalent GitHub SSH/HTTPS URLs share an identity. A different
origin invalidates both preferences, including during discovery; switching back
does not restore them. Non-GitHub origins use a digest so remote credentials are
not persisted. Legacy manual selections migrate to subordinate fallbacks, bound
to the stored automatic origin where available (otherwise the current origin).
Legacy initialization records are bound to no origin. Writes replace the file
atomically and preserve unrelated personal settings.

App-created repositories record their initialized branch as a fallback before the
first Save. Imported repositories receive no inferred default, but the current
unborn branch is available for explicit selection. A disappeared fallback remains
configured and unavailable; it supplies no effective identity.

The existing `RepoContext` owns Settings state. Project sessions reject late
responses and cancel a prior project's dialog. Selection and clearing carry the
observed origin identity; a delayed confirmation cannot change a new origin's
preference. This is a Settings-only selection dialog: no operation waits for or
resumes from it. Save offers its own per-operation choices when identity is
unknown and never requires fallback selection. Merge uses an explicit operation target and only
suggests an available default. Saving does not start a shared-change check. Active operations keep their captured targets
when this setting changes. The remaining #103 slices cover Sync, safeguards,
Change Request, and History behavior.

## Diagnostics

| Method | Purpose |
|--------|---------|
| `RunDiagnostics(repoPath)` | Comprehensive repo health check |
| `GetRepoSize(repoPath)` | Total size of repo + LFS objects |
| `GetGitVersion()` | Git CLI version |
| `GetLFSVersion()` | git-lfs CLI version |
| `CheckRemoteConnectivity(repoPath)` | Test connection to remote |

## Recovery Tools

| Method | Purpose |
|--------|---------|
| `RepairRepo(repoPath)` | Run `git fsck` + `git gc` |
| `ResetToRemote(repoPath, branch)` | Hard reset to `origin/<branch>` |
| `CleanupLocks(repoPath)` | Remove stale lock files |

## Gitignore Templates

| Method | Purpose |
|--------|---------|
| `GetGitignoreTemplates()` | List available `.gitignore` templates |
| `ApplyGitignoreTemplate(repoPath, templateID)` | Apply template to repo |
| `GetCurrentGitignore(repoPath)` | Read current `.gitignore` |
| `UpdateGitignore(repoPath, content)` | Write new `.gitignore` content |

---

**Related:** [SettingsService](SettingsService.md) (app-wide) | [GitService](GitService.md) | [FileWatcherService](FileWatcherService.md)
