# CommandRunner

`services/runner.go` is the shared execution path for Git, Git LFS
and other external tools. Services use it to apply working directories,
timeouts, platform handling and diagnostic logging consistently.

## Choosing a method

`NewCommandRunner()` creates a runner with a 30-second timeout.

```go
func NewCommandRunner() *CommandRunner

// Use the runner's timeout.
func (r *CommandRunner) Run(workDir, name string, args ...string) CommandResult
func (r *CommandRunner) RunWithStdin(workDir, stdinInput, name string, args ...string) CommandResult

// Let the caller's context control the deadline and cancellation.
func (r *CommandRunner) RunWithContext(ctx context.Context, workDir, name string, args ...string) CommandResult
func (r *CommandRunner) RunWithContextAndStdin(ctx context.Context, workDir, stdinInput, name string, args ...string) CommandResult

// Resolve the tool through cli_resolver.go.
func (r *CommandRunner) RunGit(repoPath string, args ...string) CommandResult
func (r *CommandRunner) RunGitWithStdin(repoPath, stdinInput string, args ...string) CommandResult

// Read binary Git output without converting it to text.
func (r *CommandRunner) RunGitRaw(repoPath string, args ...string) ([]byte, error)
```

Pass the executable and each argument separately. `RunGit()` uses
the [CLI resolver](CLI%20Resolver.md). Use `LfsPath()` when invoking `git-lfs`
directly. Each service can keep its own runner instance.

## Results and errors

```go
type CommandResult struct {
    Stdout   string `json:"stdout"`
    Stderr   string `json:"stderr"`
    ExitCode int    `json:"exitCode"`
    Success  bool   `json:"success"`
    Error    string `json:"error,omitempty"`
}
```

The text methods return stdout and stderr without trimming whitespace.
`Success` is true when the process finishes without an execution error.
`ExitCode` is the process exit code when available, or `-1` for another execution
failure. `Error` contains the execution error, or the context error after a
cancellation or deadline.

Keep raw command output in diagnostics. Translate failures into an
`OperationResult` with a user-facing message and recovery action before returning
them to the UI.

## Timeouts and cancellation

`Run()`, `RunWithStdin()` and `RunGitRaw()` use `runner.Timeout`, which defaults
to 30 seconds. With this default, a Git command that writes the index, such as
`checkout`, `restore`, `add` or `commit`, gets five minutes in `Run()` and
`RunWithStdin()`, because it can work on every file of a large project. The context
methods use the supplied context instead. Give long operations, such as
authentication or large transfers, an explicit deadline.

When a context expires, the command fails and the text methods report the context
error. The runner sets a two-second `WaitDelay` to bound waits on inherited output
pipes.

A cancelled Git command also stops the programs that Git started, because one that
continues could still change the project after the caller reported a failure. On
Windows, the runner ends each generation of processes through the Windows API
and waits up to 10 seconds in total for them to exit. It does not use `taskkill`,
because starting a program can take many seconds on a busy computer. On macOS and
Linux, the runner stops the process group.

Git cannot remove its `index.lock` when it is stopped. On Windows, the runner removes
the lock if a program held it open before the stop and no program holds it open
afterwards. It keeps a lock that nobody held open, because it can belong to a Git
command in a terminal that waits for its editor. On macOS and Linux, the lock stays.

## Console on Windows

The app has no console, so Windows would start a console host for each Git command.
That takes about as long as a short Git command. `services/shared_console_windows.go`
gives the app one hidden console before the first Git command, and Git and the
programs that Git starts use it. The console comes from a short-lived Git command,
because a console that the app creates itself would show a window first. This is
the only Git command that starts outside the runner.

If a hook sends Ctrl+C or Ctrl+Break to its whole console, the app ignores it.
Without a shared console, each Git command gets a hidden console of its own. Other
programs always do.

## Child-process environment

On Windows, the runner removes these inherited prompt handlers:

- `GIT_ASKPASS`
- `SSH_ASKPASS`
- `VSCODE_GIT_ASKPASS_MAIN`
- `VSCODE_GIT_ASKPASS_NODE`
- `VSCODE_GIT_ASKPASS_EXTRA_ARGS`

It also sets non-interactive credential behavior:

```text
GIT_TERMINAL_PROMPT=0
GCM_INTERACTIVE=never
GIT_SSH_COMMAND=ssh -o BatchMode=yes
```

The Windows child `PATH` starts with the executable's own directory when known,
then available managed-tool and resolved-tool directories. This lets Git find its supporting binaries. The runner hides child console
windows on Windows. Other platforms inherit the process environment without
these Windows prompt and `PATH` adjustments.

Git commands set `GIT_OPTIONAL_LOCKS=0` so read-only queries do not refresh the
index while preview generation captures repository state. Required mutation locks
remain enabled. A runner with an operation-local index sets `GIT_INDEX_FILE` for
that child process only.

## Diagnostic logging

When [debug logging](Debug%20Logger.md) is enabled, the text execution methods log
the command, arguments, working directory, exit status, elapsed time and output.
They limit each stdout and stderr field to 2,048 bytes before appending a
truncation marker. `RunGitRaw()` logs the output byte count instead of binary
contents. The logger redacts recognized credential patterns.

Streaming methods leave output parsing and redacted diagnostic logging to their
callers. See [Backend architecture](../backend/Backend%20Architecture.md) for
service conventions.
