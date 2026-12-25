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

const snapshotDependency = acdpair.ContentRoot + "/Programs/P/Routines/Deep/Dependency.xml"

func modifiedACDSnapshotFixture(t *testing.T) (string, string) {
	t.Helper()
	repo, preview := acdComparisonFixture(t)
	writeActionFile(t, preview, snapshotDependency, []byte("<Value>1</Value>"))
	updateACDComparisonFixture(t, repo, preview, "A")
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Signed project with a deep dependency")
	updateACDComparisonFixture(t, repo, preview, "B")
	return repo, preview
}

func TestACDSnapshotWatchedRefresh(t *testing.T) {
	repo, preview := modifiedACDSnapshotFixture(t)
	git, watcher := comparisonWatchACDServices(t)
	capture := func(version string) string {
		t.Helper()
		req := comparisonWatchAcquireACD(t, watcher, repo, FileComparisonRequest{Kind: "working", Path: browseACD, Status: "modified"})
		got := git.CaptureACDComparison(t.Context(), repo, req)
		if got.HasError || got.WatchBaseline == nil || got.WatchBaseline.LeaseID != req.WatchLeaseID ||
			got.OldRevision.Status != ACDPreviewVerified || got.NewRevision.Status != ACDPreviewVerified ||
			got.OldRevision.SourceSHA256 != acdpair.HashBytes([]byte("ACD source A")).SHA256 ||
			got.NewRevision.SourceSHA256 != acdpair.HashBytes([]byte("ACD source "+version)).SHA256 {
			t.Fatalf("expected a monitored, signed A/%s pair: %s", version, got.Error)
		}
		return req.WatchLeaseID
	}
	check := func(id string, changed bool) {
		t.Helper()
		state := watcher.CheckComparisonWatch(t.Context(), id)
		if state.State != "watching" || state.Changed != changed {
			t.Fatalf("wanted watching with changed=%t, got %+v", changed, state)
		}
	}

	first := capture("B")
	check(first, false)
	writeActionFile(t, preview, snapshotDependency, []byte("<Value>1</Value>"))
	check(first, false)
	writeActionFile(t, preview, snapshotDependency, []byte("<Value>2</Value>"))
	check(first, true)

	updateACDComparisonFixture(t, repo, preview, "C")
	refreshed := capture("C")
	check(refreshed, false)
	check(first, true)
	watcher.ReleaseComparisonWatch(first)
	writeActionFile(t, repo, browseACD, []byte("ACD source D"))
	check(refreshed, true)
}

func TestACDSnapshotRejectsLateSignedReplacement(t *testing.T) {
	repo, preview := modifiedACDSnapshotFixture(t)
	git, watcher := comparisonWatchACDServices(t)
	req := comparisonWatchAcquireACD(t, watcher, repo, FileComparisonRequest{Kind: "working", Path: browseACD, Status: "modified"})
	replaced := false
	got := git.captureACDComparison(t.Context(), repo, req, func() {
		// The same paths remain modified and both preview versions are valid.
		updateACDComparisonFixture(t, repo, preview, "C")
		replaced = true
	})
	if !replaced || !got.HasError || got.WatchBaseline != nil || got.Identity != "" ||
		len(got.OldRevision.Files) != 0 || len(got.NewRevision.Files) != 0 || len(got.FileDiffs) != 0 {
		t.Fatal("late replacement must reject the entire snapshot")
	}
}

