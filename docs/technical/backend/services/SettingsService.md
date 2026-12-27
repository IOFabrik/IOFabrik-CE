# SettingsService

`services/settings_service.go` manages app preferences, recent folders, and Git identity. The **App settings** menu stores the active theme in local storage under `iofabrik_theme`. [RepositorySettingsService](RepositorySettingsService.md) manages settings for individual repositories.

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

The service stores app settings at `<config>/settings.json`:

```go
type AppSettings struct {
	OnboardingStatus     string   `json:"onboardingStatus"` // empty (first launch), active, paused
	OnboardingTipsSeen   []string `json:"onboardingTipsSeen"`
	Theme                string   `json:"theme"`                // "dark", "light", "system"
	LastRepoPath         string   `json:"lastRepoPath"`         // Last opened repository path
	RecentFolders        []string `json:"recentFolders"`        // Recently opened folders (max 10)
	DeveloperModeEnabled bool     `json:"developerModeEnabled"` // Show internal developer tools and diagnostics
	TimelineHeight       int      `json:"timelineHeight"`       // Preferred Explorer Timeline height in pixels
	ShowChangeRequestPreviewFiles bool `json:"showChangeRequestPreviewFiles"`
}
```

A caller sends only the values that it changes. The service reads the file, applies them and writes the file under one lock, so a change that arrives late cannot undo a newer one. If the file is damaged, the service copies it to `settings.json.damaged` and keeps the values that it can still read. If it cannot read the file at all, it returns an error and leaves the file as it is.

| Method | Purpose |
|--------|---------|
| `GetAppSettings()` | Load app preferences |
| `UpdateAppSettings(change)` | Save the given preferences and keep all others |
| `GetDataLocations()` | Return the resolved storage paths |

## Recent folders

| Method | Purpose |
|--------|---------|
| `GetRecentFolders()` | List of recently opened repo paths |
| `AddRecentFolder(path)` | Add/promote path to top of list |
| `ClearRecentFolders()` | Clear all recents |

The recent-folders list holds up to 10 entries. Adding an existing folder moves it to the first position.

## Git identity

The service reads and writes Git's `user.name` and `user.email` settings:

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
The **App settings** menu shows the current version and offers **Check for updates** on production Windows builds. Update download preferences and skipped versions are not persisted in settings.

---

Related: [RepositorySettingsService](RepositorySettingsService.md) | [AuthService](Other%20Services.md#authservice) | [AppUpdateService](AppUpdateService.md)
