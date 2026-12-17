# ProgressService

`services/progress_service.go` streams progress during an explicit Sync. `ProgressService` streams Git's stdout and stderr in `git-progress` events and parses the latest stderr progress separately from the raw output.

## Constructor

```go
progressService := services.NewProgressService(integrationSessionService)
progressService.SetApp(app)
```

The constructor accepts an optional `IntegrationSessionService` for Sync recovery. Call `SetApp()` before the service emits events.

## Start Sync

1. Call `IntegrationSessionService.PrepareSync(repoPath)` to check the saved
   branch and its connection locally. Stop if the preview reports an error.
2. If `requiresConfirmation` is true, show the branch and destination. First
   publication, the project default branch, and an unknown default require
   confirmation. Cancel closes the prompt without starting a transfer.
3. Pass the preview's revision to
   `SyncWithProgress(repoPath, operationID, revision, confirmed)`. The session
   service checks the revision again under the repository lock before any transfer.

Sync uses one connection and the same branch name in both directions. It skips
tags, pruning, and submodule transfers. First publication requires a new branch.
Further updates must preserve shared history. The outcome is `synced`,
`needs-decisions`, or `failed`. [IntegrationSessionService](IntegrationSessionService.md)
owns the review and any saved result awaiting publication.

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

The `SyncWithProgress` return value determines completion. Closing the modal does not cancel the operation. Busy state and repository refresh settle when Sync finishes, even if the modal remains open. A successful Sync auto-closes when logs are hidden. Visible success logs remain available until **Close**. Failures remain open with a concise summary and optional logs. The existing `needs-decisions` result closes the progress modal and hands off to conflict review.

The event's existing progress fields remain available to other consumers: `Percent` is `-1` for indeterminate progress, `IsComplete` marks completion, and `Success` distinguishes completion from failure. Preview generation continues to use its separate `preview-progress` flow.

---

Related: [GitService](GitService.md) | [Event System](../../architecture/Event%20System.md) | [Context Providers](../../frontend/Context%20Providers.md)
