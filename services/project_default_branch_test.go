package services

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func testProjectDefaultOrigin(repo string) string {
	origin, repository := NewRepositorySettingsService().projectDefaultOrigin(repo)
	return projectDefaultOriginIdentity(origin, repository)
}

func defaultBranchTestRepo(t *testing.T, branches ...string) string {
	t.Helper()
	repo := createTestRepo(t)
	t.Cleanup(func() { cleanupTestRepo(t, repo) })
	runGitCmd(t, repo, "symbolic-ref", "HEAD", "refs/heads/main")
	runGitCmd(t, repo, "commit", "--allow-empty", "-m", "initial")
	for _, branch := range branches {
		runGitCmd(t, repo, "branch", branch)
	}
	return repo
}

func fakeProjectDefault(t *testing.T, repository, branch string) {
	t.Helper()
	installFakeGh(t, fmt.Sprintf(`#!/bin/sh
if [ "$1" = "--version" ]; then exit 0; fi
if [ "$1" != "repo" ] || [ "$2" != "view" ] || [ "$3" != "%s" ] || [ "$4" != "--json" ] || [ "$5" != "nameWithOwner,defaultBranchRef" ]; then
  echo 'unexpected repository selection' >&2; exit 1
fi
printf '%%s\n' '{"nameWithOwner":"%s","defaultBranchRef":{"name":"%s"}}'
`, repository, repository, branch))
}

func assertProjectDefault(t *testing.T, got ProjectDefaultBranchResult, branch string, source ProjectDefaultBranchSource) {
	t.Helper()
	identity := ProjectDefaultKnown
	if branch == "" {
		identity, source = ProjectDefaultUnknown, ProjectDefaultSourceNone
	}
	if got.EffectiveBranch != branch || got.Source != source || got.Identity != identity {
		t.Fatalf("unexpected default: %+v; want branch %q, source %s, identity %s", got, branch, source, identity)
	}
}

func TestProjectDefaultBranchExplicitOrigin(t *testing.T) {
	for _, branch := range []string{"trunk", "release/2026", "main", "master", "Release/2026"} {
		t.Run(branch, func(t *testing.T) {
			repo := defaultBranchTestRepo(t)
			if branch != "main" {
				runGitCmd(t, repo, "branch", branch)
			}
			runGitCmd(t, repo, "remote", "add", "upstream", "https://github.com/other/decoy.git")
			runGitCmd(t, repo, "remote", "add", "origin", "git@github.com:factory/project.git")
			fakeProjectDefault(t, "factory/project", branch)
			service := NewRepositorySettingsService()
			got := service.RefreshProjectDefaultBranch(repo)
			assertProjectDefault(t, got, branch, ProjectDefaultSourceGitHub)
			if got.LookupStatus != "github" || got.OriginRepository != "factory/project" {
				t.Fatalf("unexpected discovery: %+v", got)
			}
			// A fresh service consumes the persisted result without querying gh.
			installFakeGh(t, "#!/bin/sh\nexit 1\n")
			assertProjectDefault(t, NewRepositorySettingsService().GetProjectDefaultBranch(repo), branch, ProjectDefaultSourceGitHub)
		})
	}
}

