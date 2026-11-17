package services

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func comparisonWatchFixture(t *testing.T, name string) (string, *GitService, *FileWatcherService, ComparisonWatchState) {
	t.Helper()
	repo := createTestRepo(t)
	t.Cleanup(func() { cleanupTestRepo(t, repo) })
	writeComparisonFile(t, repo, name, "previous\n")
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "initial")
	git := NewGitService()
	watcher := NewFileWatcherService()
	git.SetFileWatcherService(watcher)
	t.Cleanup(func() { _ = watcher.ServiceShutdown() })
	state := watcher.AcquireComparisonWatch(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: name})
	if state.State != "watching" || state.LeaseID == "" || state.Identity == "" {
		t.Fatalf("watch unavailable: %#v", state)
	}
	return repo, git, watcher, state
}
func awaitComparisonInvalidation(t *testing.T, w *FileWatcherService, baseline ComparisonWatchState) ComparisonWatchState {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		w.mu.Lock()
		lease := w.comparisonWatches[baseline.LeaseID]
		state := w.comparisonStateLocked(lease)
		w.mu.Unlock()
		if state.Revision != baseline.Revision || state.State != "watching" {
			return state
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("armed review missed an actual scoped native change")
	return ComparisonWatchState{}
}
func TestComparisonWatchObservesExistingDeepContext(t *testing.T) {
	name := "Controller.preview/RSLogix5000Content/Programs/P/Routines/Main.st"
	repo, _, watcher, state := comparisonWatchFixture(t, name)
	writeComparisonFile(t, repo, name, "current\n")
	awaitComparisonInvalidation(t, watcher, state)
}
func TestComparisonWatchNewPopulatedSubtreeAndRestoredMtime(t *testing.T) {
	repo, _, w, state := comparisonWatchFixture(t, "Controller.ACD")
	tree := filepath.Join(repo, "Controller.preview", "RSLogix5000Content", "Programs", "P", "Routines")
	if err := os.MkdirAll(tree, 0700); err != nil {
		t.Fatal(err)
	}
	writeComparisonFile(t, repo, "Controller.preview/RSLogix5000Content/Programs/P/Routines/R.st", "one\n")
	awaitComparisonInvalidation(t, w, state)
	checked := w.CheckComparisonWatch(t.Context(), state.LeaseID)
	if checked.State != "watching" {
		t.Fatal(checked)
	}
	file := filepath.Join(tree, "R.st")
	info, err := os.Stat(file)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte("two\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(file, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	awaitComparisonInvalidation(t, w, checked)
}
func TestComparisonWatchIndependentLeasesAndExplorer(t *testing.T) {
	repo, _, w, first := comparisonWatchFixture(t, "Controller.L5X")
	if !w.WatchDirectory(repo).Success {
		t.Fatal("explorer setup")
	}
	second := w.AcquireComparisonWatch(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "Controller.L5X"})
	if second.LeaseID == first.LeaseID {
		t.Fatal("leases were shared")
	}
	if !w.ReleaseComparisonWatch(first.LeaseID).Success || !w.ReleaseComparisonWatch(first.LeaseID).Success {
		t.Fatal("release must be idempotent")
	}
	if w.CheckComparisonWatch(t.Context(), first.LeaseID).State != "released" {
		t.Fatal("released lease remains live")
	}
	writeComparisonFile(t, repo, "Controller.L5X", "current\n")
	awaitComparisonInvalidation(t, w, second)
	if w.GetWatchedPath() != repo {
		t.Fatal("releasing review replaced explorer")
	}
	_ = w.StopWatching()
}
func TestComparisonWatchScopeIsolationAndGitRefChanges(t *testing.T) {
	repo, _, w, state := comparisonWatchFixture(t, "P/Controller.L5X")
	writeComparisonFile(t, repo, "Unrelated/file.txt", "unrelated\n")
	time.Sleep(80 * time.Millisecond)
	w.mu.Lock()
	unchanged := w.comparisonStateLocked(w.comparisonWatches[state.LeaseID])
	w.mu.Unlock()
	if unchanged.Revision != state.Revision {
		t.Fatal("unrelated physical project invalidated review")
	}
	focused := w.CheckComparisonWatch(t.Context(), state.LeaseID)
	if focused.State != "watching" || focused.Identity != state.Identity || focused.Revision != state.Revision {
		t.Fatal("unrelated sibling metadata invalidated scoped review on focus", focused)
	}
	runGitCmd(t, repo, "commit", "--allow-empty", "-m", "same branch new commit")
	awaitComparisonInvalidation(t, w, state)
	checked := w.CheckComparisonWatch(t.Context(), state.LeaseID)
	if checked.Identity == state.Identity || checked.State != "watching" {
		t.Fatal("focus did not resolve actual HEAD", checked)
	}
}
func TestComparisonWatchCaptureFenceAndFailureRetainsNoBaseline(t *testing.T) {
	repo, g, w, state := comparisonWatchFixture(t, "Controller.L5X")
	request := FileComparisonRequest{Kind: "working", Path: "Controller.L5X", WatchLeaseID: state.LeaseID}
	got := g.CaptureFileComparison(t.Context(), repo, request)
	if got.HasError || got.WatchBaseline == nil || got.WatchBaseline.LeaseID != state.LeaseID {
		t.Fatal("capture lacks armed baseline", got.Error)
	}
	changed := g.captureFileComparison(t.Context(), repo, request, func() { writeComparisonFile(t, repo, request.Path, "later\n") })
	if !changed.HasError || changed.WatchBaseline != nil {
		t.Fatal("mixed bytes/baseline published")
	}
	resume, err := w.suspendSubtree(filepath.Join(repo, "Controller.L5X"))
	if err != nil {
		t.Fatal(err)
	}
	resume()
	state = w.CheckComparisonWatch(t.Context(), state.LeaseID)
	if state.State != "unavailable" || state.Identity != "" {
		t.Fatal("gap falsely healed", state)
	}
	got = g.CaptureFileComparison(t.Context(), repo, request)
	if got.HasError || got.WatchBaseline != nil || got.NewRevision.Content != "later\n" {
		t.Fatal("unmonitored capture should retain useful originals without freshness", got.Error)
	}
}
func TestComparisonWatchRejectsBorrowedLeaseAndCancellation(t *testing.T) {
	repo, g, w, state := comparisonWatchFixture(t, "Controller.L5X")
	got := g.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "Other.L5X", WatchLeaseID: state.LeaseID})
	if !got.HasError || got.WatchBaseline != nil {
		t.Fatal("borrowed scope was accepted")
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	canceled := w.AcquireComparisonWatch(ctx, repo, FileComparisonRequest{Kind: "working", Path: "Controller.L5X"})
	if canceled.State != "unavailable" || canceled.Identity != "" {
		t.Fatal("canceled acquisition claimed healthy", canceled)
	}
	if canceled.LeaseID != "" {
		w.ReleaseComparisonWatch(canceled.LeaseID)
	}
	if got := g.CaptureFileComparison(ctx, repo, FileComparisonRequest{Kind: "working", Path: "Controller.L5X"}); !got.HasError {
		t.Fatal("capture ignored cancellation")
	}
}
func TestComparisonWatchNativeFailureIsSticky(t *testing.T) {
	_, _, w, state := comparisonWatchFixture(t, "Controller.L5X")
	w.mu.Lock()
	lease := w.comparisonWatches[state.LeaseID]
	w.mu.Unlock()
	w.failComparisonWatch(lease)
	checked := w.CheckComparisonWatch(t.Context(), state.LeaseID)
	if checked.State != "unavailable" || checked.Identity != "" || checked.Error == "" {
		t.Fatal("watch failure hidden", checked)
	}
	if strings.Contains(checked.Error, "fsnotify") {
		t.Fatal("native diagnostics leaked")
	}
}

