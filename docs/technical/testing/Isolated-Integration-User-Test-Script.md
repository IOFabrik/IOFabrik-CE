# Sync and Merge user test script

> Check saving, Sync conflict review, explicit Merge, and recovery from older Update sessions.

These cases cover the current workflows after removal of the feature-branch Update action. They define acceptance criteria, not execution results.

Run the cases in disposable repositories with a local bare remote and a second clone to simulate team changes. Record the source commit, platform, and outcome.

## Save and explicit Merge

1. Open a feature branch with unsaved files. Confirm Save Changes has no
   **Check for conflicts** checkbox or Update action.
2. Save the changes. Confirm the snapshot contains the selected files and no
   merge, fetch, or conflict review starts. Repeat with Developer Mode enabled.
3. Open **Merge into another branch** with two local targets available. Verify
   the review shows the checked-out source and suggests the local default.
   Change targets and check that each has its own files and decisions.
4. Open a file with a conflict. Check that the comparisons share one Base and
   that **Merge** stays disabled until you choose a version for each conflict.
5. Add an unsaved file on the source. Verify the review is still readable and
   **Merge** is disabled. Save or discard the change before continuing.
6. Advance a reviewed branch outside the app. Check that the old evidence
   stays visible and **Merge** is disabled. Choose **Refresh review** and
   inspect the new evidence.
7. Cancel the confirmation, then open it again and confirm. Verify the target
   advanced by one commit, the active branch stayed on the source, and the
   source files, index, and remote refs stayed the same.
8. Repeat with an unknown project default and choose the target explicitly.

## Conflict-free Sync

1. Check out a clean local branch that is the effective project default.
2. Create independent local and remote commits using different files.
3. Choose Sync and accept its Sync confirmation.
4. Confirm the local branch includes both changes, the remote receives the
   result, and no unresolved review remains.

## Conflicted Sync

1. Create competing local and remote commits that change the same file.
2. Choose Sync and accept its confirmation. Confirm **Conflict Review** appears
   and the remote has not received the local changes.
3. Choose Current or Incoming for each conflict. Confirm the last decision
   completes a local merge and the status offers **Continue Sync**.
4. Confirm the result is still local. Choose Continue Sync and confirm the
   expected remote branch receives that exact result.
5. Repeat with sharing unavailable. Confirm the saved result survives the
   failure and can be shared after access is restored, without repeating decisions.

## Cancellation and restart

1. Start another conflicted Sync and choose **Cancel Sync**.
2. Read the restoration confirmation, then cancel. Confirm the original saved
   revision and files are restored and the merge is no longer active.
3. Start another conflicted Sync, close the app, and reopen the project. Confirm
   the review and remaining decisions are available.
4. Resolve it, restart before Continue Sync, then confirm the saved result can
   still be shared.

## Unknown defaults and routing

Repeat the Sync conflict, cancellation, sharing failure, and restart checks above
with no known GitHub default and no fallback. Confirm Sync offers confirmation,
never a default chooser. Cancel the initial confirmation and verify neither the
local nor remote branch changed. Switch projects while confirmation is open and
verify it closes without starting Sync in either project.

Use `feature/pump` tracking a differently named branch on a non-origin remote,
with a distinct push remote. Confirm Sync gets the configured upstream's work
and only publishes to the configured push destination. Repeat with narrow or
renamed fetch mappings. Change the project default and branch routing while a
conflict review is open; Continue Sync must retain its original publication target.

Also check no-upstream same-name publication, unsaved-file refusal, failed pulls,
and failed pushes after a conflict-free pull. A failed push after a conflict-free pull must offer Continue Sync for the saved result. Confirm that this remains available after restarting and does not trigger another automatic pull.
Advance the remote before retrying a failed push. After the push-only retry is
rejected, choose **Close review** and confirm. Verify local and remote revisions
are unchanged, then use Sync to include and share the latest remote work.

## Existing feature Update records

Use a disposable application data directory containing a feature Update session
from an earlier build, with either a completed local merge or an unfinished
conflicted merge. Record the branch revision, working files, index, and merge
state before launching the new build.

1. Confirm the old Update review and sharing action do not appear.
2. For a completed merge, confirm startup removes the obsolete session record,
   preserves saved work, and leaves Save and ordinary Sync available.
3. For an unfinished merge, resolve one file in the older build, then restart
   into the new build. Confirm Conflict Review retains that decision and shows
   only the remaining conflicts, with the original Current and Incoming sides.
4. Resolve the final conflict. Confirm the result is saved on the original
   feature branch, the incoming branch is unchanged, and nothing is published.
5. Repeat with every conflict staged before restart. Confirm **Finish merge**
   saves locally only after confirmation. Also check **Cancel merge** restores
   the captured original revision after its restoration confirmation.
6. Repeat with a failing commit hook, fix the hook, and use **Finish merge** to
   retry without repeating file decisions. Confirm no new destination analysis
   starts during recovery and ordinary Sync is available after completion.

The migration's automated regression cases are in
`services/feature_update_retirement_test.go`; known/unknown-default Sync coverage is in
`services/integration_session_sync_test.go`.
