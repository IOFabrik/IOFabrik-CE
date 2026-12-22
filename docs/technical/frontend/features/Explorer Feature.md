# Explorer feature

`features/explorer/` contains file browsing, open viewer tabs, and the sidebar
controls for Save and Sync.

## Components

### Sidebar

`ExplorerView` selects a primary panel from repository state.
`SidebarCommitPanel` shows changed files, a message field, and Save controls.
`ExplorerStatusPanel` handles setup, publication, Sync, and ready states.
The Timeline appears below the primary panel. The panel reopens an unfinished Sync or Restore review.

By default, **Changed files** hides preview files that match a changed ACD and
shows their count. To see the files, turn on **Show ACD preview changes** in
**App settings** and expand the group under the ACD. Save uses each file's
**Include in Save** selection, even when the preview rows are hidden.

| Condition | Primary panel |
|-----------|---------------|
| The folder is not a Git repository | Setup actions |
| Files have uncommitted changes | Save controls |
| Saved changes need publication | Set up a destination if needed, then choose Sync |
| An attached branch is clean and shared | Ready panel |

An active integration review uses the ready panel with review status and actions.
Change Request availability depends on GitHub connection, authentication, and
publication state. The dialog gets one target suggestion from the shared project
default. If no valid suggestion exists, it requires an explicit remote target.
A default refresh preserves the user's selection.

### Main area tabs

`ExplorerPage` renders the file browser and open file, diff, or commit tabs.
Inactive tabs stay mounted to preserve their viewer state. With no open folder,
it renders the selected welcome page.

### File browser

`SimpleFileBrowser` has grid and virtualized list layouts. Double-clicking a file
opens its default application; double-clicking a folder enters it. The context
menu offers Open, Preview, Generate preview, Copy path, and Reveal in
Finder/Explorer. Status indicators use green for added files, yellow for modified
files, and red for deleted files.

**Show hidden files** controls both grid and list layouts through
`FileSystemService.ListDirectoryWithOptions`. The backend hides dot-prefixed
files and folders, plus entries with the Windows Hidden attribute. The browser
uses the returned listing without a separate visibility rule.

Navigation, toggle changes, and **Reload** read current visibility metadata.
After changing only the Hidden attribute outside IOFabrik on Windows, click
**Reload**. The current watcher does not request attribute-change notifications.
Browser visibility does not filter Git status, Save, history, or conflicts.

**Generate preview** appears for every file in both layouts. Each menu opening checks the file's basename: a nonempty name followed by exactly one dot and `ACD`, without regard to letter case. For example, `Controller.AcD` is eligible; `Controller.BAK042.ACD`, `Controller.acd.something`, and `.ACD` are disabled. Dots in parent directories and Git tracking or ignore status do not change this result.

Selecting an eligible file invokes the explicit Windows SDK generation flow and reports its progress in a nonmodal notification. Successful generation replaces the entire sibling `<stem>.preview` folder, including manual additions and edits. It stages nothing, creates no snapshot, and does not open a viewer. Save and other Git operations treat preview files independently. See [Optional ACD previews](../../infrastructure/ACD%20Pairing.md) for ownership, coordination, and validation limits.

### Save and setup components

`LFSAutoTrackModal` asks which non-text file patterns to track before saving.
`MainBranchSaveChoiceModal` offers Save choices on the effective default or when
the default is unknown. `ProjectSetupBanner` offers initial setup actions.

## Default branch and save

Save prompts and Explorer actions compare the active branch's
exact name with the shared project default from `RepoContext`. A selected
`release/2026` receives the default-branch Save choices; an unrelated `main` or
`master` follows the work-branch path. A remembered Save choice belongs to one
project and its effective default, and clears when that default changes.

When identity is unknown, each Save offers **Save here** or **Save on a new work
branch**. These choices are never remembered and cannot reuse a known-default
remembered choice. Cancellation retains the message and files. A choice already
presented remains an explicit Save decision if the default changes; it is only
remembered when the known default remains the same. Branch/project changes
invalidate a pending Save preparation.

Save and LFS preparation never open the Settings fallback dialog. Project
creation and direct backend commits also work without default identity. Local
classification determines the choices and makes no network request.
Explorer keeps the real current branch and hides actions that depend on a
known default while classification is unknown. A clean, shared attached branch
uses the ready panel even when default identity is unknown.

Both app-created and imported unborn repositories can make their first Save.
The normal first Save on a known initialized default stays on that branch.
Unknown-default users can choose a new work branch even before the first
snapshot. Branch creation preserves the index and working tree without trying
to stash, which Git cannot do before a first commit. No Save choice writes a
fallback preference.

Backend Save checks require an attached branch before staging or committing,
but do not require a default. Detached HEAD recovery still requires switching
to or creating a branch. The UI never substitutes a conventional branch name
for missing current-branch identity.

## LFS auto-track flow

The `useLfsAutoTrackBeforeSave` hook reads existing patterns through
`GetTrackedPatterns`. `getLFSAutoTrackCandidates` selects added or untracked
files whose extensions are not text-viewer formats and do not already have a
simple matching tracking pattern. This check does not use file sizes.

```text
The user chooses Save Changes
  → Read existing LFS patterns
  → Find candidate non-text extensions among changed files
  → If candidates exist, show LFSAutoTrackModal
      → The user selects files whose patterns should be tracked
      → Apply each unique pattern with TrackPattern
      → Include .gitattributes in the pending Save selection
  → Continue the prepared Save
```

Canceling the dialog cancels the pending Save. A tracking failure leaves the
dialog open for recovery. The separate backend `GetUntrackedLargeFiles` method
supports size-based scans, but this hook does not call it.

## Explorer tab system

Files opened from the file browser appear as tabs in the main area:

The pinned file browser tab shows `SimpleFileBrowser`. File tabs use the
[viewer system](../Viewer%20System.md); diff and commit tabs display comparisons
and snapshot details. Opening an existing file focuses its tab. Other tabs have
close buttons.

Related: [Layout System](../Layout%20System.md) | [RepoContext](../Context%20Providers.md#repocontext) | [Viewer System](../Viewer%20System.md) | [GitService](../../backend/services/GitService.md)
