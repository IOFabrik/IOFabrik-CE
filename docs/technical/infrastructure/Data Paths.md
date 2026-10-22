# Data paths

`services/data_paths.go` defines application storage paths and migration from
older layouts. Use `GetDataLocationsSnapshot()` when accessing app data instead
of constructing platform paths in a service.

Windows keeps settings and other machine data under `%LOCALAPPDATA%\IOFabrik`.
macOS and Linux use their OS configuration and cache directories.

## DataLocations

The main current-path fields are:

```go
type DataLocations struct {
    RoamingConfigDir      string // Settings and repository configuration
    SettingsFile          string // settings.json
    RepositorySettingsDir string // Repository settings indexed by path hash
    LocalDataDir          string // Logs, cache, tools and review storage
    LogsDir               string // Debug logs
    CacheDir              string // Cached artifacts
    IntegrationDir        string // Isolated review storage
    ToolsBinDir           string // Managed tools
    WebView2Dir           string // WebView2 browser profile data
    MigrationMarkerFile   string // migrations/data-layout-v3.json
    // Legacy fields identify migration sources. See services/data_paths.go.
}
```

`RoamingConfigDir` keeps its existing binding name. On Windows, it points to
local app data.

## Platform paths

| Data | Windows | macOS |
| --- | --- | --- |
| Configuration | `%LOCALAPPDATA%\IOFabrik\config\` | `~/Library/Application Support/IOFabrik/config/` |
| Settings | `%LOCALAPPDATA%\IOFabrik\config\settings.json` | `~/Library/Application Support/IOFabrik/config/settings.json` |
| Repository settings | `%LOCALAPPDATA%\IOFabrik\config\repositories\<repoID>.json` | `~/Library/Application Support/IOFabrik/config/repositories/<repoID>.json` |
| Local data | `%LOCALAPPDATA%\IOFabrik\` | `~/Library/Caches/IOFabrik/` |
| Logs | `%LOCALAPPDATA%\IOFabrik\logs\` | `~/Library/Caches/IOFabrik/logs/` |
| Managed tools | `%LOCALAPPDATA%\IOFabrik\tools\bin\` | Uses bundled or system tools |
| WebView2 | `%LOCALAPPDATA%\IOFabrik\webview2\` | Not applicable |

Linux uses `IOFabrik/config/` below its OS configuration directory and
`IOFabrik/` below its cache directory. The OS path resolution respects
`XDG_CONFIG_HOME` and `XDG_CACHE_HOME`.

## Migration from older layouts

At startup, `RunDataLayoutMigration()` checks for
`migrations/data-layout-v3.json`. Without that marker, it migrates settings,
logs, cache, browser profiles and review-session records into the IOFabrik
directories. Existing destination files take precedence. The function writes
the marker only after migration succeeds.

Windows migration sources include `%LOCALAPPDATA%\ControlZebra`,
`%APPDATA%\ControlZebra\config` and `%APPDATA%\control-zebra`. macOS sources
include `~/Library/Application Support/ControlZebra/config` and
`~/Library/Caches/ControlZebra`. Migration also checks older `control-zebra`
configuration and log locations. Linux uses its OS configuration and cache
directories, including XDG overrides.

Existing review workspaces stay in the previous
`ControlZebra/integration/workspaces` directory. Their records and Git worktree
registrations contain absolute paths. IOFabrik accepts their legacy ownership
markers and cleans up both old and new result refs. New reviews use IOFabrik
paths and identifiers. Portable tools migrate only when the new location has
no managed bundle manifest.

## Repository settings

Each repository has a settings file named with the first 16 hexadecimal
characters of the SHA-256 hash of its path:

```go
hash := sha256.Sum256([]byte(repoPath))
repoID := hex.EncodeToString(hash[:8])
settingsPath := filepath.Join(locations.RepositorySettingsDir, repoID+".json")
```

Moving or renaming the repository changes its path hash and settings filename.
The service stores these files directly in `RepositorySettingsDir`.

## Reading current paths

```go
locations := GetDataLocationsSnapshot()
settingsFile := locations.SettingsFile
```

See [SettingsService](../backend/services/SettingsService.md),
[RepositorySettingsService](../backend/services/RepositorySettingsService.md)
and the [data storage reference](../reference/Data%20Storage%20Reference.md)
for the data stored at these paths.
