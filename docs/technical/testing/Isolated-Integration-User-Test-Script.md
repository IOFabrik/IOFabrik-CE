# Test Sync and interrupted saves

Use disposable repositories. Create a bare remote and two working copies.
Use an absolute path for the remote. Give both working copies the same branch
name, such as `release`, and set the upstream to that branch. Record the build
commit, platform and results.

## Verify that Sync starts only on request

1. Save a change in the second working copy and share it.
2. Open the first working copy. Verify that its files and branch have not moved.
3. Save a different file. Verify that the remote still has only the second
   working copy's change.
4. Choose **Sync**. Confirm the branch and destination when prompted.
5. Verify that both branches contain both changes and the review has closed.

## Verify first publication

1. Create a local branch with no upstream and save a change.
2. Choose **Sync**. Cancel the confirmation and verify that the branch does
   not exist on the server.
3. Repeat and confirm publication. Verify that the remote branch has the
   same name and saved revision, and that the local branch tracks it.
4. Repeat with a new branch whose name already exists remotely. Check that
   the existing branch and the local tracking settings remain unchanged.

## Verify local Merge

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

## Review conflicts and resume a save

1. Change the same line in both working copies. Save in both and share from
   the second copy.
2. Choose **Sync** in the first copy. Verify that conflict review opens and
   the project files, index and branch remain unchanged.
3. Choose a version for each conflict. Close the app and reopen the project.
   Confirm that the choices remain and nothing has been shared.
4. Choose **Save locally** in the review. Verify that the result is saved locally
   with the original local and shared revisions as its two parents.
5. Restart the app before sharing. Confirm that the remote has not changed.
6. Choose **Sync** again. Verify that the server receives that exact saved
   revision without another merge.

Repeat step 6 with sharing unavailable. Restore access, retry and verify
that the original saved revision reaches the remote. Repeat once more with
the remote branch deleted or advanced before retry. Confirm that IOFabrik
leaves the remote untouched and **Keep local** preserves the local revision.

## Check cancellation and ownership

1. Open a conflicted Sync. Choose **Cancel Sync** and confirm. Check that
   the original files, index and branch remain unchanged.
2. Start another review. Open a linked working copy and try to save or start
   another Sync. Confirm that IOFabrik directs you to the owning copy.
3. In a disposable project, use a failing pre-merge check to interrupt a
   conflict-free merge. Restart and retry. Confirm that the check runs again.
4. Cancel the interrupted save. Confirm that IOFabrik restores the original
   files only after confirmation and preserves unrelated changes.

## Check rejected connections

Repeat Sync with a differently named upstream, a distinct push destination,
a relative remote path and a custom push mapping. Test each independently.
Verify that IOFabrik stops before changing the local or remote branch.

Repeat with two remotes. A branch tracking one same-name upstream can sync.
A new branch without an upstream must stop until it has one clear destination.


## Resume a snapshot restore

1. Save a change to a line in a text file. Save a second change to the same line.
2. In History, select the first of those two saves. Choose **Restore**, then **Review restore**.
3. Check that the review shows the current file and the version before the first save.
4. Choose a version and close the app. Verify that the file, index, and branch are unchanged.
5. Reopen the project. Choose **Resume restore** and verify that the choice remains.
6. Choose **Cancel restore**, then **Keep reviewing**. Verify that the choice remains.
7. Confirm cancellation and check that the original file, index, and branch are unchanged.
8. Repeat the review. Choose the earlier version and select **Save restore**.
   Verify that the new save has the previous tip as its only parent. Check that the remote branch did not move.
