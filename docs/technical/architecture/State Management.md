# State management

React contexts hold repository, layout, authentication, and conflict recovery state. The frontend calls Go services through generated Wails bindings and subscribes to events for changes that happen outside those calls.

## Three-layer sync strategy

Repository refreshes use these mechanisms:

1. FileWatcherService coalesces filesystem changes with a 300 ms debounce, then emits one `files-changed` event per changed path. RepoContext applies another 300 ms debounce before refreshing status.
2. Actions refresh the relevant state after Git operations. For example, saving changes refreshes repository status and commit history.
3. `useStatusPolling` refreshes status every 30 seconds while a repository is open and a commit is not in progress.

Opening a project reads the status once. The history, branches and default branch follow once the project is on screen. A file that changes during a save is checked when the save ends, because the save holds lock files of its own.

## Context architecture

`frontend/src/app/App.tsx` composes the providers in this order:

```text
App
└── AuthProvider
    └── RepoProvider
        └── LayoutProvider
            └── IntegrationSessionProvider
                └── AppLayout
```

The shell mounts immediately, including during session hydration. Local project restoration runs independently of optional account hydration, which may use the network. Automatic toolchain checks wait for hydration to settle.

### RepoContext, Git state machine

`frontend/src/domain/repo/context/RepoContext.tsx` holds repository state and coordinates backend calls. Its state includes:

| State | Purpose |
|-------|---------|
| `repoPath`, `repoInfo` | The open folder and repository metadata |
| `repoStatus` | The current branch, changed files, and upstream status |
| `graphCommits`, `branches` | Commit history and local and remote branches |
| `mergeState` | Git operations, locks, and detached checkouts |
| `ghAuthStatus`, `changeRequests` | GitHub authentication and Change Requests |
| `isLoading`, `isSyncing`, `isCommitting` | Work in progress |
| `projectOpening`, `initialProjectData` | Project-opening lifecycle and the first local directory/recovery snapshot |
| `sharedUpdateStatus` | Pending, checking, ready or failed shared-update check, independently of local readiness |
| `operationInProgress`, `operationLabel` | The mutation lock and the operation shown in the UI |

The context uses `useState` for state and memoizes its exposed value with `useMemo`. Actions call backend bindings, update state, and report results through the app's notification helpers.

#### Initial project reveal

`projectOpening` distinguishes restoring settings, loading a project, ready, idle and error. Opening prepares repository identity, `LocalStatus`, the root directory listing, local remote configuration and the current Sync or Restore review before publishing the new project. `LocalStatus` uses local configuration and tracking refs without querying the remote. Empty results are valid; failed essential reads produce an actionable error.

AppLayout keeps the frame and navigation mounted and replaces project content with shimmer skeletons until the project and saved layout are ready. Settings and project selection remain available. Reduced-motion preferences disable shimmer, and ready content appears without a minimum delay. Initial directory and recovery snapshots seed their consumers, avoiding a second loading phase immediately after reveal.

Each open or close invalidates the previous repository session. Late results cannot publish a discarded project, and watcher/task changes and settings writes are serialized. Online discovery and shared updates run after the local reveal and report their own status in reserved space. Polling and routine updates retain the usable project view.

Timeline history loads separately inside its existing panel. `historyStatus` distinguishes pending history from confirmed empty history and supplies a local retry on failure, without holding back the initial files.

| Action | Purpose |
|--------|---------|
| `refreshAll()` | Refresh repository status, history, and project-default identity |
| `refreshStatus()` | Refresh repository status |
| `commitChanges(message)` | Save changes |
| `syncRepo()` | Check and sync the current branch with its same-name remote branch |
| `createBranch(name)`, `switchBranch(name)` | Create or switch the working branch |

### LayoutContext, UI state

`frontend/src/context/LayoutContext.tsx` controls the active view, sidebar layout, file viewer tabs, theme, and selected Repository Settings and Welcome categories. The sidebar collapses for narrow windows while respecting a manual toggle.

### AuthContext, Supabase session

`frontend/src/domain/auth/context/AuthContext.tsx` restores a Supabase session that an earlier version stored in the OS keychain, and exposes `logout`. The app has no screen for a new account sign-in.

At startup, the context calls `AuthService.LoadSession()` and validates the stored session. It persists a valid refreshed session through `SaveSession()`. It clears a rejected session through `ClearSession()`. A keychain or storage failure preserves the stored credential for retry and lets the app continue signed out.

### Sync and Restore

`IntegrationSessionContext` loads one snapshot from `GetProjectSession`.
The [integration service](../backend/services/IntegrationSessionService.md#project-snapshot)
supplies file choices, the remaining decision count, and allowed actions.
React owns the open view and display preferences.

## Data flow

### Write path

```text
User selects Save Changes
  → RepoContext.commitChanges(message)
  → Generated Wails binding calls GitService.CommitAll()
  → CommandRunner runs the Git commands
  → Backend returns OperationResult
  → Frontend reports the result and refreshes repository state
```

### Read path

```text
External editor saves a file
  → fsnotify detects the change
  → FileWatcherService groups events for 300 ms
  → It publishes a repository mutation and emits "files-changed" per path
  → RepoContext debounces the events and calls refreshStatus()
  → The Status binding returns current repository state
  → React renders the updated file list
```

## Captured comparison lifetime

The [captured comparison contract](../frontend/Viewer%20System.md#captured-plc-comparisons)
uses a fixed review lifetime within the existing app providers.

Opening a PLC comparison captures its revision identities, Git file list, both
complete source sets, and originals together. ACD indexes both revisions and
prepares each Git file subject with its required context before publication.
It retains compact subject results and one active detail pair. Selecting an
unchanged indexed entry can resolve its neutral details later from the same
capture. It does not reread working files or generate historical previews.
Repository events and successful preview generation request verification against
the captured path-and-byte baseline. Only verified input changes mark the review
outdated. Filesystem timestamp changes and same-byte rewrites do not. File writes and branch
changes preserve that loaded review instead of closing it or replacing a side.
Closing the project still ends its comparison lifetime.

**Refresh** prepares a replacement and publishes the complete review together.
If preparation fails, the old review and its freshness state remain visible with retry.
Monitoring failures show uncertainty without claiming changed or current inputs.
Late completion cannot publish into a closed, replaced, or different-project
review. Selection resolves against the new capture only after replacement.
This contract is separate from ordinary repository status refresh and full-file
viewer invalidation described elsewhere.
Superseded detail requests cannot publish into a newer selection. Closing or
replacing an ACD review disposes its selected models and cancels pending work.

## Performance considerations

- Components use `React.memo()`, handlers use `useCallback`, and derived state uses `useMemo` to avoid repeated work.
- File lists use `@tanstack/react-virtual` to render the visible rows.
- React 18 batches state changes.
- Debounced filesystem events reduce repeated repository refreshes.

Related: [Event system](Event%20System.md), [Context providers](../frontend/Context%20Providers.md), and [Frontend architecture](../frontend/Frontend%20Architecture.md).
