# ProgressService

`services/progress_service.go` runs push, pull, and sync with progress updates. `ProgressService` reads Git's stderr line by line, parses progress, and sends `git-progress` events to the frontend.

## Constructor

```go
progressService := services.NewProgressService(integrationSessionService)
progressService.SetApp(app)
```

The constructor accepts an optional `IntegrationSessionService` for Sync recovery. Call `SetApp()` before the service emits events.

## Methods

| Method | Behavior |
|--------|----------|
| `PushWithProgress(repoPath, operationID)` | Push with progress events |
| `PullWithProgress(repoPath, operationID)` | Pull with a merge and progress events |
| `SyncWithProgress(repoPath, operationID, prune, tags)` | Pull and push with captured routes and structured `synced`, `needs-decisions`, or `failed` outcomes |

## Progress event

```go
type ProgressUpdate struct {
	OperationID string `json:"operationId"`
	Phase       string `json:"phase"`      // "starting", "enumerating", "counting", "compressing", "writing", "receiving", "resolving", "done", "error"
	Percent     int    `json:"percent"`    // 0-100, -1 for indeterminate
	Message     string `json:"message"`    // Human-readable status
	IsComplete  bool   `json:"isComplete"` // True when operation finished
	Success     bool   `json:"success"`    // True if completed successfully
	Error       string `json:"error"`      // Error message if failed
}
```

Emit an update with `app.Event.Emit("git-progress", progressData)`.

## Progress parsing

Git writes progress to stderr in formats like:
```text
Counting objects: 100% (42/42), done.
Compressing objects: 100% (35/35), done.
Writing objects: 100% (42/42), 12.34 MiB | 5.67 MiB/s, done.
```

ProgressService uses regular expressions to extract the phase, percentage, and status message from these lines.

## Frontend integration

The frontend subscribes to progress events and displays a `ProgressModal`:

```tsx
// In RepoContext
useEffect(() => {
  const unsubscribe = Events.On("git-progress", (event) => {
    setProgress(event.data);
  });
  return unsubscribe;
}, []);
```

`ProgressModal` displays updates for the active operation ID. An update with `Percent` set to `-1` indicates indeterminate progress. `IsComplete` marks completion, and `Success` distinguishes completion from failure.

---

Related: [GitService](GitService.md) | [Event System](../../architecture/Event%20System.md) | [Context Providers](../../frontend/Context%20Providers.md)
