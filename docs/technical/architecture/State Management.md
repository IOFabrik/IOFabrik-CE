# State management

React contexts hold repository, layout, authentication, and conflict recovery state. The frontend calls Go services through generated Wails bindings and subscribes to events for changes that happen outside those calls.

## Three-layer sync strategy

Repository refreshes use these mechanisms:

1. FileWatcherService coalesces filesystem changes with a 300 ms debounce, then emits one `files-changed` event per changed path. RepoContext applies another 300 ms debounce before refreshing status.
2. Actions refresh the relevant state after Git operations. For example, saving changes refreshes repository status and commit history.
3. `useStatusPolling` refreshes status every 30 seconds while a repository is open and a commit is not in progress.

## Context architecture

`frontend/src/app/App.tsx` composes the providers in this order:

```text
App
└── AuthProvider
    └── AuthGate
        └── RepoProvider
            └── LayoutProvider
                └── IntegrationSessionProvider
                    └── ConflictQueueProvider
                        └── AppLayout
```

`AuthGate` waits for session hydration before mounting the remaining providers. LayoutProvider sits above the conflict providers because the conflict queue reads Developer Mode from layout state.

### RepoContext, Git state machine

`frontend/src/domain/repo/context/RepoContext.tsx` holds repository state and coordinates backend calls. Its state includes:

| State | Purpose |
|-------|---------|
| `repoPath`, `repoInfo` | The open folder and repository metadata |
| `repoStatus` | The current branch, changed files, and upstream status |
| `graphCommits`, `branches` | Commit history and local and remote branches |
| `conflictedFiles`, `mergeState`, `fileResolutions` | Live merge review and conflict decisions |
| `ghAuthStatus`, `changeRequests` | GitHub authentication and Change Requests |
| `isLoading`, `isSyncing`, `isCommitting` | Work in progress |
| `operationInProgress`, `operationLabel` | The mutation lock and the operation shown in the UI |

The context uses `useState` for state and memoizes its exposed value with `useMemo`. Actions call backend bindings, update state, and report results through the app's notification helpers.

| Action | Purpose |
|--------|---------|
| `refreshAll()` | Refresh repository status, history, and project-default identity |
| `refreshStatus()` | Refresh repository status |
| `commitChanges(message)` | Save changes |
| `syncRepo()` | Pull and push with progress and recovery handling |
| `createBranch(name)`, `switchBranch(name)` | Create or switch the working branch |
| `startMerge(...)` | Begin an explicit merge review |
| `resolveConflict(file, strategy)` | Resolve a file conflict |

### LayoutContext, UI state

`frontend/src/context/LayoutContext.tsx` controls the active view, sidebar layout, file viewer tabs, theme, and selected Settings and Welcome categories. The sidebar collapses for narrow windows while respecting a manual toggle.

### AuthContext, Supabase session

`frontend/src/domain/auth/context/AuthContext.tsx` restores the Supabase session from the OS keychain and exposes `loginWithPassword`, `logout`, and `refreshSession`.

At startup, the context calls `AuthService.LoadSession()` and validates the stored session. It persists a valid refreshed session through `SaveSession()`. It clears a rejected session through `ClearSession()`. A keychain or storage failure preserves the stored credential for retry and lets the app continue in guest mode.

### Recovery and conflict contexts

`IntegrationSessionContext` holds interrupted Sync and merge recovery sessions. `ConflictQueueContext` supplies the active conflict queue. Their backend services publish complete snapshots so the frontend can replace its current snapshot without combining partial updates.

See [IntegrationSessionService](../backend/services/IntegrationSessionService.md) and [ConflictQueueService](../backend/services/ConflictQueueService.md) for session and queue guarantees.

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

## Performance considerations

- Components use `React.memo()`, handlers use `useCallback`, and derived state uses `useMemo` to avoid repeated work.
- File lists use `@tanstack/react-virtual` to render the visible rows.
- React 18 batches state changes.
- Debounced filesystem events reduce repeated repository refreshes.

Related: [Event system](Event%20System.md), [Context providers](../frontend/Context%20Providers.md), and [Frontend architecture](../frontend/Frontend%20Architecture.md).
