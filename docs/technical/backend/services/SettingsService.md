# SettingsService

`services/settings_service.go` manages recent folders, Developer Mode, ACD preview visibility, and Git identity. [RepositorySettingsService](RepositorySettingsService.md) manages settings for individual repositories.

## Constructor

```go
func NewSettingsService() *SettingsService {
    locations := GetDataLocationsSnapshot()
    return &SettingsService{
        runner:      NewCommandRunner(),
        settingsDir: locations.RoamingConfigDir,
        legacyDir:   locations.LegacyRoamingConfigDir,
    }
}
```

## App settings

The service stores app settings at `<config>/settings.json`. The [theme hook](../../../../frontend/src/shared/hooks/useTheme.ts) stores the active theme in local storage under `iofabrik_theme` and migrates the old `cz_theme` key. The JSON file retains its legacy `theme` field for compatibility.

```go
type AppSettings struct {
	OnboardingStatus              string   `json:"onboardingStatus"` // empty (first launch), active, paused
	OnboardingTipsSeen            []string `json:"onboardingTipsSeen"`
	Theme                         string   `json:"theme"` // Legacy field
	LastRepoPath                  string   `json:"lastRepoPath"`
	RecentFolders                 []string `json:"recentFolders"`
	DeveloperModeEnabled          bool     `json:"developerModeEnabled"`
	TimelineHeight                int      `json:"timelineHeight"` // Explorer Timeline height in pixels
	ShowChangeRequestPreviewFiles bool     `json:"showChangeRequestPreviewFiles"`
}
```

| Method | Purpose |
|--------|---------|
| `GetAppSettings()` | Load app preferences |
| `SaveAppSettings(settings)` | Save a snapshot, preserving both menu switches |
| `SetDeveloperModeEnabled(enabled)` | Update Developer Mode |
| `SetShowChangeRequestPreviewFiles(show)` | Update ACD preview visibility |
| `GetDataLocations()` | Return the resolved storage paths |

## Recent folders

| Method | Purpose |
|--------|---------|
| `GetRecentFolders()` | List of recently opened repo paths |
| `AddRecentFolder(path)` | Add/promote path to top of list |
| `ClearRecentFolders()` | Clear all recents |

The recent-folders list holds up to 10 entries. Adding an existing folder moves it to the first position.

## Git identity

The service writes Git's `user.name` and `user.email` separately. If the second write fails, Git keeps the new name. After each save attempt, open project views refresh the effective identity, including any repository overrides.

```go
type UserProfile struct {
    Name  string `json:"name"`
    Email string `json:"email"`
}

type DetectedIdentity struct {
    Name        string `json:"name"`
    Email       string `json:"email"`
    NameSource  string `json:"nameSource"`   // "local", "global", "auto-set"
    EmailSource string `json:"emailSource"`
    WasAutoSet  bool   `json:"wasAutoSet"`
}
```

| Method | Purpose |
|--------|---------|
| `GetUserProfile(repoPath)` | Read the configured identity |
| `SetUserProfile(repoPath, profile, global)` | Write the local or global identity |
| `EnsureIdentity(repoPath, fallbackName, fallbackEmail)` | Resolve identity and fill missing values in local configuration |

### Identity priority

```text
1. Local repo config (git config --local user.name)
2. Global config (git config --global user.name)
3. Fallback: auto-set from Supabase session data
```

`EnsureIdentity` writes only to the local repository configuration. It leaves global settings unchanged.

### Parallel config reads

Identity detection reads local and global config in parallel:

```go
var wg sync.WaitGroup
wg.Add(2)
go func() { defer wg.Done(); localName = s.runner.RunGit(repoPath, "config", "--local", "user.name") }()
go func() { defer wg.Done(); globalName = s.runner.RunGit(repoPath, "config", "--global", "user.name") }()
wg.Wait()
```

Application updates are coordinated by [AppUpdateService](AppUpdateService.md).
The **App settings** menu shows the current version and **Check for updates** on production Windows x64 builds. Update download preferences and skipped versions are not persisted in settings.

---

Related: [RepositorySettingsService](RepositorySettingsService.md) | [AuthService](Other%20Services.md#authservice) | [AppUpdateService](AppUpdateService.md)
