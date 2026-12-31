# Layout system

`frontend/src/widgets/layout/` contains the application shell. `LayoutContext`
selects the active view; `RepoContext` supplies repository state and operations.

## Architecture

```text
AppLayout
├── TopBar                  # Project, branch, Sync, Undo, and Windows controls
├── RecoveryBanner          # Interrupted-operation recovery
├── Toaster                 # Toast notifications
├── ProgressModal           # Git operation progress
├── Shared modals           # Setup, identity, default branch, and combine changes
├── PreviewGenerationNotification
├── Workspace
│   ├── ActivityBar         # Navigation and Resources
│   ├── Sidebar             # Active view's controls and lists
│   └── MainArea            # Active view's page
└── GitHubStatusBanner      # GitHub connection state
```

See [`AppLayout.tsx`](../../../frontend/src/widgets/layout/AppLayout.tsx) for the
mounted components.

## Components

### TopBar

`widgets/layout/TopBar.tsx` renders the project switcher, branch selector, Sync,
and Undo Last Save. On compact layouts, Undo moves into an actions menu. Windows
builds also show window controls and support title-bar dragging.

Sync shows incoming and outgoing saved-change counts. The incoming count is
unavailable until the branch tracks a remote branch. The controls disable
repository mutations while an operation is running.

### ActivityBar

`widgets/layout/ActivityBar.tsx` sets `activeView` in
[LayoutContext](Context%20Providers.md#layoutcontext). View IDs come from `VIEWS`
in `shared/constants/index.ts`.

The registered pages are Home, Getting started, Reviews, Repository Settings,
and Debug. Visibility can depend on repository state or Developer Mode.

Click or right-click the **App settings** gear at the bottom of the activity bar
to open `AppSettingsMenu`. The keyboard shortcut is `Ctrl+,` (`Cmd+,` on macOS).
The current page and sidebar stay mounted while the user changes preferences
or opens a settings dialog. The menu is available even while a project loads.

The Resources action opens `ResourcesModal`. Its User onboarding entry reopens
the existing onboarding flow. First-run onboarding still opens automatically.

### Sidebar

`widgets/layout/Sidebar.tsx` maps the active view to its sidebar component through
`VIEW_CONFIG`. When Home has no open project, it shows `WelcomeView`.

The sidebar can collapse, and its drag handle resizes it between 150 and
400 pixels. `LayoutContext` stores its width. Getting started hides the sidebar.

### MainArea

`widgets/layout/MainArea.tsx` uses the [view registry](#view-registry) to select a
page and falls back to `ExplorerPage` for an unregistered view. It also renders
`WorkflowTip` above the page.

`ExplorerPage` owns file browser, file, diff, and commit tabs. Its pinned file
browser tab stays open. Inactive file, diff, and commit tabs remain mounted to
retain viewer state.

### GitHubStatusBanner

`widgets/layout/GitHubStatusBanner.tsx` displays GitHub connection state below
the workspace.

## View registry

`widgets/layout/view-registry.ts` maps view IDs to page components:

```tsx
export const VIEW_REGISTRY: Partial<Record<ViewType, ComponentType>> = {
    [VIEWS.EXPLORER]: ExplorerPage,
    [VIEWS.REVIEWS]: lazy(() => import('../../features/reviews/pages/ReviewsPage')),
    // and so on for the other pages
};
```

The app starts with `ExplorerPage`. Load every other page with `lazy()`, and do not
import it from code that runs at startup. `ReviewsPage` alone brings in the whole
`ladder-visualizer` library.

Pages with a sidebar also need an entry in `Sidebar.tsx`'s `VIEW_CONFIG`.
Getting started has no sidebar.

## Explorer page and sidebar

The main area keeps file browsing and open viewers separate from workflow
controls. `ExplorerView` selects the sidebar's primary panel from repository
state:

| Condition | Sidebar content |
|-----------|-----------------|
| Folder is not a Git repository | Setup actions |
| Uncommitted changes exist | `SidebarCommitPanel` |
| Saved changes need publication | Destination setup or Sync |
| Attached branch is clean and shared | Ready panel and eligible Change Request actions |

The Timeline appears below the primary panel. The panel can reopen a
Sync or Restore review. The Merge workspace handles local branch comparisons
and conflict decisions.

## Welcome pages

When no project is open, `ExplorerPage` selects a welcome page from
`selectedWelcomeCategory`:

| Page | Purpose |
|------|---------|
| `RecentProjectsPage` | Reopen a recent project |
| `NewProjectPage` | Create a local project |
| `CloneProjectPage` | Clone a GitHub project |
| `OpenFolderPage` | Open an existing folder |

## Modal components

| Modal | Location | Trigger |
|-------|----------|---------|
| `BranchModal` | `widgets/layout/BranchModal.tsx` | Create branch action |
| `BranchNameModal` | `widgets/layout/BranchNameModal.tsx` | New branch name |
| `RewindConfirmModal` | `widgets/layout/RewindConfirmModal.tsx` | Rewind action |
| `SwitchProjectModal` | `widgets/layout/SwitchProjectModal.tsx` | Project switcher |
| `NonGitFolderPromptModal` | `widgets/layout/NonGitFolderPromptModal.tsx` | Open a folder without Git tracking |
| `AdditionalPackagesModal` | `widgets/layout/AdditionalPackagesModal.tsx` | Missing dependencies |
| `LFSAutoTrackModal` | `features/explorer/components/LFSAutoTrackModal.tsx` | Untracked non-text patterns before Save |
| `GitHubDeviceFlowModal` | `features/auth/components/GitHubDeviceFlowModal.tsx` | Connect GitHub |
| `ResourcesModal` | `widgets/layout/ResourcesModal.tsx` | Resources action |

## Adding a new view

Follow [Adding a new view](../guides/Adding%20a%20New%20View.md) to register the ID,
page, sidebar, and navigation action.

Related: [Frontend architecture](Frontend%20Architecture.md) |
[Context providers](Context%20Providers.md) | [Viewer system](Viewer%20System.md)
