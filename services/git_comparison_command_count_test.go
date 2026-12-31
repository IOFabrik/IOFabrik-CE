package services

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type comparisonLoad struct {
	name    string
	acd     bool
	request FileComparisonRequest
	prepare func(*testing.T) (repo string)
	limit   int
}

// Each case opens one comparison the way the viewers do: start monitoring, then
// capture. Every Git command starts at least one process, which is slow on Windows.
// Each limit is the measured number. Lower it when a comparison needs fewer. The
// files are larger than an LFS pointer, as real projects are: Git reads smaller ones twice more.
func comparisonLoads() []comparisonLoad {
	saved := func(t *testing.T, attributes string) string {
		t.Helper()
		repo := createTestRepo(t)
		t.Cleanup(func() { cleanupTestRepo(t, repo) })
		if attributes != "" {
			if !NewCommandRunner().RunGit(repo, "lfs", "version").Success {
				t.Skip("git-lfs is required to save the project in LFS")
			}
			runGitCmd(t, repo, "lfs", "install", "--local")
			writeComparisonFile(t, repo, ".gitattributes", attributes)
		}
		writeComparisonFile(t, repo, "Plant.L5X", strings.Repeat("previous\n", 400))
		runGitCmd(t, repo, "add", ".")
		runGitCmd(t, repo, "commit", "-m", "Saved project")
		return repo
	}
	edited := func(t *testing.T, attributes string) string {
		repo := saved(t, attributes)
		writeComparisonFile(t, repo, "Plant.L5X", strings.Repeat("current\n", 400))
		return repo
	}
	working := FileComparisonRequest{Kind: "working", Path: "Plant.L5X", Status: "modified"}
	return []comparisonLoad{
		{"L5X unsaved change", false, working, func(t *testing.T) string { return edited(t, "") }, 8},
		// The same limit: other files of the project must not matter.
		{"L5X unsaved change among other changes", false, working, func(t *testing.T) string {
			repo := edited(t, "")
			for i := range 6 {
				writeComparisonFile(t, repo, fmt.Sprintf("Before%d.L5X", i), strings.Repeat(fmt.Sprintln("station", i), 400))
			}
			runGitCmd(t, repo, "add", "Before*")
			runGitCmd(t, repo, "commit", "-m", "Other files")
			for i := range 6 {
				if err := os.Rename(filepath.Join(repo, fmt.Sprintf("Before%d.L5X", i)), filepath.Join(repo, fmt.Sprintf("After%d.L5X", i))); err != nil {
					t.Fatal(err)
				}
			}
			return repo
		}, 8},
		{"L5X unsaved change in LFS", false, working, func(t *testing.T) string {
			return edited(t, "*.L5X filter=lfs diff=lfs merge=lfs -text\n")
		}, 8},
		{"L5X new file", false, FileComparisonRequest{Kind: "working", Path: "New.L5X", Status: "added"}, func(t *testing.T) string {
			repo := saved(t, "")
			writeComparisonFile(t, repo, "New.L5X", strings.Repeat("current\n", 400))
			return repo
		}, 23},
		{"L5X saved version", false, FileComparisonRequest{Kind: "commit", Path: "Plant.L5X", Status: "modified", NewRef: "HEAD"}, func(t *testing.T) string {
			repo := edited(t, "")
			runGitCmd(t, repo, "commit", "-am", "Second version")
			return repo
		}, 8},
		{"ACD unsaved change", true, FileComparisonRequest{Kind: "working", Path: browseACD, Status: "modified"}, func(t *testing.T) string {
			repo, _ := modifiedACDSnapshotFixture(t)
			return repo
		}, 27},
		// The same limit: the number of changed preview files must not matter.
		{"ACD unsaved change with added, removed and renamed files", true, FileComparisonRequest{Kind: "working", Path: browseACD, Status: "modified"}, func(t *testing.T) string {
			repo, _ := changedPreviewFilesFixture(t, 6)
			return repo
		}, 27},
		{"ACD saved version", true, FileComparisonRequest{Kind: "commit", Path: browseACD, Status: "modified", NewRef: "HEAD"}, func(t *testing.T) string {
			repo, _ := modifiedACDSnapshotFixture(t)
			runGitCmd(t, repo, "add", ".")
			runGitCmd(t, repo, "commit", "-m", "Second version")
			return repo
		}, 26},
	}
}

func (load comparisonLoad) capture(t *testing.T, git *GitService, repo string, request FileComparisonRequest, afterRead func()) (identity string, baseline *ComparisonWatchBaseline, failed bool) {
	t.Helper()
	if load.acd {
		got := git.captureACDComparison(t.Context(), repo, request, afterRead)
		return got.Identity, got.WatchBaseline, got.HasError
	}
	got := git.captureFileComparison(t.Context(), repo, request, afterRead)
	return got.Identity, got.WatchBaseline, got.HasError
}

