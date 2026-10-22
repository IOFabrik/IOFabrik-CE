# Development workflow

> Create a focused branch, validate the change, and merge it through a reviewed pull request.

## Branch from main

Create a branch from the latest `main`. Do not commit directly to `main`. Pull requests target `main`; `release/*` branches are reserved for releases when needed.

Choose a prefix that describes the change:

| Prefix | Use |
|---|---|
| `feat/` | New functionality |
| `fix/` | Bug fixes |
| `refactor/` | Code restructuring |
| `docs/` | Documentation |
| `chore/` | Dependencies, tooling, or maintenance |

Make focused commits, push the branch, and open a pull request. Address review feedback before squash merging into `main`.

## Write commit messages

Use `<type>: <description>`. Supported types are `feat`, `fix`, `refactor`, `docs`, `chore`, `test`, and `style`.

```text
feat: add PDF diff viewer for side-by-side comparison
fix: resolve stash apply failure when conflicts exist
refactor: extract CommandRunner timeout logic
docs: update onboarding setup steps
chore: upgrade Wails
```

## Validate the change

For application changes, run these checks from the repository root:

```bash
go build ./...
go test . ./services/...
npm --prefix frontend run ci:guards
npm --prefix frontend test
npm --prefix frontend run build
python3 scripts/check-publication.py
```

If you change an exported Go service interface, regenerate its bindings:

```bash
task common:generate:bindings
```

Test changed application workflows in `task dev`. For interface changes, verify Windows and macOS behavior where possible. See the [testing guide](../technical/guides/Testing%20Guide.md) for focused tests and platform limits.

For documentation-only changes, check relative links and section anchors, run `git diff --check`, and run the publication check. Run additional checks if you change executable examples or build instructions.

## Open and review the pull request

Describe the problem and the resulting behavior. Explain implementation choices that a reviewer needs to assess, record validation results, and disclose checks you could not run. Include screenshots for interface changes.

At least one approval is required before merge. Reviewers check correctness, edge cases, terminology, and performance. Complete CI checks and address review feedback before squash merging.

Keep credentials, customer project files, generated output, and unrelated changes out of the pull request.

## Follow implementation conventions

### Backend

Give exported methods names that describe their purpose. Mutation operations return `OperationResult{Success, Message, Error}`; queries return typed results.

Use [CommandRunner](../technical/infrastructure/CommandRunner.md) and the CLI resolver for external tools. Follow the merge-only Git workflows. Add tests for new services and complex behavior.

### Frontend

Use strict TypeScript and avoid `any` unless the type cannot be expressed safely. Use `memo()` where it avoids unnecessary rendering and `useCallback` for callbacks passed to child components when appropriate.

Reuse the [shared UI components](../technical/frontend/UI%20Components.md). Use `lucide-react` icons and `ICON_SIZES` for icon dimensions. Do not edit generated Wails bindings by hand.

### User-facing text

Use [user-facing terminology](../product/User-Facing%20Terminology.md) for labels and messages. Errors must explain what happened and what the user can do next. Translate CLI failures into those messages before displaying them.

## Check before merge

- [ ] The branch started from the latest `main`.
- [ ] The change is focused and includes relevant documentation.
- [ ] Changed behavior has appropriate tests and manual checks.
- [ ] Changed service interfaces have regenerated bindings.
- [ ] User-facing text follows the terminology guide.
- [ ] The pull request records validation and any limits.
- [ ] CI checks pass and the review is approved.

Related: [Development setup](../onboarding/Development%20Setup.md) | [Testing guide](../technical/guides/Testing%20Guide.md) | [Build and release](../technical/guides/Build%20and%20Release.md) | [Documentation standards](Documentation%20Standards.md)
