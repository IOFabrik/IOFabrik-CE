# Backend architecture

Backend services live in `services/*.go`. Use this page when adding or changing a service to follow the shared conventions for CLI execution, storage, concurrency, and error handling.

## Service pattern

A service that runs CLI commands and emits events follows this pattern:

```go
// services/my_service.go

type MyService struct {
    runner *CommandRunner    // CLI execution (most services need this)
    app    *application.App // Only if the service emits events
}

func NewMyService() *MyService {
    return &MyService{
        runner: NewCommandRunner(),
    }
}

// SetApp is called from main.go after app creation (only if needed)
func (s *MyService) SetApp(app *application.App) {
    s.app = app
}

// Exported methods become TypeScript bindings automatically
func (s *MyService) DoSomething(repoPath string) OperationResult {
    result := s.runner.RunGit(repoPath, "status", "--porcelain")
    if !result.Success {
        return failedOp("The project status could not be read. Check the folder and try again.")
    }
    return successOp("Done")
}
```

### Key rules

1. Name the constructor `New<ServiceName>()`.
2. Run CLI commands through `CommandRunner`. Do not call `exec.Command()` directly.
3. Return `OperationResult{Success, Message, Error}` from mutations.
4. Return typed structs from queries so Wails can serialize them for TypeScript.
5. Pass the Wails app through `SetApp()` in `main.go` when a service emits events.

## OperationResult, standard return type

Mutation methods, such as commit, push, and merge, use this return type:

```go
type OperationResult struct {
    Success bool   `json:"success"`
    Message string `json:"message,omitempty"`
    Error   string `json:"error,omitempty"`
}

// Convenience constructors
func successOp(msg string) OperationResult
func failedOp(errMsg string) OperationResult
```

Generated bindings use the JSON field names. The frontend checks `.success` and displays `.message` in a success toast or `.error` in an error toast.

## Service registration

All services are registered in `main.go`:

```go
app := application.New(application.Options{
    Services: []application.Service{
        application.NewService(services.NewGitService()),
        application.NewService(services.NewLFSService()),
        application.NewService(services.NewGitHubService()),
        // ... 13 more in the initial registration
    },
})

appUpdateService := services.NewAppUpdateService(Version, app)
app.RegisterService(application.NewService(appUpdateService))
```

After creating the app, pass it to services that need to emit events. For example:

```go
progressService.SetApp(app)
fileWatcherService.SetApp(app)
repoSettingsService.SetApp(app)
services.GetDebugLogger().SetApp(app)
localBinService.SetApp(app)
```

See [Services Index](Services%20Index.md) for the complete list.

## CommandRunner, CLI execution engine

See [CommandRunner](../infrastructure/CommandRunner.md) for details.

Run CLI commands through `CommandRunner` in `services/runner.go`. It handles:

- Timeouts, with a 30-second default.
- Platform-specific environment cleanup, including Windows ASKPASS removal.
- Non-interactive execution with `GIT_TERMINAL_PROMPT=0`.
- Debug logging for each command.
- Hidden console windows on Windows.

Use these methods to run commands:

| Method | Use Case |
|--------|----------|
| `RunGit(repoPath, args...)` | Standard git commands |
| `RunGh(workDir, args...)` | GitHub CLI commands |
| `RunGitRaw(repoPath, args...)` | Binary output for images and PDFs |
| `Run(workDir, name, args...)` | Arbitrary CLI commands |
| `RunWithContext(ctx, ...)` | Custom timeout for authentication flows |
| `RunWithStdin(workDir, stdin, name, args...)` | Stdin injection |

Most calls return a `CommandResult`. `RunGitRaw` returns bytes and an error.

```go
type CommandResult struct {
    Stdout   string
    Stderr   string
    ExitCode int
    Success  bool
    Error    string
}
```

## CLI resolver, binary path resolution

See [CLI Resolver](../infrastructure/CLI%20Resolver.md) for details.

`services/cli_resolver.go` resolves `git`, `gh`, and `git-lfs` binaries in this order:

1. Managed binaries in Windows `%LOCALAPPDATA%\IOFabrik\tools\bin`.
2. Bundled macOS app resources in `.app/Contents/Resources/`.
3. The system `PATH`, using `exec.LookPath()`.
4. Common installation paths, including Windows Program Files and Scoop.
5. A bare command name such as `"git"`, which leaves the final lookup to the OS.

The resolver caches results with `sync.Once`. Call `RefreshCLIPaths()` after installing tools.

## Data paths, storage layout

See [Data Paths](../infrastructure/Data%20Paths.md) for details.

`services/data_paths.go` defines configuration, log, and tool directories:

| Data | Windows | macOS |
|------|---------|-------|
| Settings | `%LOCALAPPDATA%\IOFabrik\config\settings.json` | `~/Library/Application Support/IOFabrik/config/settings.json` |
| Repo settings | `%LOCALAPPDATA%\IOFabrik\config\repositories\` | `~/Library/Application Support/IOFabrik/config/repositories/` |
| Logs | `%LOCALAPPDATA%\IOFabrik\logs\` | `~/Library/Caches/IOFabrik/logs/` |
| Portable tools | `%LOCALAPPDATA%\IOFabrik\tools\bin\` | N/A |

At startup, `RunDataLayoutMigration()` moves legacy `iofabrik` paths to the canonical `IOFabrik` paths. The migration runs once and preserves existing data.

## Debug logger, ring-buffer logging

See [Debug Logger](../infrastructure/Debug%20Logger.md) for details.

`services/debug_logger.go` holds up to 5,000 entries in a thread-safe singleton ring buffer. Entries use the `command`, `method`, `event`, `error`, and `lifecycle` categories.

An `atomic.Bool` flag controls logging. The logger masks GitHub personal access tokens and URL passwords, exports JSON files to the log directory, and removes exports after seven days. It emits new entries through `debug:new-log`.

## Concurrency patterns

Use Go concurrency for independent operations, such as parallel configuration reads:

```go
// Parallel git config reads (SettingsService)
var wg sync.WaitGroup
wg.Add(2)
go func() { defer wg.Done(); localName = s.runner.RunGit(...) }()
go func() { defer wg.Done(); globalName = s.runner.RunGit(...) }()
wg.Wait()
```

- Use `sync.WaitGroup` to wait for parallel CLI calls.
- Use `sync.Once` for one-time initialization, such as CLI resolution.
- Use `sync.Mutex` to protect shared mutable state in services such as the debug logger and file watcher.
- Use `atomic.Bool` for flags, such as the debug toggle.
- Support context cancellation for background goroutines, including file watchers and maintenance tasks.

## Error handling

- Check `CommandResult.Success` after a CLI call. Translate failures into a message the user can act on before returning `failedOp(...)`.
- Explain parse failures without exposing raw parser output.
- Use the default 30-second timeout or set a per-call timeout through a context.
- Follow the [user-facing terminology](../../product/User-Facing%20Terminology.md) guidelines for all displayed errors.

---

Next: [Services Index](Services%20Index.md) | [CommandRunner](../infrastructure/CommandRunner.md) | [CLI Resolver](../infrastructure/CLI%20Resolver.md) | [Data Paths](../infrastructure/Data%20Paths.md)
