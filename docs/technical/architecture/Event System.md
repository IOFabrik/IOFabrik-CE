# Event system

IOFabrik uses Wails events to send asynchronous updates from Go services to the React frontend. This page lists the events and shows how to emit and subscribe to them.

## Event catalog

| Event Name | Direction | Payload | Emitter | Purpose |
|------------|-----------|---------|---------|---------|
| `folder-selected` | Backend → Frontend | Path string | `main.go`, File menu | User opened a repo via File menu |
| `folder-closed` | Backend → Frontend | `string` | `main.go`, File menu | User closed current repo |
| `files-changed` | Backend → Frontend | `FileChangeEvent` | [FileWatcherService](../backend/services/FileWatcherService.md) | Filesystem changes detected |
| `git-progress` | Backend → Frontend | `ProgressUpdate` | [ProgressService](../backend/services/ProgressService.md) | Git operation progress update |
| `local-bin:progress` | Backend → Frontend | `LocalBinProgress` | [LocalBinService](../backend/services/Other%20Services.md#localbinservice) | Portable tool preparation status |
| `file:reveal-in-finder` | Backend → Frontend | Not applicable | `main.go`, File menu | File menu action |
| `file:open-in-terminal` | Backend → Frontend | Not applicable | `main.go`, File menu | File menu action |
| `background-task-completed` | Backend → Frontend | `taskType`, `repoPath`, `success`, `message`, `error` | [RepositorySettingsService](../backend/services/RepositorySettingsService.md) | Background task finished |
| `debug:new-log` | Backend → Frontend | `LogEntry` | [Debug Logger](../infrastructure/Debug%20Logger.md) | New debug log entry |
| `conflictQueue:changed` | Backend → Frontend | `ConflictQueueSnapshot` | [ConflictQueueService](../backend/services/ConflictQueueService.md) | Complete conflict queue snapshot |
| `integrationSession:changed` | Backend → Frontend | `IntegrationSessionSnapshot` | [IntegrationSessionService](../backend/services/IntegrationSessionService.md) | Recovery session changed |
| `integrationSession:conflicts` | Backend → Frontend | `SessionConflictSnapshot` | [IntegrationSessionService](../backend/services/IntegrationSessionService.md) | Recovery conflicts changed |
| `preview-progress` | Backend → Frontend | `ProgressUpdate` | [PreviewGenerationService](../backend/services/Other%20Services.md#previewgenerationservice) | ACD preview generation stage |

## Event registration

Register typed events in `main.go`. For example:

```go
application.RegisterEvent[string]("folder-selected", "folder-closed",
    "file:reveal-in-finder", "file:open-in-terminal")
application.RegisterEvent[services.LocalBinProgress]("local-bin:progress")
```

## Emitting events in the backend

Pass the Wails app to a service through `SetApp()` before emitting events:

```go
func (s *FileWatcherService) SetApp(app *application.App) {
    s.app = app
}

// Later, in a goroutine:
s.app.Event.Emit("files-changed", fileChangeEvent)
```

## Subscribing to events in the frontend

```tsx
import { Events } from '@wailsio/runtime';

useEffect(() => {
    const unsubscribe = Events.On("files-changed", (event) => {
        // Handle filesystem changes
        refreshStatus();
    });
    return () => unsubscribe();
}, []);
```

## Event flow diagrams

### File change detection

```text
User edits file in external editor
  → fsnotify detects change
  → FileWatcherService batches (300ms debounce)
  → Emit one "files-changed" event per changed path
  → RepoContext receives event
  → Triggers git status refresh
  → UI updates (file list, status indicators)
```

### Git progress streaming

```text
User clicks "Sync"
  → Frontend calls ProgressService.SyncWithProgress()
  → ProgressService spawns git with --progress flag
  → Reads stderr line by line
  → Parses progress format (regex)
  → Emits "git-progress" event per update
  → Frontend updates ProgressModal
  → On completion: emits final "git-progress" with isComplete=true
  → ProgressModal auto-dismisses
```

### Portable tool preparation on Windows

```text
App starts with tools supplied by the offline installer
  → LocalBinService.EnsurePortableToolchainIfNeeded()
  → Validate managed Git, gh, and git-lfs
  → Reject missing tools or BusyBox MinGit with reinstall guidance
  → RefreshCLIPaths()
  → Initialize LFS with git lfs install --skip-repo
  → Emit "local-bin:progress" with phase="done"
```

The service does not download or replace tools. The full installer supplies them.

## Guidelines

- Subscribe to events as the primary source of updates.
- Batch frequent events before sending them to the frontend. FileWatcherService uses a 300 ms debounce.
- Register payload types in `main.go` and emit typed payloads.
- Keep RepoContext's 30-second polling as a fallback for missed filesystem changes.

---

Related: [State Management](State%20Management.md) | [FileWatcherService](../backend/services/FileWatcherService.md) | [ProgressService](../backend/services/ProgressService.md) | [Context Providers](../frontend/Context%20Providers.md)
