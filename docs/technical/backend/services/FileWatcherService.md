# FileWatcherService

`services/file_watcher_service.go` uses `fsnotify` to monitor the open repository. `FileWatcherService` groups rapid events, such as editor saves and build outputs, into a single notification after a 300 ms quiet period.

## Constructor

```go
func NewFileWatcherService() *FileWatcherService {
    return &FileWatcherService{
        batchDelay:   300 * time.Millisecond,
        pendingBatch: make(map[string]FileChangeEvent),
    }
}
```

Call `SetApp()` before the service emits events.

## Key methods

| Method | Purpose |
|--------|---------|
| `WatchDirectory(repoPath)` | Start watching a directory |
| `StopWatching()` | Stop watching current directory |
| `GetWatchedPath()` | Return the watched directory, or an empty string when stopped |

## Watch strategy

- Watch the repository root and its immediate subdirectories.
- Skip `.git`, `node_modules`, `vendor`, `__pycache__`, hidden directories, and editor swap files matching dot-prefixed `*.swp` or `*.swx` files, files ending in `~`, or files starting with `#`.
- Add new subdirectories to the watch list.
- Remove deleted subdirectories from the watch list.

## Event batching

A single action can generate several filesystem events. A rename can produce delete and create events, and an editor save can produce write and rename events. The service combines events by path:

```text
Event received → Added to pendingBatch map (keyed by path)
  → Reset 300ms timer
  → After 300ms quiet period → Publish a repository mutation
  → Emit one "files-changed" event for each path in the batch
```

## Emitted event

```go
type FileChangeEvent struct {
    Path      string `json:"path"`      // Absolute file path
    EventType string `json:"eventType"` // "create", "write", "remove", "rename"
    IsDir     bool   `json:"isDir"`
    Timestamp int64  `json:"timestamp"` // Unix milliseconds
}
```

Each `files-changed` event carries one `FileChangeEvent`. The service also publishes a repository mutation through `RepoEventBus` when it flushes a batch.

## Frontend consumption

The frontend's [RepoContext](../../frontend/Context%20Providers.md#repocontext) subscribes to `files-changed` events:

```tsx
Events.On("files-changed", () => {
    // Trigger git status refresh
    refreshStatus();
});
```

These events trigger repository refreshes. See [State management](../../architecture/State%20Management.md) for refreshes after operations and fallback polling.

## Lifecycle

```text
Repo opened → WatchDirectory(repoPath)
  → Creates fsnotify.Watcher
  → Starts event loop goroutine
  → Creates a timer when events arrive
  
Repo closed → StopWatching()
  → Stops the pending timer and clears pending events
  → Closes fsnotify.Watcher

Repo changed → StopWatching() + WatchDirectory(newPath)
```

## Captured comparison invalidation

The [captured comparison contract](../../frontend/Viewer%20System.md#captured-plc-comparisons)
keeps a loaded review fixed. Relevant file and Git changes mark the review
outdated. They do not replace its results or close its tabs. Explicit **Refresh**
captures and prepares a complete replacement before publication.

Comparison-specific watch leases cover source and preview dependencies,
ancestor replacement, and Git identity. Native notifications increment capture
race generations immediately, then request bounded path-and-byte verification.
The existing rescan loop coalesces notifications with the watcher's event delay.
After capture completes, the lease retains a content hash baseline. Only a
verified difference sets `ComparisonWatchState.changed`. Metadata-only changes
and same-byte rewrites do not. Deep paths remain relevant regardless of selection.
Verification also resolves the selected Git source correspondence and the ACD
owner and sibling-safety predicates used by capture. Unrelated sibling files and
index stat-cache refreshes do not count as changed inputs. Focus recovery checks
the same lease and baseline without capture or parsing.
Unavailable coverage shows monitoring uncertainty separately from changed content.
See [State management](../../architecture/State%20Management.md#captured-comparison-lifetime).

---

Related: [State Management](../../architecture/State%20Management.md) | [Event System](../../architecture/Event%20System.md) | [Context Providers](../../frontend/Context%20Providers.md)
