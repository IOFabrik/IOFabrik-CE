# Review the task-first prototype

The fixture build opens the shared Reviews workspace with a sample Mixer Station project. Merge, Sync, recovery, and Change Request choices update the fixture session. Use **Open on GitHub** to inspect the repository’s Change Requests.

## Open the fixture

Run the following commands from the repository root. Open the local URL printed by Vite.

```bash
npm --prefix frontend ci
VITE_REVIEW_FIXTURES=1 npm --prefix frontend run dev
```

## Try the review paths

- **Change Requests.** Open **Guard refresh** for clean, conflicted, and merged file views. Open **Startup checks** to see a partially available changed-file list. **Open on GitHub** remains in the Reviews sidebar.
- **Local merge.** Choose **Merge**, then select **release/line-1** to try a shorter review. Choose versions for `settings/mixer.ini` and `logic/Startup.ACD`. Confirm **Merge** to see the saved result on Home. The **main** target contains the full set of conflict examples. In `logic/Startup.ACD`, select **StartupDelay** and scroll to rung 7 for the timer change. Select **StartupMonitor** or **Controller Tags** for the Structured Text and tag comparisons.
- **Sync.** Open Sync from the toolbar and choose a file version. The first **Sync** saves the fixture result locally. The next **Sync** shows a simulated share failure. Retry with **Sync** to see the result on Home. Before saving, use **Cancel Sync** to try the confirmation.
- **Merge recovery.** Open **Resume merge** from Home. The earlier decision for `settings/mixer.ini` is already set. Choose a version of `logic/Startup.ACD` to enable **Finish merge**. Use **Cancel merge** to try the cancellation confirmation.

Use **Simulate branch update** to check how the review preserves captured evidence. In the **main** review, the first refresh fails and the next refresh succeeds.

![Reference wireframes and their rendered fixture screens](../../assets/shared-review-prototype.webp)

The shared workspace and viewer are tracked in [#323](https://github.com/IOFabrik/IOFabrik-CE/issues/323). The design and task integration split are recorded in [#320](https://github.com/IOFabrik/IOFabrik-CE/issues/320).
