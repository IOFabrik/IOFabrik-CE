# Windows checks for Sync and interrupted saves

Use disposable clones from the [Sync test script](Isolated-Integration-User-Test-Script.md).
Record the application commit, Windows build, Git version and results below.

## Linked working copies

- [ ] Start a Sync review in a linked working copy. Verify that only that
      working copy can open the review and that another copy cannot save.
- [ ] Move the owner with `git worktree move`. Reopen it and confirm the
      review follows the registered copy.
- [ ] Access the same project with a different spelling of the drive letter.
      Confirm that it cannot start a second Sync while the review is open.

## Long paths and file locks

- [ ] Sync a project containing a path longer than 260 characters. Record the
      result with and without `core.longpaths` enabled. On failure, verify that
      saved work remains intact.
- [ ] Prepare a conflict with real-time scanning enabled and a file larger
      than 50 MB. Check that the open project stays unchanged during review.
- [ ] Hold a conflicting file open with an exclusive lock during the local
      save. If the save stops, release the lock and check the recovery options.
- [ ] Create an `index.lock` in the working copy's Git administrative directory.
      Confirm that Sync leaves the branch and lock alone. Remove the test lock.

## Interrupted save

- [ ] Stop the app during a local merge save. Restart it and confirm that
      startup neither continues the save nor shares anything automatically.
- [ ] When Retry is available, check that it uses the original choices.
      When a saved result is available, check its parents and file contents.
- [ ] Repeat and edit a file involved in the merge before reopening. Confirm
      that recovery preserves the edit and blocks unsafe restoration.
- [ ] After **Save locally**, switch branches outside IOFabrik. Return to the
      app and verify that **Keep local** remains available and sharing is disabled.
- [ ] Interrupt **Cancel restore** after one of several files has returned to
      its original version. Reopen the project and finish cancelling. Verify
      that the files and index match the original save and no save was added.

## Run log

| Date | Windows build | Git version | Result | Notes |
| --- | --- | --- | --- | --- |
| Not run | | | | Record an executed run here before claiming Windows validation. |