func TestProjectDefaultBranchFallbackAndAuthoritativeTakeover(t *testing.T) {
	repo := defaultBranchTestRepo(t, "trunk", "release/2026")
	runGitCmd(t, repo, "remote", "add", "origin", "https://github.com/factory/project.git")
	service := NewRepositorySettingsService()
	if saved := service.WriteRepoPersonalConfig(repo, RepoPersonalConfig{LocalOnlyMode: true}); !saved.Success {
		t.Fatal(saved.Error)
	}
	if chosen := service.SetProjectDefaultBranch(repo, "release/2026", testProjectDefaultOrigin(repo)); !chosen.Success {
		t.Fatal(chosen.Error)
	}
	service = NewRepositorySettingsService()
	assertProjectDefault(t, service.GetProjectDefaultBranch(repo), "release/2026", ProjectDefaultSourceFallback)
	fakeProjectDefault(t, "factory/project", "trunk")
	got := service.RefreshProjectDefaultBranch(repo)
	assertProjectDefault(t, got, "trunk", ProjectDefaultSourceGitHub)
	if got.Source != ProjectDefaultSourceGitHub || got.FallbackBranch != "release/2026" {
		t.Fatalf("lost subordinate fallback: %+v", got)
	}
	if chosen := service.SetProjectDefaultBranch(repo, "release/2026", testProjectDefaultOrigin(repo)); chosen.Success {
		t.Fatal("overrode authoritative GitHub identity")
	}
	if !service.ReadRepoPersonalConfig(repo).LocalOnlyMode {
		t.Fatal("unrelated setting lost")
	}
	fakeProjectDefault(t, "factory/project", "release/2026")
	assertProjectDefault(t, service.RefreshProjectDefaultBranch(repo), "release/2026", ProjectDefaultSourceGitHub)
	if cleared := service.ClearProjectDefaultFallback(repo, testProjectDefaultOrigin(repo)); !cleared.Success {
		t.Fatal(cleared.Error)
	}
	assertProjectDefault(t, service.GetProjectDefaultBranch(repo), "release/2026", ProjectDefaultSourceGitHub)
	if service.GetProjectDefaultBranch(repo).FallbackBranch != "" {
		t.Fatal("fallback not cleared")
	}
}

func TestProjectDefaultBranchOfflineAndMissingMetadata(t *testing.T) {
	for _, failure := range []struct{ name, script string }{
		{"missing_cli", "#!/bin/sh\nexit 127\n"},
		{"signed_out", "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then exit 0; fi\necho 'not logged in' >&2\nexit 1\n"},
		{"offline", "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then exit 0; fi\necho 'no such host' >&2\nexit 1\n"},
		{"null_default", "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then exit 0; fi\necho '{\"nameWithOwner\":\"factory/project\",\"defaultBranchRef\":null}'\n"},
		{"malformed_metadata", "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then exit 0; fi\necho '{'\n"},
	} {
		t.Run(failure.name, func(t *testing.T) {
			repo := defaultBranchTestRepo(t)
			runGitCmd(t, repo, "remote", "add", "origin", "https://github.com/factory/project.git")
			// A remote-tracking ref alone is sufficient; origin/HEAD is unnecessary.
			runGitCmd(t, repo, "update-ref", "refs/remotes/origin/release/2026", "HEAD")
			service := NewRepositorySettingsService()
			installFakeGh(t, failure.script)
			assertProjectDefault(t, service.RefreshProjectDefaultBranch(repo), "", ProjectDefaultSourceGitHub)
			fakeProjectDefault(t, "factory/project", "release/2026")
			assertProjectDefault(t, service.RefreshProjectDefaultBranch(repo), "release/2026", ProjectDefaultSourceGitHub)
			installFakeGh(t, failure.script)
			got := NewRepositorySettingsService().RefreshProjectDefaultBranch(repo)
			expected := "release/2026"
			if failure.name == "null_default" {
				expected = ""
			}
			assertProjectDefault(t, got, expected, ProjectDefaultSourceGitHub)
			if got.LookupMessage == "" || got.LookupStatus == "github" {
				t.Fatalf("missing independent lookup diagnostic: %+v", got)
			}
			runGitCmd(t, repo, "update-ref", "-d", "refs/remotes/origin/release/2026")
			assertProjectDefault(t, service.GetProjectDefaultBranch(repo), expected, ProjectDefaultSourceGitHub)
		})
	}
}

