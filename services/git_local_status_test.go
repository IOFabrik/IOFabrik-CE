package services

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLocalStatusUsesOnlyLocalCommands(t *testing.T) {
	for _, test := range []struct {
		name       string
		restricted bool
		wantAhead  int
	}{
		{name: "cached upstream", wantAhead: 1},
		{name: "restricted upstream", restricted: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			repo := createSaveTestRepo(t)
			defer cleanupTestRepo(t, repo)
			remote := createBareRemoteAndLink(t, repo)
			defer os.RemoveAll(remote)
			const branch = "feature/local-status"
			runGitCmd(t, repo, "checkout", "-b", branch)
			file := filepath.Join(repo, "control.txt")
			if err := os.WriteFile(file, []byte("initial"), 0644); err != nil {
				t.Fatal(err)
			}
			runGitCmd(t, repo, "add", "control.txt")
			runGitCmd(t, repo, "commit", "-m", "initial")
			runGitCmd(t, repo, "push", "-u", "origin", branch)
			runGitCmd(t, repo, "commit", "--allow-empty", "-m", "local work")
			if test.restricted {
				runGitCmd(t, repo, "config", "remote.origin.fetch", "+refs/heads/main:refs/remotes/origin/main")
				runGitCmd(t, repo, "update-ref", "-d", "refs/remotes/origin/"+branch)
				if out := runGitOutput(t, repo, "for-each-ref", "--format=%(upstream:short)", "refs/heads/"+branch); strings.TrimSpace(out) != "" {
					t.Fatalf("expected missing remote-tracking ref, got upstream %q", out)
				}
			}
			if err := os.WriteFile(file, []byte("unsaved changes"), 0644); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(repo, "draft.txt"), []byte("new file"), 0644); err != nil {
				t.Fatal(err)
			}

			trace := filepath.Join(t.TempDir(), "git-trace.jsonl")
			t.Setenv("GIT_TRACE2_EVENT", trace)
			status := NewGitService().LocalStatus(repo)
			if status.HasError || status.Branch != branch || !status.HasUpstream || !status.HasChanges {
				t.Fatalf("expected current local branch and changes with configured upstream, got %+v", status)
			}
			if status.Ahead != test.wantAhead || status.Behind != 0 || status.TotalLocalCommits != 0 {
				t.Fatalf("unexpected upstream counts: %+v", status)
			}
			changes := map[string]string{}
			for _, file := range status.ChangedFiles {
				changes[file.Path] = file.Status
			}
			if len(changes) != 2 || changes["control.txt"] != "modified" || changes["draft.txt"] != "untracked" {
				t.Fatalf("unexpected local changes: %+v", status.ChangedFiles)
			}

			data, err := os.ReadFile(trace)
			if err != nil {
				t.Fatal(err)
			}
			starts := 0
			for _, line := range strings.Split(strings.TrimSpace(string(data)), "\n") {
				var event struct {
					Event string   `json:"event"`
					Argv  []string `json:"argv"`
				}
				if err := json.Unmarshal([]byte(line), &event); err != nil {
					t.Fatal(err)
				}
				if event.Event != "start" || len(event.Argv) < 2 {
					continue
				}
				starts++
				args := event.Argv[1:]
				for len(args) > 0 {
					if len(args) >= 2 && args[0] == "-c" {
						args = args[2:]
						continue
					}
					if strings.HasPrefix(args[0], "--config-env=") {
						args = args[1:]
						continue
					}
					break
				}
				if len(args) == 0 {
					t.Fatal("missing Git subcommand")
				}
				switch args[0] {
				case "branch", "remote", "status", "rev-list", "rev-parse", "config", "diff", "ls-files", "ls-tree", "hash-object", "symbolic-ref", "show-ref", "cat-file", "check-attr", "for-each-ref":
				default:
					t.Fatalf("LocalStatus started a command outside local status queries: %q", event.Argv)
				}
			}
			if starts == 0 {
				t.Fatal("expected trace evidence of local status commands")
			}
		})
	}
}
