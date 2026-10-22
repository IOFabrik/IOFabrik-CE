# Environment variables

This page lists the frontend account configuration and the Windows command
environment set by [CommandRunner](../infrastructure/CommandRunner.md). Test-only
LDSDK variables are documented with the
[Windows integration check](../infrastructure/LDSDK%20Helper%20Protocol.md#opt-in-windows-integration-check).

## Frontend build variables

Set these Vite variables in `.env` or the build environment to enable account
sign-in. Vite embeds their values in the frontend bundle.

| Variable | Purpose |
| --- | --- |
| `VITE_SUPABASE_URL` | Supabase project URL |
| `VITE_SUPABASE_PUBLISHABLE_DEFAULT_KEY` | Supabase publishable key |

Use a publishable key for the frontend. Do not put a service-role key or another
private credential in a `VITE_` variable.

## Windows child-process overrides

On Windows, CommandRunner sets these values for child commands to prevent
interactive credential prompts:

| Variable | Value | Purpose |
| --- | --- | --- |
| `GIT_TERMINAL_PROMPT` | `0` | Prevent Git prompts |
| `GCM_INTERACTIVE` | `never` | Prevent Git Credential Manager prompts |
| `GIT_SSH_COMMAND` | `ssh -o BatchMode=yes` | Prevent SSH passphrase prompts |

These are enforced overrides, not app preferences. Other platforms inherit the
parent environment without this Windows normalization.

CommandRunner removes these inherited Windows prompt handlers because IDE
scripts may be unavailable in a packaged app:

- `GIT_ASKPASS`
- `SSH_ASKPASS`
- `VSCODE_GIT_ASKPASS_MAIN`
- `VSCODE_GIT_ASKPASS_NODE`
- `VSCODE_GIT_ASKPASS_EXTRA_ARGS`

The Windows child `PATH` also includes available managed-tool and resolved-tool
directories ahead of the inherited path. See the
[CLI resolver](../infrastructure/CLI%20Resolver.md) for tool selection.

## Portable-tool download overrides

The app prepares tools supplied by the offline Windows installer.
`LocalBinService` does not download or replace them. The former
`IOFABRIK_PORTABLE_GIT_URL`, `IOFABRIK_PORTABLE_GH_URL` and
`IOFABRIK_PORTABLE_LFS_URL` overrides are not read by the current service.

See [Build and release](../guides/Build%20and%20Release.md) for build configuration.
