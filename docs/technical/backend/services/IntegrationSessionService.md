# IntegrationSessionService

`IntegrationSessionService` preserves conflict decisions and recovery state for
an interrupted **Sync** on the effective default or when default identity is unknown. Saving work does not start a shared-change
check. The former feature-branch **Update** action and its frontend binding have
been removed.

## Sync confirmation and routing

The frontend confirms Sync when the checked-out branch is the effective project
default or default identity is unknown. A failed classification also requires
confirmation. Cancelling starts no pull or push; no default-selection dialog
interrupts Sync. Known work branches retain ordinary Sync behavior. The unused `GitService.Sync`
entry point has been removed; the app uses `ProgressService.SyncWithProgress`.

`ProgressService.SyncWithProgress` uses the shared project-default identity/cache
for recovery classification, without querying GitHub on each action. It captures
the local revision, configured upstream and publication destination independently
of that identity. Local remote-HEAD references do not classify the branch.

Merge and Sync share publication resolution independently of fetch mappings,
including narrow fetches, renamed tracking refs, explicit push refspecs and
separate pull/push remotes. Sync executes the captured upstream and push target;
subsequent default or routing changes cannot repoint an existing review.
Unresolvable sharing configuration is reported before pulling rather than falling
back to a different destination. A branch without an upstream keeps the existing
same-name publication behavior and does not start a pull recovery session.

A conflict-free Sync keeps the normal pull-and-push behavior. When a pull leaves
one compatible conflicted merge, the service adopts it only after verifying
`HEAD`, `ORIG_HEAD`, the upstream ref, and `MERGE_HEAD` against the captured
operation. An unrelated or incompatible operation stays with ordinary repository
recovery.

The frontend shows **Conflict Review** using the existing conflict viewer and
Current/Incoming decisions. Decisions operate on the open project's real merge.
The final decision creates the merge commit and verifies its captured parents.
The resolved result remains local until the user chooses **Continue Sync**.
Sharing uses the captured remote and an explicit revision-to-branch refspec;
failed sharing preserves the local result for retry, including after a conflict-free pull.
If the remote has advanced or the saved result has changed, **Close review**
discards the completed review record while preserving all saved work. A new
Sync can then get the latest updates before sharing again.

While the merge is unfinished, **Cancel Sync** aborts it and verifies restoration
to the captured local revision. Cancellation does not undo an already completed
merge commit. Busy and unresolved sessions block Save to avoid interfering with
the operation.

## Persistence and recovery

Records live in the resolved application data directory under
`integration/sessions`. Session IDs are validated opaque hex strings; writes use
a temporary file and atomic replacement. Records identify the repository by its
common Git directory so linked worktrees share operation coordination.

The persisted schema remains version 2. The `updateKind: "default-sync"`
discriminator and the `updated` state are retained for compatibility with existing
Sync records, including new unknown-default sessions. `updated` means the saved result is ready for **Continue Sync**.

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
locally; an already staged merge offers **Finish merge**. A failed save can be
retried, and **Cancel merge** restores the captured local revision. Startup
notifies the frontend of migrated reviews even when the project is already open.
Older schema-1 isolated-workspace cleanup remains separate.

## Explicit Merge and internal compatibility

The **Merge** action uses `GitService.CheckBranchConflicts` and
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
| `beginSync(repoPath, target)` | Capture the restoration baseline and routes before pulling; backend only |
| `ReconcileSyncPull(sessionID, pullSucceeded)` | Adopt a compatible conflict or checkpoint a completed pull before pushing; backend only |
| `CompleteSyncShare(sessionID)` / `FailSync(sessionID, err)` | Record completion, preserve a completed pull for retry, or discard an unadopted intent; backend only |
| `ListSessions(repoPath)` / `GetSessionState(sessionID)` | Read retained session snapshots |
| `GetSessionConflicts(sessionID)` / `GetSessionConflictResolutionData(...)` | Read conflicts through the shared resolver |
| `ResolveSessionConflictWithSide/Content/Decisions(...)` | Apply decisions and finish the merge after the last conflict |
| `FinishSession(sessionID)` | Save a resolved recovery merge locally (also retains legacy isolated Finish) |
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
