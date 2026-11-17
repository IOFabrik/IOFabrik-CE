package services

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestComparisonCaptureRejectsLateConversionPolicy(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix marker filter fixture")
	}
	for _, surface := range []string{"file", "ACD"} {
		for _, change := range []string{"driver", "attribute-driver", "include", "builtin-attribute"} {
			t.Run(surface+"/"+change, func(t *testing.T) {
				repo, name := createTestRepo(t), "Controller.L5X"
				t.Cleanup(func() { cleanupTestRepo(t, repo) })
				if surface == "ACD" {
					var preview string
					repo, preview = acdComparisonFixture(t)
					name = browseACD
					updateACDComparisonFixture(t, repo, preview, "current")
				} else {
					writeComparisonFile(t, repo, name, "previous\n")
				}
				attributes := name + " filter=reviewlate\n"
				if change == "attribute-driver" || change == "builtin-attribute" {
					attributes = name + " text eol=lf\n"
				}
				writeComparisonFile(t, repo, ".gitattributes", attributes)
				include := filepath.Join(t.TempDir(), "included-config")
				if change == "include" {
					if err := os.WriteFile(include, []byte("[filter \"reviewlate\"]\n required = false\n"), 0600); err != nil {
						t.Fatal(err)
					}
					runGitCmd(t, repo, "config", "include.path", include)
				}
				runGitCmd(t, repo, "add", ".")
				runGitCmd(t, repo, "commit", "-m", "Controlled initial conversion policy")
				if surface == "file" {
					writeComparisonFile(t, repo, name, "current\n")
				}
				if change == "builtin-attribute" {
					writeComparisonFile(t, repo, ".gitattributes", attributes+"# pending policy\n")
				}
				dir := t.TempDir()
				marker, filter := filepath.Join(dir, "ran"), filepath.Join(dir, "clean")
				t.Setenv("IOFABRIK_POLICY_FILTER_MARKER", marker)
				if err := os.WriteFile(filter, []byte("#!/bin/sh\nprintf x >> \"$IOFABRIK_POLICY_FILTER_MARKER\"\ncat\n"), 0700); err != nil {
					t.Fatal(err)
				}
				changed := false
				afterRead := func() {
					changed = true
					switch change {
					case "include":
						runGitCmd(t, repo, "config", "--file", include, "filter.reviewlate.clean", filter)
					case "builtin-attribute":
						writeComparisonFile(t, repo, ".gitattributes", name+" text eol=crlf\n")
					default:
						if change == "attribute-driver" {
							writeComparisonFile(t, repo, ".gitattributes", name+" filter=reviewlate\n")
						}
						runGitCmd(t, repo, "config", "filter.reviewlate.clean", filter)
					}
				}
				svc := NewGitService()
				if surface == "file" {
					got := svc.captureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: name}, afterRead)
					if !changed || !got.HasError || got.Identity != "" || got.OldRevision.Content != "" || got.NewRevision.Content != "" {
						t.Error("changed conversion policy published a file capture")
					}
				} else {
					got := svc.captureACDComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: name}, afterRead)
					if !changed || !got.HasError || got.Identity != "" || len(got.OldRevision.Files) != 0 || len(got.NewRevision.Files) != 0 || len(got.FileDiffs) != 0 {
						t.Error("changed conversion policy published project bytes")
					}
				}
				if data, err := os.ReadFile(marker); err == nil && len(data) > 0 {
					t.Fatal("late configuration executed an external filter")
				} else if err != nil && !os.IsNotExist(err) {
					t.Fatal(err)
				}
			})
		}
	}
}

