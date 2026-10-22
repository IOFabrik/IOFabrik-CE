# ConflictQueueService

`services/conflict_queue_service.go` tracks conflicted files in the open repository and identifies the decisions available for each file.

The service recomputes the queue when a Git operation may have changed the unmerged files. It sends a full snapshot to the frontend, which subscribes to updates without polling or combining partial changes. The resolution workflow resolves conflicts independently of the queue.

## Architecture

```text
GitService operation (merge, pull, cherry-pick, revert, stash, abort, continue, …)
  → RepoEventBus.Publish(RepoMutated{repoPath, reason})
      → ConflictQueueService schedules a rescan (150ms debounce, coalesced)
          → git ls-files -u -z  →  classify  →  new snapshot (generation++)
              → Wails event `conflictQueue:changed`
```

[RepoEventBus](../../../../services/repo_events.go) publishes repository mutations within the Go process. `GitService` publishes to the bus without depending on `ConflictQueueService`.

## Constructor and wiring

```go
repoEventBus := services.NewRepoEventBus()

gitService := services.NewGitService()
gitService.SetRepoEventBus(repoEventBus)

conflictQueueService := services.NewConflictQueueService()
conflictQueueService.AttachToBus(repoEventBus)
conflictQueueService.SetApp(app) // required for event emission
```

## Bound methods

| Method | Purpose |
|--------|---------|
| `SetRepository(repoPath)` | Bind the queue to a repository, clear prior state, scan once |
| `GetConflictQueue()` | Return the current snapshot without rescanning |
| `Refresh()` | Request an immediate rescan, coalesced with any running scan |
| `ClearRepository()` | Unbind and emit an empty snapshot |

Call `Refresh()` after an action the backend cannot observe through the bus. For example, refresh after the resolution workflow resolves and stages a file.

## Snapshot contract

```go
type ConflictQueueSnapshot struct {
    RepoPath   string               `json:"repoPath"`
    Generation uint64               `json:"generation"`
    Entries    []ConflictQueueEntry `json:"entries"`
    ScannedAt  int64                `json:"scannedAt"` // Unix milliseconds
    Error      string               `json:"error,omitempty"`
}

type ConflictQueueEntry struct {
    Path             string              `json:"path"`
    Kind             ConflictKind        `json:"kind"`
    FileKind         ConflictFileKind    `json:"fileKind"`
    Eligibility      ConflictEligibility `json:"eligibility"`
    IneligibleReason string              `json:"ineligibleReason,omitempty"`
    SizeBytes        int64               `json:"sizeBytes"`
    HasBase          bool                `json:"hasBase"`
    HasOurs          bool                `json:"hasOurs"`
    HasTheirs        bool                `json:"hasTheirs"`
}
```

### Invariants

1. An entry exists if and only if git reported the path as unmerged at scan time.
2. `Generation` increases strictly on every emitted snapshot, including error snapshots, and never resets while the process lives.
3. An error snapshot keeps the last good `Entries` and the last good `ScannedAt`, so the UI shows a warning rather than an empty queue.
4. Entries are sorted alphabetically by `Path`.
5. Snapshots are copied out. Callers cannot mutate service state.

## Classification

`services/conflict_queue_classifier.go` reads `git ls-files -u -z` and resolves every referenced blob size in a single `git cat-file --batch-check` call.

The index stages determine the conflict kind:

| Stages present | Kind |
|---|---|
| base + ours + theirs | `both-modified` |
| ours + theirs | `both-added` |
| base + ours | `deleted-by-them` |
| base + theirs | `deleted-by-us` |
| ours | `added-by-us` |
| theirs | `added-by-them` |
| base | `both-deleted` |

The file kind is `text`, `l5x`, `image`, `binary`, `submodule`, `symlink`, or `unknown`. Classification checks the mode first, then the extension, then up to 8 KB of content from the most representative stage.

Ineligible reasons are `submodule`, `symlink`, `unsupported-mode`, `too-large`, `image`, `binary`, `not-utf8`, and `one-sided`. `too-large` applies when a file exceeds 50 MB or its size cannot be read.

Classification never parses conflict regions. Scan cost is proportional to the number of conflicted files, not repository size.

## Concurrency

- Bus-triggered rescans are debounced by 150 ms, so a burst of mutations produces one scan.
- Scans are serialized. A scan already superseded by another waiting scan is dropped instead of duplicating work.
- A scan whose repository changed while it was running is discarded.

## Scope

The service tracks one open repository. It does not resolve conflicts, parse conflict regions, watch the filesystem, or poll. It rebuilds the queue from Git state after a restart rather than persisting a separate copy.

Related: [GitService](GitService.md) | [FileWatcherService](FileWatcherService.md) | [Event Reference](../../reference/Event%20Reference.md)
