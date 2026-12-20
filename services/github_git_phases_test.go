package services

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

// The HTTP fixture replaces GitHub, while Git operates on disposable repositories.
func TestGitHubCreateGitPhases(t *testing.T) {
	root := t.TempDir()
	global := filepath.Join(root, "config")
	t.Setenv("GIT_CONFIG_GLOBAL", global)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	t.Setenv("GIT_CONFIG_COUNT", "0")
	t.Setenv("GIT_CONFIG_PARAMETERS", "")
	var creates atomic.Int32
	service := useTestGitHub(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/user" && r.Method == http.MethodGet {
			fmt.Fprint(w, `{"login":"fixture"}`)
			return
		}
		if r.Method != http.MethodPost || (r.URL.Path != "/user/repos" && r.URL.Path != "/orgs/team/repos") {
			t.Errorf("unexpected request %s %s", r.Method, r.URL)
			http.NotFound(w, r)
			return
		}
		creates.Add(1)
		var options struct {
			Name    string `json:"name"`
			Private bool   `json:"private"`
			Init    bool   `json:"auto_init"`
		}
		if err := json.NewDecoder(r.Body).Decode(&options); err != nil {
			t.Error(err)
			http.Error(w, "", http.StatusBadRequest)
			return
		}
		if options.Name == "rejected" {
			http.Error(w, "validation failed", http.StatusUnprocessableEntity)
			return
		}
		owner := "fixture"
		if r.URL.Path == "/orgs/team/repos" {
			owner = "team"
		}
		fullName := owner + "/" + options.Name
		fmt.Fprintf(w, `{"name":%q,"full_name":%q,"clone_url":%q,"private":%t}`, options.Name, fullName, "https://github.com/"+fullName+".git", options.Private)
	})

	runner := NewCommandRunner()
	dest := filepath.Join(root, "remote.git")
	for _, args := range [][]string{
		{"init", "--bare", "--initial-branch=fixture-main", dest},
		{"config", "--global", "user.name", "Fixture"},
		{"config", "--global", "user.email", "fixture@example.invalid"},
		{"config", "--global", "init.defaultBranch", "fixture-main"},
		{"config", "--global", "url." + filepath.ToSlash(dest) + ".insteadOf", "https://github.com/team/ready.git"},
		{"config", "--global", "--add", "url." + filepath.ToSlash(dest) + ".insteadOf", "https://github.com/fixture/ready.git"},
		{"config", "--global", "--add", "url." + filepath.ToSlash(dest) + ".insteadOf", "https://github.com/mona-cat_octo/ready.git"},
		{"config", "--global", "url." + filepath.ToSlash(filepath.Join(root, "missing.git")) + ".insteadOf", "https://github.com/team/missing.git"},
	} {
		if result := runner.RunGit(root, args...); !result.Success {
			t.Fatal(result.Stderr)
		}
	}
	configBefore, _ := os.ReadFile(global)
	source := filepath.Join(root, "source")
	runGitCmd(t, root, "init", source)

	if got := service.RepoCreateFromLocal(source, "ready", "", true, "team"); got.Success || creates.Load() != 0 {
		t.Fatal("an empty project reached GitHub")
	}
	runGitCmd(t, source, "commit", "--allow-empty", "-m", "fixture")
	unsaved := filepath.Join(source, "unsaved.txt")
	if err := os.WriteFile(unsaved, []byte("unsaved"), 0600); err != nil {
		t.Fatal(err)
	}
	if got := service.RepoCreateFromLocal(source, "ready", "", true, "team"); got.Success || creates.Load() != 0 {
		t.Fatal("a project with unsaved changes reached GitHub")
	}
	if err := os.Remove(unsaved); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, source, "switch", "--detach")
	if got := service.RepoCreateFromLocal(source, "ready", "", true, "team"); got.Success || creates.Load() != 0 {
		t.Fatal("a detached project reached GitHub")
	}
	runGitCmd(t, source, "switch", "fixture-main")
	got := service.RepoCreateFromLocal(source, "ready", "description", true, "team")
	if !got.Success || got.Repo.FullName != "team/ready" || !got.Repo.Private {
		t.Fatalf("unexpected publish result %+v", got)
	}
	if runner.RunGit(source, "rev-parse", "--verify", "@{upstream}").Success || runGitOutput(t, dest, "for-each-ref") != "" {
		t.Fatal("cloud setup published without confirming Sync")
	}
	progress := NewProgressService(newTestIntegrationService(t))
	if result := progress.syncCurrentBranch(source, "first"); !result.Success || revParse(t, dest, "fixture-main") != revParse(t, source, "HEAD") {
		t.Fatalf("explicit Sync did not publish the saved branch: %+v", result)
	}
	if upstream := runner.RunGit(source, "rev-parse", "--abbrev-ref", "@{upstream}"); !upstream.Success || strings.TrimSpace(upstream.Stdout) != "origin/fixture-main" {
		t.Fatalf("unexpected upstream %+v", upstream)
	}
	if second := service.RepoCreateFromLocal(source, "ready", "", true, "team"); second.Success || creates.Load() != 1 {
		t.Fatal("an already connected project tried to create a new repository")
	}

	failed := filepath.Join(root, "failed")
	runGitCmd(t, root, "clone", source, failed)
	runGitCmd(t, failed, "remote", "remove", "origin")
	if result := service.RepoCreateFromLocal(failed, "missing", "", true, "team"); !result.Success || result.Repo.FullName != "team/missing" {
		t.Fatalf("setup tried to publish %+v", result)
	}
	if result := progress.syncCurrentBranch(failed, "missing"); result.Success {
		t.Fatal("Sync reported success with an unreachable remote")
	}
	if remote := runner.RunGit(failed, "config", "--get", "remote.origin.url"); strings.TrimSpace(remote.Stdout) != "https://github.com/team/missing.git" {
		t.Fatalf("publication lost origin %+v", remote)
	}

	locallyInitialized := service.RepoCreate(GitHubRepoCreateOptions{Name: "new-repo", Clone: true, ClonePath: t.TempDir()})
	if !locallyInitialized.Success || strings.TrimSpace(runner.RunGit(locallyInitialized.CloneDir, "symbolic-ref", "--short", "HEAD").Stdout) != "fixture-main" {
		t.Fatalf("new local repository did not keep Git's configured default %+v", locallyInitialized)
	}
	clone := service.RepoCreate(GitHubRepoCreateOptions{Name: "fixture/ready", Clone: true, ClonePath: t.TempDir(), AddReadme: true})
	if !clone.Success || !runner.RunGit(clone.CloneDir, "rev-parse", "HEAD").Success {
		t.Fatalf("Git clone did not produce a working copy %+v", clone)
	}
	managed := service.RepoClone("mona-cat_octo/ready", t.TempDir(), true)
	if !managed.Success || revParse(t, managed.CloneDir, "HEAD") != revParse(t, source, "HEAD") {
		t.Fatal("could not clone a repository owned by a managed GitHub user")
	}

	bare := filepath.Join(root, "bare.git")
	runGitCmd(t, root, "clone", "--bare", source, bare)
	runGitCmd(t, bare, "remote", "remove", "origin")
	runGitCmd(t, bare, "tag", "fixture-tag")
	beforeBare := creates.Load()
	if result := service.RepoCreateFromLocal(bare, "ready", "", false, ""); result.Success || creates.Load() != beforeBare || runner.RunGit(dest, "show-ref", "--verify", "refs/tags/fixture-tag").Success {
		t.Fatalf("bare repository reached GitHub %+v", result)
	}

	parent := t.TempDir()
	if result := service.RepoCreate(GitHubRepoCreateOptions{Name: "rejected", Clone: true, ClonePath: parent}); result.Success {
		t.Fatalf("failed API reported success %+v", result)
	}
	if entries, _ := os.ReadDir(parent); len(entries) != 0 {
		t.Fatal("local setup ran after API failure")
	}
	after, _ := os.ReadFile(global)
	if string(after) != string(configBefore) {
		t.Fatal("publish changed global Git configuration")
	}
}
