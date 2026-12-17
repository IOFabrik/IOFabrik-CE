# Git workflows

This page maps Save, Sync, branch changes and recovery to their backend
operations. The diagrams describe the main decisions. The linked service methods
and frontend types define the full contracts.

## Design principles

Use merge workflows and keep staging inside the application. Save can include all
changed files or an explicit file selection. Local Merge combines the entire
reviewed branch into one saved snapshot on a selected local target.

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
2. Choose **Save locally** in the viewer to save the merge.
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

Open **Merge into another branch** from Home. The checked-out branch is the
source. Select a local target, then inspect the changed files and choose a
version for each conflict.

If either branch changes, choose **Refresh review** to check the latest
revisions. Refreshing a local merge clears its choices. If you edit project
files before applying a Merge, Sync or Restore review, IOFabrik keeps the edits
and clears the draft. Save the changes and start a fresh review.

Choose ACD and XML versions independently. If Git merges a preview file
cleanly, IOFabrik keeps that result. A rename or deletion can leave an old
preview folder behind. You can remove it separately or generate a new preview
for the current controller.

Choose **Merge** and confirm the source and target. IOFabrik saves one commit
with a generated message on the target and keeps the source checked out.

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

## Restore a save

Save your work, then open a save in History. Choose **Restore** and
**Review restore** to inspect the changes that undo that save. Select one
version for each conflict. Choose **Save restore** to save the result locally
or **Cancel restore** to discard the draft.

Restoring a single file is separate. It places that file in the working copy
so you can review it in Save.

## Interrupted operations

Reopen the project to resume a Sync or Restore review. IOFabrik checks
the working copy and saved result before offering recovery actions.
For an operation started in another tool, finish or cancel it in that tool.
Wait for active Git operations to release their locks before trying again.

Related: [GitService](../backend/services/GitService.md) |
[ProgressService](../backend/services/ProgressService.md) |
[User-facing terminology](../../product/User-Facing%20Terminology.md)
