package services

import (
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
)

// A comparison without monitoring always asks Git. The direct one must show the
// same, and must leave the cases to Git that it cannot decide on its own.
func TestDirectComparisonAgreesWithGit(t *testing.T) {
	const name = "Line 1/Tänk.L5X"
	before, after := strings.Repeat("previous\n", 400), strings.Repeat("previous\n", 200)+"current\n"+strings.Repeat("previous\n", 200)
	type project struct {
		init          []string
		attributes    string
		before, after string
		prepare       func(t *testing.T, repo string) // Between saving the first version and the change.
		change        func(t *testing.T, repo string) // Instead of writing the new contents.
	}
	config := func(key, value string) func(*testing.T, string) {
		return func(t *testing.T, repo string) { runGitCmd(t, repo, "config", key, value) }
	}
	inFolder := func(repo, name string) string { return filepath.Join(repo, filepath.FromSlash(name)) }
	const lfs = "*.L5X filter=lfs diff=lfs merge=lfs"
	for label, test := range map[string]struct {
		project
		git bool // Git must answer.
	}{
		"text":              {project{before: before, after: after}, false},
		"no change":         {project{before: before, after: before}, false},
		"empty before":      {project{after: after}, false},
		"empty after":       {project{before: before}, false},
		"byte order mark":   {project{before: "\ufeff" + before, after: "\ufeff" + after}, false},
		"zero byte":         {project{before: before + "\x00", after: after + "\x00"}, false},
		"line endings only": {project{before: before, after: strings.ReplaceAll(before, "\n", "\r\n")}, false},
		"core.autocrlf":     {project{before: before, after: after, prepare: config("core.autocrlf", "true")}, false},
		"attributes":        {project{attributes: "*.L5X text eol=crlf", before: before, after: after}, false},
		"attributes not yet saved": {project{before: before, after: after, prepare: func(t *testing.T, repo string) {
			writeComparisonFile(t, repo, "Line 1/.gitattributes", "*.L5X eol=crlf\n")
		}}, false},
		"LFS":                        {project{attributes: lfs + " -text", before: before, after: after}, false},
		"LFS with converted pointer": {project{attributes: lfs, before: before, after: after, prepare: config("core.autocrlf", "true")}, true},
		"LFS in another folder": {project{attributes: lfs + " -text", before: before, after: after, prepare: func(t *testing.T, repo string) {
			if err := os.Rename(filepath.Join(repo, ".git", "lfs"), filepath.Join(repo, ".git", "elsewhere")); err != nil {
				t.Fatal(err)
			}
			runGitCmd(t, repo, "config", "lfs.storage", "elsewhere")
		}}, false},
		"LFS without the saved contents": {project{attributes: lfs + " -text", before: before, after: after, prepare: func(t *testing.T, repo string) {
			if err := os.RemoveAll(filepath.Join(repo, ".git", "lfs", "objects")); err != nil {
				t.Fatal(err)
			}
		}}, true},
		"attributes of other files":  {project{attributes: "*.txt ident working-tree-encoding=UTF-16", before: before, after: after}, false},
		"ident":                      {project{attributes: "*.L5X ident", before: "$Id$\n" + before, after: after}, true},
		"other encoding":             {project{attributes: "*.L5X working-tree-encoding=UTF-16", before: "\xff\xfeA\x00\n\x00", after: "\xff\xfeB\x00\n\x00"}, true},
		"filter that is not present": {project{attributes: "*.L5X filter=other", before: before, after: after}, true},
		"damaged saved version":      {project{before: "\xff\xff\n" + before, after: after}, true},
		"damaged file":               {project{before: before, after: "\xff\xff\n" + after}, true},
		"local attributes for all files": {project{before: before, after: after, prepare: func(t *testing.T, repo string) {
			writeComparisonFile(t, repo, ".git/info/attributes", "* text eol=crlf\n")
		}}, false},
		"diff settings": {project{before: before, after: after, prepare: func(t *testing.T, repo string) {
			runGitCmd(t, repo, "config", "diff.noprefix", "true")
			runGitCmd(t, repo, "config", "diff.context", "0")
			runGitCmd(t, repo, "config", "diff.algorithm", "histogram")
		}}, false},
		"packed":        {project{before: before, after: after, prepare: func(t *testing.T, repo string) { runGitCmd(t, repo, "gc", "--quiet") }}, false},
		"detached HEAD": {project{before: before, after: after, prepare: func(t *testing.T, repo string) { runGitCmd(t, repo, "checkout", "--detach") }}, false},
		"replaced version": {project{before: before, after: after, prepare: func(t *testing.T, repo string) {
			tree := strings.TrimSpace(runGitOutput(t, repo, "rev-parse", "HEAD^{tree}"))
			runGitCmd(t, repo, "replace", "HEAD", strings.TrimSpace(runGitOutput(t, repo, "commit-tree", tree, "-m", "Replacement")))
		}}, true},
		"SHA-256":  {project{init: []string{"--object-format=sha256"}, before: before, after: after}, true},
		"reftable": {project{init: []string{"--ref-format=reftable"}, before: before, after: after}, true},
		"other file has the saved contents": {project{before: before, after: after, change: func(t *testing.T, repo string) {
			writeComparisonFile(t, repo, name, after)
			writeComparisonFile(t, repo, "Copy.L5X", before)
		}}, false},
		"file that Git no longer tracks": {project{before: before, change: func(t *testing.T, repo string) {
			runGitCmd(t, repo, "rm", "--quiet", "--cached", name)
			writeComparisonFile(t, repo, name, after)
			writeComparisonFile(t, repo, "Copy.L5X", before)
		}}, false},
		"unfinished merge": {project{before: before, change: func(t *testing.T, repo string) {
			runGitCmd(t, repo, "checkout", "--quiet", "-b", "other")
			writeComparisonFile(t, repo, name, "other\n"+before)
			runGitCmd(t, repo, "commit", "--quiet", "-am", "Other version")
			runGitCmd(t, repo, "checkout", "--quiet", "-")
			writeComparisonFile(t, repo, name, "current\n"+before)
			runGitCmd(t, repo, "commit", "--quiet", "-am", "Current version")
			if NewCommandRunner().RunGit(repo, "merge", "other").Success {
				t.Fatal("the merge has no conflict")
			}
		}}, false},
		"new file": {project{before: before, change: func(t *testing.T, repo string) {
			writeComparisonFile(t, repo, name, after)
		}, prepare: func(t *testing.T, repo string) {
			runGitCmd(t, repo, "rm", "--quiet", name)
			runGitCmd(t, repo, "commit", "--quiet", "-m", "Removed")
		}}, true},
		"deleted file": {project{before: before, change: func(t *testing.T, repo string) {
			if err := os.Remove(inFolder(repo, name)); err != nil {
				t.Fatal(err)
			}
		}}, true},
		"moved file": {project{before: before, change: func(t *testing.T, repo string) {
			if err := os.Rename(inFolder(repo, name), inFolder(repo, "Moved.L5X")); err != nil {
				t.Fatal(err)
			}
		}}, true},
		"executable": {project{before: before, change: func(t *testing.T, repo string) {
			if err := os.Chmod(inFolder(repo, name), 0o755); err != nil {
				t.Fatal(err)
			}
		}}, false},
	} {
		t.Run(label, func(t *testing.T) {
			repo := createTestRepo(t)
			t.Cleanup(func() { cleanupTestRepo(t, repo) })
			if test.init != nil {
				if err := os.RemoveAll(filepath.Join(repo, ".git")); err != nil {
					t.Fatal(err)
				}
				runGitCmd(t, repo, append([]string{"init", "--quiet"}, test.init...)...)
				runGitCmd(t, repo, "config", "user.name", "Test User")
				runGitCmd(t, repo, "config", "user.email", "test@example.com")
			}
			runGitCmd(t, repo, "config", "core.autocrlf", "false")
			if strings.Contains(test.attributes, "filter=lfs") {
				if !NewCommandRunner().RunGit(repo, "lfs", "version").Success {
					t.Skip("git-lfs is required to save the project in LFS")
				}
				runGitCmd(t, repo, "lfs", "install", "--local")
			}
			if test.attributes != "" {
				writeComparisonFile(t, repo, ".gitattributes", test.attributes+"\n")
			}
			writeComparisonFile(t, repo, name, test.before)
			runGitCmd(t, repo, "add", ".")
			runGitCmd(t, repo, "commit", "--quiet", "-m", "First version")
			if test.prepare != nil {
				test.prepare(t, repo)
			}
			if test.change != nil {
				test.change(t, repo)
			} else {
				writeComparisonFile(t, repo, name, test.after)
			}
			agrees := func(request FileComparisonRequest) {
				t.Helper()
				git, watcher := comparisonWatchACDServices(t)
				want := git.CaptureFileComparison(t.Context(), repo, request)
				request = comparisonWatchAcquireACD(t, watcher, repo, request)
				fence, err := git.comparisonCaptureWatch(t.Context(), repo, request, false)
				if err != nil {
					t.Fatal(err)
				}
				if _, direct := git.captureFileDirectly(t.Context(), repo, request, fence, nil); direct == test.git {
					t.Fatalf("%s: read without Git: %t", request.Kind, direct)
				}
				request = comparisonWatchAcquireACD(t, watcher, repo, request)
				got := git.CaptureFileComparison(t.Context(), repo, request)
				if got.WatchBaseline == nil && !got.HasError && got.OldRevision.State != "unavailable" {
					t.Fatalf("%s: the comparison is not monitored", request.Kind)
				}
				for _, capture := range []*FileComparisonCapture{&got, &want} {
					capture.Identity, capture.Files, capture.WatchBaseline = "", nil, nil
				}
				if !reflect.DeepEqual(got, want) {
					t.Fatalf("%s:\n%+v\nGit gives\n%+v", request.Kind, got, want)
				}
			}
			agrees(FileComparisonRequest{Kind: "working", Path: name, Status: "modified"})
			if runtime.GOOS != "windows" || label != "executable" {
				runGitCmd(t, repo, "add", "--all")
				runGitCmd(t, repo, "commit", "--quiet", "--allow-empty", "-m", "Second version")
				saved := strings.TrimSpace(runGitOutput(t, repo, "rev-parse", "HEAD"))
				agrees(FileComparisonRequest{Kind: "commit", Path: name, Status: "modified", NewRef: saved})
				agrees(FileComparisonRequest{Kind: "refs", Path: name, Status: "modified", OldRef: saved + "~1", NewRef: saved})
			}
		})
	}
}