func TestProjectDefaultBranchOriginChangeAndProjectIsolation(t *testing.T) {
	repo := defaultBranchTestRepo(t, "trunk", "release/2026")
	runGitCmd(t, repo, "remote", "add", "origin", "https://github.com/factory/first.git")
	service := NewRepositorySettingsService()
	fakeProjectDefault(t, "factory/first", "trunk")
	assertProjectDefault(t, service.RefreshProjectDefaultBranch(repo), "trunk", ProjectDefaultSourceGitHub)
	other := defaultBranchTestRepo(t, "trunk")
	runGitCmd(t, other, "remote", "add", "origin", "https://github.com/factory/first.git")
	assertProjectDefault(t, service.GetProjectDefaultBranch(other), "", ProjectDefaultSourceGitHub)
	runGitCmd(t, repo, "remote", "set-url", "origin", "https://github.com/factory/second.git")
	installFakeGh(t, "#!/bin/sh\nexit 1\n")
	assertProjectDefault(t, service.RefreshProjectDefaultBranch(repo), "", ProjectDefaultSourceGitHub)
	fakeProjectDefault(t, "factory/second", "release/2026")
	assertProjectDefault(t, service.RefreshProjectDefaultBranch(repo), "release/2026", ProjectDefaultSourceGitHub)
	// No-default metadata exposes unknown identity before choosing a fallback.
	installFakeGh(t, "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then exit 0; fi\necho '{\"nameWithOwner\":\"factory/second\",\"defaultBranchRef\":null}'\n")
	service.RefreshProjectDefaultBranch(repo)
	if chosen := service.SetProjectDefaultBranch(repo, "trunk", testProjectDefaultOrigin(repo)); !chosen.Success {
		t.Fatal(chosen.Error)
	}
	runGitCmd(t, repo, "remote", "set-url", "origin", "git@github.com:Factory/SECOND.git")
	assertProjectDefault(t, service.GetProjectDefaultBranch(repo), "trunk", ProjectDefaultSourceFallback)
	runGitCmd(t, repo, "remote", "set-url", "origin", "https://github.com/factory/third.git")
	assertProjectDefault(t, service.GetProjectDefaultBranch(repo), "", ProjectDefaultSourceGitHub)
	runGitCmd(t, repo, "remote", "set-url", "origin", "https://github.com/factory/second.git")
	assertProjectDefault(t, service.GetProjectDefaultBranch(repo), "", ProjectDefaultSourceGitHub)
}

func TestProjectDefaultBranchOriginChangesDuringDiscovery(t *testing.T) {
	repo := defaultBranchTestRepo(t, "trunk")
	runGitCmd(t, repo, "remote", "add", "origin", "https://github.com/factory/first.git")
	installFakeGh(t, `#!/bin/sh
if [ "$1" = "--version" ]; then exit 0; fi
git remote set-url origin https://github.com/factory/second.git
echo '{"nameWithOwner":"factory/first","defaultBranchRef":{"name":"trunk"}}'
`)
	got := NewRepositorySettingsService().RefreshProjectDefaultBranch(repo)
	assertProjectDefault(t, got, "", ProjectDefaultSourceGitHub)
	if got.OriginRepository != "factory/second" {
		t.Fatalf("returned the previous origin after discovery: %+v", got)
	}
}

func TestProjectDefaultBranchRevalidatesAfterFailedDiscovery(t *testing.T) {
	failures := []struct {
		name   string
		script string
		status string
	}{
		{"command_failure", "echo 'network is unreachable' >&2\nexit 1\n", "unavailable"},
		{"null_default", "echo '{\"nameWithOwner\":\"factory/first\",\"defaultBranchRef\":null}'\n", "no-default"},
		{"malformed_metadata", "echo '{'\n", "invalid-response"},
	}
	mutations := []struct {
		name       string
		args       []string
		remoteOnly bool
		origin     string
	}{
		{"origin_changed", []string{"remote", "set-url", "origin", "https://github.com/factory/second.git"}, false, "factory/second"},
		{"local_branch_deleted", []string{"branch", "-D", "trunk"}, false, "factory/first"},
		{"tracking_ref_deleted", []string{"update-ref", "-d", "refs/remotes/origin/trunk"}, true, "factory/first"},
	}
	for _, failure := range failures {
		for _, mutation := range mutations {
			t.Run(failure.name+"/"+mutation.name, func(t *testing.T) {
				repo := defaultBranchTestRepo(t)
				if mutation.remoteOnly {
					runGitCmd(t, repo, "update-ref", "refs/remotes/origin/trunk", "HEAD")
				} else {
					runGitCmd(t, repo, "branch", "trunk")
				}
				runGitCmd(t, repo, "remote", "add", "origin", "https://github.com/factory/first.git")
				service := NewRepositorySettingsService()
				fakeProjectDefault(t, "factory/first", "trunk")
				assertProjectDefault(t, service.RefreshProjectDefaultBranch(repo), "trunk", ProjectDefaultSourceGitHub)
				before := service.ReadRepoPersonalConfig(repo)

				var command strings.Builder
				command.WriteString("git")
				for _, arg := range mutation.args {
					fmt.Fprintf(&command, " %q", arg)
				}
				installFakeGh(t, "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then exit 0; fi\n"+command.String()+" >/dev/null\n"+failure.script)
				got := service.RefreshProjectDefaultBranch(repo)
				expected := "trunk"
				if mutation.name == "origin_changed" || failure.name == "null_default" {
					expected = ""
				}
				assertProjectDefault(t, got, expected, ProjectDefaultSourceGitHub)
				status := failure.status
				if failure.name == "null_default" && mutation.name == "origin_changed" {
					status = "origin-changed"
				}
				if got.OriginRepository != mutation.origin || got.LookupStatus != status || got.LookupMessage == "" {
					t.Fatalf("unexpected refreshed identity or diagnostic: %+v", got)
				}
				if after := service.ReadRepoPersonalConfig(repo); mutation.name != "origin_changed" && failure.name != "null_default" && after != before {
					t.Fatalf("failed discovery changed stored preferences: got %+v, want %+v", after, before)
				}
			})
		}
	}
}

