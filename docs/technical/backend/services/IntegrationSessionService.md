# IntegrationSessionService

`IntegrationSessionService` preserves conflict decisions and recovery state when Sync is interrupted on the effective default branch or when default identity is unknown. Saving work does not start a check for shared changes. The former Update action for feature branches and its frontend binding have been removed.

## Sync confirmation and routing

The frontend confirms Sync when the checked-out branch is the effective project
default or default identity is unknown. A failed classification also requires confirmation. Cancelling starts no pull or push. Sync does not open a default-selection dialog. Known work branches retain ordinary Sync behavior. The app uses `ProgressService.SyncWithProgress`; the unused `GitService.Sync` entry point has been removed.

`ProgressService.SyncWithProgress` uses the shared project-default identity/cache
for recovery classification, without querying GitHub on each action. It captures
the local revision, configured upstream and publication destination independently
of that identity. Local remote-HEAD references do not classify the branch.

Merge and Sync resolve the publication destination independently of fetch mappings. This supports narrow fetches, renamed tracking refs, explicit push refspecs, and separate pull and push remotes. Sync executes the captured upstream and push target;
subsequent default or routing changes cannot repoint an existing review.
If the service cannot resolve the sharing configuration, it reports the problem before pulling. It does not choose another destination. A branch without an upstream keeps the existing
same-name publication behavior and does not start a pull recovery session.

When no fetch mapping covers the upstream, Sync stores the fetched commit under
`refs/iofabrik/sync/`, keyed by the remote and branch. Recovery verifies that
commit without overwriting a tracking ref assigned to another branch. The
review shows the configured pull branch. An invalid or ambiguous upstream
stops Sync before it can pull or publish.

A conflict-free Sync keeps the normal pull-and-push behavior. When a pull leaves
one compatible conflicted merge, the service adopts it only after verifying
`HEAD`, `ORIG_HEAD`, the upstream ref, and `MERGE_HEAD` against the captured
operation. An unrelated or incompatible operation stays with ordinary repository
recovery.

The frontend opens Conflict Review with the existing conflict viewer and Current and Incoming decisions. Decisions operate on the open project's real merge.
The final decision creates the merge commit and verifies its captured parents.
The resolved result remains local until the user chooses Continue Sync.
Sharing uses the captured remote and an explicit revision-to-branch refspec. If sharing fails, the local result remains available for retry, including after a conflict-free pull.
If the remote has advanced or the saved result has changed, Close review
discards the completed review record while preserving all saved work. A new
Sync can then get the latest updates before sharing again.

While the merge is unfinished, Cancel Sync aborts it and verifies restoration
to the captured local revision. Cancellation does not undo an already completed
merge commit. Busy and unresolved sessions block Save to avoid interfering with
the operation.

## Persistence and recovery

The service stores records under `integration/sessions` in the resolved application data directory. It validates session IDs as opaque hex strings and writes records through a temporary file and atomic replacement. Records identify the repository by its
common Git directory so linked worktrees share operation coordination.

The persisted schema remains version 2. The `updateKind: "default-sync"`
discriminator and the `updated` state are retained for compatibility with existing
Sync records, including new unknown-default sessions. `updated` means the saved result is ready for Continue Sync.

Startup recovery checks persisted operations against Git state. It can recover
an interrupted conflicted pull or offer Continue Sync after a conflict-free pull
whose push was interrupted. It reports unverifiable state without moving project
refs. Terminal session records are discarded.

Records from the removed feature Update workflow are rejected by all session
queries and actions, including before startup cleanup runs. Startup discards
completed records and converts unfinished merges into
`merge-recovery` reviews, preserving captured branches, revisions, working files,
and staged decisions. Recovery validates the current branch, local revision, and
incoming merge revision before resolving, finishing, or cancelling. It never
fetches, starts another merge, or publishes. The last decision saves the merge
locally; an already staged merge offers Finish merge. A failed save can be
retried, and Cancel merge restores the captured local revision. Startup
notifies the frontend of migrated reviews even when the project is already open.
Older schema-1 isolated-workspace cleanup remains separate.

## Local merge review

**Merge** uses the actual checked-out branch and a user-selected local target.
`GetLocalMergeBranches` lists the candidates. `PrepareLocalMergeReview` captures the
source, target, conflict versions, and computed result without checking out
files or touching the project's index. Drafts last for the app session.

`GetLocalMergeReviewStatus` rechecks the captured revisions and working state.
`ApplyLocalMergeReview` validates the whole-file choices and advances the
local target to one squash commit. The user stays on the source branch.

## Internal compatibility

The service still contains legacy isolated-workspace preparation and Finish
helpers. These are separate from the removed feature Update operation. The
application does not attach their save-event scheduler in `main.go`, and the
frontend displays cautious Sync and migrated Merge recovery sessions.
Enabling Developer Mode does not schedule a shared-change check after Save.

## APIs used by Sync and recovery

| API | Purpose |
| --- | --- |
| `RequiresSyncConfirmation(repoPath)` | Local identity preflight for known-default or unknown-default Sync confirmation |
| `beginSync(repoPath, target)` | Capture the restoration baseline and routes before pulling; backend only |
| `ReconcileSyncPull(sessionID, pullSucceeded)` | Adopt a compatible conflict or checkpoint a completed pull before pushing; backend only |
| `CompleteSyncShare(sessionID)` / `FailSync(sessionID, err)` | Record completion, preserve a completed pull for retry, or discard an unadopted intent; backend only |
| `ListSessions(repoPath)` / `GetSessionState(sessionID)` | Read retained session snapshots |
| `GetSessionConflicts(sessionID)` / `GetSessionConflictResolutionData(...)` | Read conflicts through the shared resolver |
| `ResolveSessionConflictWithSide/Content/Decisions(...)` | Apply decisions and finish the merge after the last conflict |
| `FinishSession(sessionID)` | Save a resolved recovery merge locally; also retain legacy isolated Finish |
| `ShareSession(sessionID)` | Continue Sync by publishing the saved result |
| `CancelSession(sessionID)` | Restore an unfinished merge, or close a completed Sync review and keep saved work |
| `RecoverSessions()` | Reconcile persisted sessions at startup |

## Code map and verification

| Area | Location |
| --- | --- |
| Sync capture and reconciliation | `services/integration_session_sync.go` |
| Session actions and merge verification | `services/integration_session_service.go` |
| Conflict resolution | `services/integration_session_conflicts.go` |
| Persistence and startup recovery | `services/integration_session_store.go`, `services/integration_session_reconcile.go` |
| Frontend session state | `frontend/src/features/integration/context/IntegrationSessionContext.tsx` |
| Sync review dialog | `frontend/src/features/integration/components/SyncReviewModal.tsx` |
| Sync regression tests | `services/integration_session_sync_test.go` |
| Merge recovery and retirement | `services/integration_session_recovery.go`, `services/integration_session_recovery_test.go` |
| Removed Update migration tests | `services/feature_update_retirement_test.go` |

See the [manual Sync and Merge checks](../../testing/Isolated-Integration-User-Test-Script.md)
for interactive acceptance cases.
