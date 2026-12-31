# Architecture overview

IOFabrik Desktop uses a Go backend for Git and filesystem operations and a React frontend inside a Wails WebView. Start here for the main components, their responsibilities, and the startup sequence.

## System diagram

```text
┌─────────────────────────────────────────────────────────────────┐
│                        IOFabrik Desktop                     │
│                                                                  │
│  ┌──────────────────────┐     ┌──────────────────────────────┐  │
│  │   Go Backend (Wails) │     │  React Frontend (WebView)    │  │
│  │                      │     │                              │  │
│  │  ┌────────────────┐  │     │  ┌────────────────────────┐  │  │
│  │  │  17 Services   │◄─┼─IPC─┼─►│  Wails Auto-Bindings   │  │  │
│  │  │  (registered)  │  │     │  │  (TypeScript)           │  │  │
│  │  └───────┬────────┘  │     │  └────────────┬───────────┘  │  │
│  │          │           │     │               │              │  │
│  │  ┌───────▼────────┐  │     │  ┌────────────▼───────────┐  │  │
│  │  │ CommandRunner  │  │     │  │  5 Context Providers    │  │  │
│  │  │ (os/exec)      │  │     │  │  Shared state          │  │  │
│  │  └───────┬────────┘  │     │  └────────────┬───────────┘  │  │
│  │          │           │     │               │              │  │
│  │  ┌───────▼────────┐  │     │  ┌────────────▼───────────┐  │  │
│  │  │  CLI Resolver  │  │     │  │  VS Code-like Layout   │  │  │
│  │  │  (git/lfs)     │  │     │  │  TopBar│Sidebar│Main   │  │  │
│  │  └────────────────┘  │     │  └────────────────────────┘  │  │
│  └──────────────────────┘     └──────────────────────────────┘  │
│                                                                  │
│  ┌──────────────────────┐     ┌──────────────────────────────┐  │
│  │  Event System        │     │  File Viewer Registry        │  │
│  │  (Wails Events)      │     │  (Text│Image│PDF│3D│L5X)     │  │
│  └──────────────────────┘     └──────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────┘
         │
         ▼
    Git and Git LFS
```

## Key architectural decisions

### 1. CLI-first principle

All Git operations call the `git` and `git-lfs` CLI tools through [CommandRunner](../infrastructure/CommandRunner.md). Do not add a Go Git library. Using the CLI preserves the user's Git configuration, credential helpers, SSH keys, and GPG setup. [GitHubService](../backend/services/GitHubService.md) calls GitHub through go-github.

There is one exception. Each Git command starts at least one process, which takes about 0.1 seconds on Windows, and one comparison needed more than 70 of them. Comparisons therefore read the current branch, commits, folders, and file contents with the package `internal/gitread`. Git names each object after the hash of its contents, so the package can prove that an object is correct. It is read-only. It leaves everything that it does not support or cannot prove to Git, for example SHA-256 repositories, reftable, replacement refs, and contents that were not downloaded. Git still answers all questions about configuration and attributes.

### 2. Wails v3 bridge

