package services

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func TestIOFabrikDirectoryHideFailure(t *testing.T) {
	hideErr := errors.New("attribute update denied")
	tryCreate := func(dirPath string, hide func(*os.Root) error) error {
		t.Helper()
		repoPath := filepath.Dir(dirPath)
		if err := os.MkdirAll(repoPath, 0755); err != nil {
			t.Fatal(err)
		}
		repo, err := os.OpenRoot(repoPath)
		if err != nil {
			t.Fatal(err)
		}
		defer repo.Close()
		dir, err := createIOFabrikDirectory(repo, hide)
		if dir != nil {
			dir.Close()
		}
		return err
	}
	t.Run("empty directory is removed so a retry can hide it", func(t *testing.T) {
		dirPath := iofabrikDirPath(filepath.Join(t.TempDir(), "new", "project"))
		if err := tryCreate(dirPath, func(*os.Root) error { return hideErr }); !errors.Is(err, hideErr) {
			t.Fatalf("expected attribute failure, got %v", err)
		}
		if _, err := os.Stat(dirPath); !os.IsNotExist(err) {
			t.Fatalf("failed creation left a directory behind: %v", err)
		}
		hidden := false
		if err := tryCreate(dirPath, func(*os.Root) error {
			hidden = true
			return nil
		}); err != nil || !hidden {
			t.Fatalf("retry did not hide the newly created directory: hidden=%v, err=%v", hidden, err)
		}
		if err := tryCreate(dirPath, func(*os.Root) error {
			t.Fatal("existing directory must not be hidden again")
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	})

	t.Run("contents added during failure are preserved", func(t *testing.T) {
		dirPath := iofabrikDirPath(t.TempDir())
		childPath := filepath.Join(dirPath, "keep.txt")
		err := tryCreate(dirPath, func(*os.Root) error {
			if err := os.WriteFile(childPath, []byte("keep this content"), 0644); err != nil {
				t.Fatal(err)
			}
			return hideErr
		})
		if !errors.Is(err, hideErr) {
			t.Fatalf("expected attribute failure, got %v", err)
		}
		data, err := os.ReadFile(childPath)
		if err != nil || string(data) != "keep this content" {
			t.Fatalf("concurrent contents changed: %q, %v", data, err)
		}
	})
}

func TestRepositorySettingsServiceProjectConfig(t *testing.T) {
	repoPath := t.TempDir()
	service := &RepositorySettingsService{}
	ignorePath := filepath.Join(repoPath, ".gitignore")
	if err := os.WriteFile(ignorePath, []byte("existing-pattern\n"), 0644); err != nil {
		t.Fatal(err)
	}
	shared := RepoLocalConfig{CreatedAt: "2026-10-07", CreatedBy: "test-user", AppVersion: "test"}
	personal := RepoPersonalConfig{LocalOnlyMode: true}
	for _, result := range []OperationResult{
		service.WriteRepoLocalConfig(repoPath, shared),
		service.WriteRepoPersonalConfig(repoPath, personal),
		service.EnsureIOFabrikDir(repoPath),
		service.EnsureIOFabrikDir(repoPath),
	} {
		if !result.Success {
			t.Fatal(result.Error)
		}
	}
	if got := service.ReadRepoLocalConfig(repoPath); got != shared {
		t.Errorf("shared configuration changed: got %+v, want %+v", got, shared)
	}
	if got := service.ReadRepoPersonalConfig(repoPath); got != personal {
		t.Errorf("personal configuration changed: got %+v, want %+v", got, personal)
	}
	data, err := os.ReadFile(ignorePath)
	if err != nil {
		t.Fatal(err)
	}
	if got := string(data); got != "existing-pattern\n.iofabrik/local.json\n.iofabrik/personal-*.tmp\n" {
		t.Errorf("ignore rules changed unexpectedly: %q", got)
	}
}

func TestIOFabrikProjectConfigReadsLegacyAndPrefersCurrent(t *testing.T) {
	repoPath := t.TempDir()
	service := &RepositorySettingsService{}
	writeMigrationFixture(t, filepath.Join(repoPath, ".controlzebra", "config.json"), `{"createdBy":"legacy-user"}`)
	writeMigrationFixture(t, filepath.Join(repoPath, ".controlzebra", "local.json"), `{"localOnlyMode":true}`)
	if got := service.ReadRepoLocalConfig(repoPath); got.CreatedBy != "legacy-user" {
		t.Fatalf("legacy shared configuration was lost: %+v", got)
	}
	if got := service.ReadRepoPersonalConfig(repoPath); !got.LocalOnlyMode {
		t.Fatalf("legacy personal configuration was lost: %+v", got)
	}
	if result := service.WriteRepoLocalConfig(repoPath, RepoLocalConfig{CreatedBy: "current-user"}); !result.Success {
		t.Fatal(result.Error)
	}
	if result := service.WriteRepoPersonalConfig(repoPath, RepoPersonalConfig{}); !result.Success {
		t.Fatal(result.Error)
	}
	if got := service.ReadRepoLocalConfig(repoPath); got.CreatedBy != "current-user" {
		t.Fatalf("legacy configuration replaced current configuration: %+v", got)
	}
	if got := service.ReadRepoPersonalConfig(repoPath); got.LocalOnlyMode {
		t.Fatalf("legacy personal configuration replaced current configuration: %+v", got)
	}
	ignore, err := os.ReadFile(filepath.Join(repoPath, ".gitignore"))
	if err != nil || !strings.Contains(string(ignore), ".iofabrik/local.json") {
		t.Fatalf("renamed personal settings are not ignored: %q, %v", ignore, err)
	}
}

func TestRepositorySettingsServiceProjectDirectoryFailure(t *testing.T) {
	operations := []struct {
		name string
		run  func(*RepositorySettingsService, string) OperationResult
	}{
		{"ensure", (*RepositorySettingsService).EnsureIOFabrikDir},
		{"shared_config", func(s *RepositorySettingsService, path string) OperationResult {
			return s.WriteRepoLocalConfig(path, RepoLocalConfig{})
		}},
		{"personal_config", func(s *RepositorySettingsService, path string) OperationResult {
			return s.WriteRepoPersonalConfig(path, RepoPersonalConfig{})
		}},
	}
	for _, operation := range operations {
		t.Run(operation.name, func(t *testing.T) {
			repoPath := t.TempDir()
			dirPath := iofabrikDirPath(repoPath)
			if err := os.WriteFile(dirPath, []byte("keep this file"), 0644); err != nil {
				t.Fatal(err)
			}
			result := operation.run(&RepositorySettingsService{}, repoPath)
			if result.Success || result.Error == "" {
				t.Fatalf("expected preparation failure, got %+v", result)
			}
			if strings.Contains(result.Error, repoPath) {
				t.Errorf("raw filesystem path leaked into user-facing error: %s", result.Error)
			}
			data, err := os.ReadFile(dirPath)
			if err != nil || string(data) != "keep this file" {
				t.Fatalf("blocking file changed: %q, %v", data, err)
			}
		})
	}
}

// A crash or a full disk during a save must not leave half a file.
func TestSettingsFilesAreReplacedInOneStep(t *testing.T) {
	repo := t.TempDir()
	service := &RepositorySettingsService{settingsDir: t.TempDir()}
	if result := service.WriteRepoLocalConfig(repo, RepoLocalConfig{CreatedBy: "first"}); !result.Success {
		t.Fatal(result.Error)
	}
	if result := service.SaveSettings(RepositorySettings{RepoPath: repo}); !result.Success {
		t.Fatal(result.Error)
	}
	shared := filepath.Join(iofabrikDirPath(repo), sharedConfigFile)
	for path, save := range map[string]func() OperationResult{
		shared: func() OperationResult {
			return service.WriteRepoLocalConfig(repo, RepoLocalConfig{CreatedBy: "second"})
		},
		service.getSettingsPath(repo): func() OperationResult {
			return service.UpdateMaintenanceSettings(repo, MaintenanceSettings{})
		},
	} {
		// Someone who reads the old file keeps the complete old content.
		reader, err := os.Open(path)
		if err != nil {
			t.Fatal(err)
		}
		before, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if result := save(); !result.Success {
			t.Fatal(result.Error)
		}
		during, err := io.ReadAll(reader)
		_ = reader.Close()
		if err != nil || string(during) != string(before) {
			t.Errorf("%s changed while it was read: %q, %v", filepath.Base(path), during, err)
		}
		if entries, err := os.ReadDir(filepath.Dir(path)); err != nil || len(entries) != 1 {
			t.Errorf("temporary files remain beside %s: %v, %v", filepath.Base(path), entries, err)
		}
	}
	if got := service.ReadRepoLocalConfig(repo); got.CreatedBy != "second" {
		t.Errorf("shared configuration = %+v", got)
	}
}

func TestRepositorySettingsKeepBothOfTwoChanges(t *testing.T) {
	repo := t.TempDir()
	service := &RepositorySettingsService{settingsDir: t.TempDir()}
	for range 20 {
		if result := service.SaveSettings(RepositorySettings{RepoPath: repo}); !result.Success {
			t.Fatal(result.Error)
		}
		var changes sync.WaitGroup
		changes.Go(func() {
			service.UpdateBackgroundTask(repo, TaskMaintenance, BackgroundTaskConfig{Enabled: true})
		})
		changes.Go(func() {
			service.UpdateMaintenanceSettings(repo, MaintenanceSettings{PackRefs: true})
		})
		changes.Wait()
		settings, err := service.GetSettings(repo)
		if err != nil || !settings.MaintenanceTask.Enabled || !settings.MaintenanceSettings.PackRefs {
			t.Fatalf("one change was lost: %+v, %v", settings, err)
		}
	}
}
