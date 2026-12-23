# IntegrationSessionService

`IntegrationSessionService` owns local Merge, Sync, and snapshot Restore.
`ProgressService.SyncWithProgress` streams output during an explicit Sync.
Opening a project, saving changes and restarting the app leave shared branches
alone.

## Supported branch connections

`PrepareSync` checks the working copy and reads its branch, saved revision,
remote and destination. The local and remote branch names must match. A
project can have several remotes when the current branch tracks exactly one.
Without an upstream, first publication requires a single remote.

Sync uses one address for receiving and sharing. It accepts a server address
or an absolute local path. It rejects separate push destinations, custom push
mappings, mirror mode, matching pushes and tracking aliases. The normal clone
and single-branch fetch mappings are supported.

The first publication, the project default branch and an unknown default
require confirmation. A change to the working copy, branch, revision or
connection invalidates the displayed preview. The app records a digest of
the address to keep credentials out of the review.

## Transfer rules

Sync fetches only the current branch, without tags or pruning. It checks that
the shared branch still includes its previously known revision before updating
the local tracking ref. A missing upstream or rewritten history stops Sync.

If the branch is behind, Sync fast-forwards to the fetched revision. If the
branches diverge, Git prepares a merge in a private index and working directory.
A clean merge can finish in one action. Conflicts pause Sync before it changes
the open project's files, index or branch.

Publication sends the captured saved commit to the same branch. An update
requires a fast-forward and the expected remote revision at the time of the
write. If the server already has the saved commit, a retry can finish without
creating another commit. First publication requires the branch to be absent.
Sync sets tracking only after Git confirms it created the branch.

## Ownership and recovery

One active Sync or Restore review reserves the whole repository, including linked working copies.
Each action acquires a short file lock across app processes, reloads the record
and verifies the owner. The record keeps the reservation between actions.
An ambiguous or unreadable owner blocks changes. A busy project does not delay
recovery in other projects.

The app identifies a working copy by its Git administrative directory. A moved
copy keeps its review. A replacement at the old location cannot claim it.
An offline copy keeps its reservation. After Git confirms removal, another
working copy can dismiss the review without changing the branch.

The app stores three phases under `integration/sync` in the app data directory.

| Phase | Stored state | Allowed actions |
| --- | --- | --- |
| Reviewing | `needs-decisions` | Choose versions, close and resume, discard the draft or save when all choices are complete |
| Applying | `applying` | Retry a verified save, restore verified files or close an ended operation |
| Sync saved locally | `updated` | Share the exact saved revision or choose **Keep local** |

Local Merge, Sync and Restore use the same tree builder. Choose a whole
version for each conflicted file. If both `Pump.ACD` and `Pump.preview/A.xml`
conflict, each gets its own choice. Git keeps its automatic result for every
other path, even if a preview becomes stale or its controller disappears.
The viewer only presents a preview that it can verify for the selected ACD.

If the working files or index change before checkout, the next review check
clears the draft and releases Save. The edits stay in place. Save the changes
and start a new review. A failed read keeps the draft until IOFabrik can
verify the files. Once checkout starts, the recovery record stays in place.

Before checkout, the app records the intended tree, index and affected files.
Each clean merge attempt runs the project's pre-merge check. After a restart,
the app recognizes a completed save only when its tree and ordered parents
match the checkpoint. Startup never continues an interrupted checkout,
commits, aborts or publishes on its own. Changes made outside IOFabrik can
prevent retry or restoration.

## Local merge review

**Merge** uses the actual checked-out branch and a user-selected local target.
`GetLocalMergeBranches` lists the candidates. `PrepareLocalMergeReview` captures the
source, target, conflict versions, and computed result without checking out
files or touching the project's index. Drafts last for the app session.

`GetLocalMergeReviewStatus` rechecks the captured revisions and working state.
`ApplyLocalMergeReview` validates the whole-file choices and advances the
local target to one squash commit. The user stays on the source branch.

`PlanLocalMergeRebuild` lists the projects that need a new ACD after the choices.
The saved commit includes the built ACDs of the projects that the engineer
confirmed. See [Merging projects that both branches changed](../../infrastructure/ACD%20Pairing.md#merging-projects-that-both-branches-changed).

## Snapshot Restore

`StartRestore` requires saved work on the checked-out branch. It prepares
the inverse of one save from that branch's history. The selected save is
the three-way base. **Current** is the branch tip. **Incoming** is the
selected save's parent, or an empty tree for the first save. A save with
multiple parents has no single inverse, so the app asks for an individual save.

The review opens before any project file changes. Choices stay in the draft.
**Cancel restore** discards the draft. **Save restore** applies the verified
result as a local save with one parent and closes the review. The operation
does not publish. If the project already has the desired result, no new save
is needed.

If cancellation stops partway through writing files, the review reopens
with **Cancel restore** as its only action. It checks each file against the
two recorded versions before continuing. Once the original files and index
are back in place, closing the review only removes its record.

## Project snapshot

`GetProjectSession` returns the current review and the actions available in
that state. The snapshot can block Save even when the review belongs to
another working copy. `IntegrationSessionContext` reloads the snapshot on
window focus, explicit refresh, a session event, and command completion.
If a reply is lost, it checks the saved state without repeating the command.

If a fetch changes the upstream during an interrupted merge, the review
disables Save and keeps cancellation available when the files still match.
After a local save, the app verifies the branch, revision and destination
before offering to share. **Keep local** remains available if they change.

Git operations started outside IOFabrik stay with the tool that started them.
[GitService](GitService.md#external-operations) reports their state.

## API

| Method | Purpose |
| --- | --- |
| `PrepareSync` | Read the branch, destination, confirmation requirement and preview revision |
| `ProgressService.SyncWithProgress` | Validate the preview and run Sync under the repository lock |
| `StartRestore` | Prepare the inverse of one save from the current branch history |
| `GetProjectSession` | Check the review and return available actions, or release a draft invalidated by edits |
| `SaveSessionChoice` | Check the revision and previous choice, then update the draft |
| `PlanSessionRebuild` | List the projects that need a new ACD before the review is saved |
| `FinishSession` | Verify displayed choices and save the result locally |
| `FinishRebuiltSession` | Do the same, and add the built ACDs that the engineer confirmed |
| `ShareSession` | Publish the saved revision |
| `CancelSession` | Discard a draft, restore verified files, or close a saved or ended review |
| `RecoverSessions` | Check persisted sessions at startup |

See the [manual Sync checks](../../testing/Isolated-Integration-User-Test-Script.md)
and [progress events](ProgressService.md).