func TestProjectDefaultBranchRevalidatesManualSelectionAfterFailedDiscovery(t *testing.T) {
	repo := defaultBranchTestRepo(t, "trunk")
	runGitCmd(t, repo, "remote", "add", "origin", "https://github.com/factory/project.git")
	service := NewRepositorySettingsService()
	if selected := service.SetProjectDefaultBranch(repo, "trunk", testProjectDefaultOrigin(repo)); !selected.Success {
		t.Fatal(selected.Error)
	}
	installFakeGh(t, `#!/bin/sh
if [ "$1" = "--version" ]; then exit 0; fi
git branch -D trunk
echo 'network is unreachable' >&2
exit 1
`)
	got := service.RefreshProjectDefaultBranch(repo)
	assertProjectDefault(t, got, "", ProjectDefaultSourceFallback)
	if got.LookupStatus != "unavailable" || service.ReadRepoPersonalConfig(repo).DefaultBranch.FallbackBranch != "trunk" {
		t.Fatalf("failed discovery lost the manual preference or diagnostic: %+v", got)
	}
}

func TestProjectDefaultBranchFailedCacheWriteKeepsStoredAutomaticResult(t *testing.T) {
	repo := defaultBranchTestRepo(t, "trunk", "release/2026")
	runGitCmd(t, repo, "remote", "add", "origin", "https://github.com/factory/project.git")
	service := NewRepositorySettingsService()
	fakeProjectDefault(t, "factory/project", "trunk")
	assertProjectDefault(t, service.RefreshProjectDefaultBranch(repo), "trunk", ProjectDefaultSourceGitHub)
	before := service.ReadRepoPersonalConfig(repo)
	ignore := filepath.Join(repo, ".gitignore")
	if err := os.Remove(ignore); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(ignore, 0755); err != nil {
		t.Fatal(err)
	}
	fakeProjectDefault(t, "factory/project", "release/2026")
	got := service.RefreshProjectDefaultBranch(repo)
	assertProjectDefault(t, got, "trunk", ProjectDefaultSourceGitHub)
	if got.LookupStatus != "settings-error" || service.ReadRepoPersonalConfig(repo) != before {
		t.Fatalf("failed cache write changed the effective preference: %+v", got)
	}
}