func TestACDSnapshotRejectsEditsBeforeNativeDelivery(t *testing.T) {
	for _, path := range []string{browseACD, acdpair.Preview(browseACD) + "/" + snapshotDependency} {
		t.Run(filepath.Base(path), func(t *testing.T) {
			repo, _ := modifiedACDSnapshotFixture(t)
			git, watcher := comparisonWatchACDServices(t)
			req := comparisonWatchAcquireACD(t, watcher, repo, FileComparisonRequest{Kind: "working", Path: browseACD, Status: "modified"})
			// Suppress event delivery without changing the registered scopes or
			// generation. Only a byte check can detect this in-place edit.
			watcher.mu.Lock()
			lease := watcher.comparisonWatches[req.WatchLeaseID]
			watcher.mu.Unlock()
			file := filepath.Join(repo, filepath.FromSlash(path))
			if err := lease.watcher.Remove(filepath.Dir(file)); err != nil {
				t.Fatal(err)
			}
			before, err := os.Stat(file)
			if err != nil {
				t.Fatal(err)
			}
			edited := false
			got := git.captureACDComparison(t.Context(), repo, req, func() {
				data, err := os.ReadFile(file)
				if err != nil {
					t.Fatal(err)
				}
				data[len(data)-1] ^= 1
				if err := os.WriteFile(file, data, before.Mode()); err != nil {
					t.Fatal(err)
				}
				if err := os.Chtimes(file, before.ModTime(), before.ModTime()); err != nil {
					t.Fatal(err)
				}
				edited = true
			})
			if !edited || !got.HasError || got.WatchBaseline != nil || got.Identity != "" {
				t.Fatal("published a digest that no longer matched the working bytes")
			}
		})
	}
}

func TestACDSnapshotRejectsLateAliases(t *testing.T) {
	for _, alias := range []string{"case", "hardlink"} {
		t.Run(alias, func(t *testing.T) {
			repo, _ := modifiedACDSnapshotFixture(t)
			source := filepath.Join(repo, filepath.FromSlash(browseACD))
			sibling := strings.TrimSuffix(browseACD, ".ACD") + ".acd"
			if _, err := os.Stat(filepath.Join(repo, filepath.FromSlash(sibling))); err == nil && alias == "case" {
				t.Skip("case-insensitive filesystem")
			}
			writeComparisonFile(t, repo, ".gitignore", "/"+sibling+"\n/alias.bin\n")
			git, watcher := comparisonWatchACDServices(t)
			req := comparisonWatchAcquireACD(t, watcher, repo, FileComparisonRequest{Kind: "working", Path: browseACD, Status: "modified"})
			watcher.mu.Lock()
			lease := watcher.comparisonWatches[req.WatchLeaseID]
			watcher.mu.Unlock()
			if err := lease.watcher.Remove(filepath.Dir(source)); err != nil {
				t.Fatal(err)
			}
			created := false
			got := git.captureACDComparison(t.Context(), repo, req, func() {
				if alias == "case" {
					writeComparisonFile(t, repo, sibling, "another project")
				} else if err := os.Link(source, filepath.Join(repo, "alias.bin")); err != nil {
					t.Skipf("hard links unavailable: %v", err)
				}
				created = true
			})
			if !created || !got.HasError || got.WatchBaseline != nil || got.Identity != "" {
				t.Fatal("late source alias received a verified baseline")
			}
		})
	}
}

func TestACDSnapshotDiscoversWorkingChangesOnce(t *testing.T) {
	repo, _ := modifiedACDSnapshotFixture(t)
	git, watcher := comparisonWatchACDServices(t)
	req := comparisonWatchAcquireACD(t, watcher, repo, FileComparisonRequest{Kind: "working", Path: browseACD, Status: "modified"})
	trace := filepath.Join(t.TempDir(), "git-trace")
	t.Setenv("GIT_TRACE", trace)
	got := git.CaptureACDComparison(t.Context(), repo, req)
	if got.HasError || got.WatchBaseline == nil || len(got.FileDiffs) == 0 {
		t.Fatalf("expected a monitored comparison with changed files: %s", got.Error)
	}
	data, err := os.ReadFile(trace)
	if err != nil {
		t.Fatal(err)
	}
	if count := strings.Count(string(data), " --name-status "); count != 1 {
		t.Fatalf("watched ACD capture ran %d Git change-list queries, want one", count)
	}
}

