package services

import (
	"os"
	"path/filepath"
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
	current.bytes[name] = old.bytes[name]
	if verifiedACDChanges(browseACD, old, current, files) {
		t.Fatal("byte-identical Git changes require full discovery")
	}
}