The app uses [Wails v3](https://v3.wails.io/) for communication between Go and React. Registered Go services expose their exported methods through generated TypeScript bindings.

A frontend call follows these steps:

1. The frontend calls a generated TypeScript function.
2. Wails serializes the arguments and calls the Go method.
3. The method performs the operation.
4. Wails serializes the return value for TypeScript.

### 3. Service architecture

Backend services live in `services/*.go`. Each service is a Go struct with a constructor such as `NewMyService()` and exported methods for frontend calls. Services that emit events also receive the Wails app through `SetApp()`.

`main.go` registers services with `application.NewService()`. See the [services index](../backend/Services%20Index.md) for the complete list.

### 4. Context-based state management

The frontend separates shared state into these contexts:

- [RepoContext](../frontend/Context%20Providers.md#repocontext) holds repository status, commits, diffs, branches, merge state, and stashes.
- [LayoutContext](../frontend/Context%20Providers.md#layoutcontext) holds the active view, sidebar, theme, and explorer tabs.
- [AuthContext](../frontend/Context%20Providers.md#authcontext) holds a Supabase session stored by an earlier version, sign-out, and keychain persistence.
- `IntegrationSessionContext` displays the current Sync or Restore review, including an interrupted save.

### 5. Event-driven sync

The backend sends changes to the frontend through [Wails events](Event%20System.md):

- `files-changed` reports filesystem changes.
- `git-progress` reports progress during long Git operations.
- `local-bin:progress` reports portable tool preparation status.
- `integrationSession:changed` prompts a fresh `GetProjectSession` read.

The frontend refreshes after repository events and Git operations. A 30-second polling fallback catches missed filesystem changes. See [State Management](State%20Management.md) for details.

## Technology stack

| Layer | Technology | Version | Purpose |
|-------|-----------|---------|---------|
| Desktop Framework | Wails | v3.0.0-beta.16 | Go ↔ WebView bridge and Windows x64 updates |
| Backend Language | Go | 1.26 | Service logic, CLI execution |
| Frontend Framework | React | 18 | UI rendering |
| Frontend language | TypeScript | 6.x | Type checking |
| Build Tool | Vite | 6.x | Frontend bundling, HMR |
| Styling | Tailwind CSS | v4 | Utility-first CSS |
| UI Primitives | Radix UI | Latest | Headless accessible components |
| Component Patterns | shadcn/ui style | Not applicable | cva + clsx + tailwind-merge |
| Icons | lucide-react | 0.562 | Consistent icon library |
| State management | React Context | See `App.tsx` | Repository, layout, authentication, and conflict recovery state |
| Auth | Supabase | Latest | User authentication |
| Session Storage | go-keyring | Not applicable | OS keychain on macOS, Windows, and Linux |
| Notifications | sonner | Not applicable | Toast notifications |
| Virtualization | @tanstack/react-virtual | Not applicable | Large list performance |
| File Diffing | react-diff-view | Not applicable | Unified/split diff rendering |
| PDF Rendering | react-pdf | Not applicable | PDF viewer, loaded on demand |
| 3D Rendering | online-3d-viewer | Not applicable | STL, OBJ, and STEP viewer, loaded on demand |
| L5X rendering | ladder-visualizer | Pinned Git revision | Rockwell L5X viewer, loaded on demand |
| Task Runner | Task | Not applicable | Build orchestration |

## Module boundaries

```text
main.go                  ← App entry, service registration, menu, events
services/                ← ALL backend logic lives here
  ├── *_service.go       ← Registered services (17 total)
  ├── runner.go          ← CommandRunner (CLI execution)
  ├── cli_resolver.go    ← Binary path resolution
  ├── data_paths.go      ← XDG data layout
  ├── debug_logger.go    ← Ring-buffer logger
  └── *_test.go          ← Backend tests
internal/                ← Packages without app state (ACD previews, saved versions, SDK protocol)

frontend/src/
  ├── app/               ← Bootstrap (App.tsx, main.tsx, providers)
  ├── domain/            ← Business logic (auth, repo)
  ├── features/          ← User-facing feature modules
  ├── shared/            ← Cross-cutting reusables (UI, hooks, constants)
  ├── viewers/           ← Pluggable file/diff viewer system
  ├── widgets/           ← Layout shell (AppLayout, TopBar, etc.)
  └── context/           ← Context facade barrel

frontend/bindings/       ← Auto-generated Wails bindings (NEVER EDIT)
```

## Initialization sequence

```text
main.go startup:
1. RunDataLayoutMigration()          ← Move legacy config dirs
2. Create service instances          ← NewGitService(), etc.
3. app := application.New(...)       ← Register the initial 16 services
4. Register AppUpdateService         ← Attach lifecycle and updater coordination
5. [Production Windows x64] Init     ← Configure stable GitHub releases + checksums
6. service.SetApp(app)               ← Wire event emitters
7. GetDebugLogger().SetApp(app)      ← Wire debug log events
8. [Windows] EnsurePortableToolchain ← Background goroutine
9. app.Run()                         ← Start event loop + WebView
```

## Platform differences

| Aspect | Windows | macOS |
|--------|---------|-------|
| CLI tools | Installer-supplied MinGit and git-lfs | Bundled in `.app` or installed on the system |
| App menu | Custom File menu | Standard macOS AppMenu |
| Keychain | Credential Manager | Keychain |
| Console | Hidden through `SysProcAttr` | Not applicable |
| Data paths | `%APPDATA%`, `%LOCALAPPDATA%` | `~/Library/Application Support`, `~/Library/Caches` |
| Distribution | NSIS installer and Wails updater for x64 production builds | DMG |

---

`AppUpdateService` checks GitHub stable releases on startup and schedules silent
checks every six hours. It serializes manual and background updater operations.
Wails verifies the executable against `SHA256SUMS` and handles staging and restart.
See [Auto-Updater](../infrastructure/Auto-Updater.md) for release requirements.

---

Next: [Backend Architecture](../backend/Backend%20Architecture.md) | [Frontend Architecture](../frontend/Frontend%20Architecture.md) | [Event System](Event%20System.md)
