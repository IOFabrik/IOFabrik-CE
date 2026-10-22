# Debug logger

`services/debug_logger.go` contains the shared, thread-safe logger. It keeps the
most recent 5,000 entries in memory and can stream them to the frontend. Logging
starts disabled and can be toggled at runtime through
[DebugService](../backend/services/Other%20Services.md#debugservice).

## Access and entry format

Use `GetDebugLogger()` to get the singleton. `sync.Once` initializes its buffer.

```go
type LogEntry struct {
    ID        int64       `json:"id"`
    Timestamp time.Time   `json:"timestamp"`
    Level     LogLevel    `json:"level"`
    Category  LogCategory `json:"category"`
    Source    string      `json:"source"`
    Message   string      `json:"message"`
    Details   LogDetails  `json:"details"`
    Duration  int64       `json:"duration"`
}
```

IDs increase with each entry. Levels are `info`, `warn`, `error` and `debug`.
`Duration` is milliseconds, or `-1` when it does not apply. `LogDetails` holds
command arguments, the working directory, stdout, stderr and exit status, or
method and error details. See the source for its complete fields.

| Category | Records | Example |
| --- | --- | --- |
| `command` | CLI executions | `git status`, `gh auth status` |
| `method` | Service method calls | `GitService.CommitAll` |
| `event` | Wails event emissions | A file-change notification |
| `error` | Caught errors | A parse failure or timeout |
| `lifecycle` | App start, stop and initialization | A logging state change |

## Disabled logging and buffer limits

Ordinary `Log()` calls return after an `atomic.Bool` check when logging is
disabled. Changing the enabled state still records a lifecycle entry and emits
`debug:state-changed` when an app is attached.

The preallocated circular buffer overwrites its oldest entry after it fills.
Exported entries are the records still in that buffer, not a complete session
history. CommandRunner limits logged stdout and stderr to 2,048 bytes per field
before appending a truncation marker.

## Credential redaction

Before storing an entry, the logger masks recognized GitHub PAT, GitHub OAuth,
fine-grained GitHub PAT and GitLab PAT patterns, plus passwords in HTTP URLs.
It applies those patterns to the source, message and command-detail strings,
including each argument.

Redaction matches known patterns. Do not pass credentials or sensitive method
inputs to the logger on the assumption that it will recognize every secret.

## Export and cleanup

`DebugService.ExportLogs()` calls the logger's `Export()` method. It writes the
current buffer as JSON under the [logs directory](Data%20Paths.md):

```text
<LogsDir>/debug-2026-03-17-103000.json
```

The method returns the path, or an empty string if export fails. At startup,
`main.go` calls `CleanOldExports()` to remove files in that directory older than
seven days.

## Live events

After `SetApp()` attaches the Wails app, each new entry emits `debug:new-log`:

```go
app.Event.Emit("debug:new-log", entry)
```

The frontend DebugPage subscribes to that event to display new records. See the
[event reference](../reference/Event%20Reference.md) for the subscription pattern.

## Logging from services

Use the `LogMethod()` helper to record a method call and its completion:

```go
done := LogMethod("GitService.CommitAll", nil)
// Perform the operation and obtain result.
done(result, nil)
```

The returned function records the result and elapsed time. Call it when the
operation finishes, usually through a deferred closure that reads the final
result. [CommandRunner](CommandRunner.md) records ordinary CLI calls itself;
services do not need to duplicate those entries.
