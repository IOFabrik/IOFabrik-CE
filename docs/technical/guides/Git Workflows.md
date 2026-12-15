# Git workflows

This page maps Save, Sync, Share, branch changes, and recovery to their backend
operations. The diagrams describe the main decisions. The linked service methods
and frontend types define the full contracts.

## Design principles

Use merge workflows and keep staging inside the application. Save can include all
changed files or an explicit file selection. Local merge review defaults to
squash mode, which combines the source changes into one saved snapshot.

Require confirmation before destructive actions. Distinguish operations that
keep file contents from operations that discard them, and provide recovery
actions for interrupted work.

## Save changes

`SidebarCommitPanel` prepares the Save choice and LFS tracking. `RepoContext`
checks the author identity and runs `CommitFiles` for an explicit selection or
`CommitAll` when no selection is supplied.

```text
The user chooses Save Changes
  → Determine whether to save here or on a new work branch
  → Check LFS tracking choices for new non-text extensions
  → Check author identity and the current repository session
  → CommitFiles saves the selected paths, or CommitAll collects changed paths
  → On success, close previews and refresh repository state
  → On failure, keep the user's work and show a recovery action
```

The backend uses the same selected-path transaction for `CommitFiles` and
`CommitAll`. Do not describe Save as an unconditional `git add .` followed by a
commit. Preview files are independent files and follow the same selection rules.

Default-branch identity affects the Save choices, not whether a repository can
save. Unknown-default choices are never remembered. Saving requires an attached
branch. See [Explorer feature](../frontend/features/Explorer%20Feature.md#default-branch-and-save)
for first-save behavior and pending-choice invalidation.

## Sync

`ProgressService.SyncWithProgress` coordinates remote updates and publication.
A branch with an upstream pulls with merge behavior, then pushes to the resolved
remote target. A branch without an upstream skips the pull and publishes to
the same branch name on the remote. That first push sets its upstream.

In a shallow clone, Git may fetch only the default branch. After the first
Sync publishes a work branch, later Syncs use its saved upstream even if Git
has no local tracking ref for it. Sync leaves the clone's fetch mapping intact.

```text
The user chooses Sync
  → Verify a remote exists
  → Resolve the tracking target, if configured
  → Start the integration session
  → With an upstream, pull shared changes
      → If decisions are needed, pause for Sync review
      → If the pull fails, report the failure
  → Push saved work
      → If publication fails, retain recoverable Sync state
  → Complete the session and refresh repository state
```

Sync uses `git pull --no-rebase --progress` with the resolved remote and refspec.
When a push fails after session creation, the saved work remains local and the
user can use Continue Sync. A rejected push requires another Sync attempt;
the method does not silently retry the pull.

## Share

`ProgressService.PushWithProgress` publishes saved work and reports progress.
A project without a remote first needs a publication destination. If the branch
has no upstream, publication establishes one. Do not assume every project uses
`origin`; use the remote resolution implemented by the service.

## Branch operations

### Create a branch

`RepoContext.createBranch` calls `CreateBranchAndCheckout`. This path requires a
clean working tree, validates the name, and creates and checks out the new branch.

Saving on a new work branch uses a separate `branchAndCommit` path. It calls
`StashAndSwitchBranch` before saving the chosen paths. For an unborn repository,
branch creation preserves the index and working tree without stashing, because
Git cannot stash before the first commit.

### Switch a branch

The TopBar branch selector calls `RepoContext.switchBranch`, which delegates to
`CheckoutBranch`. The backend rejects a dirty working tree. After a successful
switch, the context closes previews, clears selection, and refreshes repository
state and branches.

## Merge

The combine-changes modal owns local merge review. It uses `useMergeFlowController`
and the existing `RepoContext` methods.

```text
Choose a source and destination
  → Check repository state and prepare the destination
  → Preview changed files against the checked baseline
  → Start the merge with the chosen options
      → If the baseline changed, review it again
      → If conflicts remain, make file or region decisions
  → Complete the merge, or cancel it
  → Refresh repository state
```

`StartMergeWithOptions` accepts the repository, target branch, source branch, and
`MergeOptions`. Squash mode combines the changes into one snapshot; regular merge
mode preserves source history. A clean result can complete automatically.
Conflicted results remain in review until the required decisions are complete.

The current modal's whole-file fallback offers Current or Incoming.
`GitService.ResolveConflictKeepBoth` also supports retaining both files at the
backend, but the fallback does not expose that option. Where supported,
conflict review accepts region decisions. Files that cannot use structured
resolution remain available for a whole-file choice in the
[conflict queue](../frontend/features/Conflict%20Queue%20Sidebar.md).

## Undo and discard

These operations have different effects. Confirm the consequences before calling
any destructive backend method.

| Action | Backend method | Effect |
|--------|----------------|--------|
| Undo Last Save | `ResetSoftHead(repoPath, 1, true)` | Moves back one saved snapshot and keeps its changes staged |
| Rewind | `ResetHardHead(repoPath, true)` | Returns tracked files to the last snapshot and removes untracked files |
| Discard all | `DiscardAll(repoPath, true)` | Unstages changes, restores tracked files, and removes untracked files |
| Discard a file | `DiscardFile(repoPath, filePath, true)` | Restores a tracked file or deletes an untracked file |

Rewind discards uncommitted work. It is not Undo Last Save. Undo Last Save uses
`git reset --soft HEAD~1` and keeps the file contents.

## Interrupted-operation recovery

`GitService.GetMergeState` checks Git administrative paths. Resolve those paths
through Git rather than assuming `.git` is a directory, because linked worktrees
can use a `.git` file.

| State | Marker | Recovery |
|-------|--------|----------|
| Merge | `MERGE_HEAD` | Abort or complete |
| Cherry-pick | `CHERRY_PICK_HEAD` | Abort, continue, or skip |
| Revert | `REVERT_HEAD` | Abort, continue, or skip |
| Rebase started outside the app | `rebase-merge/` or `rebase-apply/` | Abort |
| Patch application | `rebase-apply/applying` | Abort or skip |
| Bisect | `BISECT_LOG` or `BISECT_START` | Reset |

`RecoveryBanner` shows the available recovery actions. Detecting an operation
started outside IOFabrik does not make it an app workflow.

Related: [GitService](../backend/services/GitService.md) |
[ProgressService](../backend/services/ProgressService.md) |
[User-facing terminology](../../product/User-Facing%20Terminology.md)
