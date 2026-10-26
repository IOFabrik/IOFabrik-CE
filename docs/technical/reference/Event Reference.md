# Event reference

The Go backend emits Wails events to refresh repository state, report progress
and update diagnostics. Frontend application code subscribes through `onEvent()`
in `frontend/src/shared/runtime/events.ts`. That file defines the `AppEvent`
name union; payload declarations live with their backend services.

## Backend events

| Event | Payload | Emitter | Purpose |
| --- | --- | --- | --- |
| `folder-selected` | Repository path string | `main.go` | Open a folder selected through the native menu |
| `folder-closed` | Empty string | `main.go` | Close the current repository through the native menu |
| `files-changed` | `FileChangeEvent` | FileWatcherService | Report one filesystem change after coalescing |
| `git-progress` | `ProgressUpdate` | ProgressService | Report Git progress and raw output for optional logs |
| `preview-progress` | `ProgressUpdate` | PreviewGenerationService | Report preview-generation stages without percentages |
| `local-bin:progress` | `LocalBinProgress` | LocalBinService | Report supporting-tool preparation |
| `file:reveal-in-finder` | Empty string | `main.go` | Handle the native reveal-folder menu action |
| `file:open-in-terminal` | Empty string | `main.go` | Handle the native terminal menu action |
| `background-task-completed` | Completion object described below | RepositorySettingsService | Report a background task's result |
| `debug:new-log` | `LogEntry` | DebugLogger | Append a debug log entry |
| `debug:state-changed` | Boolean | DebugLogger | Report whether debug logging is enabled |
| `conflictQueue:changed` | `ConflictQueueSnapshot` | ConflictQueueService | Replace the current conflict queue snapshot |
| `integrationSession:changed` | `IntegrationSessionSnapshot` | IntegrationSessionService | Replace an isolated review's state snapshot |
| `integrationSession:conflicts` | `SessionConflictSnapshot` | IntegrationSessionService | Replace an isolated review's file-decision queue |

The backend also emits `files-watcher-error` with an error string and `time` with
an RFC 1123 time string. These names are outside the current frontend `AppEvent`
union.

## FileChangeEvent

`services/file_watcher_service.go` emits one payload for each coalesced file
change. The event carries an object, not an array.

```go
type FileChangeEvent struct {
    Path      string `json:"path"`
    EventType string `json:"eventType"` // create, write, remove or rename
    IsDir     bool   `json:"isDir"`
    Timestamp int64  `json:"timestamp"` // Unix milliseconds
}
```

## ProgressUpdate

`services/progress_service.go` defines the payload shared by Git and preview
progress events:

```go
type ProgressUpdate struct {
    OperationID string `json:"operationId"`
    Phase       string `json:"phase"`
    Percent     int    `json:"percent"`
    Message     string `json:"message"`
    IsComplete  bool   `json:"isComplete"`
    Success     bool   `json:"success"`
    Error       string `json:"error"`
    Output      string `json:"output,omitempty"`
}
```

`Percent` is 0 to 100, or `-1` for indeterminate progress. Match `operationId`
to the operation shown by the UI. Preview generation reports stages through
`preview-progress`; the invoking service call returns its final result.

For `git-progress`, optional `output` carries raw stdout and stderr in batches
every 100 ms, with a final flush before the command returns. Capture these
batches from the operation's start, even when logs are hidden, and normalize
carriage-return progress updates for display. The existing progress fields are
unchanged. Sync uses its service return value for completion independently of
whether its terminal modal stays open for log inspection.

`SyncResult.Output` (`output` in JSON) returns the complete raw Sync transcript.
On return, the frontend replaces its live event accumulation with this snapshot
so final output is retained even if its event has not arrived yet.

## LocalBinProgress

`services/local_bin_service.go` defines supporting-tool preparation progress:

```go
type LocalBinProgress struct {
    Component  string  `json:"component"`
    Phase      string  `json:"phase"`
    Message    string  `json:"message"`
    Downloaded int64   `json:"downloaded"`
    Total      int64   `json:"total"`
    Percent    float64 `json:"percent"`
    Success    bool    `json:"success"`
    Error      string  `json:"error,omitempty"`
}
```

The payload retains byte-count fields, but the current LocalBinService prepares
tools supplied by the offline installer. It does not download them.

## Background task completion

`background-task-completed` carries `taskType`, `repoPath`, `success`, `message`
and `error`. `taskType` is `fetch_all`, `lfs_fetch` or `maintenance`.

The event does not carry `BackgroundTaskStatus`. Call `GetTaskStatuses()` for
status records with `isRunning`, `lastRun`, `lastResult`, `nextRun`, `runCount`
and `errorCount`.

## ConflictQueueSnapshot

`services/conflict_queue_service.go` defines the complete current queue state:

```go
type ConflictQueueSnapshot struct {
    RepoPath     string               `json:"repoPath"`
    Generation   uint64               `json:"generation"`
    Entries      []ConflictQueueEntry `json:"entries"`
    TargetBranch string               `json:"targetBranch,omitempty"`
    ScannedAt    int64                `json:"scannedAt"`
    Error        string               `json:"error,omitempty"`
}
```

`Generation` increases with snapshots, entries are sorted by path, and
`ScannedAt` is Unix milliseconds. `TargetBranch` identifies the target for
predicted conflicts; it is empty for active conflicts.

Each `ConflictQueueEntry` contains `path`, `state`, `kind`, `fileKind`,
`eligibility`, `ineligibleReason`, `sizeBytes`, `hasBase`, `hasOurs` and
`hasTheirs`. `state` distinguishes `active` index conflicts from `predicted`
merge conflicts. See
[ConflictQueueService](../backend/services/ConflictQueueService.md) for the
complete types and eligibility rules.

## IntegrationSessionSnapshot

```go
type IntegrationSessionSnapshot struct {
    SessionID      string `json:"sessionId"`
    State          string `json:"state"`
    Message        string `json:"message"`
    SourceBranch   string `json:"sourceBranch"`
    SourceOID      string `json:"sourceOid"`
    TargetBranch   string `json:"targetBranch"`
    DestinationOID string `json:"destinationOid"`
    UpdateKind     string `json:"updateKind,omitempty"`
    Generation     uint64 `json:"generation"`
    HasResult      bool   `json:"hasResult"`
    Active         bool   `json:"active"`
    Error          string `json:"error,omitempty"`
    UpdatedAt      int64  `json:"updatedAt"`
}
```

`services/integration_session_service.go` defines this review-state snapshot.
The conflicts event carries a separate snapshot:

```go
type SessionConflictSnapshot struct {
    SessionID  string               `json:"sessionId"`
    Generation uint64               `json:"generation"`
    Entries    []ConflictQueueEntry `json:"entries"`
    ScannedAt  int64                `json:"scannedAt"`
    Error      string               `json:"error,omitempty"`
}
```

See [IntegrationSessionService](../backend/services/IntegrationSessionService.md)
for review states and the file-decision workflow.

## Subscribing in the frontend

Use `onEvent()` and return its unsubscribe function from the effect. This
example uses an import relative to `frontend/src/app/`; adjust it for the caller:

```tsx
import { onEvent } from '../shared/runtime/events';

useEffect(() => {
    const unsubscribe = onEvent('files-changed', (event) => {
        const change = event.data;
        // Use the change to refresh the relevant state.
    });
    return () => unsubscribe();
}, []);
```

## Emitting in the backend

```go
s.app.Event.Emit("event-name", payload)
```

See [Event system](../architecture/Event%20System.md) for event ownership and
[State management](../architecture/State%20Management.md) for frontend state.
