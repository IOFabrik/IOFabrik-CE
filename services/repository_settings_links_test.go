package services

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestProjectSettingsRejectLinkedPaths(t *testing.T) {
	s := &RepositorySettingsService{}
	ensure := s.EnsureIOFabrikDir
	personal := func(repo string) OperationResult {
		return s.WriteRepoPersonalConfig(repo, RepoPersonalConfig{LocalOnlyMode: true})
	}
	shared := func(repo string) OperationResult {
		return s.WriteRepoLocalConfig(repo, RepoLocalConfig{CreatedBy: "test"})
	}
	template := func(repo string) OperationResult {
		return s.ApplyGitignoreTemplate(repo, "automation-rockwell-studio5000")
	}
	for _, tc := range []struct {
		name, path string
		run        func(string) OperationResult
	}{
		{"prepare folder", ".iofabrik", ensure},
		{"personal folder", ".iofabrik", personal},
		{"shared folder", ".iofabrik", shared},
		{"personal file", ".iofabrik/local.json", personal},
		{"shared file", ".iofabrik/config.json", shared},
		{"initial ignore rules", ".gitignore", ensure},
		{"personal ignore rules", ".gitignore", personal},
		{"template rules", ".gitignore", template},
	} {
		for _, kind := range []string{"external", "internal", "dangling", "hardlink"} {
			if kind == "hardlink" && tc.path == ".iofabrik" {
				continue
			}
			t.Run(tc.name+"/"+kind, func(t *testing.T) {
				repo := t.TempDir()
				outside := t.TempDir()
				if kind == "internal" {
					outside = repo
				}
				target := filepath.Join(outside, "unrelated")
				link := filepath.Join(repo, tc.path)
				if err := os.MkdirAll(filepath.Dir(link), 0755); err != nil {
					t.Fatal(err)
				}
				const original = "keep this content\n"
				if kind != "dangling" {
					if tc.path == ".iofabrik" {
						if err := os.Mkdir(target, 0755); err != nil {
							t.Fatal(err)
						}
					} else if err := os.WriteFile(target, []byte(original), 0600); err != nil {
						t.Fatal(err)
					}
				}
				if kind == "hardlink" {
					if err := os.Link(target, link); err != nil {
						t.Fatal(err)
					}
				} else {
					dest := target
					if kind == "internal" {
						rel, err := filepath.Rel(filepath.Dir(link), target)
						if err != nil {
							t.Fatal(err)
						}
						dest = rel
					}
					if err := os.Symlink(dest, link); err != nil {
						if runtime.GOOS == "windows" {
							t.Skipf("symlinks unavailable: %v", err)
						}
						t.Fatal(err)
					}
				}
				before, err := os.Lstat(link)
				if err != nil {
					t.Fatal(err)
				}
				if result := tc.run(repo); result.Success || result.Error == "" || strings.Contains(result.Error, repo) {
					t.Fatalf("expected a safe failure, got %+v", result)
				}
				if after, err := os.Lstat(link); err != nil || !os.SameFile(before, after) {
					t.Fatal("link changed")
				}
				switch {
				case kind == "dangling":
					if _, err := os.Lstat(target); !os.IsNotExist(err) {
						t.Fatal("created a missing target")
					}
				case tc.path == ".iofabrik":
					if entries, err := os.ReadDir(target); err != nil || len(entries) != 0 {
						t.Fatal("wrote inside linked folder")
					}
				default:
					if got, err := os.ReadFile(target); err != nil || string(got) != original {
						t.Fatal("changed linked file")
					}
				}
				if tc.path == ".gitignore" {
					if _, err := os.Stat(filepath.Join(repo, iofabrikDir, personalConfigFile)); !os.IsNotExist(err) {
						t.Fatal("saved personal settings despite failed ignore rules")
					}
				}
			})
		}
	}
}

func TestProjectSettingsRejectLinkedReads(t *testing.T) {
	s := &RepositorySettingsService{}
	for _, folder := range []string{iofabrikDir, legacyProjectConfigDir} {
		t.Run(folder, func(t *testing.T) {
			repo, outside := t.TempDir(), t.TempDir()
			writeMigrationFixture(t, filepath.Join(outside, sharedConfigFile), `{"createdBy":"unrelated"}`)
			writeMigrationFixture(t, filepath.Join(outside, personalConfigFile), `{"localOnlyMode":true}`)
			if err := os.Symlink(outside, filepath.Join(repo, folder)); err != nil {
				if runtime.GOOS == "windows" {
					t.Skipf("symlinks unavailable: %v", err)
				}
				t.Fatal(err)
			}
			if s.ReadRepoLocalConfig(repo).CreatedBy != "" || s.ReadRepoPersonalConfig(repo).LocalOnlyMode {
				t.Fatal("loaded settings from a linked folder")
			}
		})
	}
}

func TestProjectDefaultBranchRefreshRejectsLinkedSettings(t *testing.T) {
	for _, name := range []string{iofabrikDir, ".gitignore"} {
		t.Run(name, func(t *testing.T) {
			repo := defaultBranchTestRepo(t, "trunk")
			runGitCmd(t, repo, "remote", "add", "origin", "https://github.com/factory/project.git")
			fakeProjectDefault(t, "factory/project", "trunk")
			target := t.TempDir()
			if name == ".gitignore" {
				target = filepath.Join(target, "other")
				if err := os.WriteFile(target, []byte("keep\n"), 0600); err != nil {
					t.Fatal(err)
				}
			}
			if err := os.Symlink(target, filepath.Join(repo, name)); err != nil {
				if runtime.GOOS == "windows" {
					t.Skipf("symlink unavailable: %v", err)
				}
				t.Fatal(err)
			}
			result := NewRepositorySettingsService().RefreshProjectDefaultBranch(repo)
			if result.LookupStatus != "settings-error" || result.EffectiveBranch != "" {
				t.Fatalf("unexpected refresh result: %+v", result)
			}
			if name == ".gitignore" {
				if got, err := os.ReadFile(target); err != nil || string(got) != "keep\n" {
					t.Fatal("automatic refresh changed the linked ignore file")
				}
			} else if entries, err := os.ReadDir(target); err != nil || len(entries) != 0 {
				t.Fatal("automatic refresh wrote to the linked folder")
			}
			if _, err := os.Lstat(filepath.Join(repo, iofabrikDir, personalConfigFile)); !os.IsNotExist(err) {
				t.Fatal("automatic refresh persisted personal settings")
			}
		})
	}
}