func TestComparisonWatchBaselineCannotAcknowledgeRestoredBytes(t *testing.T) {
	repo, g, w, state := comparisonWatchFixture(t, "Controller.L5X")
	request := FileComparisonRequest{Kind: "working", Path: "Controller.L5X", WatchLeaseID: state.LeaseID}
	file := filepath.Join(repo, request.Path)
	info, err := os.Stat(file)
	if err != nil {
		t.Fatal(err)
	}
	got := g.captureFileComparison(t.Context(), repo, request, func() {
		writeComparisonFile(t, repo, request.Path, "previous\n")
		if err := os.Chtimes(file, info.ModTime(), info.ModTime()); err != nil {
			t.Fatal(err)
		}
		awaitComparisonInvalidation(t, w, state)
	})
	if !got.HasError || got.WatchBaseline != nil {
		t.Fatal("native invalidation was acknowledged as an older capture baseline")
	}
}
func TestComparisonWatchUnexpectedNativeCloseIsUnavailable(t *testing.T) {
	_, _, w, state := comparisonWatchFixture(t, "Controller.L5X")
	w.mu.Lock()
	native := w.comparisonWatches[state.LeaseID].watcher
	w.mu.Unlock()
	if err := native.Close(); err != nil {
		t.Fatal(err)
	}
	got := awaitComparisonInvalidation(t, w, state)
	if got.State != "unavailable" || got.Identity != "" {
		t.Fatal("closed native coverage claimed continuity", got)
	}
}
func TestComparisonWatchPublicationReleasesEveryAffectedHandle(t *testing.T) {
	repo, _, w, first := comparisonWatchFixture(t, "Controller.ACD")
	preview := filepath.Join(repo, "Controller.preview")
	if err := os.MkdirAll(filepath.Join(preview, "RSLogix5000Content", "Programs", "P"), 0700); err != nil {
		t.Fatal(err)
	}
	first = w.CheckComparisonWatch(t.Context(), first.LeaseID)
	second := w.AcquireComparisonWatch(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "Controller.ACD"})
	w.mu.Lock()
	a, b := w.comparisonWatches[first.LeaseID].watcher, w.comparisonWatches[second.LeaseID].watcher
	w.mu.Unlock()
	if len(a.WatchList()) < 3 || len(b.WatchList()) < 3 {
		t.Fatal("deep native handles were not registered")
	}
	resume, err := w.suspendSubtree(preview)
	if err != nil {
		t.Fatal(err)
	}
	if len(a.WatchList()) != 0 || len(b.WatchList()) != 0 {
		t.Fatal("publication retained native review handles")
	}
	resume()
	for _, id := range []string{first.LeaseID, second.LeaseID} {
		if got := w.CheckComparisonWatch(t.Context(), id); got.State != "unavailable" || got.Identity != "" {
			t.Fatal("publication gap healed from metadata", got)
		}
	}
}

