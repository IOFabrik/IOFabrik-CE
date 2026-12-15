# IntegrationSessionService

`IntegrationSessionService` owns Sync and its unfinished file decisions.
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

One active Sync reserves the whole repository, including linked working copies.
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
| Saved locally | `updated` | Share the exact saved revision or choose **Keep local** |

Each conflicted file requires one whole version. An ACD file and its generated
previews share the same choice. The service checks the displayed choices before
saving. The viewer derives readiness from the draft. Selecting the last version
leaves the branch untouched until **Sync** saves the result locally.

Before checkout, the app records the intended tree, index and affected files.
Each clean merge attempt runs the project's pre-merge check. After a restart,
the app recognizes a completed merge only when its tree and ordered parents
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

## Local recovery

The recovery banner opens a merge or snapshot restore that this app started
in the current worktree. `GitService.GetLocalRecovery` checks the operation
file, branch, original revisions, index, and unresolved file contents.
The viewer compares the original versions even if a branch has moved.

A whole-file choice replaces and stages that file immediately. Reopening the
review reads staged choices from Git. **Finish merge** or **Finish restore**
saves locally after all conflicts are resolved. Cancellation requires
confirmation and rechecks the operation before restoring the original files.
An outside edit can block either action. Operations from another tool stay
with that tool.

## API

| Method | Purpose |
| --- | --- |
| `PrepareSync` | Read the branch, destination, confirmation requirement and preview revision |
| `ProgressService.SyncWithProgress` | Validate the preview and run Sync under the repository lock |
| `ListSessions` / `GetSessionState` | Read the current review snapshot |
| `GetSessionConflicts` | List conflicts from the prepared merge |
| `GetSessionReview` / `SaveSessionChoice` | Read pinned versions and store selection or whole-file choices |
| `FinishSession` | Verify displayed choices and save the result locally |
| `ShareSession` | Publish the saved revision |
| `CancelSession` | Discard a draft, restore a verified merge or close a saved or ended review |
| `RecoverSessions` | Check persisted sessions at startup |

See the [manual Sync checks](../../testing/Isolated-Integration-User-Test-Script.md)
and [progress events](ProgressService.md).
