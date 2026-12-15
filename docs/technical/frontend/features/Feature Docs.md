# History feature

`features/history/` contains the commit timeline, branch graph, and commit
overview components. Explorer uses them to browse saved snapshots and open diffs.

## Components

`ExplorerTimelineSection` places `HistoryTimeline` at the bottom of the Explorer
sidebar. The section can collapse or resize. `HistoryTimeline` switches between
`CommitList` and `GitGraph` and reads `graphCommits` from `RepoContext`.

`CommitList` displays commit messages, authors, dates, and branch references.
`GitGraph` displays parent relationships and branch or merge points. Both share
the selected commit and the project default-branch identity.

Selecting a Timeline entry opens an Explorer commit tab.
`ExplorerCommitTabContent` renders `CommitOverviewPanel`, where the user can
inspect the selected snapshot and its file changes.

## Data flow

```text
RepoContext loads commit graph data
  → HistoryTimeline renders CommitList or GitGraph
  → The user selects a commit
  → Explorer opens a commit tab
  → CommitOverviewPanel shows the snapshot and file changes
```

Related: [GitService](../../backend/services/GitService.md) |
[Layout system](../Layout%20System.md)

# Merge feature

`features/merge/` contains local merge review and conflict resolution. Users
choose a local target, inspect the changed files, and choose a version for
each conflict.

## Components

`LocalMergeReview` connects the shared review workspace and file viewer to
`IntegrationSessionService`. Drafts use the project and source-target pair as
their identity. Refresh replaces the captured evidence and retains choices
whose file inputs still match.

The toolbar opens `SessionConflictResolver` for a Sync review. The recovery
banner opens `LocalRecovery` for a merge or snapshot restore that IOFabrik
started in the current project. Both screens use `ReviewFileViewer` with the
original file versions. Sync records draft choices. Local recovery stages
each choice immediately and waits for the user to finish or cancel.

## Merge workflow

```text
Open Merge from the checked-out branch
  → Choose a local target
  → Check the two saved revisions and review the result
  → Choose a whole-file version for each conflict
  → Confirm one local squash commit on the target
```

`ApplyLocalMergeReview` rechecks the checkout, both revisions, and the prepared
result. On success it advances the local target and leaves the source checked out.

Related: [IntegrationSessionService](../../backend/services/IntegrationSessionService.md) |
[Explorer feature](Explorer%20Feature.md) | [Git workflows](../../guides/Git%20Workflows.md)

# Welcome feature

`features/welcome/` contains the pages shown when no repository is open, project
creation, and GitHub cloning.

## Pages

### RecentProjectsPage

Lists recent repositories from
[SettingsService](../../backend/services/SettingsService.md). Users can reopen a
project or remove it from the recent list.

### NewProjectPage

Uses `ProjectCreationStepper` to choose a folder and project name, initialize a
Git repository, and optionally publish it to GitHub or configure LFS patterns.

### CloneProjectPage

Checks GitHub authentication, lists accessible repositories through
[GitHubService](../../backend/services/GitHubService.md), and clones the selected
repository to the chosen destination with
[ProgressService](../../backend/services/ProgressService.md).

### OpenFolderPage

Uses [FileDialogService](../../backend/services/Other%20Services.md#filedialogservice)
to select a folder. If the folder is not a Git repository,
`NonGitFolderPromptModal` offers to initialize it.

## Components

| Component | Purpose |
|-----------|---------|
| `WelcomeView` | Sidebar navigation between welcome pages |
| `RepoSwitcher` | Project switching dropdown |
| `ProjectCreationStepper` | Project creation wizard |

Related: [GitHubService](../../backend/services/GitHubService.md) |
[SettingsService](../../backend/services/SettingsService.md) |
[FileDialogService](../../backend/services/Other%20Services.md#filedialogservice)
