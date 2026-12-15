# GitService

`services/git_service.go` runs repository operations through the Git CLI. `GitService` handles local status, saves, branches, merges, conflicts, stashes, diffs, and recovery.

## Constructor

```go
gitService := services.NewGitService()
```

Methods return their results synchronously. Repository mutations also publish to `RepoEventBus` so dependent services can refresh. For operations that stream progress to the frontend, see [ProgressService](ProgressService.md).

## Method categories

The tables below list the main methods. Read `services/git_service.go` and the generated bindings for the full API and result types.

### Repository operations

| Method | Purpose |
|--------|---------|
| `DetectRepo(path)` | Inspect a folder and return repository information |
| `InitRepo(path)` | Initialize a repository |
| `InitRepoWithLFS(path)` | Initialize a repository with LFS |
| `GetRemoteURL(repoPath)` | Read a remote URL |
| `OriginRemoteURL(repoPath)` | Read the origin URL |
| `OriginRemoteBranches(repoPath)` | List branches advertised by origin |

### Status and changes

| Method | Purpose |
|--------|---------|
| `Status(repoPath)` | Read the branch, upstream, and changed files from local data |
| `HasChanges(repoPath)` | Check for local changes |
| `HasStagedChanges(repoPath)` | Check for staged changes |
| `AddFiles(repoPath, paths)` | Stage selected files |
| `Unstage(repoPath, path)` | Unstage a file |

`Status` uses local data when opening or refreshing a project. A branch can
have an upstream without a local tracking ref. Ahead and behind counts describe
the last known state. Use **Sync** to check the selected branch on the server.

### Commit operations

| Method | Purpose |
|--------|---------|
| `CommitAll(repoPath, message)` | Collect changed paths and save them through the selected-path transaction |
| `CommitFiles(repoPath, message, paths)` | Save selected paths through the transaction in `services/git_file_actions.go` |
| `Commit(repoPath, message)` | Save staged changes |
| `GetRecentCommits(repoPath, limit)` | Read recent commit history |
| `ShowCommit(repoPath, hash)` | Read commit details |
| `GetCommitGraph(repoPath, limit)` | Read the commit graph |

History details and ordinary file patches use the selected saved version and its
actual first parent, including at shallow boundaries. A missing parent remains
unavailable rather than turning the version into an apparent root. NUL-separated
metadata and file records preserve literal subjects, bodies, and rename paths.
The project's effective Git replacement controls remain in force.

### Branch operations

| Method | Purpose |
|--------|---------|
| `GetCurrentBranch(repoPath)` | Read the checked-out branch name |
| `Branches(repoPath)` | List local and remote branches |
| `CreateBranchAndCheckout(repoPath, branchName)` | Create and switch to a branch |
| `CheckoutBranch(repoPath, branchName)` | Switch to an existing branch |
| `DeleteBranch(repoPath, branchName, confirm)` | Delete a confirmed, untracked local branch |
| `RenameBranch(repoPath, oldName, newName, confirm)` | Rename a confirmed, untracked local branch |

### Sync

[IntegrationSessionService](IntegrationSessionService.md) checks the selected
working copy, saved branch, and destination. [ProgressService](ProgressService.md)
streams the transfer. Opening the project, saving, and completing a local merge
leave shared branches unchanged.

### Merge operations

| Method | Purpose |
|--------|---------|
| `CheckBranchConflicts(repoPath, targetBranch, sourceBranch...)` | Analyze an explicit merge target and source |
| `StartMergeWithOptions(repoPath, targetBranch, sourceBranch, options)` | Start a merge with the selected options |
| `AbortMerge(repoPath)` | Cancel an unfinished merge |
| `CompleteMerge(repoPath, message)` | Save a completed merge |
| `GetMergeState(repoPath)` | Inspect active or interrupted repository operations |
| `GetConflictedFiles(repoPath)` | List files with unresolved conflicts |
| `GetLocalRecovery` | Read the original versions and staged choices for the current operation |
| `ResolveRecoveryFile` | Stage one verified whole-file choice |
| `FinishLocalRecovery` | Finish the reviewed local merge or restore |
| `CancelLocalRecovery` | Restore the original checkout after confirmation |

Merge checks compare the saved commits of two local branches. A remote
tracking ref cannot substitute for either branch. Before switching branches,
`StartMergeWithOptions` checks that the project is clean and both commits
still match the review. The destination stays at its local revision until
the merge changes it. Completing a regular or squash merge saves the result
locally. Choose **Sync** separately to share it.

### Conflict resolution

| Method | Purpose |
|--------|---------|
| `ResolveConflictKeepOurs(repoPath, filePath)` | Keep the current version |
| `ResolveConflictKeepTheirs(repoPath, filePath)` | Keep the incoming version |
| `ResolveConflictKeepBoth(repoPath, filePath)` | Keep both versions |
| `MarkResolved(repoPath, filePath)` | Stage a resolved file |

The conflict viewer also uses token-checked content and region-decision APIs. See the [conflict queue documentation](ConflictQueueService.md).

### Stash operations

| Method | Purpose |
|--------|---------|
| `StashPush(repoPath, message)` | Store working changes in a stash |
| `StashPop(repoPath)` | Restore the latest stash |
| `StashList(repoPath)` | List saved stashes |
| `StashDrop(repoPath, index, confirm)` | Delete a stash after confirmation |