func TestPersonalConfigAtomicWriteDoesNotStagePersonalFiles(t *testing.T) {
	for _, failReplace := range []bool{false, true} {
		t.Run(fmt.Sprintf("replace_failure=%t", failReplace), func(t *testing.T) {
			repo := defaultBranchTestRepo(t, "trunk")
			// Reproduce an existing project from before temporary files were protected.
			if err := os.WriteFile(filepath.Join(repo, ".gitignore"), []byte(".iofabrik/local.json\n"), 0644); err != nil {
				t.Fatal(err)
			}
			service := NewRepositorySettingsService()
			old := RepoPersonalConfig{LocalOnlyMode: true}
			if saved := service.WriteRepoPersonalConfig(repo, old); !saved.Success {
				t.Fatal(saved.Error)
			}
			if err := os.WriteFile(filepath.Join(repo, "work.txt"), []byte("save this project file"), 0644); err != nil {
				t.Fatal(err)
			}
			updated := old
			updated.DefaultBranch.ManualBranch = "trunk"
			payload, err := json.Marshal(updated)
			if err != nil {
				t.Fatal(err)
			}
			replaceErr := errors.New("replacement failed")
			replaced := false
			dir, err := os.OpenRoot(iofabrikDirPath(repo))
			if err != nil {
				t.Fatal(err)
			}
			defer dir.Close()
			err = writePersonalConfigAtomic(dir, payload, func(source, destination string) error {
				replaced = true
				if _, err := dir.Stat(source); err != nil {
					t.Fatalf("temporary file unavailable during Save: %v", err)
				}
				if staged := NewGitService().AddAll(repo); !staged.Success {
					t.Fatal(staged.Error)
				}
				for _, path := range strings.Split(runGitOutput(t, repo, "diff", "--cached", "--name-only", "-z"), "\x00") {
					if strings.HasPrefix(path, ".iofabrik/") {
						t.Errorf("Save staged personal settings: %q", path)
					}
				}
				if tracked := strings.TrimSpace(runGitOutput(t, repo, "ls-files", "--", "work.txt")); tracked != "work.txt" {
					t.Fatal("Save did not stage the ordinary project file")
				}
				if failReplace {
					return replaceErr
				}
				return dir.Rename(source, destination)
			})
			if !replaced {
				t.Fatal("atomic replacement was not exercised")
			}
			want := updated
			if failReplace {
				want = old
				if !errors.Is(err, replaceErr) {
					t.Fatalf("unexpected replacement failure: %v", err)
				}
			} else if err != nil {
				t.Fatal(err)
			}
			if got := service.ReadRepoPersonalConfig(repo); got != want {
				t.Fatalf("unexpected stored personal settings: got %+v, want %+v", got, want)
			}
			files, err := os.ReadDir(iofabrikDirPath(repo))
			if err != nil {
				t.Fatal(err)
			}
			for _, file := range files {
				if file.Name() != personalConfigFile {
					t.Errorf("temporary personal file was not removed: %s", file.Name())
				}
			}
		})
	}
}

func TestProjectDefaultBranchClearFallbackWithoutReplacement(t *testing.T) {
	repo := defaultBranchTestRepo(t, "trunk")
	service := NewRepositorySettingsService()
	if chosen := service.SetProjectDefaultBranch(repo, "trunk", testProjectDefaultOrigin(repo)); !chosen.Success {
		t.Fatal(chosen.Error)
	}
	if cleared := service.ClearProjectDefaultFallback(repo, testProjectDefaultOrigin(repo)); !cleared.Success {
		t.Fatal(cleared.Error)
	}
	assertProjectDefault(t, NewRepositorySettingsService().GetProjectDefaultBranch(repo), "", ProjectDefaultSourceGitHub)
	if got := strings.TrimSpace(runGitOutput(t, repo, "branch", "--show-current")); got != "main" {
		t.Fatalf("changed checkout: %s", got)
	}
}

func TestProjectDefaultBranchLocalInitializationAndImports(t *testing.T) {
	service := NewRepositorySettingsService()
	newRepo := t.TempDir()
	if initialized := NewGitService().InitRepo(newRepo); !initialized.Success {
		t.Fatal(initialized.Error)
	}
	assertProjectDefault(t, service.GetProjectDefaultBranch(newRepo), "main", ProjectDefaultSourceFallback)
	if !service.runner.RunGit(newRepo, "symbolic-ref", "HEAD").Success {
		t.Fatal("initialization lost unborn HEAD")
	}
	imported := defaultBranchTestRepo(t, "trunk")
	assertProjectDefault(t, service.RefreshProjectDefaultBranch(imported), "", ProjectDefaultSourceGitHub)
	if chosen := service.SetProjectDefaultBranch(imported, "trunk", testProjectDefaultOrigin(imported)); !chosen.Success {
		t.Fatal(chosen.Error)
	}
	assertProjectDefault(t, service.GetProjectDefaultBranch(imported), "trunk", ProjectDefaultSourceFallback)
	unborn := t.TempDir()
	runGitCmd(t, unborn, "init", "-b", "new-work")
	assertProjectDefault(t, service.GetProjectDefaultBranch(unborn), "", ProjectDefaultSourceGitHub)
	if selected := service.SetProjectDefaultBranch(unborn, "new-work", testProjectDefaultOrigin(unborn)); !selected.Success {
		t.Fatal(selected.Error)
	}
	assertProjectDefault(t, service.GetProjectDefaultBranch(unborn), "new-work", ProjectDefaultSourceFallback)
	// Non-GitHub origin never falls back to a conventional branch.
	runGitCmd(t, newRepo, "remote", "add", "origin", "https://example.com/factory/project.git")
	assertProjectDefault(t, service.GetProjectDefaultBranch(newRepo), "", ProjectDefaultSourceGitHub)
}

