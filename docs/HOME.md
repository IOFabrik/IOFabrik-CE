# IOFabrik documentation

IOFabrik is a desktop Git client for industrial automation teams. It helps PLC engineers and HMI designers save project revisions and review changes to configuration files, ladder logic, and hardware schematics.

## Get started

- [Installation](onboarding/Installation.md) explains how to install and update the Windows application.
- [Product overview](product/Product%20Overview.md) describes the application and its users.
- [Onboarding guide](onboarding/Onboarding%20Guide.md) gives developers a reading order and a map of the codebase.
- [Development setup](onboarding/Development%20Setup.md) lists the tools and commands needed to run the app locally.

## Product workflows and language

- [Change Requests](product/Change%20Requests.md) explains how to submit work for team review.
- [User-facing terminology](product/User-Facing%20Terminology.md) maps Git operations to the labels used in the app.

## Architecture

- [Architecture overview](technical/architecture/Architecture%20Overview.md) describes how Go, Wails, and React fit together.
- [Backend architecture](technical/backend/Backend%20Architecture.md) covers services, command execution, and storage.
- [Frontend architecture](technical/frontend/Frontend%20Architecture.md) covers component organization and shared state.
- [Event system](technical/architecture/Event%20System.md) describes communication between the backend and frontend.
- [State management](technical/architecture/State%20Management.md) explains how the frontend reads and updates application state.

## Backend services

Start with the [services index](technical/backend/Services%20Index.md) for registration and responsibilities.

| Service | Responsibility |
|---|---|
| [GitService](technical/backend/services/GitService.md) | Repository operations |
| [LFSService](technical/backend/services/LFSService.md) | Git Large File Storage |
| [GitHubService](technical/backend/services/GitHubService.md) | GitHub App authentication and repository operations |
| [RepositorySettingsService](technical/backend/services/RepositorySettingsService.md) | Project settings and background tasks |
| [SettingsService](technical/backend/services/SettingsService.md) | Application settings and Git identity |
| [ProgressService](technical/backend/services/ProgressService.md) | Operation progress events |
| [FileWatcherService](technical/backend/services/FileWatcherService.md) | Filesystem monitoring |
| [ConflictQueueService](technical/backend/services/ConflictQueueService.md) | Files awaiting conflict decisions |
| [IntegrationSessionService](technical/backend/services/IntegrationSessionService.md) | Sync conflict review and recovery |
| [FileSystemService](technical/backend/services/FileSystemService.md) | File operations and directory listings |
| [AppUpdateService](technical/backend/services/AppUpdateService.md) | Application updates |
| [Other services](technical/backend/services/Other%20Services.md) | Image comparison, account sessions, debugging, and portable CLI tools |

## Infrastructure

- [CommandRunner](technical/infrastructure/CommandRunner.md) runs external tools.
- [CLI resolver](technical/infrastructure/CLI%20Resolver.md) locates tool executables.
- [LDSDK helper protocol](technical/infrastructure/LDSDK%20Helper%20Protocol.md) defines manual conversion and artifact validation.
- [ACD pairing](technical/infrastructure/ACD%20Pairing.md) explains how IOFabrik tracks ACD files and generated previews.
- [Signed preview format](technical/infrastructure/Signed%20Preview%20Format.md) defines signed preview records and verification.
- [Data paths](technical/infrastructure/Data%20Paths.md) describes application storage locations.
- [Debug logger](technical/infrastructure/Debug%20Logger.md) explains diagnostic logging.
- [Auto-updater](technical/infrastructure/Auto-Updater.md) describes updates for production Windows x64 builds.

## Frontend

- [Layout system](technical/frontend/Layout%20System.md) describes the application window and view registry.
- [Context providers](technical/frontend/Context%20Providers.md) documents shared frontend state.
- [UI components](technical/frontend/UI%20Components.md) covers shared Radix components.
- [Viewer system](technical/frontend/Viewer%20System.md) explains file and diff viewer registration.
- [Explorer feature](technical/frontend/features/Explorer%20Feature.md) covers the save and sync workflow.
- [Conflict queue sidebar](technical/frontend/features/Conflict%20Queue%20Sidebar.md) covers files that need conflict decisions.
- [Feature docs](technical/frontend/features/Feature%20Docs.md) covers History, Merge, Welcome, and the other feature modules.

## Development guides

- [Adding a new service](technical/guides/Adding%20a%20New%20Service.md)
- [Adding a new view](technical/guides/Adding%20a%20New%20View.md)
- [Adding a new viewer](technical/guides/Adding%20a%20New%20Viewer.md)
- [Git workflows](technical/guides/Git%20Workflows.md)
- [Build and release](technical/guides/Build%20and%20Release.md)
- [Testing guide](technical/guides/Testing%20Guide.md)

The [Sync and Merge user test script](technical/testing/Isolated-Integration-User-Test-Script.md) defines manual acceptance cases. [Manual Windows checks](technical/testing/Isolated-Integration-Manual-Checks.md) covers the retained isolated-workspace helpers. These documents describe checks to run, not completed test results.

## Reference

- [Environment variables](technical/reference/Environment%20Variables.md)
- [Event reference](technical/reference/Event%20Reference.md)
- [Constants reference](technical/reference/Constants%20Reference.md)
- [Data storage reference](technical/reference/Data%20Storage%20Reference.md)

## Repository workflow

- [Development workflow](processes/Development%20Workflow.md) describes branches, pull requests, and review.
- [Documentation standards](processes/Documentation%20Standards.md) explains how to write and maintain these pages.