### Undo and reset

| Method | Purpose |
|--------|---------|
| `ResetSoftHead(repoPath, n, confirm)` | Undo saved snapshots while keeping their changes staged |
| `ResetHardHead(repoPath, confirm)` | Discard uncommitted work, reset to the latest save, and remove untracked files after confirmation |
| `DiscardAll(repoPath, confirm)` | Unstage changes, restore tracked files, and remove untracked files after confirmation |
| `DiscardFile(repoPath, filePath, confirm)` | Discard one file's changes after confirmation |

### Diffs and file contents

| Method | Purpose |
|--------|---------|
| `DiffWorkingRaw(repoPath, filePath)` | Read a working-file diff |
| `DiffCommitFileRaw(repoPath, hash, filePath)` | Read a file diff for a commit |
| `DiffMergeReviewFileRaw(repoPath, targetBranch, sourceBranch, filePath)` | Read a file diff for merge review |
| `ReadFileAtRevision(repoPath, filePath, revision)` | Read text at a revision |
| `GetFileAtRevisionBase64(repoPath, filePath, revision)` | Read binary contents at a revision |

#### Captured Working Changes semantics

PLC comparisons use one captured `HEAD`-to-working pair for the Git file list, Pretty, Raw,
and original inspection. Staged and unstaged edits contribute to the final
working contents. Git records retain old and new paths for additions, removals,
and renames. Unavailable reads remain distinct from known absence.
`CaptureFileComparison` and `CaptureACDComparison` own these reads and their
consistency checks. Ordinary text-diff routes retain their existing loaders.
See the [captured comparison contract](../../frontend/Viewer%20System.md#captured-plc-comparisons).

`ProjectCapturedACDPreviewXML(contentBase64, request)` returns a bounded header,
metadata, schema, declaration, declaration schema, or property projection.
It accepts the comparison's supplied original bytes and performs no filesystem,
Git, SDK, cache, or revision lookup. It validates the complete XML before
returning a projection, including when only a header is requested. The query
checks UTF-8, XML 1.0 characters and declarations, duplicate attributes, depth,
input and output size, streaming work, cancellation, and its deadline.
It leaves the supplied original and signed inventory unchanged.

Large ACD comparisons use two bounded transfers. For responses with more
than 64 MiB of payload, `ReadACDComparisonField` delivers each large field
from the sealed capture in order. The viewer finishes the transfer before
publishing the comparison. Verified originals appear once per revision.
Raw carries separate bytes only where the physical source needs them.

When an XML projection request exceeds 16 MiB of base64, the viewer sends
ordered chunks with `ProjectCapturedACDPreviewXMLChunk`. The last call validates
and projects the entire XML under the same limits as the single-call method.
Each direction allows two pending transfers. Completion, abandonment or
30 seconds of inactivity releases the transfer.

### Interrupted operation recovery

| Method | Purpose |
|--------|---------|
| `GetMergeState(repoPath)` | Detect merge, cherry-pick, revert, bisect, patch-application, detached-HEAD, and lock states |
| `AbortCurrentOperation(repoPath)` | Abort the detected interrupted operation |
| `AbortCherryPick(repoPath)` | Cancel an interrupted cherry-pick |
| `AbortRevert(repoPath)` | Cancel an interrupted revert |
| `CheckForStaleLocks(repoPath)` | List stale lock files |

## Key types

```go
type FileStatus struct {
	Path    string `json:"path"`
	OldPath string `json:"oldPath,omitempty"`
	Name    string `json:"name"`
	Status  string `json:"status"` // "added", "modified", "deleted", "renamed", "untracked"
}

type CommitInfo struct {
	Hash         string `json:"hash"`
	ShortHash    string `json:"shortHash"`
	Message      string `json:"message"`
	Author       string `json:"author"`
	AuthorEmail  string `json:"authorEmail"`
	Date         string `json:"date"`
	RelativeDate string `json:"relativeDate"`
}

type BranchInfo struct {
	Name            string `json:"name"`
	IsCurrent       bool   `json:"isCurrent"`
	IsRemote        bool   `json:"isRemote"`
	Upstream        string `json:"upstream,omitempty"`        // Remote tracking branch
	LastUpdatedUnix int64  `json:"lastUpdatedUnix,omitempty"` // Last commit timestamp on this branch (unix seconds)
}
```

`RepoStatus` contains branch, upstream, and changed-file state. `MergeState` contains active operation and recovery state. Read their definitions in `services/git_service.go` for all fields.

## Workflow decisions

[IntegrationSessionService](IntegrationSessionService.md#local-merge-review) owns the explicit local squash workflow. Save Changes uses an isolated candidate index to commit selected files while preserving unrelated staged entries.

### Default branch protection

Rename, deletion, and post-merge cleanup use the shared effective default and preserve branch-name case. Conventional branch names receive no special protection. Each mutation validates current personal settings and origin locally, without GitHub discovery or a selection dialog.

A known GitHub default stays protected even when the working copy lacks its commits. Rename and deletion also reject any branch with an upstream. If default identity becomes unknown, establish it in Repository Settings before managing branches. Changing the setting does not change a merge target already under review.

Related: [ProgressService](ProgressService.md), [LFSService](LFSService.md), and [Git workflows](../../guides/Git%20Workflows.md).
