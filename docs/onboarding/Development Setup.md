# Development setup

> Install the development tools and run IOFabrik locally.

## Prerequisites

| Tool | Version | Purpose |
|---|---|---|
| Go | 1.26+ | Backend language |
| Node.js | 20+ LTS | Frontend build tooling |
| npm | 10+ | Frontend package manager, included with Node |
| Wails CLI | v3.0.0-beta.16 | Desktop app framework |
| Git | 2.40+ | Version control, also used by the app |
| Task | 3.x | [Task runner](https://taskfile.dev) |

### Tools for optional workflows

| Tool | Purpose |
|---|---|
| `gh` | GitHub integration |
| `git-lfs` | Git Large File Storage |
| Docker | Windows cross-compilation with CGO from macOS or Linux |

## Install Wails v3

```bash
go install github.com/wailsapp/wails/v3/cmd/wails3@v3.0.0-beta.16
```

Check the installed version:

```bash
wails3 version
```

## Install the Task runner

```bash
# macOS
brew install go-task

# Or via Go
go install github.com/go-task/task/v3/cmd/task@latest
```

## Clone and install dependencies

```bash
# Clone the repository
git clone https://github.com/IOFabrik/IOFabrik-CE.git
cd IOFabrik-CE

# Install Go dependencies
go mod download

# Install frontend dependencies
npm --prefix frontend ci

# Generate TypeScript bindings from Go services
task common:generate:bindings
```

## Run in development mode

```bash
task dev
```

The native development build uses `DEV=true` and omits the `production` Go tag,
so it does not check for application updates.

The Wails development server watches Go files and rebuilds the backend when they change. Vite reloads the frontend on port `9245`. The desktop window opens with live reload enabled.

## Verify the setup

```bash
# Build for the current OS
task build

# Run backend tests
go test ./services/... -v

# Run frontend checks
cd frontend
npm run typecheck   # TypeScript type checking
npm run lint        # Hygiene lint
npm test            # Vitest tests
```

## Find project files

| Path | Purpose |
|---|---|
| `main.go` | Application entry point and service registration |
| `services/` | Go backend services |
| `frontend/src/` | React and TypeScript frontend |
| `frontend/bindings/` | Generated Wails bindings. Do not edit these by hand. |
| `build/config.yml` | Application name and version |
| `Taskfile.yml` | Build tasks |

See [Architecture overview](../technical/architecture/Architecture%20Overview.md) for the full architecture diagram.

## Common tasks

| Task | Command |
|---|---|
| Development mode | `task dev` |
| Production build | `task build` |
| Package for distribution | `task package` |
| Regenerate bindings | `task common:generate:bindings` |
| Backend tests | `go test ./services/... -v` |
| Backend test coverage | `go test ./services/... -coverprofile=coverage.out && go tool cover -html=coverage.out` |
| Frontend tests | `cd frontend && npm test` |
| Frontend type check | `cd frontend && npm run typecheck` |
| Frontend lint | `cd frontend && npm run lint` |

## Use the ladder visualizer dependency

The `ladder-visualizer` package is pinned to an immutable upstream Git commit:

```text
"ladder-visualizer": "git+https://github.com/IOFabrik/ladder-visualizer.git#<full-commit>"
```

`npm ci` fetches that exact revision and runs the package's build preparation.
Normal IOFabrik development does not require a sibling checkout.

To test uncommitted `ladder-visualizer` work locally, first build a sibling
checkout, then replace only the installed package without changing the manifest
or lockfile:

```bash
cd ../ladder-visualizer
npm ci
npm run build

cd ../IOFabrik-CE/frontend
npm install --no-save --package-lock=false ../../ladder-visualizer
```

Run `npm ci` again to restore the pinned package before validation or committing.

## Configure your editor

### VS Code

Open the repository folder in VS Code. The Go, ESLint, Tailwind CSS IntelliSense, and Prettier extensions support the languages and styles used here. Keep personal editor settings and multi-repository workspace files local.

### Go

Point Go tooling at the `iofabrik` module declared in `go.mod`.

### TypeScript

The frontend uses strict TypeScript. Check `frontend/tsconfig.json` for compiler options.

## Troubleshoot setup problems

### Bindings out of date

If the frontend shows TypeScript errors about missing methods:

```bash
task common:generate:bindings
```

### Wails build fails

Check that the installed CLI matches the version pinned in `go.mod`. To install beta.16:

```bash
go install github.com/wailsapp/wails/v3/cmd/wails3@v3.0.0-beta.16
```

### Port 9245 in use

Stop the Vite server using that port, or set `WAILS_VITE_PORT` to another port when running Task.

### Frontend dependencies fail

Run a clean install from the repository lockfile:

```bash
npm --prefix frontend ci
```

Check the error output for a missing tool or a failed fetch of the pinned dependency before retrying. Keep the manifest and lockfile unchanged during setup.

---

Related: [Onboarding guide](Onboarding%20Guide.md) | [Architecture overview](../technical/architecture/Architecture%20Overview.md) | [Build and release](../technical/guides/Build%20and%20Release.md)
