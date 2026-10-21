# Explorer Feature

> `features/explorer/` — The primary working screen for daily git operations.

## Overview

The Explorer is the main feature users interact with. It shows the file browser, changed files, and drives the commit/push/sync workflow. The Explorer's main area changes based on the current git state.

## Components

### Sidebar
- **ExplorerView** — Sidebar entry point, shows status panel
- **ExplorerStatusPanel** — Changed files list, staging controls, quick actions
- **SidebarCommitPanel** — Commit message input, "Save Changes" button

### Main Area Pages (Sub-Screens)

The Explorer page shows different screens based on the repo state:

| Screen | Condition | Purpose |
|--------|-----------|---------|
| `AllSyncedScreen` | No pending changes, pushed up to date | "Everything is saved and shared" |
| `CommitScreen` | Has uncommitted changes | "Save Changes" flow — commit message + save |
| `ReadyToPushScreen` | Commits exist that aren't pushed | "Share" flow — push to remote |
| `MergeRequestScreen` | Active merge in progress | Merge conflict resolution |

State-based routing in `ExplorerPage.tsx`:
```tsx
if (mergeState) return <MergeRequestScreen />;
if (hasUnpushedCommits) return <ReadyToPushScreen />;
if (hasChanges) return <CommitScreen />;
return <AllSyncedScreen />;
```

### File Browser
- **SimpleFileBrowser** — Grid and virtualized list layouts of repo files
  - Double-click opens a file in its default application or navigates into a folder
  - Right-click context menu (open, preview, generate preview, copy path, reveal in Finder/Explorer)
  - File status indicators (green=added, yellow=modified, red=deleted)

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

### Modals
- **LFSAutoTrackModal** — Intercepts commit flow when large files detected (see below)
- **MainBranchSaveChoiceModal** — Save choices on the effective default or when the default is unknown
- **ProjectSetupBanner** — Banner for repos needing initial setup

## Default branch and Save

Save prompts, Explorer actions, and Save analytics compare the active branch's
exact name with the shared project default from `RepoContext`. A selected
`release/2026` receives the default-branch Save choices; an unrelated `main` or
`master` follows the work-branch path. A remembered Save choice belongs to one
project and its effective default, and is cleared when that default changes.

When identity is unknown, each Save offers **Save here** or **Save on a new work
branch**. These choices are never remembered and cannot reuse a known-default
remembered choice. Cancellation retains the message and files. A choice already
presented remains an explicit Save decision if the default changes; it is only
remembered when the known default remains the same. Branch/project changes
invalidate a pending Save preparation.

Save and LFS preparation never open the Settings fallback dialog. Project
creation and direct backend commits also work without default identity. Local
classification is used only for the choices and analytics; it makes no network
request. Analytics records `null` for default classification when unavailable.
Explorer keeps the real current branch and does not offer default-dependent
work-branch actions while classification is unknown.

Both app-created and imported unborn repositories can make their first Save.
The normal first Save on a known initialized default stays on that branch.
Unknown-default users can choose a new work branch even before the first
snapshot: branch creation preserves the index and working tree without trying
to stash (Git cannot stash before a first commit). No Save choice writes a
fallback preference.

Backend Save checks require an attached branch before staging or committing,
but do not require a default. Detached HEAD recovery still requires switching
to or creating a branch. The UI never substitutes a conventional branch name
for missing current-branch identity.

## LFS Auto-Track Flow

The `useLfsAutoTrackBeforeSave` hook intercepts the commit flow:

```
User clicks "Save Changes"
  → Hook calls LFSService.DetectLargeFiles()
  → If large untracked files found:
    → Show LFSAutoTrackModal
    → User selects which patterns to track
    → Apply tracking patterns
    → Proceed with commit
  → If no large files: proceed immediately
```

## Explorer Tab System

Files opened from the file browser appear as tabs in the main area:

- **Files tab** (pinned, always visible) — Shows SimpleFileBrowser
- **File viewer tabs** — One per opened file, uses [Viewer System](../Viewer%20System.md) to render
- Tabs dedup by file path (opening same file focuses existing tab)
- Close button on each tab

---

**Related:** [Layout System](../Layout%20System.md) | [RepoContext](../Context%20Providers.md#repocontext) | [Viewer System](../Viewer%20System.md) | [GitService](../../backend/services/GitService.md)

A clean, shared attached branch uses the `ready` panel regardless of whether it is the project default or whether default identity is known. Change Request availability depends on GitHub connection/authentication and publication state, not branch classification. The request dialog obtains one target suggestion from shared identity, requires a valid explicit remote target otherwise, and preserves the user's selection through default refreshes.