func TestACDSnapshotKeepsUnverifiedOriginalsOutOfPretty(t *testing.T) {
	repo, preview := modifiedACDSnapshotFixture(t)
	writeActionFile(t, preview, snapshotDependency, []byte("<Value>2</Value>"))
	git, watcher := comparisonWatchACDServices(t)
	req := comparisonWatchAcquireACD(t, watcher, repo, FileComparisonRequest{Kind: "working", Path: browseACD, Status: "modified"})
	got := git.CaptureACDComparison(t.Context(), repo, req)
	if got.HasError || got.WatchBaseline == nil || got.OldRevision.Status != ACDPreviewVerified ||
		got.NewRevision.Status == ACDPreviewVerified || len(got.NewRevision.Files) == 0 || len(got.FileDiffs) == 0 {
		t.Fatalf("tampered preview must retain Raw originals only, got %s, %s", got.NewRevision.Status, got.Error)
	}
}

func TestACDSnapshotRequiresGitAndVerifiedBytesToAgree(t *testing.T) {
	old := newACDComparisonSide(browseACD, "old")
	current := newACDComparisonSide(browseACD, "working")
	name := acdpair.Preview(browseACD) + "/" + snapshotDependency
	old.bytes[name], current.bytes[name] = []byte("A"), []byte("B")
	old.finish(ACDPreviewVerified, acdpair.HashBytes([]byte("previous")))
	current.finish(ACDPreviewVerified, acdpair.HashBytes([]byte("current")))
	files := []FileStatus{{Path: browseACD, Status: "modified"}, {Path: name, Status: "modified"}}
	if !verifiedACDChanges(browseACD, old, current, files) || verifiedACDChanges(browseACD, old, current, files[:1]) {
		t.Fatal("Git must account for both source and preview changes")
	}
	files[1].OldPath = "renamed.xml"
	if verifiedACDChanges(browseACD, old, current, files) {
		t.Fatal("renamed inputs require full discovery")
	}
	files[1].OldPath = ""
	// Git must agree about each added, removed and renamed preview file.
	folder := acdpair.Preview(browseACD) + "/" + acdpair.ContentRoot + "/"
	removed, added := folder+"Removed.xml", folder+"Added.xml"
	old.bytes[removed], current.bytes[added] = []byte("C"), []byte("D")
	for _, tc := range []struct {
		name  string
		files []FileStatus
		want  bool
	}{
		{"added and removed", []FileStatus{{Path: added, Status: "added"}, {Path: removed, Status: "deleted"}}, true},
		{"renamed", []FileStatus{{Path: added, OldPath: removed, Status: "renamed"}}, true},
		{"copied", []FileStatus{{Path: added, OldPath: removed, Status: "copied"}}, false},
		{"renamed to another folder", []FileStatus{{Path: added, Status: "added"}, {Path: "Removed.xml", OldPath: removed, Status: "renamed"}}, false},
		{"renamed from another folder", []FileStatus{{Path: added, OldPath: "Added.xml", Status: "renamed"}, {Path: removed, Status: "deleted"}}, false},
		{"removed file is missing in Git", []FileStatus{{Path: added, Status: "added"}}, false},
		{"added file is missing in Git", []FileStatus{{Path: removed, Status: "deleted"}}, false},
		{"removed file is modified in Git", []FileStatus{{Path: added, Status: "added"}, {Path: removed, Status: "modified"}}, false},
	} {
		if got := verifiedACDChanges(browseACD, old, current, append(files[:2:2], tc.files...)); got != tc.want {
			t.Errorf("%s: got %t, want %t", tc.name, got, tc.want)
		}
	}
	delete(old.bytes, removed)
	delete(current.bytes, added)
	current.bytes[name] = old.bytes[name]
	if verifiedACDChanges(browseACD, old, current, files) {
		t.Fatal("byte-identical Git changes require full discovery")
	}
}