// Open one comparison with monitoring and return the Git commands that it started.
func (load comparisonLoad) commands(t *testing.T, repo string) []string {
	t.Helper()
	// After a file is written again with the same content, the first Git diff updates
	// the index. The watch sees that and checks once more. Update it here instead.
	runGitCmd(t, repo, "status")
	git, watcher := comparisonWatchACDServices(t)
	trace := filepath.Join(t.TempDir(), "git-trace")
	t.Setenv("GIT_TRACE", trace)
	request := comparisonWatchAcquireACD(t, watcher, repo, load.request)
	_, baseline, failed := load.capture(t, git, repo, request, nil)
	data, err := os.ReadFile(trace)
	if err != nil {
		t.Fatal(err)
	}
	if failed || baseline == nil {
		t.Fatal("expected a monitored comparison")
	}
	var commands []string
	for _, line := range strings.Split(string(data), "\n") {
		if _, command, ok := strings.Cut(line, "trace: built-in: "); ok {
			commands = append(commands, command)
		}
	}
	// The baseline comes from the captured bytes. A full check must agree with it.
	if state := watcher.CheckComparisonWatch(t.Context(), request.WatchLeaseID); state.State != "watching" || state.Changed {
		t.Fatalf("an unchanged comparison is reported as changed: %+v", state)
	}
	return commands
}

func TestComparisonGitCommandCount(t *testing.T) {
	for _, load := range comparisonLoads() {
		t.Run(load.name, func(t *testing.T) {
			commands := load.commands(t, load.prepare(t))
			if len(commands) > load.limit {
				t.Errorf("one comparison started %d Git commands, limit %d:\n%s", len(commands), load.limit, strings.Join(commands, "\n"))
			}
		})
	}
}

// Native notifications are removed, so only the checks inside the capture can
// see the change. A start from an older native event must give the same answer.
func TestComparisonRejectsChangesWhileLoading(t *testing.T) {
	commit := func(t *testing.T, repo string) { runGitCmd(t, repo, "commit", "--allow-empty", "-m", "Later version") }
	changes := []struct {
		name  string
		apply func(*testing.T, string)
	}{
		{"HEAD", commit},
		{"branch", func(t *testing.T, repo string) { runGitCmd(t, repo, "switch", "-c", "other") }},
		{"replacement ref", func(t *testing.T, repo string) {
			runGitCmd(t, repo, "replace", "HEAD", strings.TrimSpace(actionGit(t, repo, "commit-tree", "HEAD^{tree}", "-m", "Replacement")))
		}},
		{"configuration", func(t *testing.T, repo string) { runGitCmd(t, repo, "config", "core.autocrlf", "input") }},
		{"attributes", func(t *testing.T, repo string) {
			writeComparisonFile(t, repo, ".git/info/attributes", "*.L5X text eol=crlf\n*.ACD -text\n")
		}},
	}
	for _, load := range comparisonLoads() {
		for _, change := range changes {
			for _, earlier := range []string{"fresh", "after an event"} {
				t.Run(load.name+"/"+change.name+"/"+earlier, func(t *testing.T) {
					repo := load.prepare(t)
					git, watcher := comparisonWatchACDServices(t)
					request := comparisonWatchAcquireACD(t, watcher, repo, load.request)
					watcher.mu.Lock()
					lease := watcher.comparisonWatches[request.WatchLeaseID]
					watcher.mu.Unlock()
					for _, name := range lease.watcher.WatchList() {
						if err := lease.watcher.Remove(name); err != nil {
							t.Fatal(err)
						}
					}
					if earlier != "fresh" {
						watcher.mu.Lock()
						lease.revision++
						watcher.mu.Unlock()
					}
					identity, baseline, failed := load.capture(t, git, repo, request, func() {
						for _, name := range lease.watcher.WatchList() {
							_ = lease.watcher.Remove(name)
						}
						change.apply(t, repo)
					})
					if !failed || baseline != nil || identity != "" {
						t.Fatal("published a comparison that changed while it loaded")
					}
				})
			}
		}
	}
}

func TestComparisonRejectsFileEditWithRestoredTimeWhileLoading(t *testing.T) {
	for _, load := range comparisonLoads() {
		if load.request.Kind != "working" {
			continue
		}
		t.Run(load.name, func(t *testing.T) {
			repo := load.prepare(t)
			git, watcher := comparisonWatchACDServices(t)
			request := comparisonWatchAcquireACD(t, watcher, repo, load.request)
			watcher.mu.Lock()
			lease := watcher.comparisonWatches[request.WatchLeaseID]
			watcher.mu.Unlock()
			file := filepath.Join(repo, filepath.FromSlash(request.Path))
			before, err := os.Stat(file)
			if err != nil {
				t.Fatal(err)
			}
			if err := lease.watcher.Remove(filepath.Dir(file)); err != nil {
				t.Fatal(err)
			}
			_, baseline, failed := load.capture(t, git, repo, request, func() {
				data, err := os.ReadFile(file)
				if err != nil {
					t.Fatal(err)
				}
				data[0] ^= 1
				if err := os.WriteFile(file, data, before.Mode()); err != nil {
					t.Fatal(err)
				}
				if err := os.Chtimes(file, before.ModTime(), before.ModTime()); err != nil {
					t.Fatal(err)
				}
			})
			if !failed || baseline != nil {
				t.Fatal("published bytes that no longer match the file")
			}
		})
	}
}
