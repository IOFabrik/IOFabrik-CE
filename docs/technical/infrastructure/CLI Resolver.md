# CLI resolver

`services/cli_resolver.go` locates `git` and `git-lfs` for backend services.
Use its path functions with [CommandRunner](CommandRunner.md) instead of choosing
an executable path in each service.

## Resolution order

The resolver checks each tool in this order:

1. On Windows, managed binaries under `%LOCALAPPDATA%\IOFabrik\tools\bin`.
   Git candidates include `git\cmd\git.exe` and `git\bin\git.exe`.
2. On macOS, binaries in the app bundle's `Contents/Resources` directory.
   Git and LFS use `git/bin/`.
3. The system `PATH`, through `exec.LookPath`.
4. On Windows, common installation directories under Program Files, local
   Programs and Scoop's `apps/<tool>/current` directory.
5. The bare command name, so command execution can make a final `PATH` lookup.

On Windows, `cmd\git.exe` and `bin\git.exe` are launchers that start the real Git as
a second process. The resolver returns the real one, for example
`mingw64\bin\git.exe`, when it exists. `CommandRunner` extends `PATH` as the launcher
does.

Windows uses managed tools instead of app-bundle resources. Linux uses the
system `PATH` and bare-name fallback.

## Path functions

```go
func GitPath() string // Resolved Git path, or "git"
func LfsPath() string // Resolved LFS path, or "git-lfs"

func RefreshCLIPaths() // Clear the cache and resolve all paths again
```

The resolver shares one `sync.Once` cache across both tools. The first path
request resolves them together. Later requests reuse those results until
`RefreshCLIPaths()` resets the cache.

[LocalBinService](../backend/services/Other%20Services.md#localbinservice) calls
`RefreshCLIPaths()` when preparing the toolchain supplied by the Windows
installer. Call it after tools change at runtime. Ordinary commands can use the
cached paths.

## Diagnosing resolution problems

If a tool is missing or the app runs the wrong version:

1. Check the startup log for `[cli_resolver]` to see the selected paths.
2. Check command entries in the [debug log](Debug%20Logger.md) to see which
   executable the runner used.
3. Use `GitService.GetGitVersion()` and `LFSService.GetLFSVersion()` to inspect
   the detected versions. `RepositorySettingsService.DiagnoseRepository()`
   reports repository recovery state.

See [Data paths](Data%20Paths.md) for the managed-tools directory.