func TestComparisonReadCannotLoadDriverAddedAtCommandBoundary(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix controlled Git wrapper")
	}
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	writeComparisonFile(t, repo, ".gitattributes", "Controller.L5X filter=reviewlate\n")
	writeComparisonFile(t, repo, "Controller.L5X", "previous\n")
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Controlled unconfigured driver")
	writeComparisonFile(t, repo, "Controller.L5X", "current\n")
	dir := t.TempDir()
	wrapper, filter, marker, changed := filepath.Join(dir, "git"), filepath.Join(dir, "clean"), filepath.Join(dir, "ran"), filepath.Join(dir, "changed")
	if err := os.WriteFile(filter, []byte("#!/bin/sh\nprintf x >> \"$IOFABRIK_POLICY_FILTER_MARKER\"\ncat\n"), 0700); err != nil {
		t.Fatal(err)
	}
	realGit := GitPath()
	for key, value := range map[string]string{"IOFABRIK_POLICY_REAL_GIT": realGit, "IOFABRIK_POLICY_REAL_DIR": filepath.Join(repo, ".git"), "IOFABRIK_POLICY_FILTER": filter, "IOFABRIK_POLICY_FILTER_MARKER": marker, "IOFABRIK_POLICY_CHANGED": changed} {
		t.Setenv(key, value)
	}
	script := `#!/bin/sh
inspect() {
 while :; do case "$1" in -c) shift 2;; --config-env=*) shift;; *) break;; esac; done
 if [ "$1" = diff ] && [ ! -f "$IOFABRIK_POLICY_CHANGED" ]; then
  touch "$IOFABRIK_POLICY_CHANGED"
  "$IOFABRIK_POLICY_REAL_GIT" --git-dir="$IOFABRIK_POLICY_REAL_DIR" config --local filter.reviewlate.clean "$IOFABRIK_POLICY_FILTER" || exit 92
 fi
}
inspect "$@"
exec "$IOFABRIK_POLICY_REAL_GIT" "$@"
`
	if err := os.WriteFile(wrapper, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	resolveMu.Lock()
	resolvedGit = wrapper
	resolveMu.Unlock()
	t.Cleanup(RefreshCLIPaths)
	got := NewGitService().CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "Controller.L5X"})
	if _, err := os.Stat(changed); err != nil {
		t.Fatal("controlled command-boundary race did not run")
	}
	if !got.HasError || got.Identity != "" {
		t.Error("command-boundary policy change published a capture")
	}
	if data, err := os.ReadFile(marker); err == nil && len(data) > 0 {
		t.Fatal("filter-capable read loaded late live driver configuration")
	} else if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
}

func TestComparisonWorkingGitlinksAreExplicitlyUnavailable(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix controlled submodule filter fixture")
	}
	sub := createTestRepo(t)
	defer cleanupTestRepo(t, sub)
	writeComparisonFile(t, sub, "nested.txt", "saved\n")
	runGitCmd(t, sub, "add", ".")
	runGitCmd(t, sub, "commit", "-m", "Controlled submodule source")
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	writeComparisonFile(t, repo, "Controller.L5X", "saved\n")
	runGitCmd(t, repo, "-c", "protocol.file.allow=always", "submodule", "add", sub, "Nested")
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Controlled parent source")
	ref := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	child := filepath.Join(repo, "Nested")
	dir := t.TempDir()
	filter, marker := filepath.Join(dir, "clean"), filepath.Join(dir, "ran")
	t.Setenv("IOFABRIK_POLICY_FILTER_MARKER", marker)
	if err := os.WriteFile(filter, []byte("#!/bin/sh\nprintf x >> \"$IOFABRIK_POLICY_FILTER_MARKER\"\ncat\n"), 0700); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, child, "config", "filter.nested.clean", filter)
	writeComparisonFile(t, child, ".gitattributes", "nested.txt filter=nested\n")
	writeComparisonFile(t, child, "nested.txt", "changed nested source\n")
	svc := NewGitService()
	status := svc.LocalStatus(repo)
	got := svc.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "Controller.L5X"})
	if !status.HasError || !got.HasError || got.Identity != "" {
		t.Error("working scope hid or inspected an unsupported nested worktree")
	}
	if data, err := os.ReadFile(marker); err == nil && len(data) > 0 {
		t.Fatal("working comparison started a child filter")
	} else if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	historical := svc.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "refs", Path: "Controller.L5X", OldRef: ref, NewRef: ref})
	if historical.HasError || historical.OldRevision.Content != "saved\n" || historical.NewRevision.Content != "saved\n" {
		t.Fatal("unsupported nested worktree discarded immutable top-level tree evidence")
	}
	writeComparisonFile(t, sub, "nested.txt", "new submodule commit\n")
	runGitCmd(t, sub, "add", ".")
	runGitCmd(t, sub, "commit", "-m", "Controlled second nested commit")
	nextChild := strings.TrimSpace(actionGit(t, sub, "rev-parse", "HEAD"))
	runGitCmd(t, repo, "update-index", "--cacheinfo", "160000,"+nextChild+",Nested")
	runGitCmd(t, repo, "commit", "-m", "Controlled immutable gitlink update")
	nextParent := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	if !strings.Contains(actionGit(t, repo, "diff", "--name-status", ref, nextParent, "--"), "Nested") {
		t.Fatal("ordinary Git did not establish immutable gitlink update")
	}
	if err := os.Remove(marker); err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	updated := svc.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "refs", Path: "Controller.L5X", OldRef: ref, NewRef: nextParent})
	found := false
	for _, file := range updated.Files {
		if file.Path == "Nested" && file.Status == "modified" {
			found = true
		}
	}
	if updated.HasError || !found {
		t.Fatal("private view hid authoritative immutable gitlink metadata")
	}
	if data, err := os.ReadFile(marker); err == nil && len(data) > 0 {
		t.Fatal("immutable parent metadata invoked a child filter")
	}

}
