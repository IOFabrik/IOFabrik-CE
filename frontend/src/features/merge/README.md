# features/merge

`LocalMergeReview` reviews the checked-out branch against a local target.
`IntegrationSessionService` prepares a candidate tree in isolation. The user
chooses whole files for conflicts and applies one local squash commit.
The source stays checked out. Sharing is a separate action.
