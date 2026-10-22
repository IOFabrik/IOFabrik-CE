# LFSService

`services/lfs_service.go` manages Git Large File Storage for binary files used in industrial automation, including images, PDFs, 3D models, and proprietary PLC files. `LFSService` handles tracking patterns, locks, transfers, and local cleanup.

## Constructor

```go
func NewLFSService() *LFSService {
    return &LFSService{
        runner: NewCommandRunner(),
    }
}
```

## Key methods

### LFS status & setup

| Method | Purpose |
|--------|---------|
| `IsLFSInstalled()` | Check if git-lfs CLI is available |
| `IsLFSEnabled(repoPath)` | Check if LFS is set up in this repo |
| `InitializeLFS(repoPath)` | Run `git lfs install` in repo |

### Track / untrack patterns

| Method | Git Command | Purpose |
|--------|------------|---------|
| `TrackPattern(repoPath, pattern)` | `git lfs track "<pattern>"` | Add LFS tracking pattern |
| `UntrackPattern(repoPath, pattern)` | `git lfs untrack "<pattern>"` | Remove LFS tracking pattern |
| `GetTrackedPatterns(repoPath)` | Parse `.gitattributes` | List all LFS-tracked patterns |
| `GetPresetPatterns()` | No CLI call | List preset patterns and their categories |

### LFS presets

`GetPresetPatterns()` returns individual patterns with descriptions and categories. The list includes industrial project files, archives, CAD models, images, and documents. For the complete list, read `presetPatterns` in `services/lfs_service.go`. Apply a selected pattern through `TrackPattern()`.

### Lock management

| Method | Git Command | Purpose |
|--------|------------|---------|
| `LFSLock(repoPath, path)` | `git lfs lock <path>` | Lock a file for exclusive editing |
| `LFSUnlock(repoPath, path, force)` | `git lfs unlock <path>` | Release lock |
| `LFSLocks(repoPath)` | `git lfs locks` | List all current locks |
| `GetOwnLocks(repoPath)` | Read and filter LFS locks | List locks owned by the configured Git user |

### Fetch / push / prune

| Method | Git Command | Purpose |
|--------|------------|---------|
| `LFSFetch(repoPath, remote, refs...)` | `git lfs fetch <remote> [refs...]` | Download selected LFS objects |
| `LFSFetchAll(repoPath)` | `git lfs fetch --all` | Download all LFS objects |
| `LFSPull(repoPath, remote)` | `git lfs pull <remote>` | Download and check out LFS files |
| `LFSPush(repoPath, remote, ref)` | `git lfs push <remote> <ref>` | Upload LFS objects for a ref |
| `LFSPushAll(repoPath, remote)` | `git lfs push --all <remote>` | Upload all LFS objects |
| `LFSPrune(repoPath)` | `git lfs prune` | Remove old local LFS objects |

### Large file detection

| Method | Purpose |
|--------|---------|
| `GetUntrackedLargeFiles(repoPath, thresholdMB)` | Find new untracked or staged files above the size threshold in megabytes |
| `LFSStatus(repoPath)` | Read LFS tracking status |

## Auto-track flow

Before saving, `useLfsAutoTrackBeforeSave` reads the tracked patterns and calls `getLFSAutoTrackCandidates(changedFiles, patterns)`. It selects added or untracked files with non-text extensions that LFS does not already track. This flow does not inspect file sizes.

```text
User selects Save Changes
  → Read tracked patterns with GetTrackedPatterns()
  → Find candidates with getLFSAutoTrackCandidates()
  → If candidates exist, show LFSAutoTrackModal
  → User confirms the files to track
  → Apply each selected pattern with TrackPattern()
  → Include .gitattributes in the selected Save paths
  → Run the pending Save action
```

Cancelling the dialog cancels the pending Save. The hook rejects late work after the project changes. `GetUntrackedLargeFiles()` is a separate API for size-based detection.

See [Explorer feature](../../frontend/features/Explorer%20Feature.md) for the frontend integration.

## Key types

```go
type PresetPattern struct {
	Pattern     string `json:"pattern"`
	Description string `json:"description"`
	Category    string `json:"category"` // e.g., "industrial", "media", "documents"
}

type LFSLock struct {
	Path   string `json:"path"`
	Owner  string `json:"owner"`
	ID     string `json:"id"`
	Locked string `json:"locked"` // Timestamp
}

type UntrackedLargeFile struct {
	Path     string `json:"path"`     // Relative to repo root
	Size     int64  `json:"size"`     // Size in bytes
	IsBinary bool   `json:"isBinary"` // True if content detected as non-text
}
```

---

Related: [GitService](GitService.md) | [RepositorySettingsService](RepositorySettingsService.md) | [Explorer Feature](../../frontend/features/Explorer%20Feature.md)
