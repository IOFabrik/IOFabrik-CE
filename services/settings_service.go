package services

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// SettingsService manages app and user settings
type SettingsService struct {
	runner        *CommandRunner
	settingsDir   string
	legacyDir     string
	app           *application.App
	appSettingsMu sync.Mutex
}

// NewSettingsService creates a new SettingsService
func NewSettingsService() *SettingsService {
	locations := GetDataLocationsSnapshot()

	return &SettingsService{
		runner:      NewCommandRunner(),
		settingsDir: locations.RoamingConfigDir,
		legacyDir:   locations.LegacyRoamingConfigDir,
	}
}

// SetApp sets the application reference (called after app initialization)
func (s *SettingsService) SetApp(app *application.App) {
	s.app = app
}

// AppSettings contains application preferences
type AppSettings struct {
	OnboardingStatus              string   `json:"onboardingStatus"` // empty (first launch), active, paused
	OnboardingTipsSeen            []string `json:"onboardingTipsSeen"`
	Theme                         string   `json:"theme"`                // "dark", "light", "system"
	LastRepoPath                  string   `json:"lastRepoPath"`         // Last opened repository path
	RecentFolders                 []string `json:"recentFolders"`        // Recently opened folders (max 10)
	DeveloperModeEnabled          bool     `json:"developerModeEnabled"` // Show internal developer tools and diagnostics
	TimelineHeight                int      `json:"timelineHeight"`       // Preferred Explorer Timeline height in pixels
	ShowChangeRequestPreviewFiles bool     `json:"showChangeRequestPreviewFiles"`
}

func defaultAppSettings() AppSettings {
	return AppSettings{
		Theme:                "dark",
		DeveloperModeEnabled: false,
		TimelineHeight:       160,
	}
}

// UserProfile contains git user configuration
type UserProfile struct {
	Name  string `json:"name"`
	Email string `json:"email"`
}

// DetectedIdentity contains the resolved git identity and where each field came from.
// Used by EnsureIdentity to report what was found and whether it had to auto-set anything.
type DetectedIdentity struct {
	Name        string `json:"name"`
	Email       string `json:"email"`
	NameSource  string `json:"nameSource"`  // "local", "global", "auto-set"
	EmailSource string `json:"emailSource"` // "local", "global", "auto-set"
	WasAutoSet  bool   `json:"wasAutoSet"`  // true if we wrote to local config
}

// GetAppSettings returns the current app settings
func (s *SettingsService) GetAppSettings() AppSettings {
	done := LogMethod("SettingsService.GetAppSettings", nil)
	defer func() { done(nil, nil) }()

	s.appSettingsMu.Lock()
	defer s.appSettingsMu.Unlock()
	settings, _ := s.readAppSettings()
	return settings
}

func (s *SettingsService) readAppSettings() (AppSettings, error) {
	settings := defaultAppSettings()

	settingsPath := filepath.Join(s.settingsDir, "settings.json")
	data, err := os.ReadFile(settingsPath)
	if err == nil {
		err = decodeAppSettings(data, &settings)
		return settings, err
	}

	legacyData, legacyErr := os.ReadFile(filepath.Join(s.legacyDir, "settings.json"))
	if legacyErr == nil {
		legacyErr = decodeAppSettings(legacyData, &settings)
	}
	if !os.IsNotExist(err) {
		return settings, err
	}
	if os.IsNotExist(legacyErr) {
		legacyErr = nil
	}
	return settings, legacyErr
}

func decodeAppSettings(data []byte, settings *AppSettings) error {
	defaults := defaultAppSettings()
	settings.Theme = defaults.Theme
	settings.DeveloperModeEnabled = defaults.DeveloperModeEnabled
	settings.TimelineHeight = defaults.TimelineHeight
	err := json.Unmarshal(data, settings)

	if strings.TrimSpace(settings.Theme) == "" {
		settings.Theme = defaults.Theme
	}
	if settings.TimelineHeight < 80 || settings.TimelineHeight > 320 {
		settings.TimelineHeight = defaults.TimelineHeight
	}
	return err
}

// GetDataLocations returns the active and legacy data locations for diagnostics.
func (s *SettingsService) GetDataLocations() DataLocations {
	return GetDataLocationsSnapshot()
}

// SaveAppSettings saves the app settings
func (s *SettingsService) SaveAppSettings(settings AppSettings) error {
	done := LogMethod("SettingsService.SaveAppSettings", nil)
	defer func() { done(nil, nil) }()

	return s.updateAppSettings(func(current *AppSettings) {
		// Project and layout snapshots may predate a change in the gear menu.
		settings.DeveloperModeEnabled = current.DeveloperModeEnabled
		settings.ShowChangeRequestPreviewFiles = current.ShowChangeRequestPreviewFiles
		*current = settings
	})
}

