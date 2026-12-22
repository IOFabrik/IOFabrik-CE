# Context providers

The application providers separate account state, repository operations, layout,
and conflict review. Extend `RepoContext` or `LayoutContext` for new shared state;
do not add another React Context.

## Provider hierarchy

[`App.tsx`](../../../frontend/src/app/App.tsx) mounts the providers in this order:

```tsx
<AuthProvider>
  <RepoProvider>
    <LayoutProvider>
      <IntegrationSessionProvider>
        <AppLayout />
      </IntegrationSessionProvider>
    </LayoutProvider>
  </RepoProvider>
</AuthProvider>
```

The shell stays mounted during session hydration and project opening. Local
project restoration runs independently of optional account hydration, and the
app also supports guest mode.

## IntegrationSessionContext

`IntegrationSessionProvider` reads the [project snapshot](../backend/services/IntegrationSessionService.md#project-snapshot)
for Sync and Restore. It refreshes the snapshot after each action and
discards responses for a previous project.

## RepoContext

[`RepoContext.tsx`](../../../frontend/src/domain/repo/context/RepoContext.tsx)
coordinates repository state and backend operations. Its
[type definitions](../../../frontend/src/domain/repo/context/RepoContext.types.ts)
are the reference for available fields and method signatures.

### State shape

| State | Purpose |
|-------|---------|
| Repository identity and status | Open path, detected repository, current branch, changed files, and remote tracking |
| Branches and history | Local and remote branches, commits, and graph data |
| Git operation state | Pending operations, locks, and detached checkouts |
| LFS | Tool availability, initialization, tracking patterns, and locks |
| GitHub | Authentication, repository information, and Change Requests |
| Operation state | Loading, saving, syncing, progress, and errors |
| Project opening | Restoring/loading/ready/idle/error state and a first local directory/recovery snapshot |
| Shared updates | Pending/checking/ready/error state, independent of local project readiness |
| Project default | Known or unknown default-branch identity and related prompts |

### Key actions

Use the context's existing operations rather than duplicating backend calls in a
component. For example, `openFolder` opens a project, `commitChanges` saves work,
`syncRepo` coordinates Sync, and `switchBranch` changes the active branch.
`LocalMergeReview` uses `IntegrationSessionService` for local Merge.

The TypeScript context methods may return booleans or workflow-specific results.
Do not assume they all return the backend `OperationResult` type. Check the type
definition before adding a caller.

### Hook

```tsx
const { repoStatus, commitChanges, syncRepo, switchBranch } = useRepo();
```

## LayoutContext

[`LayoutContext.tsx`](../../../frontend/src/context/LayoutContext.tsx) owns UI
state separately from repository state.

### State shape

| State | Purpose |
|-------|---------|
| Navigation | Active view and selected repository settings or welcome category |
| Initial layout | `layoutReady` settles after saved preferences load or fall back to defaults |
| Sidebar and Timeline | Collapse state, sidebar width, and Timeline height |
| Explorer tabs | Open tabs, active tab, and the combine-changes modal |
| Appearance | Light, dark, or system theme |
| Account and onboarding | Account dialog, Getting started progress, and seen tips |
| Project creation | Prefilled folder path |

The sidebar starts at 400 pixels wide. `Sidebar.tsx` constrains resizing to
150 through 400 pixels.

### ExplorerTab type

`ExplorerTab` is defined in
[`shared/constants/index.ts`](../../../frontend/src/shared/constants/index.ts).
Each tab has an `id`, a `title`, and a `type`. The supported types are
`file-browser`, `file`, `diff`, and `commit`.

File tabs can specify a `filePath` and `viewerId`. Diff tabs carry `diffContext`;
commit tabs carry `commitContext`. `isPinned` keeps the file browser tab open.
Use the shared type rather than copying its definition into a feature.

### Hook

```tsx
const { activeView, setActiveView, theme, setTheme, openExplorerTab } = useLayout();
```

### Responsive behavior

`useWindowSize()` supplies the sidebar collapse threshold. `LayoutProvider`
tracks manual toggles so responsive changes respect the user's sidebar choice.

## AuthContext

[`AuthContext.tsx`](../../../frontend/src/domain/auth/context/AuthContext.tsx)
manages optional Supabase authentication and persists sessions through the
backend OS keychain service.

### State shape

The context exposes `isLoading`, `isAuthenticated`, `isGuest`, `isAuthAvailable`,
`userEmail`, `userName`, and `authError`. `isAuthAvailable` indicates whether the
build has account configuration.

### Actions

`loginWithPassword`, `logout`, and `refreshSession` return a result with
`success` and `error` fields. Account authentication is separate from the GitHub
CLI connection used for remote repository operations.

### Session hydration

On app mount, `hydrateFromKeychain()` follows these steps:

1. If account configuration is absent, continue in guest mode.
2. Call `AuthService.LoadSession()` and validate any stored session with Supabase.
3. For a valid session, set authenticated state and refresh the keychain copy.
4. For a rejected session, clear the keychain entry and continue in guest mode.
5. For a keychain or storage failure, keep the saved credential for a later retry
   and continue in guest mode with an error message.

### Hook

```tsx
const { isAuthenticated, isLoading, userEmail, loginWithPassword, logout } = useAuth();
```

Related: [State management](../architecture/State%20Management.md) |
[Frontend architecture](Frontend%20Architecture.md) | [Layout system](Layout%20System.md)