func TestProjectDefaultBranchFailureRetainsPreference(t *testing.T) {
	repo := defaultBranchTestRepo(t, "Release/2026", "trunk")
	runGitCmd(t, repo, "remote", "add", "origin", "https://github.com/factory/project.git")
	service := NewRepositorySettingsService()
	if selected := service.SetProjectDefaultBranch(repo, "Release/2026", testProjectDefaultOrigin(repo)); !selected.Success {
		t.Fatal(selected.Error)
	}
	if selected := service.SetProjectDefaultBranch(repo, "release/2026", testProjectDefaultOrigin(repo)); selected.Success {
		t.Fatal("selection ignored exact branch case")
	}
	installFakeGh(t, "#!/bin/sh\nexit 1\n")

	assertProjectDefault(t, service.GetProjectDefaultBranch(repo), "Release/2026", ProjectDefaultSourceFallback)
	configPath := filepath.Join(iofabrikDirPath(repo), personalConfigFile)
	before, err := os.ReadFile(configPath)
	if err != nil {
		t.Fatal(err)
	}
	// Force a persistence failure after an existing selection without changing
	// the config itself. The previous bytes must survive the failed write.
	ignore := filepath.Join(repo, ".gitignore")
	if err := os.Remove(ignore); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(ignore, 0755); err != nil {
		t.Fatal(err)
	}
	if saved := service.SetProjectDefaultBranch(repo, "trunk", testProjectDefaultOrigin(repo)); saved.Success || strings.Contains(saved.Error, repo) {
		t.Fatalf("unexpected failed save: %+v", saved)
	}
	after, err := os.ReadFile(configPath)
	if err != nil || string(after) != string(before) {
		t.Fatalf("failed save replaced preference: %v", err)
	}
	fakeProjectDefault(t, "factory/project", "trunk")
	if cleared := service.ClearProjectDefaultFallback(repo, testProjectDefaultOrigin(repo)); cleared.Success {
		t.Fatal("cleared despite persistence failure")
	}
	assertProjectDefault(t, service.GetProjectDefaultBranch(repo), "Release/2026", ProjectDefaultSourceFallback)
}

func TestProjectDefaultBranchUnreadableConfigIsNotOverwritten(t *testing.T) {
	repo := defaultBranchTestRepo(t)
	service := NewRepositorySettingsService()
	writeMigrationFixture(t, filepath.Join(iofabrikDirPath(repo), personalConfigFile), "{")
	got := service.RefreshProjectDefaultBranch(repo)
	if got.LookupStatus != "settings-error" || got.Identity != ProjectDefaultUnknown {
		t.Fatalf("unreadable config did not require recovery: %+v", got)
	}
	if saved := service.SetProjectDefaultBranch(repo, "main", testProjectDefaultOrigin(repo)); saved.Success {
		t.Fatal("overwrote unreadable settings")
	}
}