// Git needs the whole project to find moved files, and refuses when it cannot
// read all of it. A file that stays in place does not depend on the others.
func TestDirectComparisonIgnoresOtherFiles(t *testing.T) {
	for name, prepare := range map[string]func(t *testing.T, repo string){
		"nested project": func(t *testing.T, repo string) {
			head := strings.TrimSpace(runGitOutput(t, repo, "rev-parse", "HEAD"))
			runGitCmd(t, repo, "update-index", "--add", "--cacheinfo", "160000,"+head+",Library")
		},
		"filter of another program": func(t *testing.T, repo string) {
			runGitCmd(t, repo, "config", "filter.other.clean", "false")
			writeComparisonFile(t, repo, ".gitattributes", "*.txt filter=other\n")
			writeComparisonFile(t, repo, "Notes.txt", "notes\n")
		},
	} {
		t.Run(name, func(t *testing.T) {
			load := comparisonLoads()[0]
			repo := load.prepare(t)
			prepare(t, repo)
			git, watcher := comparisonWatchACDServices(t)
			if got := git.CaptureFileComparison(t.Context(), repo, load.request); !got.HasError {
				t.Fatal("Git compares the whole project now, so this case has no use")
			}
			request := comparisonWatchAcquireACD(t, watcher, repo, load.request)
			got := git.CaptureFileComparison(t.Context(), repo, request)
			if got.HasError || got.WatchBaseline == nil || !strings.Contains(got.FileDiff.RawDiff, "\n-previous\n") || !strings.Contains(got.FileDiff.RawDiff, "\n+current\n") {
				t.Fatalf("%+v", got)
			}
			if state := watcher.CheckComparisonWatch(t.Context(), request.WatchLeaseID); state.State != "watching" || state.Changed {
				t.Fatalf("an unchanged comparison is reported as changed: %+v", state)
			}
		})
	}
}
