# Onboarding guide

> Set up the application, learn its structure, and find the code for your first change.

IOFabrik helps industrial automation teams save project revisions and review changes. Read the [product overview](../product/Product%20Overview.md) for the supported workflows and file types.

## Run the app

1. Follow [development setup](Development%20Setup.md).
2. Run `task dev` and open a disposable test repository.
3. Explore Save Changes, Sync, History, and the file viewers before changing a workflow.

## Read the architecture

Read these pages in order:

1. [Architecture overview](../technical/architecture/Architecture%20Overview.md) explains how Go, Wails, and React work together.
2. [Backend architecture](../technical/backend/Backend%20Architecture.md) covers service registration and command execution.
3. [Frontend architecture](../technical/frontend/Frontend%20Architecture.md) covers feature modules, shared state, and components.
4. [Event system](../technical/architecture/Event%20System.md) explains backend and frontend communication.

The following rules apply throughout the codebase:

- Use the labels in [user-facing terminology](../product/User-Facing%20Terminology.md) for buttons, messages, and help text. Users should not need Git training to understand an action.
- Run Git, GitHub CLI, and Git LFS through [CommandRunner](../technical/infrastructure/CommandRunner.md). Use the CLI resolver to locate executables.
- Regenerate Wails bindings after changing an exported Go service interface. Do not edit generated bindings.
- Register file and diff viewers through the [viewer system](../technical/frontend/Viewer%20System.md).

## Find the code you need

| Task | Start here |
|---|---|
| Find a repository operation | `services/git_service.go` and the [GitService guide](../technical/backend/services/GitService.md) |
| Find a backend service | [Services index](../technical/backend/Services%20Index.md) |
| Check available bindings | `frontend/bindings/iofabrik/services/` |
| Find a feature page or sidebar | `frontend/src/features/` |
| Change the application layout | `frontend/src/widgets/layout/` and the [layout guide](../technical/frontend/Layout%20System.md) |
| Use a shared UI component | `frontend/src/shared/ui/` and the [UI component guide](../technical/frontend/UI%20Components.md) |
| Check frontend constants | `frontend/src/shared/constants/` and the [constants reference](../technical/reference/Constants%20Reference.md) |
| Understand shared repository state | `frontend/src/domain/repo/` and [context providers](../technical/frontend/Context%20Providers.md) |
| Understand stored data | [Data storage reference](../technical/reference/Data%20Storage%20Reference.md) and [data paths](../technical/infrastructure/Data%20Paths.md) |
| Diagnose command execution | [CommandRunner](../technical/infrastructure/CommandRunner.md) and [debug logger](../technical/infrastructure/Debug%20Logger.md) |

## Recognize common patterns

Backend mutation methods use `OperationResult` to report the outcome:

```go
type OperationResult struct {
    Success bool   `json:"success"`
    Message string `json:"message"`
    Error   string `json:"error,omitempty"`
}
```

The frontend calls generated bindings. Use `RepoContext` when components need shared repository state. See [state management](../technical/architecture/State%20Management.md) for the update flow.

Use `lucide-react` icons with the sizes in `ICON_SIZES`. Shared components and styles live under `frontend/src/shared/`.

## Make your first change

Follow the [development workflow](../processes/Development%20Workflow.md) for branching and review. Use the guide that matches your change:

- [Adding a new service](../technical/guides/Adding%20a%20New%20Service.md)
- [Adding a new view](../technical/guides/Adding%20a%20New%20View.md)
- [Adding a new viewer](../technical/guides/Adding%20a%20New%20Viewer.md)

Read [Git workflows](../technical/guides/Git%20Workflows.md) before changing save, sync, or merge behavior. Use the [testing guide](../technical/guides/Testing%20Guide.md) to choose checks and [documentation standards](../processes/Documentation%20Standards.md) to update related pages.
