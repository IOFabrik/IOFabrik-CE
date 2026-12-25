package services

import (
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"iofabrik/internal/acdpair"
)

const changedPreviewFolder = acdpair.ContentRoot + "/Programs/P/Tags"

func changedPreviewFile(kind string, index int) string {
	return fmt.Sprintf("%s/%s/%d.xml", changedPreviewFolder, kind, index)
}

func removePreviewFile(t *testing.T, preview, name string) {
	t.Helper()
	if err := os.Remove(filepath.Join(preview, filepath.FromSlash(name))); err != nil {
		t.Fatal(err)
	}
}

// Build an unsaved ACD change with a verified preview on both sides. Next to the
// modified files, it adds, removes and renames the given number of preview files.
// The folder of the removed files disappears, and Git pairs the staged renames.
func changedPreviewFilesFixture(t *testing.T, count int) (repo, preview string) {
	t.Helper()
	repo, preview = acdComparisonFixture(t)
	body := func(kind string, index int) []byte {
		return []byte(strings.Repeat(fmt.Sprintf("<Tag Name=\"%s_%d\"/>\n", kind, index), 40))
	}
	for i := range count {
		writeActionFile(t, preview, changedPreviewFile("Removed", i), body("Removed", i))
		writeActionFile(t, preview, changedPreviewFile("Before", i), body("Renamed", i))
	}
	updateACDComparisonFixture(t, repo, preview, "A")
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Saved project")
	for i := range count {
		removePreviewFile(t, preview, changedPreviewFile("Before", i))
		writeActionFile(t, preview, changedPreviewFile("After", i), body("Renamed", i))
	}
	if count != 0 {
		runGitCmd(t, repo, "add", ".")
		if err := os.RemoveAll(filepath.Join(preview, filepath.FromSlash(changedPreviewFolder), "Removed")); err != nil {
			t.Fatal(err)
		}
	}
	for i := range count {
		writeActionFile(t, preview, changedPreviewFile("Added", i), body("Added", i))
	}
	updateACDComparisonFixture(t, repo, preview, "B")
	return repo, preview
}

var changedPreviewRequest = FileComparisonRequest{Kind: "working", Path: browseACD, Status: "modified"}

// A damaged preview needs the full discovery, which reads all inputs several
// times. The number of removed files must not multiply that work.
func TestACDFullDiscoveryCommandCountIgnoresRemovedFiles(t *testing.T) {
	count := func(removed int) []string {
		repo, preview := changedPreviewFilesFixture(t, removed)
		writeActionFile(t, preview, acdpair.ContentRoot+"/Logic.st", []byte("not in the manifest"))
		return comparisonLoad{acd: true, request: changedPreviewRequest}.commands(t, repo)
	}
	one, many := count(1), count(6)
	if len(many) > len(one) {
		t.Fatalf("6 removed files started %d Git commands, 1 removed file started %d", len(many), len(one))
	}
}

// Another project that is stored in LFS and deleted needs a check of its possible
// new name. The number of added preview files must not multiply that check.
func TestACDCommandCountIgnoresAddedFilesNextToDeletedLFSProject(t *testing.T) {
	count := func(changed int) []string {
		repo, preview := changedPreviewFilesFixture(t, 0)
		payload := acdpair.HashBytes([]byte("Another project"))
		writeComparisonFile(t, repo, "Other.ACD", fmt.Sprintf("version https://git-lfs.github.com/spec/v1\noid sha256:%s\nsize %d\n", payload.SHA256, payload.SizeBytes))
		runGitCmd(t, repo, "add", "Other.ACD")
		runGitCmd(t, repo, "commit", "-m", "Another project")
		removePreviewFile(t, repo, "Other.ACD")
		for i := range changed {
			writeActionFile(t, preview, changedPreviewFile("Added", i), []byte("<Tag/>"))
		}
		updateACDComparisonFixture(t, repo, preview, "C")
		return comparisonLoad{acd: true, request: changedPreviewRequest}.commands(t, repo)
	}
	one, many := count(1), count(6)
	if len(many) > len(one) {
		t.Fatalf("6 added files started %d Git commands, 1 added file started %d", len(many), len(one))
	}
}

// The short capture must return the same review as a capture without monitoring.
func TestACDSnapshotReturnsAddedAndRemovedFiles(t *testing.T) {
	repo, _ := changedPreviewFilesFixture(t, 2)
	git, watcher := comparisonWatchACDServices(t)
	want := git.CaptureACDComparison(t.Context(), repo, changedPreviewRequest)
	got := git.CaptureACDComparison(t.Context(), repo, comparisonWatchAcquireACD(t, watcher, repo, changedPreviewRequest))
	comparisonWatchAssertACDBaseline(t, watcher, got)
	got.WatchBaseline = nil
	if !reflect.DeepEqual(want, got) {
		t.Fatal("watched and general capture differ")
	}
	statuses := map[string]int{}
	for _, diff := range got.FileDiffs {
		statuses[diff.File.Status]++
		if diff.File.Status == "deleted" && (diff.OldRevision.State != "present" || diff.NewRevision.State != "absent") {
			t.Fatalf("incorrect removed file: %s, %s", diff.OldRevision.State, diff.NewRevision.State)
		}
	}
	if statuses["added"] != 2 || statuses["deleted"] != 2 || statuses["renamed"] != 2 {
		t.Fatalf("incorrect change list: %v", statuses)
	}
}