// SetDeveloperModeEnabled changes Developer Mode without replacing project or layout settings.
func (s *SettingsService) SetDeveloperModeEnabled(enabled bool) error {
	return s.updateAppSettings(func(settings *AppSettings) {
		settings.DeveloperModeEnabled = enabled
	})
}

// SetShowChangeRequestPreviewFiles updates the file-list preference for Change Requests.
func (s *SettingsService) SetShowChangeRequestPreviewFiles(show bool) error {
	return s.updateAppSettings(func(settings *AppSettings) {
		settings.ShowChangeRequestPreviewFiles = show
	})
}

func (s *SettingsService) updateAppSettings(update func(*AppSettings)) error {
	s.appSettingsMu.Lock()
	defer s.appSettingsMu.Unlock()
	settings, err := s.readAppSettings()
	if err != nil {
		return err
	}
	update(&settings)
	return s.writeAppSettings(settings)
}

func (s *SettingsService) writeAppSettings(settings AppSettings) error {
	// Ensure settings directory exists
	if err := os.MkdirAll(s.settingsDir, 0755); err != nil {
		return err
	}

	settingsPath := filepath.Join(s.settingsDir, "settings.json")
	data, err := json.MarshalIndent(settings, "", "  ")
	if err != nil {
		return err
	}

	info, err := os.Stat(settingsPath)
	switch {
	case err == nil:
		// Stage beside the real file so saving through a symlink preserves the link.
		settingsPath, err = filepath.EvalSymlinks(settingsPath)
		if err != nil {
			return err
		}
	case !os.IsNotExist(err):
		return err
	default:
		if link, err := os.Lstat(settingsPath); err == nil && link.Mode()&os.ModeSymlink != 0 {
			// Preserve the existing write-through behavior for a missing link target.
			return os.WriteFile(settingsPath, data, 0644)
		}
	}

	file, err := os.CreateTemp(filepath.Dir(settingsPath), ".settings-*.tmp")
	if err != nil {
		return err
	}
	path := file.Name()
	defer os.Remove(path)
	defer file.Close()
	if info != nil {
		if err := file.Chmod(info.Mode().Perm()); err != nil {
			return err
		}
	}
	if _, err := file.Write(data); err != nil {
		return err
	}
	if err := file.Sync(); err != nil {
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	return replaceFileAtomic(path, settingsPath)
}

// maxRecentFolders is the maximum number of recent folders to keep
const maxRecentFolders = 10

// GetRecentFolders returns the list of recently opened folders
func (s *SettingsService) GetRecentFolders() []string {
	settings := s.GetAppSettings()
	if settings.RecentFolders == nil {
		return []string{}
	}
	return settings.RecentFolders
}

// AddRecentFolder adds a folder to the recent folders list
// It moves the folder to the front if it already exists
func (s *SettingsService) AddRecentFolder(folderPath string) error {
	if folderPath == "" {
		return nil
	}

	settings := s.GetAppSettings()
	if settings.RecentFolders == nil {
		settings.RecentFolders = []string{}
	}

	// Remove if already exists (will re-add at front)
	filtered := []string{}
	for _, f := range settings.RecentFolders {
		if f != folderPath {
			filtered = append(filtered, f)
		}
	}

	// Add to front
	settings.RecentFolders = append([]string{folderPath}, filtered...)

	// Limit to maxRecentFolders
	if len(settings.RecentFolders) > maxRecentFolders {
		settings.RecentFolders = settings.RecentFolders[:maxRecentFolders]
	}

	// Also update LastRepoPath
	settings.LastRepoPath = folderPath

	return s.SaveAppSettings(settings)
}

// ClearRecentFolders clears the recent folders list
func (s *SettingsService) ClearRecentFolders() error {
	settings := s.GetAppSettings()
	settings.RecentFolders = []string{}
	return s.SaveAppSettings(settings)
}

// GetUserProfile reads the effective author identity, including system and
// conditional configuration. With no project, it reads only the global profile.
func (s *SettingsService) GetUserProfile(repoPath string) UserProfile {
	workDir := repoPath
	if workDir == "" {
		workDir = "."
	}
	read := func(key string) string {
		args := []string{"config"}
		if repoPath == "" {
			args = append(args, "--global")
		}
		args = append(args, "--get", key)
		result := s.runner.RunGit(workDir, args...)
		if result.Success {
			return strings.TrimSpace(result.Stdout)
		}
		return ""
	}
	profile := UserProfile{}
	var wg sync.WaitGroup
	wg.Add(2)
	go func() { defer wg.Done(); profile.Name = read("user.name") }()
	go func() { defer wg.Done(); profile.Email = read("user.email") }()
	wg.Wait()
	return profile
}

// SetUserProfile sets the git user config
func (s *SettingsService) SetUserProfile(repoPath string, profile UserProfile, global bool) OperationResult {
	done := LogMethod("SettingsService.SetUserProfile", map[string]interface{}{"repoPath": repoPath, "global": global})
	defer func() { done(nil, nil) }()

	workDir := "."
	if repoPath != "" {
		workDir = repoPath
	}

	// Build base args - use separate slices to avoid append side effects
	globalFlag := []string{}
	if global {
		globalFlag = []string{"--global"}
	}

	// Set user name
	if profile.Name != "" {
		nameArgs := append([]string{"config"}, globalFlag...)
		nameArgs = append(nameArgs, "user.name", profile.Name)
		result := s.runner.RunGit(workDir, nameArgs...)
		if !result.Success {
			return OperationResult{
				Success: false,
				Error:   "Could not save your name. Check configuration file permissions and try again.",
			}
		}
	}

	// Set user email
	if profile.Email != "" {
		emailArgs := append([]string{"config"}, globalFlag...)
		emailArgs = append(emailArgs, "user.email", profile.Email)
		result := s.runner.RunGit(workDir, emailArgs...)
		if !result.Success {
			return OperationResult{
				Success: false,
				Error:   "Could not save your email. Check configuration file permissions and try again.",
			}
		}
	}

	return OperationResult{
		Success: true,
		Message: "Profile updated successfully",
	}
}

// EnsureIdentity checks that the repo has git user.name and user.email configured.
// If either is missing from both local and global git config, it auto-sets from the
// provided fallback values (typically from the Supabase login) into LOCAL repo config.
//
// Priority (read):  local repo config > global config > fallback
// Priority (write): only writes to local repo config, never touches global
//
// This should be called whenever a repo is opened. The fallbackName and fallbackEmail
// come from the authenticated IOFabrik user (Supabase session).
func (s *SettingsService) EnsureIdentity(repoPath string, fallbackName string, fallbackEmail string) DetectedIdentity {
	done := LogMethod("SettingsService.EnsureIdentity", map[string]interface{}{"repoPath": repoPath})
	defer func() { done(nil, nil) }()

	identity := DetectedIdentity{}

	if repoPath == "" {
		// No repo open — nothing to ensure
		identity.Name = fallbackName
		identity.Email = fallbackEmail
		identity.NameSource = "auto-set"
		identity.EmailSource = "auto-set"
		return identity
	}

	// Read local and global config concurrently
	var wg sync.WaitGroup
	var localName, localEmail, globalName, globalEmail CommandResult

	wg.Add(4)
	go func() { defer wg.Done(); localName = s.runner.RunGit(repoPath, "config", "--local", "user.name") }()
	go func() { defer wg.Done(); localEmail = s.runner.RunGit(repoPath, "config", "--local", "user.email") }()
	go func() { defer wg.Done(); globalName = s.runner.RunGit(repoPath, "config", "--global", "user.name") }()
	go func() { defer wg.Done(); globalEmail = s.runner.RunGit(repoPath, "config", "--global", "user.email") }()
	wg.Wait()

	// Resolve name: local > global > fallback
	switch {
	case localName.Success && strings.TrimSpace(localName.Stdout) != "":
		identity.Name = strings.TrimSpace(localName.Stdout)
		identity.NameSource = "local"
	case globalName.Success && strings.TrimSpace(globalName.Stdout) != "":
		identity.Name = strings.TrimSpace(globalName.Stdout)
		identity.NameSource = "global"
	default:
		identity.Name = fallbackName
		identity.NameSource = "auto-set"
	}

	// Resolve email: local > global > fallback
	switch {
	case localEmail.Success && strings.TrimSpace(localEmail.Stdout) != "":
		identity.Email = strings.TrimSpace(localEmail.Stdout)
		identity.EmailSource = "local"
	case globalEmail.Success && strings.TrimSpace(globalEmail.Stdout) != "":
		identity.Email = strings.TrimSpace(globalEmail.Stdout)
		identity.EmailSource = "global"
	default:
		identity.Email = fallbackEmail
		identity.EmailSource = "auto-set"
	}

	// Auto-set any missing fields into LOCAL repo config
	if identity.NameSource == "auto-set" && identity.Name != "" {
		s.runner.RunGit(repoPath, "config", "--local", "user.name", identity.Name)
		identity.WasAutoSet = true
	}
	if identity.EmailSource == "auto-set" && identity.Email != "" {
		s.runner.RunGit(repoPath, "config", "--local", "user.email", identity.Email)
		identity.WasAutoSet = true
	}

	return identity
}