func TestComparisonWatchTypedEventsAndBusCleanup(t *testing.T) {
	repo, _, w, state := comparisonWatchFixture(t, "Controller.L5X")
	events := make(chan ComparisonWatchState, 16)
	w.comparisonEmit = func(event ComparisonWatchState) {
		select {
		case events <- event:
		default:
		}
	}
	bus := NewRepoEventBus()
	w.SetRepoEventBus(bus)
	writeComparisonFile(t, repo, "Controller.L5X", "current\n")
	select {
	case event := <-events:
		if event.LeaseID != state.LeaseID || event.Revision == state.Revision || event.State != "watching" || event.Error != "" {
			t.Fatal("untyped or wrong scoped event", event)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("native change did not deliver scoped event")
	}
	if bus.SubscriberCount() != 1 {
		t.Fatal("review service bus registration missing")
	}
	if err := w.ServiceShutdown(); err != nil {
		t.Fatal(err)
	}
	if bus.SubscriberCount() != 0 {
		t.Fatal("shutdown retained event listener")
	}
	if got := w.CheckComparisonWatch(t.Context(), state.LeaseID); got.State != "released" {
		t.Fatal("shutdown retained lease", got)
	}
}

func TestComparisonWatchShutdownRejectsLateAcquisitionWithoutRetainingLease(t *testing.T) {
	repo, _, w, _ := comparisonWatchFixture(t, "Controller.L5X")
	if err := w.ServiceShutdown(); err != nil {
		t.Fatal(err)
	}
	late := w.AcquireComparisonWatch(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "Controller.L5X"})
	w.mu.Lock()
	retained := len(w.comparisonWatches)
	w.mu.Unlock()
	if late.State != "unavailable" || late.Identity != "" || late.LeaseID != "" || retained != 0 {
		t.Fatal("shutdown retained a late review lifetime", late, retained)
	}
}