func TestACDSnapshotRejectsAddedAndRemovedFileChangesWhileLoading(t *testing.T) {
	path := func(preview, name string) string { return filepath.Join(preview, filepath.FromSlash(name)) }
	for _, change := range []struct {
		name  string
		apply func(t *testing.T, repo, preview string)
	}{
		{"removed file returns", func(t *testing.T, repo, preview string) {
			runGitCmd(t, repo, "restore", "--", acdpair.Preview(browseACD)+"/"+changedPreviewFile("Removed", 0))
		}},
		{"removed folder returns", func(t *testing.T, repo, preview string) {
			if err := os.Mkdir(path(preview, changedPreviewFolder+"/Removed"), 0755); err != nil {
				t.Fatal(err)
			}
		}},
		{"renamed file returns", func(t *testing.T, repo, preview string) {
			writeActionFile(t, preview, changedPreviewFile("Before", 0), []byte("<Tag/>"))
		}},
		{"added file disappears", func(t *testing.T, repo, preview string) {
			removePreviewFile(t, preview, changedPreviewFile("Added", 0))
		}},
		{"added folder disappears", func(t *testing.T, repo, preview string) {
			if err := os.RemoveAll(path(preview, changedPreviewFolder+"/Added")); err != nil {
				t.Fatal(err)
			}
		}},
		{"another file appears", func(t *testing.T, repo, preview string) {
			writeActionFile(t, preview, changedPreviewFile("Added", 9), []byte("<Tag/>"))
		}},
		{"attributes appear in a preview folder", func(t *testing.T, repo, preview string) {
			writeActionFile(t, preview, changedPreviewFolder+"/.gitattributes", []byte("*.xml text eol=crlf\n"))
		}},
		{"attributes appear next to the project", func(t *testing.T, repo, preview string) {
			writeActionFile(t, filepath.Dir(preview), ".gitattributes", []byte("*.xml text eol=crlf\n"))
		}},
		{"added file becomes ignored", func(t *testing.T, repo, preview string) {
			writeComparisonFile(t, repo, ".gitignore", "Added/\n")
		}},
		{"added file is staged", func(t *testing.T, repo, preview string) { runGitCmd(t, repo, "add", ".") }},
	} {
		t.Run(change.name, func(t *testing.T) {
			repo, preview := changedPreviewFilesFixture(t, 2)
			git, watcher := comparisonWatchACDServices(t)
			request := comparisonWatchAcquireACD(t, watcher, repo, changedPreviewRequest)
			// Without native notifications, only the checks of the capture see the change.
			silence := func() {
				watcher.mu.Lock()
				native := watcher.comparisonWatches[request.WatchLeaseID].watcher
				watcher.mu.Unlock()
				for _, name := range native.WatchList() {
					_ = native.Remove(name)
				}
			}
			silence()
			applied := false
			got := git.captureACDComparison(t.Context(), repo, request, func() {
				silence()
				change.apply(t, repo, preview)
				applied = true
			})
			if !applied || !got.HasError || got.WatchBaseline != nil || got.Identity != "" {
				t.Fatal("published a comparison that changed while it loaded")
			}
		})
	}
}

// Only a preview that lists every file on each side may skip the second discovery.
func TestACDSnapshotKeepsResultOfUnlistedPreviewFiles(t *testing.T) {
	for _, change := range []struct {
		name  string
		apply func(t *testing.T, preview string)
	}{
		{"listed file is missing", func(t *testing.T, preview string) { removePreviewFile(t, preview, changedPreviewFile("Added", 0)) }},
		{"file is not listed", func(t *testing.T, preview string) {
			writeActionFile(t, preview, changedPreviewFile("Added", 9), []byte("<Tag/>"))
		}},
		{"manifest is missing", func(t *testing.T, preview string) { removePreviewFile(t, preview, acdpair.ManifestName) }},
		{"preview is out of date", func(t *testing.T, preview string) {
			writeActionFile(t, filepath.Dir(preview), filepath.Base(browseACD), []byte("ACD source C"))
		}},
	} {
		t.Run(change.name, func(t *testing.T) {
			repo, preview := changedPreviewFilesFixture(t, 2)
			change.apply(t, preview)
			git, watcher := comparisonWatchACDServices(t)
			want := git.CaptureACDComparison(t.Context(), repo, changedPreviewRequest)
			got := git.CaptureACDComparison(t.Context(), repo, comparisonWatchAcquireACD(t, watcher, repo, changedPreviewRequest))
			comparisonWatchAssertACDBaseline(t, watcher, got)
			if got.NewRevision.Status == ACDPreviewVerified {
				t.Fatal("accepted a preview that does not match its manifest")
			}
			got.WatchBaseline = nil
			if !reflect.DeepEqual(want, got) {
				t.Fatal("watched and general capture differ")
			}
		})
	}
}