func TestProjectDefaultBranchMetadataAuthority(t *testing.T) {
	for _, tc := range []struct {
		name, payload string
		clears        bool
	}{
		{"explicit_null", `{"nameWithOwner":"factory/project","defaultBranchRef":null}`, true},
		{"missing_default", `{"nameWithOwner":"factory/project"}`, false},
		{"missing_name", `{"nameWithOwner":"factory/project","defaultBranchRef":{}}`, false},
		{"empty_name", `{"nameWithOwner":"factory/project","defaultBranchRef":{"name":""}}`, false},
		{"null_name", `{"nameWithOwner":"factory/project","defaultBranchRef":{"name":null}}`, false},
		{"invalid_name", `{"nameWithOwner":"factory/project","defaultBranchRef":{"name":"bad..branch"}}`, false},
		{"missing_repository", `{"defaultBranchRef":null}`, false},
		{"redirected_null", `{"nameWithOwner":"new-owner/renamed","defaultBranchRef":null}`, true},
		{"invalid_repository", `{"nameWithOwner":"factory/other/extra","defaultBranchRef":null}`, false},
		{"wrong_type", `{"nameWithOwner":"factory/project","defaultBranchRef":[]}`, false},
		{"not_an_object", `null`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			repo := defaultBranchTestRepo(t, "fallback")
			runGitCmd(t, repo, "remote", "add", "origin", "https://github.com/factory/project.git")
			svc := NewRepositorySettingsService()
			if saved := svc.SetProjectDefaultBranch(repo, "fallback", testProjectDefaultOrigin(repo)); !saved.Success {
				t.Fatal(saved.Error)
			}
			fakeProjectDefault(t, "factory/project", "Unfetched/Default")
			got := svc.RefreshProjectDefaultBranch(repo)
			if got.Identity != ProjectDefaultKnown || got.Source != ProjectDefaultSourceGitHub || got.HasLocalRef {
				t.Fatalf("identity requires local commits: %+v", got)
			}
			installFakeGh(t, "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then exit 0; fi\nprintf '%s\\n' '"+tc.payload+"'\n")
			got = NewRepositorySettingsService().RefreshProjectDefaultBranch(repo)
			expected, status := "Unfetched/Default", "invalid-response"
			if tc.clears {
				expected, status = "fallback", "no-default"
			}
			if got.EffectiveBranch != expected || got.LookupStatus != status {
				t.Fatalf("unexpected metadata outcome: %+v", got)
			}
			if restarted := NewRepositorySettingsService().GetProjectDefaultBranch(repo); restarted.EffectiveBranch != expected {
				t.Fatalf("restart lost result: %+v", restarted)
			}
		})
	}
}

func TestProjectDefaultBranchRepositoryRedirect(t *testing.T) {
	for _, canonical := range []string{"factory/renamed", "new-owner/project"} {
		t.Run(canonical, func(t *testing.T) {
			repo := defaultBranchTestRepo(t, "Fallback")
			runGitCmd(t, repo, "remote", "add", "origin", "https://github.com/factory/project.git")
			runGitCmd(t, repo, "remote", "add", "upstream", "https://github.com/other/decoy.git")
			svc := NewRepositorySettingsService()
			if saved := svc.SetProjectDefaultBranch(repo, "Fallback", testProjectDefaultOrigin(repo)); !saved.Success {
				t.Fatal(saved.Error)
			}
			installFakeGh(t, fmt.Sprintf(`#!/bin/sh
if [ "$1" = "--version" ]; then exit 0; fi
if [ "$1" != "repo" ] || [ "$2" != "view" ] || [ "$3" != "factory/project" ] || [ "$4" != "--json" ] || [ "$5" != "nameWithOwner,defaultBranchRef" ]; then exit 1; fi
printf '%%s\n' '{"nameWithOwner":"%s","defaultBranchRef":{"name":"Unfetched/Default"}}'
`, canonical))
			got := svc.RefreshProjectDefaultBranch(repo)
			if got.LookupStatus != "github" || got.Identity != ProjectDefaultKnown || got.Source != ProjectDefaultSourceGitHub || got.EffectiveBranch != "Unfetched/Default" || got.HasLocalRef || got.FallbackBranch != "Fallback" {
				t.Fatalf("redirect rejected or fallback overrode GitHub: %+v", got)
			}
			// Cache remains bound to the actual origin, not the returned alias.
			if stored := svc.ReadRepoPersonalConfig(repo).DefaultBranch; stored.AutomaticOrigin != "factory/project" {
				t.Fatalf("cache bound to canonical name instead of origin: %+v", stored)
			}
			installFakeGh(t, "#!/bin/sh\nexit 1\n")
			got = NewRepositorySettingsService().RefreshProjectDefaultBranch(repo)
			if got.EffectiveBranch != "Unfetched/Default" || got.LookupStatus != "unavailable" {
				t.Fatalf("redirected cache lost offline: %+v", got)
			}
			runGitCmd(t, repo, "remote", "set-url", "origin", "https://github.com/unrelated/project.git")
			got = svc.GetProjectDefaultBranch(repo)
			if got.Identity != ProjectDefaultUnknown || got.FallbackBranch != "" {
				t.Fatalf("redirected cache leaked to a different origin: %+v", got)
			}
		})
	}
}

