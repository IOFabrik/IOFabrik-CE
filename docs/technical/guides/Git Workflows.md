# Git workflows

This page maps Save, Sync, branch changes and recovery to their backend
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

Save project changes before starting Sync. `PrepareSync` checks the current
branch, saved revision and destination. Sync uses one remote and the same
branch name in both directions. Without an upstream, the project must have
exactly one remote and the new branch must be absent there.

Confirm first publication and any Sync on the project default branch. The app
also asks for confirmation if it cannot identify the default. If the branch,
saved revision or connection changes, review the new destination before
proceeding.

Sync fetches only the current branch. A fast-forward or clean merge can
finish and share in one action. If files conflict, the app prepares their
versions outside the open project.

1. Choose one version for each conflict. Close and resume the review as needed.
2. Choose **Sync** in the viewer to save the merge locally.
3. Choose **Sync** to share the saved revision or **Keep local** to finish
   without sharing.

Cancelling a draft leaves project files alone. Cancelling a merge that already
started requires confirmation and verified files. A failed transfer leaves
the local save available for retry. The app never publishes on startup.
See [IntegrationSessionService](../backend/services/IntegrationSessionService.md)
for recovery checks.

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