func TestACDSnapshotDefersOnlyVerifiedBytePreservingChanges(t *testing.T) {
	for _, tc := range []struct {
		name       string
		wantHashes int
	}{
		{"signed", 0},
		{"lfs", 0},
		{"unchanged-lfs", -1},
		{"conversion", 1},
		{"unrelated", 1},
		{"tampered", -1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			repo, preview := modifiedACDSnapshotFixture(t)
			attrs := filepath.Join(repo, ".git", "info", "attributes")
			rules := "*.ACD -text\n"
			if tc.name == "conversion" {
				rules += "**/Routine.xml text eol=lf\n"
			}
			if tc.name == "lfs" || tc.name == "unchanged-lfs" {
				old := acdpair.HashBytes([]byte("ACD source A"))
				pointer := fmt.Sprintf("version https://git-lfs.github.com/spec/v1\noid sha256:%s\nsize %d\n", old.SHA256, old.SizeBytes)
				writeComparisonFile(t, repo, browseACD, pointer)
				runGitCmd(t, repo, "add", browseACD)
				runGitCmd(t, repo, "commit", "-m", "Store source as a pointer")
				writeComparisonFile(t, repo, browseACD, "ACD source B")
				if tc.name == "unchanged-lfs" {
					updateACDComparisonFixture(t, repo, preview, "A")
					writeActionFile(t, preview, snapshotDependency, []byte("<Value>2</Value>"))
					comparisonWatchResignACDFixture(t, preview, browseACD)
				}
				rules = "*.ACD -text filter=lfs\n"
			}
			if tc.name == "unrelated" {
				writeComparisonFile(t, repo, "unrelated.txt", "before")
				runGitCmd(t, repo, "add", "unrelated.txt")
				runGitCmd(t, repo, "commit", "-m", "Unrelated file")
				writeComparisonFile(t, repo, "unrelated.txt", "after")
			}
			if tc.name == "tampered" {
				writeActionFile(t, preview, snapshotDependency, []byte("<Value>2</Value>"))
			}
			if err := os.WriteFile(attrs, []byte(rules), 0644); err != nil {
				t.Fatal(err)
			}
			git, watcher := comparisonWatchACDServices(t)
			req := FileComparisonRequest{Kind: "working", Path: browseACD, Status: "modified"}
			before := git.CaptureACDComparison(t.Context(), repo, req)
			req = comparisonWatchAcquireACD(t, watcher, repo, req)
			trace := filepath.Join(t.TempDir(), "git-trace")
			t.Setenv("GIT_TRACE", trace)
			got := git.CaptureACDComparison(t.Context(), repo, req)
			if before.HasError || got.HasError || got.WatchBaseline == nil || len(got.FileDiffs) == 0 ||
				got.OldRevision.Status != ACDPreviewVerified || (got.NewRevision.Status == ACDPreviewVerified) != (tc.name != "tampered") {
				t.Fatalf("unexpected capture: %s %s %s, %d diffs", before.Error, got.Error, got.NewRevision.Status, len(got.FileDiffs))
			}
			if tc.name == "unchanged-lfs" {
				for _, file := range got.Files {
					if file.Path == browseACD {
						t.Fatal("unchanged hydrated source appeared in the diff")
					}
				}
				if state := watcher.CheckComparisonWatch(t.Context(), req.WatchLeaseID); state.State != "watching" || state.Changed {
					t.Fatalf("incorrect initial watch: %+v", state)
				}
			}
			got.WatchBaseline = nil
			if !reflect.DeepEqual(before, got) {
				t.Fatal("watched and general capture differ")
			}
			data, err := os.ReadFile(trace)
			if err != nil {
				t.Fatal(err)
			}
			count := strings.Count(string(data), "git hash-object ")
			if tc.wantHashes < 0 && count == 0 || tc.wantHashes >= 0 && count != tc.wantHashes {
				t.Fatalf("got %d Git hash-object calls, want %d (-1 requires fallback)", count, tc.wantHashes)
			}
		})
	}
}
