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
choose a destination, review changed files, make conflict decisions, and finish
or cancel the merge.

## Components

`ExplorerMergeModal` presents the workflow and loads only while open.
`useMergeFlowController` coordinates branch selection, preflight, file review,
conflict decisions, and completion. `MergeReviewDiffModal` and the components in
`components/modal/` render file comparisons and destination choices.

The Explorer conflict queue opens the same combine-changes modal. Sync review
also uses the integration-session provider and its review components.

## Merge workflow

```text
Open the combine-changes modal
  → Choose the source and destination
  → Check the destination and preview the merge
  → Review changed files
  → Start the merge with the selected options
  → Resolve conflicts, if any
  → Complete the merge, or cancel it
```

`RepoContext.startMerge` accepts the target branch, source branch, and merge
options. The backend `StartMergeWithOptions` checks repository state and prepares
the target before applying changes. It rejects a changed review baseline so the
user can review again.

## Merge strategy

The app uses merge workflows. A squash merge combines the source changes into
one saved snapshot; a regular merge preserves the source history. The selected
options determine which backend path runs. Recovery for an interrupted Git
operation does not make that operation an app workflow.

Related: [GitService](../../backend/services/GitService.md) |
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
