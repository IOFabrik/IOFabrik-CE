package services

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"sync"
	"testing"
)

func TestGetAppSettings_Default(t *testing.T) {
	svc := NewSettingsService()
	// Override settings dir to temp location
	tmpDir, err := os.MkdirTemp("", "settings-test-*")
	if err != nil {
		t.Fatalf("Failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(tmpDir)
	svc.settingsDir = tmpDir
	svc.legacyDir = tmpDir

	settings := svc.GetAppSettings()

	// Should return defaults when no settings file exists
	if settings.Theme != "dark" {
		t.Errorf("Expected default theme 'dark', got '%s'", settings.Theme)
	}
	if settings.LastRepoPath != "" {
		t.Errorf("Expected empty LastRepoPath, got '%s'", settings.LastRepoPath)
	}
	if settings.DeveloperModeEnabled {
		t.Error("Expected DeveloperModeEnabled to default to false")
	}
	if settings.TimelineHeight != 160 {
		t.Errorf("Expected default Timeline height 160, got %d", settings.TimelineHeight)
	}
}

func TestSaveAndGetAppSettings(t *testing.T) {
	svc := NewSettingsService()
	// Override settings dir to temp location
	tmpDir, err := os.MkdirTemp("", "settings-test-*")
	if err != nil {
		t.Fatalf("Failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(tmpDir)
	svc.settingsDir = tmpDir
	svc.legacyDir = tmpDir

	// Save settings
	if err := os.WriteFile(filepath.Join(tmpDir, "settings.json"), []byte(`{"theme":"light"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	err = svc.UpdateAppSettings(AppSettingsChange{
		LastRepoPath:         new("/path/to/repo"),
		DeveloperModeEnabled: new(true),
		TimelineHeight:       new(224),
		OnboardingStatus:     new("paused"),
		OnboardingTipsSeen:   []string{"review"},
	})
	if err != nil {
		t.Errorf("Failed to save settings: %v", err)
	}

	// Verify file was created
	settingsPath := filepath.Join(tmpDir, "settings.json")
	if _, err := os.Stat(settingsPath); os.IsNotExist(err) {
		t.Errorf("Settings file was not created")
	}

	// Load settings back
	loadedSettings := svc.GetAppSettings()
	if loadedSettings.OnboardingStatus != "paused" || len(loadedSettings.OnboardingTipsSeen) != 1 || loadedSettings.OnboardingTipsSeen[0] != "review" {
		t.Fatal("onboarding progress was not restored")
	}
	if loadedSettings.Theme != "light" {
		t.Errorf("Expected theme 'light', got '%s'", loadedSettings.Theme)
	}
	if loadedSettings.LastRepoPath != "/path/to/repo" {
		t.Errorf("Expected LastRepoPath '/path/to/repo', got '%s'", loadedSettings.LastRepoPath)
	}
	if !loadedSettings.DeveloperModeEnabled {
		t.Error("Expected DeveloperModeEnabled to round-trip as true")
	}
	if loadedSettings.TimelineHeight != 224 {
		t.Errorf("Expected Timeline height to round-trip as 224, got %d", loadedSettings.TimelineHeight)
	}
}

func TestGetAppSettings_TimelineHeightFallback(t *testing.T) {
	for _, data := range []string{`{}`, `{"timelineHeight":0}`, `{"timelineHeight":-80}`, `{"timelineHeight":900}`} {
		t.Run(data, func(t *testing.T) {
			svc := NewSettingsService()
			svc.settingsDir = t.TempDir()
			svc.legacyDir = svc.settingsDir
			if err := os.WriteFile(filepath.Join(svc.settingsDir, "settings.json"), []byte(data), 0o644); err != nil {
				t.Fatal(err)
			}
			if height := svc.GetAppSettings().TimelineHeight; height != 160 {
				t.Fatalf("Expected Timeline height 160, got %d", height)
			}
		})
	}
}

func TestGetAppSettings_MissingDeveloperModeDefaultsFalse(t *testing.T) {
	svc := NewSettingsService()
	tmpDir, err := os.MkdirTemp("", "settings-test-*")
	if err != nil {
		t.Fatalf("Failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(tmpDir)
	svc.settingsDir = tmpDir
	svc.legacyDir = tmpDir

	settingsPath := filepath.Join(tmpDir, "settings.json")
	if err := os.WriteFile(settingsPath, []byte(`{"theme":"light","lastRepoPath":"/tmp/repo"}`), 0o644); err != nil {
		t.Fatalf("Failed to seed settings file: %v", err)
	}

	settings := svc.GetAppSettings()
	if settings.DeveloperModeEnabled {
		t.Error("Expected DeveloperModeEnabled to default to false when the field is missing")
	}
}

func settingsServiceIn(t *testing.T, content string) (*SettingsService, string) {
	t.Helper()
	svc := NewSettingsService()
	svc.settingsDir, svc.legacyDir = t.TempDir(), t.TempDir()
	path := filepath.Join(svc.settingsDir, "settings.json")
	if content != "" {
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return svc, path
}

// Each part of the app saves its own values at any time. No order may lose a value of another part.
func TestSettingsChangesKeepAllOtherValues(t *testing.T) {
	changes := map[string]func(*SettingsService) error{
		"project": func(s *SettingsService) error {
			return s.UpdateAppSettings(AppSettingsChange{LastRepoPath: new("/projects/b")})
		},
		"recent project": func(s *SettingsService) error { return s.AddRecentFolder("/projects/b") },
		"developer mode": func(s *SettingsService) error {
			return s.UpdateAppSettings(AppSettingsChange{DeveloperModeEnabled: new(true)})
		},
		"timeline": func(s *SettingsService) error {
			return s.UpdateAppSettings(AppSettingsChange{TimelineHeight: new(240)})
		},
		"previews": func(s *SettingsService) error {
			return s.UpdateAppSettings(AppSettingsChange{ShowChangeRequestPreviewFiles: new(true)})
		},
		"onboarding": func(s *SettingsService) error {
			return s.UpdateAppSettings(AppSettingsChange{OnboardingStatus: new("active"), OnboardingTipsSeen: []string{"save", "review"}})
		},
	}
	want := AppSettings{
		Theme: "light", LastRepoPath: "/projects/b", RecentFolders: []string{"/projects/b", "/projects/a"},
		DeveloperModeEnabled: true, TimelineHeight: 240, ShowChangeRequestPreviewFiles: true,
		OnboardingStatus: "active", OnboardingTipsSeen: []string{"review", "save"},
	}
	saved := `{"theme":"light","lastRepoPath":"/projects/a","recentFolders":["/projects/a"],"onboardingTipsSeen":["review"],"timelineHeight":200}`
	for range 20 { // Go changes the order of a map on each pass.
		svc, _ := settingsServiceIn(t, saved)
		var wg sync.WaitGroup
		for name, change := range changes {
			wg.Go(func() {
				if err := change(svc); err != nil {
					t.Errorf("%s: %v", name, err)
				}
			})
		}
		wg.Wait()
		if got := svc.GetAppSettings(); !reflect.DeepEqual(got, want) {
			t.Fatalf("got  %+v\nwant %+v", got, want)
		}
	}
}

func TestSettingsChangesCanTurnValuesOff(t *testing.T) {
	svc, _ := settingsServiceIn(t, `{"lastRepoPath":"/projects/a","recentFolders":["/projects/a"],"developerModeEnabled":true,"showChangeRequestPreviewFiles":true}`)
	if err := svc.UpdateAppSettings(AppSettingsChange{LastRepoPath: new(""), DeveloperModeEnabled: new(false), ShowChangeRequestPreviewFiles: new(false)}); err != nil {
		t.Fatal(err)
	}
	if err := svc.ClearRecentFolders(); err != nil {
		t.Fatal(err)
	}
	if got := svc.GetAppSettings(); got.LastRepoPath != "" || got.DeveloperModeEnabled || got.ShowChangeRequestPreviewFiles || len(got.RecentFolders) != 0 {
		t.Fatalf("values are still set: %+v", got)
	}
}

func TestFirstSettingsChangeKeepsValuesOfTheOldFolder(t *testing.T) {
	svc, _ := settingsServiceIn(t, "")
	if err := os.WriteFile(filepath.Join(svc.legacyDir, "settings.json"), []byte(`{"theme":"light","lastRepoPath":"/tmp/repo","timelineHeight":224}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := svc.UpdateAppSettings(AppSettingsChange{ShowChangeRequestPreviewFiles: new(true)}); err != nil {
		t.Fatal(err)
	}
	if got := svc.GetAppSettings(); got.Theme != "light" || got.LastRepoPath != "/tmp/repo" || got.TimelineHeight != 224 || !got.ShowChangeRequestPreviewFiles {
		t.Fatalf("the change lost other values: %+v", got)
	}
}

func TestSettingsChangesCopyADamagedFile(t *testing.T) {
	for damaged, project := range map[string]string{
		`{"lastRepoPath":`: "",
		`{"lastRepoPath":"/projects/a","timelineHeight":"tall"}`: "/projects/a", // The other values are still usable.
	} {
		svc, path := settingsServiceIn(t, damaged)
		for range 2 { // The second change must not replace the copy.
			if err := svc.UpdateAppSettings(AppSettingsChange{ShowChangeRequestPreviewFiles: new(true)}); err != nil {
				t.Fatal(err)
			}
		}
		if content, err := os.ReadFile(path + ".damaged"); err != nil || string(content) != damaged {
			t.Fatalf("the copy holds %q, %v", content, err)
		}
		if got := svc.GetAppSettings(); !got.ShowChangeRequestPreviewFiles || got.LastRepoPath != project {
			t.Fatalf("settings after the change: %+v", got)
		}
	}
}

func TestSettingsChangesKeepAFileThatCannotBeRead(t *testing.T) {
	svc, path := settingsServiceIn(t, "")
	if err := os.Mkdir(path, 0o755); err != nil { // Reading a folder fails on every system.
		t.Fatal(err)
	}
	if err := svc.UpdateAppSettings(AppSettingsChange{ShowChangeRequestPreviewFiles: new(true)}); err == nil {
		t.Fatal("expected an error")
	}
	if info, err := os.Stat(path); err != nil || !info.IsDir() {
		t.Fatalf("the path changed: %v, %v", info, err)
	}
}

func TestSettingsChangesKeepALinkedFile(t *testing.T) {
	for _, missing := range []bool{false, true} {
		name := "existing target"
		if missing {
			name = "missing target"
		}
		t.Run(name, func(t *testing.T) {
			svc := NewSettingsService()
			svc.settingsDir = t.TempDir()
			svc.legacyDir = t.TempDir()
			target := filepath.Join(t.TempDir(), "shared.json")
			if !missing {
				if err := os.WriteFile(target, []byte(`{"theme":"light"}`), 0o640); err != nil {
					t.Fatal(err)
				}
			}
			link := filepath.Join(svc.settingsDir, "settings.json")
			if err := os.Symlink(target, link); err != nil {
				if runtime.GOOS == "windows" {
					t.Skipf("symlink creation unavailable: %v", err)
				}
				t.Fatal(err)
			}

			if err := svc.UpdateAppSettings(AppSettingsChange{ShowChangeRequestPreviewFiles: new(true)}); err != nil {
				t.Fatal(err)
			}
			if err := svc.UpdateAppSettings(AppSettingsChange{TimelineHeight: new(240)}); err != nil {
				t.Fatal(err)
			}
			if path, err := os.Readlink(link); err != nil || path != target {
				t.Fatalf("settings link changed: %q, %v", path, err)
			}
			data, err := os.ReadFile(target)
			if err != nil {
				t.Fatal(err)
			}
			var settings AppSettings
			if err := json.Unmarshal(data, &settings); err != nil {
				t.Fatal(err)
			}
			if !settings.ShowChangeRequestPreviewFiles || settings.TimelineHeight != 240 {
				t.Fatalf("expected updated settings at link target: %+v", settings)
			}
		})
	}
}

func TestGetUserProfile_FromRepo(t *testing.T) {
	// Create temp git repo
	tmpDir, err := os.MkdirTemp("", "profile-test-*")
	if err != nil {
		t.Fatalf("Failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(tmpDir)

	// Initialize git repo
	cmd := exec.Command("git", "init")
	cmd.Dir = tmpDir
	if err := cmd.Run(); err != nil {
		t.Fatalf("Failed to init git repo: %v", err)
	}

	// Set local config
	cmd = exec.Command("git", "config", "user.name", "Local User")
	cmd.Dir = tmpDir
	cmd.Run()

	cmd = exec.Command("git", "config", "user.email", "local@example.com")
	cmd.Dir = tmpDir
	cmd.Run()

	svc := NewSettingsService()
	profile := svc.GetUserProfile(tmpDir)

	if profile.Name != "Local User" {
		t.Errorf("Expected name 'Local User', got '%s'", profile.Name)
	}
	if profile.Email != "local@example.com" {
		t.Errorf("Expected email 'local@example.com', got '%s'", profile.Email)
	}
}

func TestSetUserProfile_Local(t *testing.T) {
	// Create temp git repo
	tmpDir, err := os.MkdirTemp("", "profile-test-*")
	if err != nil {
		t.Fatalf("Failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(tmpDir)

	// Initialize git repo
	cmd := exec.Command("git", "init")
	cmd.Dir = tmpDir
	if err := cmd.Run(); err != nil {
		t.Fatalf("Failed to init git repo: %v", err)
	}

	svc := NewSettingsService()
	profile := UserProfile{
		Name:  "New User",
		Email: "new@example.com",
	}

	result := svc.SetUserProfile(tmpDir, profile, false)
	if !result.Success {
		t.Errorf("Expected Success to be true, got error: %s", result.Error)
	}

	// Verify the profile was set
	loadedProfile := svc.GetUserProfile(tmpDir)
	if loadedProfile.Name != "New User" {
		t.Errorf("Expected name 'New User', got '%s'", loadedProfile.Name)
	}
	if loadedProfile.Email != "new@example.com" {
		t.Errorf("Expected email 'new@example.com', got '%s'", loadedProfile.Email)
	}
}

func TestSetUserProfile_PartialUpdate(t *testing.T) {
	// Create temp git repo
	tmpDir, err := os.MkdirTemp("", "profile-test-*")
	if err != nil {
		t.Fatalf("Failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(tmpDir)

	// Initialize git repo
	cmd := exec.Command("git", "init")
	cmd.Dir = tmpDir
	if err := cmd.Run(); err != nil {
		t.Fatalf("Failed to init git repo: %v", err)
	}

	// Set initial config
	cmd = exec.Command("git", "config", "user.name", "Original Name")
	cmd.Dir = tmpDir
	cmd.Run()

	cmd = exec.Command("git", "config", "user.email", "original@example.com")
	cmd.Dir = tmpDir
	cmd.Run()

	svc := NewSettingsService()

	// Update only the name
	profile := UserProfile{
		Name:  "Updated Name",
		Email: "", // Empty should not update
	}

	result := svc.SetUserProfile(tmpDir, profile, false)
	if !result.Success {
		t.Errorf("Expected Success to be true, got error: %s", result.Error)
	}

	// Verify only name was updated
	loadedProfile := svc.GetUserProfile(tmpDir)
	if loadedProfile.Name != "Updated Name" {
		t.Errorf("Expected name 'Updated Name', got '%s'", loadedProfile.Name)
	}
	// Email should remain unchanged
	if loadedProfile.Email != "original@example.com" {
		t.Errorf("Expected email 'original@example.com', got '%s'", loadedProfile.Email)
	}
}

func TestGetUserProfile_Global(t *testing.T) {
	// Isolate global git config for this test.
	tmpHome, err := os.MkdirTemp("", "git-home-test-*")
	if err != nil {
		t.Fatalf("Failed to create temp home dir: %v", err)
	}
	defer os.RemoveAll(tmpHome)

	t.Setenv("HOME", tmpHome)
	t.Setenv("USERPROFILE", tmpHome)
	t.Setenv("HOMEDRIVE", "")
	t.Setenv("HOMEPATH", "")

	svc := NewSettingsService()

	setResult := svc.SetUserProfile("", UserProfile{
		Name:  "Global User",
		Email: "global@example.com",
	}, true)
	if !setResult.Success {
		t.Fatalf("Expected SetUserProfile to succeed, got error: %s", setResult.Error)
	}

	profile := svc.GetUserProfile("")
	if profile.Name != "Global User" {
		t.Errorf("Expected name 'Global User', got '%s'", profile.Name)
	}
	if profile.Email != "global@example.com" {
		t.Errorf("Expected email 'global@example.com', got '%s'", profile.Email)
	}
}

func TestGetUserProfile_UsesEffectiveIdentityWithoutWriting(t *testing.T) {
	root := t.TempDir()
	systemConfig := filepath.Join(root, "system.gitconfig")
	globalConfig := filepath.Join(root, "global.gitconfig")
	if err := os.WriteFile(systemConfig, []byte("[user]\nname = System Engineer\nemail = engineer@example.com\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(globalConfig, nil, 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GIT_CONFIG_SYSTEM", systemConfig)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "0")
	t.Setenv("GIT_CONFIG_GLOBAL", globalConfig)
	repo := filepath.Join(root, "project")
	if err := os.Mkdir(repo, 0700); err != nil {
		t.Fatal(err)
	}
	runner := NewCommandRunner()
	if result := runner.RunGit(repo, "init"); !result.Success {
		t.Fatal(result.Stderr)
	}
	svc := NewSettingsService()
	if got := svc.GetUserProfile(repo); got.Name != "System Engineer" || got.Email != "engineer@example.com" {
		t.Fatalf("expected effective system identity, got %#v", got)
	}
	if result := runner.RunGit(repo, "config", "--local", "--get", "user.email"); result.Success {
		t.Fatal("reading identity must not write project configuration")
	}
	if got := svc.GetUserProfile(""); got.Name != "" || got.Email != "" {
		t.Fatalf("global settings must remain separate from effective project identity: %#v", got)
	}
	if result := svc.SetUserProfile(repo, UserProfile{Name: "Project Engineer"}, false); !result.Success {
		t.Fatal(result.Error)
	}
	if got := svc.GetUserProfile(repo); got.Name != "Project Engineer" || got.Email != "engineer@example.com" {
		t.Fatalf("expected per-field effective identity, got %#v", got)
	}
}
