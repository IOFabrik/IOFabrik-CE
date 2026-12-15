# ProgressService

`services/progress_service.go` runs push, pull, and sync with progress updates. `ProgressService` streams Git's stdout and stderr in `git-progress` events and parses the latest stderr progress separately from the raw output.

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
| `SyncWithProgress(repoPath, operationID, prune, tags, branch, confirmed)` | Pull and push with captured routes and structured `synced`, `needs-decisions`, or `failed` outcomes |

`SyncResult.Output` (`output` in JSON) contains the complete raw stdout/stderr transcript for the Sync commands that ran. The frontend replaces its live accumulation with this final snapshot when the call returns, so output events still in transit cannot truncate the retained logs.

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
	Output      string `json:"output,omitempty"` // Raw stdout and stderr for the log view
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

ProgressService uses regular expressions to extract the phase, percentage, and status message from the latest stderr line, including progress rewritten with carriage returns. Raw stdout and stderr are batched every 100 ms, with a final flush before the command returns. Throttling progress events does not discard command output.

## Frontend integration

`RepoContext` subscribes through `onEvent("git-progress", ...)` before invoking `SyncWithProgress`. It matches the active operation ID and captures output from the start, including while logs are hidden. The log transcript normalizes carriage returns so progress updates do not become one oversized wrapped message.

The Sync modal initially shows a spinner, a short status line that rotates every four seconds, and **View logs**. The toggle reveals a bounded, scrollable, read-only monospace log view and changes to **Hide logs**. Raw command output is kept out of the compact status and error summary.

The `SyncWithProgress` return value determines completion; event delivery and modal dismissal do not control repository completion. Busy state and repository refresh settle when Sync finishes, even if the modal remains open. A successful Sync auto-closes when logs are hidden; visible success logs remain available until **Close**. Failures remain open with a concise summary and optional logs. The existing `needs-decisions` result closes the progress modal and hands off to conflict review.

The event's existing progress fields remain available to other consumers: `Percent` is `-1` for indeterminate progress, `IsComplete` marks completion, and `Success` distinguishes completion from failure. Preview generation continues to use its separate `preview-progress` flow.

---

Related: [GitService](GitService.md) | [Event System](../../architecture/Event%20System.md) | [Context Providers](../../frontend/Context%20Providers.md)
