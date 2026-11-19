# FileSystemService

`services/filesystem_service.go` provides file and directory access for the frontend. `FileSystemService` reads text and base64-encoded files, lists directories, opens files with the OS default application, and accesses the clipboard.

## Constructor

```go
func NewFileSystemService() *FileSystemService {
    return &FileSystemService{}
}
```

The constructor has no dependencies. File reads and directory listings use the Go standard library.

## Key methods

### Directory operations

| Method | Purpose |
|--------|---------|
| `ListDirectory(path)` | List directory contents with file metadata |
| `ListDirectoryWithOptions(path, includeHidden)` | List directory contents with optional hidden entries |

### File reading

| Method | Purpose |
|--------|---------|
| `ReadTextFile(path)` | Read file as UTF-8 text |
| `ReadFileBase64(path)` | Read a binary file as a base64-encoded string |

### OS integration

| Method | Purpose |
|--------|---------|
| `OpenFile(path)` | Open file in OS default application |
| `OpenURL(url)` | Open URL in default browser |
| `RevealInFinder(path)` | Show file in Finder/Explorer |
| `OpenInTerminal(path)` | Open terminal at path |
| `MoveToTrash(path)` | Move file to Trash/Recycle Bin |

### Clipboard

| Method | Purpose |
|--------|---------|
| `CopyToClipboard(text)` | Copy text to system clipboard |

## Key types

```go
type FileEntry struct {
    Name        string `json:"name"`
    Path        string `json:"path"`
    IsDirectory bool   `json:"isDirectory"`
    Size        int64  `json:"size"`
    Extension   string `json:"extension"`
    ModTime     int64  `json:"modTime"` // Unix milliseconds
    IsHidden    bool   `json:"isHidden"`
}

type DirectoryContents struct {
    Path          string      `json:"path"`
    Entries       []FileEntry `json:"entries"`
    Error         string      `json:"error,omitempty"`
    IncludeHidden bool        `json:"includeHidden"`
}
```

## Hidden entries

An entry is hidden when its name starts with `.` or, on Windows, its metadata
contains `FILE_ATTRIBUTE_HIDDEN`. Other Windows attributes alone do not hide it.
The same classification controls filtering and `FileEntry.IsHidden` for files
and directories. `ListDirectory` excludes hidden entries. Setting
`includeHidden` to `true` includes them.

The listing reads each entry's metadata once for visibility, size, and modification
time. If metadata is unavailable, visibility falls back to the name rule and
size and modification time remain zero. Listing does not change file attributes.

Each listing reads current metadata. The Explorer reloads on navigation, toggle
changes, and Reload. An attribute-only change on Windows does not trigger
automatic refresh because the current watcher does not request attribute
notifications. This filter applies to the file browser only. Git status, Save,
history, conflict handling, and watcher coverage keep their existing behavior.

## Usage notes

- Use `ReadTextFile` for source code and configuration files. Use `ReadFileBase64` for images, PDFs, and binary files displayed in [viewers](../../frontend/Viewer%20System.md).
- Pass absolute paths. The frontend gets the repository root from [GitService](GitService.md) and constructs full paths.
- File access uses the running user's OS permissions. The file readers do not enforce a repository boundary or reject symlinks.

## Immutable comparison capture

The [captured comparison contract](../../frontend/Viewer%20System.md#captured-plc-comparisons)
uses validated immutable source sets from both revisions. `GitService` owns
comparison capture. The ordinary file-reading methods above do not establish
the same repository containment, revision identity, or lifetime guarantees.

The app owns repository containment, physical-path and file checks, resource
limits, and capture lifetime. A comparison retains file-level read and interpretation
failures without converting them into empty files or deletions. ACD indexes its
captured data and prepares every Git file subject before publication. Later
selected details derive from those same bytes without further filesystem reads.
`GitService.ProjectCapturedACDPreviewXML` is a pure projection query, separate
from the working-preview cache used by the browsing readers. Full-file ACD browsing
retains its existing selected-content reader contract.

---

Related: [FileDialogService](Other%20Services.md#filedialogservice) | [Viewer System](../../frontend/Viewer%20System.md)
