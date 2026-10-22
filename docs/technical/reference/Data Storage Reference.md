# Data storage reference

[Data paths](../infrastructure/Data%20Paths.md) defines platform directories and
migration behavior. This page describes the settings and credentials stored
there.

## Path layout

| Data | Windows | macOS |
| --- | --- | --- |
| Configuration | `%LOCALAPPDATA%\IOFabrik\config\` | `~/Library/Application Support/IOFabrik/config/` |
| Settings | `%LOCALAPPDATA%\IOFabrik\config\settings.json` | `~/Library/Application Support/IOFabrik/config/settings.json` |
| Repository settings | `%LOCALAPPDATA%\IOFabrik\config\repositories\<hash>.json` | `~/Library/Application Support/IOFabrik/config/repositories/<hash>.json` |
| Local data | `%LOCALAPPDATA%\IOFabrik\` | `~/Library/Caches/IOFabrik/` |
| Logs | `%LOCALAPPDATA%\IOFabrik\logs\` | `~/Library/Caches/IOFabrik/logs/` |
| Managed tools | `%LOCALAPPDATA%\IOFabrik\tools\bin\` | Uses bundled or system tools |

Linux uses its OS configuration and cache directories. See the data-path guide
for the XDG overrides.

## Application settings

[SettingsService](../backend/services/SettingsService.md) manages `settings.json`.
This example shows a subset of its fields:

```json
{
  "theme": "dark",
  "lastRepoPath": "/path/to/repo",
  "recentFolders": ["/path/to/repo1", "/path/to/repo2"],
  "developerModeEnabled": false,
  "timelineHeight": 160
}
```

`AppSettings` in `services/settings_service.go` defines the complete format,
including onboarding state. The theme accepts `light`, `dark` or `system`.

## Repository settings

[RepositorySettingsService](../backend/services/RepositorySettingsService.md)
stores machine-local repository settings in
`repositories/<first-16-hex-characters-of-sha256-of-path>.json`.

Each file contains `repoPath`, `repoId`, background-task configuration,
detailed fetch/LFS/maintenance settings, local-only mode and timestamps.
Task configuration uses an object with `enabled` and `intervalMinutes` fields:

```json
{
  "fetchTask": { "enabled": true, "intervalMinutes": 5 },
  "lfsFetchTask": { "enabled": true, "intervalMinutes": 10 },
  "maintenanceTask": { "enabled": true, "intervalMinutes": 30 }
}
```

This is a partial example. `RepositorySettings` in
`services/repository_settings_service.go` defines the complete format.

The service derives the filename from the repository path:

```go
func generateRepoID(repoPath string) string {
    hash := sha256.Sum256([]byte(repoPath))
    return hex.EncodeToString(hash[:8])
}
```

Moving or renaming a repository changes its settings filename.

## Project configuration and migration

Shared project configuration lives in `.iofabrik/config.json`.
`.iofabrik/local.json` holds personal machine settings and is ignored by Git.
Reads fall back to the corresponding `.controlzebra` file when the new file is
absent. Writes use the new directory.

Migration recovers earlier `ControlZebra` and `control-zebra` application data.
Existing IOFabrik files take precedence. The version 3 marker prevents another
migration after success. Registered review workspaces stay at their original
paths until the reviews finish or are cancelled. See
[Data paths](../infrastructure/Data%20Paths.md) for migration sources.

## Keychain storage

[AuthService](../backend/services/Other%20Services.md#authservice) stores the
Supabase session token in the OS keychain through `go-keyring`.

| Platform | Credential store |
| --- | --- |
| macOS | Keychain Access |
| Windows | Windows Credential Manager |

The service name is `com.iofabrik.desktop` and the key is `supabase-session`.
If that credential is absent, AuthService recovers and promotes the session from
`com.controlzebra.desktop`. Signing out clears both service names.

See the [environment-variable reference](Environment%20Variables.md) for
frontend account configuration.
