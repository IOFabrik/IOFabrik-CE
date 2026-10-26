package services

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRepositorySettingsService_GetGitignoreTemplates_Ignition83(t *testing.T) {
	service := &RepositorySettingsService{}
	matches := 0
	for _, option := range service.GetGitignoreTemplates() {
		if option.ID != "automation-ignition-8-3" {
			continue
		}
		matches++
		if option.Name != "Ignition 8.3" || option.Category != "Automation" {
			t.Errorf("unexpected Ignition template metadata: %+v", option)
		}
		if strings.TrimSpace(option.Description) == "" {
			t.Error("Ignition template needs a description for the template selector")
		}
	}
	if matches != 1 {
		t.Errorf("expected one selectable Ignition 8.3 template, got %d", matches)
	}
}

func TestRepositorySettingsService_ApplyGitignoreTemplate_Ignition83(t *testing.T) {
	const requestedTemplate = `# Database files
**/db/
**/metricsdb/
**/autobackup/
**/db_backup_sqlite.idb
**/valueStore.idb
# Cache and temporary files
**/jar-cache/
**/request
**/response
*.tmp
*.bak
**/var
# Log files
*.log
**/logs
# Certificates and security
**/certificates/
**/keystore/
# Runtime configuration (environment-specific)
**/config/local
**/config/resources/local
# Gateway-specific runtime files
**/.container-init.conf
# Backup and converted files
**/conversion-report.txt
**.digest.json
# Project conversion artifacts
**/projects/conversion-report.txt
**/migration-log-*.md
**/.resources/
# Alarm history files
**/.alarms_*`

	for _, tc := range []struct {
		name     string
		existing string
	}{
		{name: "new file"},
		{
			name:     "existing comments and rules without final newline",
			existing: "# Project rules\r\ncustom-cache/\r\n# Log files\r\n*.log\r\n*.bak",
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
			if result := service.ApplyGitignoreTemplate(repoPath, "automation-ignition-8-3"); !result.Success {
				t.Fatalf("apply Ignition template: %s", result.Error)
			}
			content, err := os.ReadFile(gitignorePath)
			if err != nil {
				t.Fatal(err)
			}
			if !strings.HasPrefix(string(content), tc.existing) {
				t.Fatal("existing comments or rules were changed")
			}
			lineCounts := make(map[string]int)
			for _, line := range strings.Split(string(content), "\n") {
				lineCounts[strings.TrimSpace(line)]++
			}
			for _, line := range strings.Split(requestedTemplate, "\n") {
				if lineCounts[line] != 1 {
					t.Errorf("expected one %q line, got %d", line, lineCounts[line])
				}
			}

			if result := service.ApplyGitignoreTemplate(repoPath, "automation-ignition-8-3"); !result.Success {
				t.Fatalf("reapply Ignition template: %s", result.Error)
			}
			reapplied, err := os.ReadFile(gitignorePath)
			if err != nil {
				t.Fatal(err)
			}
			if string(reapplied) != string(content) {
				t.Fatal("reapplying the Ignition template changed the file")
			}
		})
	}
}

func TestRepositorySettingsService_ApplyGitignoreTemplate_Ignition83Matching(t *testing.T) {
	repoPath := createTestRepo(t)
	t.Cleanup(func() { cleanupTestRepo(t, repoPath) })
	service := &RepositorySettingsService{}
	if result := service.ApplyGitignoreTemplate(repoPath, "automation-ignition-8-3"); !result.Success {
		t.Fatalf("apply Ignition template: %s", result.Error)
	}

	runner := NewCommandRunner()
	for _, prefix := range []string{"", "gateway/"} {
		for _, file := range []struct {
			path    string
			ignored bool
		}{
			{"db/gateway.idb", true},
			{"metricsdb/metrics.idb", true},
			{"autobackup/gateway.gwbk", true},
			{"db_backup_sqlite.idb", true},
			{"valueStore.idb", true},
			{"jar-cache/module.jar", true},
			{"request", true},
			{"response", true},
			{"scratch.tmp", true},
			{"project.bak", true},
			{"var/runtime.dat", true},
			{"gateway.log", true},
			{"logs/wrapper.out", true},
			{"certificates/certificate.pem", true},
			{"keystore/keys.pfx", true},
			{"config/local/settings.json", true},
			{"config/resources/local/resource.json", true},
			{".container-init.conf", true},
			{"conversion-report.txt", true},
			{"module.digest.json", true},
			{"projects/conversion-report.txt", true},
			{"migration-log-83.md", true},
			{".resources/resource.json", true},
			{".alarms_history", true},
			{"project.json", false},
			{"projects/Example/project.json", false},
			{"config/resources/core/settings.json", false},
			{"config/shared.json", false},
			{"projects/Example/scripts/module.py", false},
			{"projects/Example/views/Main/view.json", false},
		} {
			path := prefix + file.path
			t.Run(path, func(t *testing.T) {
				check := runner.RunGit(repoPath,
					"-c", "core.ignoreCase=false",
					"-c", "core.excludesFile="+filepath.Join(repoPath, "no-global-excludes"),
					"check-ignore", "--quiet", "--no-index", "--", path)
				wantExit := 1
				if file.ignored {
					wantExit = 0
				}
				if check.ExitCode != wantExit {
					t.Errorf("ignore check exit = %d, want %d: %s", check.ExitCode, wantExit, check.Stderr)
				}
			})
		}
	}
}
