# Other services

These services handle image comparison, native dialogs, session storage, debug logging, portable tools, and ACD previews.

## ImageDiffService

`services/image_diff_service.go` compares images pixel by pixel between Git revisions. The [ImageDiffViewer](../../frontend/Viewer%20System.md) uses it to display image changes.

| Method | Purpose |
|--------|---------|
| `ImageDiff(repoPath, filePath, oldRevision, newRevision)` | Compare two revisions |
| `ImageDiffWorking(repoPath, filePath)` | Compare the working image against HEAD |
| `ImageDiffCommit(repoPath, filePath, commitHash)` | Compare an image commit against its parent |
| `IsImageFile(filePath)` | Check whether the extension supports image diffing |

The service uses the `imgdiff` Go library and returns a base64-encoded PNG with the changed pixels highlighted.

## FileDialogService

`services/file_dialog_service.go` opens the native OS folder picker through Wails v3.

| Method | Purpose |
|--------|---------|
| `OpenFolderDialog()` | Show the native folder picker and return the selection result |

## AuthService

`services/auth_service.go` stores Supabase sessions in the OS keychain. [GitHubService](GitHubService.md) handles GitHub authentication separately.

```go
const (
    keyringService = "com.iofabrik.desktop"
    keyringUser    = "supabase-session"
)
```

| Method | Purpose |
|--------|---------|
| `SaveSession(sessionJSON)` | Store serialized Supabase session in OS keychain |
| `LoadSession()` | Retrieve session from keychain |
| `ClearSession()` | Delete session from keychain |

`go-keyring` selects the platform keychain:

- macOS uses Keychain.
- Windows uses Credential Manager.
- Linux uses Secret Service or libsecret.

## DebugService

`services/debug_service.go` exposes the [debug logger](../../infrastructure/Debug%20Logger.md) singleton to the frontend.

| Method | Purpose |
|--------|---------|
| `IsEnabled()` | Check if debug logging is active |
| `SetEnabled(enabled)` | Toggle debug logging |
| `GetLogs(filter)` | Get recent log entries |
| `ExportLogs()` | Export to timestamped JSON file |
| `ClearLogs()` | Clear ring buffer |

`main.go` passes the Wails app to `GetDebugLogger().SetApp(app)` so the logger can emit `debug:new-log` events.

## LocalBinService

`services/local_bin_service.go` validates the portable tools supplied by the Windows offline installer. It does not download or replace tools at runtime.

### Portable tools

The full installer supplies MinGit and git-lfs. Missing tools or BusyBox MinGit cause validation to fail with instructions to reinstall using the full installer.

### Key methods

| Method | Purpose |
|--------|---------|
| `GetStatus()` | Report the managed tool paths and whether each tool exists |
| `EnsurePortableToolchainIfNeeded()` | Validate and prepare the installed toolchain |
| `EnsurePortableToolchain()` | Validate tools, refresh CLI paths, and initialize LFS without network access |

On other platforms, preparation returns without changing tools. On Windows, successful preparation refreshes the CLI resolver and runs `git lfs install --skip-repo`.

### Progress event

The service emits `local-bin:progress` when preparation completes successfully:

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

The completion event uses `Component: "toolchain"`, `Phase: "done"`, `Percent: 100`, and `Success: true`.

## PreviewGenerationService

`services/preview_generation_service.go` generates a preview from an ACD, and `services/acd_build.go` builds an ACD from saved project files, through the Logix Designer SDK helper. The service checks the LDSDK capability gate and requires Windows x64 and the SDK service. It runs one request at a time and emits `preview-progress` events for the current stage.

| Method | Purpose |
|--------|---------|
| `GeneratePreview(repoPath, sourcePath, operationID)` | Validate the project, run the SDK helper, and publish the completed preview |
| `BuildACD(repoPath, tree, project, operationID)` | Build and check one ACD from the files in a Git tree, and keep it in app storage |
| `OpenBuiltACD(repoPath, tree, project)` | Open a copy of the built ACD in Studio 5000 |
| `DiscardPreview(repoPath)` | Prevent a pending request from publishing after the project changes or closes |

The service validates the source and preview destination, checks for interrupted SDK work, and coordinates publication with repository mutations. `SetApp()` reconciles interrupted preview publication at startup. `ServiceShutdown()` waits for active work to finish.

---

Related: [Services Index](../Services%20Index.md) | [Backend Architecture](../Backend%20Architecture.md)
