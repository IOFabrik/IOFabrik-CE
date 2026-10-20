# FileSystemService

> `services/filesystem_service.go` — ~734 lines. File operations, directory listing, and OS integration.

## Overview

FileSystemService provides file I/O operations that the frontend needs — reading file contents (text or base64-encoded binary), listing directories, opening files in the OS default app, and clipboard operations.

## Constructor

```go
func NewFileSystemService() *FileSystemService {
    return &FileSystemService{}
}
```

No `CommandRunner` needed — uses Go standard library directly.

## Key Methods

### Directory Operations
| Method | Purpose |
|--------|---------|
| `ListDirectory(path)` | List directory contents with file metadata |
| `ListDirectoryWithOptions(path, includeHidden)` | List directory contents with optional hidden entries |
| `ListDirectoryRecursive(path, maxDepth)` | Recursive listing with depth limit |
| `GetDirectorySize(path)` | Calculate total directory size |
| `CreateDirectory(path)` | Create directory (with parents) |

### File Reading
| Method | Purpose |
|--------|---------|
| `ReadTextFile(path)` | Read file as UTF-8 text |
| `ReadFileBase64(path)` | Read file as base64-encoded string (for binary files) |
| `GetFileInfo(path)` | File metadata (size, modified, permissions) |
| `FileExists(path)` | Check if path exists |
| `IsDirectory(path)` | Check if path is a directory |

### OS Integration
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
| `ReadFromClipboard()` | Read text from system clipboard |

## Key Types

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
changes, and **Reload**. An attribute-only change on Windows does not trigger
automatic refresh because the current watcher does not request attribute
notifications. This filter applies to the file browser only. Git status, Save,
history, conflict handling, and watcher coverage keep their existing behavior.

## Usage Notes

- **Text vs Binary:** Use `ReadTextFile` for source code, config files. Use `ReadFileBase64` for images, PDFs, and binary files displayed in [viewers](../../frontend/Viewer%20System.md).
- **Path handling:** All paths should be absolute. The frontend gets repo root from [GitService](GitService.md) and constructs full paths.
- **Security:** File operations are sandboxed to user-accessible paths only. No symlink following outside the repo.

---

**Related:** [FileDialogService](Other%20Services.md#filedialogservice) | [Viewer System](../../frontend/Viewer%20System.md)