func TestProjectDefaultBranchLegacyOverrideMigration(t *testing.T) {
	repo := defaultBranchTestRepo(t, "Fallback")
	runGitCmd(t, repo, "remote", "add", "origin", "https://github.com/factory/project.git")
	svc := NewRepositorySettingsService()
	old := RepoPersonalConfig{LocalOnlyMode: true, DefaultBranch: ProjectDefaultBranchPreference{
		ManualBranch: "Fallback", AutomaticBranch: "RemoteDefault", AutomaticOrigin: "factory/project",
	}}
	if saved := svc.WriteRepoPersonalConfig(repo, old); !saved.Success {
		t.Fatal(saved.Error)
	}
	got := svc.GetProjectDefaultBranch(repo)
	if got.EffectiveBranch != "RemoteDefault" || got.Source != ProjectDefaultSourceGitHub || got.FallbackBranch != "Fallback" {
		t.Fatalf("legacy override still active: %+v", got)
	}
	migrated := svc.ReadRepoPersonalConfig(repo)
	if migrated.DefaultBranch.ManualBranch != "" || !migrated.DefaultBranch.FallbackBound || !migrated.LocalOnlyMode {
		t.Fatalf("bad migration: %+v", migrated)
	}
	runGitCmd(t, repo, "remote", "set-url", "origin", "ssh://git@github.com/Factory/Project.git")
	installFakeGh(t, "#!/bin/sh\nexit 1\n")
	got = svc.RefreshProjectDefaultBranch(repo)
	if got.EffectiveBranch != "RemoteDefault" || got.FallbackBranch != "Fallback" {
		t.Fatalf("equivalent origin lost preference: %+v", got)
	}
	runGitCmd(t, repo, "remote", "set-url", "origin", "https://github.com/factory/other.git")
	got = svc.GetProjectDefaultBranch(repo)
	if got.Identity != ProjectDefaultUnknown || got.FallbackBranch != "" {
		t.Fatalf("origin inherited preferences: %+v", got)
	}
}

func TestProjectDefaultBranchUnavailableFallbackRetainsName(t *testing.T) {
	repo := defaultBranchTestRepo(t, "Gone")
	svc := NewRepositorySettingsService()
	if saved := svc.SetProjectDefaultBranch(repo, "Gone", ""); !saved.Success {
		t.Fatal(saved.Error)
	}
	runGitCmd(t, repo, "branch", "-D", "Gone")
	got := NewRepositorySettingsService().GetProjectDefaultBranch(repo)
	if got.Identity != ProjectDefaultUnknown || got.Source != ProjectDefaultSourceNone || got.FallbackBranch != "Gone" || got.FallbackStatus != ProjectDefaultFallbackUnavailable {
		t.Fatalf("missing fallback not retained: %+v", got)
	}
	if cleared := svc.ClearProjectDefaultFallback(repo, ""); !cleared.Success {
		t.Fatal(cleared.Error)
	}
	if got := svc.GetProjectDefaultBranch(repo); got.FallbackBranch != "" {
		t.Fatalf("cannot clear missing fallback: %+v", got)
	}
}

func TestProjectDefaultBranchRejectsStaleOriginConfirmation(t *testing.T) {
	repo := defaultBranchTestRepo(t, "Fallback")
	svc := NewRepositorySettingsService()
	prompt := svc.GetProjectDefaultBranch(repo)
	runGitCmd(t, repo, "remote", "add", "origin", "https://github.com/factory/project.git")
	if saved := svc.SetProjectDefaultBranch(repo, "Fallback", prompt.OriginIdentity); saved.Success {
		t.Fatal("applied stale selection to new origin")
	}
	if saved := svc.SetProjectDefaultBranch(repo, "Fallback", testProjectDefaultOrigin(repo)); !saved.Success {
		t.Fatal(saved.Error)
	}
	if cleared := svc.ClearProjectDefaultFallback(repo, prompt.OriginIdentity); cleared.Success {
		t.Fatal("stale clear removed new origin's fallback")
	}
	if got := svc.GetProjectDefaultBranch(repo); got.FallbackBranch != "Fallback" {
		t.Fatalf("stale mutation changed preference: %+v", got)
	}
}
