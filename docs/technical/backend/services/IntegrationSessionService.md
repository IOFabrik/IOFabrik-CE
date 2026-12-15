# IntegrationSessionService

`IntegrationSessionService` owns Sync on every branch and recovers interrupted
merges. `ProgressService.SyncWithProgress` streams the Git output and reports
the result. Saving work does not start Sync.

## Write ownership

A Sync or recovery record reserves the repository across linked worktrees.
A pending merge from the retired Update workflow keeps this reservation
while startup converts it into a recovery review.
A short-lived file lock in the application data directory protects each action
across IOFabrik processes, including the first check before Sync creates a record.
IOFabrik releases the lock after each action and keeps the saved decisions.

The service reloads the record and verifies the working copy before a choice,
save, cancellation or retry. A second active record or an unreadable owner
blocks changes. IOFabrik preserves both records for recovery. A broken record
with a known repository affects only that repository.

Project writes, including Save, file restore, project settings and branch
switches, use the same permission check. Switching to an existing branch
requires saved work. **Branch and save** can still create a branch at the
current revision with pending files.

## Sync confirmation and routing

The frontend asks for confirmation on the project default branch and when the
default is unknown. The service uses the cached project identity for this
check. Before transferring changes, the service checks the displayed branch
and requires confirmation if that branch has become the default or the
default is now unknown. Cancelling leaves the project and its remotes untouched.

Sync requires saved work and one active review at most per repository,
including linked worktrees. It captures the current branch and revision, the
configured upstream, and the publication destination. The pull and push
remotes can differ. The app records a digest of each URL so credentials
stay out of the session. For relative paths, the digest includes the working
copy location. After moving that working copy, choose **Keep local** and
start a new Sync to verify the destination again.

A branch without an upstream can publish under its own name only if that
name is available. Sync sets tracking after Git confirms creation.

When the upstream and sharing destination are the same branch at the same
address, Sync verifies that the saved work includes the fetched revision.
It requires that revision at the destination when writing. A retry recognizes
a completed push and preserves a deleted or moved branch. A separate push
address cannot be verified by asking the fetch server.

When no fetch mapping covers the upstream, Sync stores the fetched commit under
`refs/iofabrik/sync/`, keyed by the remote and branch. Recovery verifies that
commit without overwriting a tracking ref assigned to another branch. The
review shows the configured pull branch. An invalid or ambiguous upstream
stops Sync before it can fetch or publish. Sync rejects tracking rules
that could move local branches, including rules on a separate push remote.
If an older saved result lacks either connection identity, choose
**Keep local** and start a fresh Sync.

## Review and save

Sync fetches tags only when **Sync tags** is on. After fetching, Sync
fast-forwards a branch that is only behind. If the
branches diverged, Git prepares a merge in a private worktree and index.
The toolbar completes a conflict-free Sync in one action unless the branch
requires a review before saving. For a clean merge, every save attempt
runs the project's pre-merge check, including a retry after restart.
Startup and standalone Pull fetch only the configured upstream branch
and require a clean fast-forward.

Each conflict needs a whole-file choice. If the executable bit differs, the
viewer labels each version. Opening Raw applies only to the selected file and
review revision. An ACD and its owned generated previews use the same choice.
Once every choice is saved, the review shows **Ready to save locally**.
Selecting a file, changing a choice and closing
the viewer leave the project files, index and branch unchanged. Cancel Sync
discards the draft, even if the user has since changed the project.

In the viewer, **Sync** saves a two-parent merge locally. The first parent is
the original local revision. The second is the fetched revision. The app
verifies the selected tree and both parents during the save. After a manual
review, choose **Sync** again to share that exact result or **Keep local** to
close the review. A failed push leaves the saved revision available for retry.
If the branch, saved revision or sharing destination changed, keep the result
locally and start a fresh Sync.

## Persistence and recovery

The service writes records under `integration/sessions` in the application
data directory. New Sync sessions use three durable states.

- `needs-decisions` stores the prepared tree, conflict stages, selection and
  choices. The UI derives readiness from the review.
- `applying` freezes choices and records the intended result before Git
  changes the project. During checkout the session also records the original
  index and file fingerprints. Retry or confirmed cancellation requires the
  expected Git operation and verified file versions.
- `updated` pins the saved revision for sharing. A restart during a push
  leaves the decision to retry with the user.

At startup the app checks the evidence. It can recognize a completed save
without repeating it. Startup never applies choices, commits, aborts or pushes.
Older live merges keep their staged resolutions and require **Finish merge**
or a confirmed cancellation. Recovery of a retired Update stays local.
IOFabrik ignores obsolete schema-1 records and preserves their files and refs.
The recorded paths may now belong to another project.

A moved linked worktree keeps its review when the app can verify its Git
administrative directory or the identity of the live merge. Another worktree
at the old path cannot take the review. An offline worktree retains ownership. If Git confirms the working copy was removed,
another working copy can close the review without changing the branch.

## Explicit Merge and internal compatibility

The Merge action uses `GitService.CheckBranchConflicts` and
`StartMergeWithOptions` with a user-selected target. It remains available when
the project default is unknown.

Each merge analysis claims its review before querying Git; superseded requests
cannot overwrite a newer analysis even when repository detection or fetching is slow.

The service still contains legacy isolated-workspace preparation and Finish
helpers. These are separate from the removed feature Update operation. The
application does not attach their save-event scheduler in `main.go`, and the
frontend displays cautious Sync and migrated Merge recovery sessions.
Enabling Developer Mode does not schedule a shared-change check after Save.

## APIs used by Sync and recovery

| API | Purpose |
| --- | --- |
| `RequiresSyncConfirmation(repoPath)` | Local identity preflight for known-default or unknown-default Sync confirmation |
| `syncProject` | Own fetch, preparation, application and sharing under the repository lock |
| `ListSessions` / `GetSessionState` | Read retained session snapshots |
| `GetSessionReview` / `SaveSessionChoice` | Read pinned versions and store selection or whole-file choices |
| `FinishSession` | Verify the displayed choices and save the result locally |
| `ShareSession` | Publish the verified saved revision |
| `CancelSession(sessionID, action)` | Discard a draft, restore a verified merge or close a saved or ended review |
| `RecoverSessions` | Check persisted sessions at startup |

## Code map and verification

| Area | Location |
| --- | --- |
| Sync capture and reconciliation | `services/integration_session_sync.go` |
| Session actions and merge verification | `services/integration_session_service.go` |
| Isolated preparation | `services/integration_sync_preparation.go` |
| File versions and application | `services/integration_session_review.go`, `services/integration_session_apply.go` |
| Review UI | `frontend/src/features/integration/components/SessionConflictResolver.tsx` |
| Persistence and startup recovery | `services/integration_session_store.go`, `services/integration_session_reconcile.go` |
| Frontend session state | `frontend/src/features/integration/context/IntegrationSessionContext.tsx` |
| Sync review dialog | `frontend/src/features/integration/components/SyncReviewModal.tsx` |
| Sync regression tests | `services/integration_session_sync_test.go`, `services/integration_session_review_test.go` |
| Merge recovery and retirement | `services/integration_session_recovery.go`, `services/integration_session_recovery_test.go` |
| Removed Update migration tests | `services/feature_update_retirement_test.go` |

See the [manual Sync and Merge checks](../../testing/Isolated-Integration-User-Test-Script.md)
for interactive acceptance cases.
