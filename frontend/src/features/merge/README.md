# Local Merge

`LocalMergeReview` prepares a review for two saved local branches. It shows
the result in the shared review workspace and saves one squash commit on
the selected target. If both branches changed an ACD project, `RebuildACDDialog`
builds the new ACD and waits for the engineer to verify it before the merge is
saved. The checked-out branch stays in place. Sync and
interrupted operations have separate entry points in `features/integration`.
