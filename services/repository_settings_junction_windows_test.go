package services

import (
	"os"
	"path/filepath"
	"testing"
)

func TestProjectSettingsRejectWindowsJunction(t *testing.T) {
	repo := t.TempDir()
	target := filepath.Join(repo, "other")
	if err := os.Mkdir(target, 0755); err != nil {
		t.Fatal(err)
	}
	// Both entry names are fixed literals. The project path is only the working directory.
	if result := NewCommandRunner().Run(repo, "cmd.exe", "/c", "mklink", "/J", ".iofabrik", "other"); !result.Success {
		t.Fatalf("create test junction: %s %s", result.Error, result.Stderr)
	}
	s := &RepositorySettingsService{}
	if s.EnsureIOFabrikDir(repo).Success || s.WriteRepoPersonalConfig(repo, RepoPersonalConfig{}).Success || s.WriteRepoLocalConfig(repo, RepoLocalConfig{}).Success {
		t.Fatal("accepted a junction as the settings folder")
	}
	if entries, err := os.ReadDir(target); err != nil || len(entries) != 0 {
		t.Fatal("changed the junction target")
	}
}
