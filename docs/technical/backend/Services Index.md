# Services index

Use this index to find a backend service, its source file, and its documentation. `main.go` registers the services listed below.

## Registered services

| Service | Source | Purpose | Wails events |
|---------|--------|---------|--------------|
| [GitService](services/GitService.md) | `services/git_service.go` | Repository status, commits, branches, merges, conflicts, stashes, diffs, and recovery | None directly; publishes repository mutations to `RepoEventBus` |
| [LFSService](services/LFSService.md) | `services/lfs_service.go` | Git LFS tracking, locks, transfers, cleanup, and large file detection | None |
| [GitHubService](services/GitHubService.md) | `services/github_service.go` | GitHub authentication, repositories, organizations, and Change Requests | None |
| [ImageDiffService](services/Other%20Services.md#imagediffservice) | `services/image_diff_service.go` | Compare images between Git revisions | None |
| [SettingsService](services/SettingsService.md) | `services/settings_service.go` | App preferences, recent folders, and Git identity | None |
| [FileSystemService](services/FileSystemService.md) | `services/filesystem_service.go` | Directory listings, file reads, OS integration, clipboard access, and trash | None |
| [FileDialogService](services/Other%20Services.md#filedialogservice) | `services/file_dialog_service.go` | Native folder picker | None |
| [ProgressService](services/ProgressService.md) | `services/progress_service.go` | Git operations with progress updates | `git-progress` |
| [RepositorySettingsService](services/RepositorySettingsService.md) | `services/repository_settings_service.go` | Repository configuration, background tasks, diagnostics, recovery, and gitignore templates | `background-task-completed` |
| [FileWatcherService](services/FileWatcherService.md) | `services/file_watcher_service.go` | Filesystem monitoring with a 300 ms debounce | `files-changed`, `files-watcher-error` |
| [AuthService](services/Other%20Services.md#authservice) | `services/auth_service.go` | Supabase session persistence in the OS keychain | None |
| [DebugService](services/Other%20Services.md#debugservice) | `services/debug_service.go` | Debug logging controls and export | Logger emits `debug:new-log` |
| [LocalBinService](services/Other%20Services.md#localbinservice) | `services/local_bin_service.go` | Validate and prepare the Windows offline toolchain | `local-bin:progress` |
| [ConflictQueueService](services/ConflictQueueService.md) | `services/conflict_queue_service.go` | Track conflicts in the open repository | `conflictQueue:changed` |
| [IntegrationSessionService](services/IntegrationSessionService.md) | `services/integration_session_service.go` | Sync, whole-file choices and interrupted saves | `integrationSession:changed` |
| [AppUpdateService](services/AppUpdateService.md) | `services/app_update_service.go` | Windows x64 update checks, update UI, and background scheduling | None |
| [PreviewGenerationService](services/Other%20Services.md#previewgenerationservice) | `services/preview_generation_service.go` | ACD preview generation and interrupted publication recovery | `preview-progress` |

## Infrastructure

These helpers support services without registering separate frontend bindings.

| Source | Purpose | Documentation |
|--------|---------|---------------|
| `services/runner.go` | CLI execution, timeouts, and command logging | [CommandRunner](../infrastructure/CommandRunner.md) |
| `services/cli_resolver.go` | Resolve Git, GitHub CLI, and Git LFS executable paths | [CLI resolver](../infrastructure/CLI%20Resolver.md) |
| `services/data_paths.go` | Configuration and cache directories, with legacy migration | [Data paths](../infrastructure/Data%20Paths.md) |
| `services/debug_logger.go` | Thread-safe singleton ring buffer | [Debug logger](../infrastructure/Debug%20Logger.md) |
| `services/repo_events.go` | Publish repository mutations within the Go process | [ConflictQueueService](services/ConflictQueueService.md) |
| `services/conflict_queue_classifier.go` | Classify conflict kinds, file kinds, and resolution eligibility | [ConflictQueueService](services/ConflictQueueService.md) |
| `services/local_bin_paths.go` | Portable tool storage paths | See source |
| `services/sysproc_windows.go` | Hide Windows console windows | See source |
| `services/sysproc_unix.go` | Unix process group attributes | See source |

## Dependencies

Services use `CommandRunner` for CLI execution. The runner uses the CLI resolver and debug logger. Services use `DataLocations` for storage paths.

Other dependencies include:

- `ProgressService` delegates the Sync operation to `IntegrationSessionService` and streams its output.
- `LocalBinService` validates installed tools and refreshes CLI resolution.
- `IntegrationSessionService` checks repository ownership before `GitService` changes a project. It publishes changes through `RepoEventBus`.
- `AppUpdateService` wraps the Wails application updater and manages a background schedule that supports cancellation.
- `PreviewGenerationService` runs the Logix Designer SDK helper through `CommandRunner` and coordinates preview publication and recovery.

## Adding a new service

Follow [Adding a new service](../guides/Adding%20a%20New%20Service.md) to implement and register a service.
