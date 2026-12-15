package services

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRepositorySettingsService_GetDefaultSettings(t *testing.T) {
	service := NewRepositorySettingsService()
	repoPath := "/tmp/test-repo"

	settings := service.GetDefaultSettings(repoPath)

	// Test that all default values are set correctly
	if settings.RepoPath != repoPath {
		t.Errorf("expected repoPath %s, got %s", repoPath, settings.RepoPath)
	}

	if settings.RepoID == "" {
		t.Error("expected non-empty repoID")
	}

	if !settings.MaintenanceTask.Enabled {
		t.Error("expected MaintenanceTask to be enabled by default")
	}
	if settings.MaintenanceTask.IntervalMinutes != DefaultMaintenanceInterval {
		t.Errorf("expected MaintenanceTask interval %d, got %d", DefaultMaintenanceInterval, settings.MaintenanceTask.IntervalMinutes)
	}

	// Maintenance settings
	if !settings.MaintenanceSettings.CommitGraph {
		t.Error("expected CommitGraph to be true by default")
	}

}

func TestRepositorySettingsService_SaveAndGetSettings(t *testing.T) {
	// Create a temp directory for settings
	tempDir, err := os.MkdirTemp("", "repo-settings-test")
	if err != nil {
		t.Fatalf("failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(tempDir)

	// Create service with custom settings dir
	service := &RepositorySettingsService{
		runner:       NewCommandRunner(),
		settingsDir:  tempDir,
		taskStatuses: make(map[BackgroundTaskType]*BackgroundTaskStatus),
		taskCancels:  make(map[string]context.CancelFunc),
		taskContexts: make(map[string]context.Context),
	}

	repoPath := "/tmp/test-repo"
	settings := service.GetDefaultSettings(repoPath)
	settings.MaintenanceTask.IntervalMinutes = 15
	settings.MaintenanceSettings.PackRefs = true

	// Save settings
	result := service.SaveSettings(settings)
	if !result.Success {
		t.Fatalf("failed to save settings: %s", result.Error)
	}

	// Get settings back
	retrieved, err := service.GetSettings(repoPath)
	if err != nil {
		t.Fatalf("failed to get settings: %v", err)
	}

	if retrieved.MaintenanceTask.IntervalMinutes != 15 {
		t.Errorf("expected MaintenanceTask interval 15, got %d", retrieved.MaintenanceTask.IntervalMinutes)
	}
	if !retrieved.MaintenanceSettings.PackRefs {
		t.Error("expected pack refs to stay enabled")
	}
}

func TestRepositorySettingsService_UpdateBackgroundTask(t *testing.T) {
	// Create a temp directory for settings
	tempDir, err := os.MkdirTemp("", "repo-settings-test")
	if err != nil {
		t.Fatalf("failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(tempDir)

	service := &RepositorySettingsService{
		runner:       NewCommandRunner(),
		settingsDir:  tempDir,
		taskStatuses: make(map[BackgroundTaskType]*BackgroundTaskStatus),
		taskCancels:  make(map[string]context.CancelFunc),
		taskContexts: make(map[string]context.Context),
	}

	repoPath := "/tmp/test-repo"

	// First, save initial settings
	settings := service.GetDefaultSettings(repoPath)
	service.SaveSettings(settings)

	// Update maintenance task
	newConfig := BackgroundTaskConfig{
		Enabled:         false,
		IntervalMinutes: 20,
	}

	result := service.UpdateBackgroundTask(repoPath, TaskMaintenance, newConfig)
	if !result.Success {
		t.Fatalf("failed to update background task: %s", result.Error)
	}

	// Verify update
	retrieved, _ := service.GetSettings(repoPath)
	if retrieved.MaintenanceTask.Enabled {
		t.Error("expected MaintenanceTask to be disabled")
	}
	if retrieved.MaintenanceTask.IntervalMinutes != 20 {
		t.Errorf("expected MaintenanceTask interval 20, got %d", retrieved.MaintenanceTask.IntervalMinutes)
	}
}

func TestRepositorySettingsService_ResetToDefaults(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "repo-settings-test")
	if err != nil {
		t.Fatalf("failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(tempDir)

	service := &RepositorySettingsService{
		runner:       NewCommandRunner(),
		settingsDir:  tempDir,
		taskStatuses: make(map[BackgroundTaskType]*BackgroundTaskStatus),
		taskCancels:  make(map[string]context.CancelFunc),
		taskContexts: make(map[string]context.Context),
	}

	repoPath := "/tmp/test-repo"

	// Save modified settings
	settings := service.GetDefaultSettings(repoPath)
	settings.MaintenanceTask.IntervalMinutes = 999
	service.SaveSettings(settings)

	// Reset to defaults
	result := service.ResetToDefaults(repoPath)
	if !result.Success {
		t.Fatalf("failed to reset to defaults: %s", result.Error)
	}

	// Verify defaults are restored
	retrieved, _ := service.GetSettings(repoPath)
	if retrieved.MaintenanceTask.IntervalMinutes != DefaultMaintenanceInterval {
		t.Errorf("expected MaintenanceTask interval %d after reset, got %d", DefaultMaintenanceInterval, retrieved.MaintenanceTask.IntervalMinutes)
	}
}

func TestRepositorySettingsService_DeleteSettings(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "repo-settings-test")
	if err != nil {
		t.Fatalf("failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(tempDir)

	service := &RepositorySettingsService{
		runner:       NewCommandRunner(),
		settingsDir:  tempDir,
		taskStatuses: make(map[BackgroundTaskType]*BackgroundTaskStatus),
		taskCancels:  make(map[string]context.CancelFunc),
		taskContexts: make(map[string]context.Context),
	}

	repoPath := "/tmp/test-repo"

	// Save settings
	settings := service.GetDefaultSettings(repoPath)
	service.SaveSettings(settings)

	// Verify file exists
	settingsPath := service.getSettingsPath(repoPath)
	if _, err := os.Stat(settingsPath); os.IsNotExist(err) {
		t.Fatal("settings file should exist")
	}

	// Delete settings
	result := service.DeleteSettings(repoPath)
	if !result.Success {
		t.Fatalf("failed to delete settings: %s", result.Error)
	}

	// Verify file is deleted
	if _, err := os.Stat(settingsPath); !os.IsNotExist(err) {
		t.Error("settings file should be deleted")
	}
}

func TestGenerateRepoID(t *testing.T) {
	// Same path should always generate same ID
	path := "/tmp/test-repo"
	id1 := generateRepoID(path)
	id2 := generateRepoID(path)

	if id1 != id2 {
		t.Errorf("expected same ID for same path, got %s and %s", id1, id2)
	}

	// Different paths should generate different IDs
	id3 := generateRepoID("/tmp/other-repo")
	if id1 == id3 {
		t.Error("expected different IDs for different paths")
	}

	// ID should be 16 chars (8 bytes hex encoded)
	if len(id1) != 16 {
		t.Errorf("expected ID length 16, got %d", len(id1))
	}
}

func TestSplitLines(t *testing.T) {
	input := "line1\nline2\n\nline3\n"
	result := splitLines(input)

	if len(result) != 3 {
		t.Errorf("expected 3 lines, got %d", len(result))
	}
	if result[0] != "line1" {
		t.Errorf("expected 'line1', got '%s'", result[0])
	}
}

func TestSplitByWhitespace(t *testing.T) {
	input := "origin\thttps://github.com/user/repo.git\t(fetch)"
	result := splitByWhitespace(input)

	if len(result) != 3 {
		t.Errorf("expected 3 parts, got %d", len(result))
	}
}

func TestRepositorySettingsService_OnlyLocalMaintenanceCanBeScheduled(t *testing.T) {
	service := NewRepositorySettingsService()
	service.settingsDir = t.TempDir()
	repo := t.TempDir()
	// Unknown fields in a settings file must never start a transfer.
	settings := []byte(`{"fetchTask":{"enabled":true,"intervalMinutes":1},"lfsFetchTask":{"enabled":true,"intervalMinutes":1},"maintenanceTask":{"enabled":true,"intervalMinutes":30},"maintenanceSettings":{"commitGraph":true}}`)
	if err := os.WriteFile(service.getSettingsPath(repo), settings, 0600); err != nil {
		t.Fatal(err)
	}
	if result := service.StartBackgroundTasks(repo); !result.Success {
		t.Fatal(result)
	}
	defer service.StopBackgroundTasks(repo)

	for _, task := range []BackgroundTaskType{"fetch_all", "lfs_fetch"} {
		if service.UpdateBackgroundTask(repo, task, BackgroundTaskConfig{Enabled: true, IntervalMinutes: 1}).Success ||
			service.RunTaskNow(repo, task).Success {
			t.Fatalf("unexpected transfer task %q", task)
		}
	}
	statuses := service.GetTaskStatuses()
	if len(statuses) != 1 || statuses[string(TaskMaintenance)] == nil {
		t.Fatalf("unexpected tasks: %v", statuses)
	}
	runGitCmd(t, repo, "init")
	if result := service.RunTaskNow(repo, TaskMaintenance); !result.Success {
		t.Fatal(result)
	}
}

func TestFixRemoteURLPreservesSyncHistory(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	service := newTestIntegrationService(t)
	settings := NewRepositorySettingsService()
	service.GuardProjectWrites(NewFileSystemService(), NewPreviewGenerationService(), NewLFSService(), settings)
	tip := revParse(t, f.local, "refs/remotes/company/release")
	runGitCmd(t, f.local, "remote", "set-url", "company", filepath.Join(t.TempDir(), "missing"))
	if result := settings.FixRemoteURL(f.local, "company", f.remote); !result.Success {
		t.Fatal(result)
	}
	preview := service.PrepareSync(f.local)
	if preview.FirstPublish || preview.Error != "" || preview.Destination != "company/release" ||
		revParse(t, f.local, "refs/remotes/company/release") != tip {
		t.Fatal(preview)
	}
	if r := NewProgressService(service).SyncWithProgress(f.local, "repaired", preview.Revision, true); !r.Success {
		t.Fatal(r)
	}
}

func TestRepositorySettingsService_FixRemoteURLDoesNotFetch(t *testing.T) {
	local := t.TempDir()
	runGitCmd(t, local, "init")
	remote := createTestRepo(t)
	defer cleanupTestRepo(t, remote)
	commitFileAt(t, remote, "shared.txt", "incoming", "shared")
	if result := NewRepositorySettingsService().FixRemoteURL(local, "company", remote); !result.Success {
		t.Fatal(result)
	}
	if refs := runGitOutput(t, local, "for-each-ref", "refs/remotes/"); refs != "" {
		t.Fatalf("changing a connection transferred shared work: %s", refs)
	}
}

// ============================================================================
// Recovery Options Tests
// ============================================================================

func TestRepositorySettingsService_DiagnoseRepository(t *testing.T) {
	if testing.Short() {
		t.Skip("Skipping integration test in short mode")
	}

	// Create a temp git repo
	tempDir, err := os.MkdirTemp("", "git-test-repo")
	if err != nil {
		t.Fatalf("failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(tempDir)

	// Initialize git repo
	runner := NewCommandRunner()
	result := runner.RunGit(tempDir, "init")
	if !result.Success {
		t.Fatalf("failed to init git repo: %s", result.Stderr)
	}

	service := NewRepositorySettingsService()

	// Run diagnostics on a healthy repo
	diag := service.DiagnoseRepository(tempDir)

	if !diag.IsValidRepo {
		t.Error("expected valid repo")
	}

	if diag.HasMergeConflict {
		t.Error("expected no merge conflict")
	}

	if diag.HasRebaseInProgress {
		t.Error("expected no rebase in progress")
	}

	if diag.HasStaleLocks {
		t.Error("expected no stale locks")
	}
}

func TestRepositorySettingsService_DiagnoseRepository_NotARepo(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "not-a-repo")
	if err != nil {
		t.Fatalf("failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(tempDir)

	service := NewRepositorySettingsService()

	diag := service.DiagnoseRepository(tempDir)

	if diag.IsValidRepo {
		t.Error("expected invalid repo")
	}

	if len(diag.Issues) == 0 {
		t.Error("expected issues to be reported")
	}
}

func TestRepositorySettingsService_RemoveStaleLocks(t *testing.T) {
	if testing.Short() {
		t.Skip("Skipping integration test in short mode")
	}

	// Create a temp git repo
	tempDir, err := os.MkdirTemp("", "git-test-repo")
	if err != nil {
		t.Fatalf("failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(tempDir)

	// Initialize git repo
	runner := NewCommandRunner()
	result := runner.RunGit(tempDir, "init")
	if !result.Success {
		t.Fatalf("failed to init git repo: %s", result.Stderr)
	}

	service := NewRepositorySettingsService()

	// Create a fake lock file
	lockPath := tempDir + "/.git/index.lock"
	if err := os.WriteFile(lockPath, []byte("fake lock"), 0644); err != nil {
		t.Fatalf("failed to create lock file: %v", err)
	}

	// Verify lock exists
	if _, err := os.Stat(lockPath); os.IsNotExist(err) {
		t.Fatal("lock file should exist")
	}

	// Remove locks
	removeResult := service.RemoveStaleLocks(tempDir)
	if !removeResult.Success {
		t.Errorf("expected success, got error: %s", removeResult.Error)
	}

	// Verify lock is removed
	if _, err := os.Stat(lockPath); !os.IsNotExist(err) {
		t.Error("lock file should be removed")
	}
}

func TestRepositorySettingsService_GetReflog(t *testing.T) {
	if testing.Short() {
		t.Skip("Skipping integration test in short mode")
	}

	// Create a temp git repo
	tempDir, err := os.MkdirTemp("", "git-test-repo")
	if err != nil {
		t.Fatalf("failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(tempDir)

	// Initialize git repo
	runner := NewCommandRunner()
	result := runner.RunGit(tempDir, "init")
	if !result.Success {
		t.Fatalf("failed to init git repo: %s", result.Stderr)
	}

	// Configure git user for the commit
	runner.RunGit(tempDir, "config", "user.email", "test@test.com")
	runner.RunGit(tempDir, "config", "user.name", "Test User")

	// Create a commit to have something in reflog
	testFile := tempDir + "/test.txt"
	if err := os.WriteFile(testFile, []byte("test"), 0644); err != nil {
		t.Fatalf("failed to create test file: %v", err)
	}
	runner.RunGit(tempDir, "add", ".")
	runner.RunGit(tempDir, "commit", "-m", "Initial commit")

	service := NewRepositorySettingsService()

	// Get reflog
	entries, err := service.GetReflog(tempDir, 10)
	if err != nil {
		t.Fatalf("failed to get reflog: %v", err)
	}

	if len(entries) == 0 {
		t.Error("expected at least one reflog entry")
	}

	// First entry should have a hash
	if entries[0].Hash == "" {
		t.Error("expected reflog entry to have a hash")
	}
}

func TestRepositorySettingsService_RecoverFromDetachedHead(t *testing.T) {
	if testing.Short() {
		t.Skip("Skipping integration test in short mode")
	}

	// Create a temp git repo
	tempDir, err := os.MkdirTemp("", "git-test-repo")
	if err != nil {
		t.Fatalf("failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(tempDir)

	// Initialize git repo
	runner := NewCommandRunner()
	result := runner.RunGit(tempDir, "init")
	if !result.Success {
		t.Fatalf("failed to init git repo: %s", result.Stderr)
	}

	// Configure git user
	runner.RunGit(tempDir, "config", "user.email", "test@test.com")
	runner.RunGit(tempDir, "config", "user.name", "Test User")

	// Create a commit
	testFile := tempDir + "/test.txt"
	if err := os.WriteFile(testFile, []byte("test"), 0644); err != nil {
		t.Fatalf("failed to create test file: %v", err)
	}
	runner.RunGit(tempDir, "add", ".")
	runner.RunGit(tempDir, "commit", "-m", "Initial commit")

	// Get the commit hash
	hashResult := runner.RunGit(tempDir, "rev-parse", "HEAD")
	commitHash := hashResult.Stdout[:8]

	// Detach HEAD
	runner.RunGit(tempDir, "checkout", "--detach")

	service := NewRepositorySettingsService()

	// Verify we're detached
	diag := service.DiagnoseRepository(tempDir)
	if !diag.IsDetachedHead {
		t.Error("expected detached HEAD")
	}

	// Recover by creating a new branch
	recoverResult := service.RecoverFromDetachedHead(tempDir, "recovery-branch", "")
	if !recoverResult.Success {
		t.Errorf("expected success, got error: %s", recoverResult.Error)
	}

	// Verify we're no longer detached
	diag = service.DiagnoseRepository(tempDir)
	if diag.IsDetachedHead {
		t.Error("expected to be on a branch after recovery")
	}

	_ = commitHash // Used for reference
}

func TestRepositorySettingsService_RepairRepository(t *testing.T) {
	if testing.Short() {
		t.Skip("Skipping integration test in short mode")
	}

	// Create a temp git repo
	tempDir, err := os.MkdirTemp("", "git-test-repo")
	if err != nil {
		t.Fatalf("failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(tempDir)

	// Initialize git repo
	runner := NewCommandRunner()
	result := runner.RunGit(tempDir, "init")
	if !result.Success {
		t.Fatalf("failed to init git repo: %s", result.Stderr)
	}

	service := NewRepositorySettingsService()

	// Run repair on a healthy repo
	repairResult := service.RepairRepository(tempDir)
	if !repairResult.Success {
		t.Logf("Repair result: %s", repairResult.Message)
	}
}

func TestRepositorySettingsService_ApplyGitignoreTemplate_Rockwell(t *testing.T) {
	for _, tc := range []struct {
		name     string
		existing string
	}{
		{name: "new file"},
		{
			name:     "existing rules with no final newline",
			existing: "# Project rules\r\ncustom-cache/\r\n*.sem\r\n*.wrk\r\n*.BAK[0-9][0-9][0-9].ACD",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			repoPath := createTestRepo(t)
			t.Cleanup(func() { cleanupTestRepo(t, repoPath) })
			gitignorePath := filepath.Join(repoPath, ".gitignore")
			if tc.existing != "" {
				if err := os.WriteFile(gitignorePath, []byte(tc.existing), 0644); err != nil {
					t.Fatal(err)
				}
			}

			service := &RepositorySettingsService{}
			result := service.ApplyGitignoreTemplate(repoPath, "automation-rockwell-studio5000")
			if !result.Success {
				t.Fatalf("apply Rockwell template: %s", result.Error)
			}
			content, err := os.ReadFile(gitignorePath)
			if err != nil {
				t.Fatal(err)
			}
			if !strings.HasPrefix(string(content), tc.existing) {
				t.Fatal("existing rules were changed")
			}
			for _, pattern := range []string{"*.[sS][eE][mM]", "*.[wW][rR][kK]", "*.BAK[0-9][0-9][0-9].ACD", "*.acd.*"} {
				count := 0
				for _, line := range strings.Split(string(content), "\n") {
					if strings.TrimSpace(line) == pattern {
						count++
					}
				}
				if count != 1 {
					t.Errorf("expected one %q rule, got %d", pattern, count)
				}
			}

			result = service.ApplyGitignoreTemplate(repoPath, "automation-rockwell-studio5000")
			if !result.Success {
				t.Fatalf("reapply Rockwell template: %s", result.Error)
			}
			reapplied, err := os.ReadFile(gitignorePath)
			if err != nil {
				t.Fatal(err)
			}
			if string(reapplied) != string(content) {
				t.Fatal("reapplying the template changed the file")
			}

			runner := NewCommandRunner()
			for _, file := range []struct {
				path    string
				ignored bool
			}{
				{"Controller.sem", true},
				{"Controller.Sem", true},
				{"Controller.SEM", true},
				{"Controller.sEm", true},
				{"Controller.wrk", true},
				{"Controller.Wrk", true},
				{"Controller.WRK", true},
				{"Controller.wRk", true},
				{"Controller.BAK000.ACD", true},
				{"Controller.BAK123.ACD", true},
				{"Controller.BAK999.ACD", true},
				{"Projects/Controller.sem", true},
				{"Projects/Controller.Sem", true},
				{"Projects/Controller.SEM", true},
				{"Projects/Controller.sEm", true},
				{"Projects/Controller.wrk", true},
				{"Projects/Controller.Wrk", true},
				{"Projects/Controller.WRK", true},
				{"Projects/Controller.wRk", true},
				{"Projects/Controller.BAK042.ACD", true},
				{"Controller.BAK", true},
				{"Controller.ACD.bak", true},
				{"Controller.L5X.bak", true},
				{"Controller.acd.cache", true},
				{"Projects/Controller.acd.cache", true},
				{"Controller.acd", false},
				{"Controller.ACD", false},
				{"Controller.L5X", false},
				{"Controller.L5K", false},
				{"Controller.Sem.txt", false},
				{"Controller.Wrk.txt", false},
				{"Controller.BAK12.ACD", false},
				{"Controller.BAK1234.ACD", false},
				{"Controller.BAKabc.ACD", false},
			} {
				t.Run(file.path, func(t *testing.T) {
					check := runner.RunGit(repoPath,
						"-c", "core.ignoreCase=false",
						"-c", "core.excludesFile="+filepath.Join(repoPath, "no-global-excludes"),
						"check-ignore", "--quiet", "--no-index", "--", file.path)
					wantExit := 1
					if file.ignored {
						wantExit = 0
					}
					if check.ExitCode != wantExit {
						t.Errorf("ignore check exit = %d, want %d: %s", check.ExitCode, wantExit, check.Stderr)
					}
				})
			}
		})
	}
}
