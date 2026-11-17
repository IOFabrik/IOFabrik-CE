package services

import (
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func hideComparisonLooseBlob(t *testing.T, repo, revision, name string) func() {
	t.Helper()
	oid := strings.TrimSpace(actionGit(t, repo, "rev-parse", revision+":"+name))
	objects := strings.TrimSpace(actionGit(t, repo, "rev-parse", "--path-format=absolute", "--git-path", "objects"))
	if len(oid) != 40 && len(oid) != 64 {
		t.Fatal("invalid controlled blob identity")
	}
	original := filepath.Join(objects, oid[:2], oid[2:])
	backup := filepath.Join(t.TempDir(), "original-object")
	if err := os.Rename(original, backup); err != nil {
		t.Fatal("controlled loose original could not be withheld", err)
	}
	var once sync.Once
	restore := func() {
		t.Helper()
		once.Do(func() {
			if err := os.Rename(backup, original); err != nil {
				t.Fatal("controlled original could not be restored", err)
			}
		})
	}
	t.Cleanup(restore)
	return restore
}
func TestComparisonWatchMissingImmutableGitOriginalIsUncertain(t *testing.T) {
	repo, _, request := comparisonIdentityFixture(t)
	head := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	restore := hideComparisonLooseBlob(t, repo, head, request.Path)
	git, watcher := comparisonWatchACDServices(t)
	request.Kind = "refs"
	request.OldRef = head
	request.NewRef = head
	firstLease := watcher.AcquireComparisonWatch(t.Context(), repo, request)
	if firstLease.State != "watching" {
		t.Fatal(firstLease.Error)
	}
	request.WatchLeaseID = firstLease.LeaseID
	first := git.CaptureFileComparison(t.Context(), repo, request)
	if first.HasError || first.Identity == "" || first.OldRevision.State != "unavailable" || first.NewRevision.State != "unavailable" || !first.FileDiff.HasError {
		t.Fatal("missing ordinary Git original was represented as empty content", first.Error)
	}
	if first.WatchBaseline != nil {
		t.Fatal("uncovered missing Git original received a trusted monitoring baseline")
	}
	if state := watcher.CheckComparisonWatch(t.Context(), firstLease.LeaseID); state.State != "unavailable" || state.Identity != "" {
		t.Fatal("missing object coverage was claimed healthy", state)
	}
	restore()
	if state := watcher.CheckComparisonWatch(t.Context(), firstLease.LeaseID); state.State != "unavailable" || state.Identity != "" {
		t.Fatal("object restoration healed a lease without continuity", state)
	}
	request.WatchLeaseID = ""
	fresh := watcher.AcquireComparisonWatch(t.Context(), repo, request)
	if fresh.State != "watching" {
		t.Fatal(fresh.Error)
	}
	request.WatchLeaseID = fresh.LeaseID
	next := git.CaptureFileComparison(t.Context(), repo, request)
	if next.HasError || next.WatchBaseline == nil || next.OldRevision.State != "present" || next.NewRevision.State != "present" || next.OldRevision.Content != "native source\n" || first.OldRevision.State != "unavailable" {
		t.Fatal("fresh Refresh did not adopt the restored immutable original", next.Error)
	}
}
func TestComparisonWatchMissingImmutableACDOriginalRetainsHealthyCurrent(t *testing.T) {
	repo, preview := acdComparisonFixture(t)
	old := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	var selected string
	// Resolve the fixture's physical spelling rather than borrowing a relative
	// path from another project root.
	relative, err := filepath.Rel(repo, preview)
	if err != nil {
		t.Fatal(err)
	}
	selected = filepath.ToSlash(relative) + "/RSLogix5000Content/Routine.xml"
	updateACDComparisonFixture(t, repo, preview, "current")
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Complete current signed project")
	current := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	restore := hideComparisonLooseBlob(t, repo, old, selected)
	git, watcher := comparisonWatchACDServices(t)
	request := FileComparisonRequest{Kind: "refs", Path: browseACD, OldRef: old, NewRef: current}
	firstLease := watcher.AcquireComparisonWatch(t.Context(), repo, request)
	if firstLease.State != "watching" {
		t.Fatal(firstLease.Error)
	}
	request.WatchLeaseID = firstLease.LeaseID
	first := git.CaptureACDComparison(t.Context(), repo, request)
	if first.HasError || first.NewRevision.Status != ACDPreviewVerified || first.OldRevision.Status != ACDPreviewUnreadable || len(first.NewRevision.Files) == 0 || len(first.OldRevision.Files) == 0 {
		t.Fatal("missing old physical original discarded readable current context", first.Error)
	}
	found := false
	for _, file := range first.FileDiffs {
		if file.File.Path == selected {
			found = true
			if file.OldRevision.State != "unavailable" || file.NewRevision.State != "present" || !file.FileDiff.HasError {
				t.Fatal("missing physical original was replaced with an empty patch")
			}
		}
	}
	if !found {
		t.Fatal("controlled physical source subject missing")
	}
	if first.WatchBaseline != nil {
		t.Fatal("missing per-file immutable Git input received a healthy baseline")
	}
	if state := watcher.CheckComparisonWatch(t.Context(), firstLease.LeaseID); state.State != "unavailable" {
		t.Fatal("missing immutable context coverage was not explicit", state)
	}
	restore()
	if state := watcher.CheckComparisonWatch(t.Context(), firstLease.LeaseID); state.State != "unavailable" {
		t.Fatal("old context lease healed without Refresh", state)
	}
	request.WatchLeaseID = ""
	fresh := watcher.AcquireComparisonWatch(t.Context(), repo, request)
	if fresh.State != "watching" {
		t.Fatal(fresh.Error)
	}
	request.WatchLeaseID = fresh.LeaseID
	next := git.CaptureACDComparison(t.Context(), repo, request)
	if next.HasError || next.WatchBaseline == nil || next.OldRevision.Status != ACDPreviewVerified || next.NewRevision.Status != ACDPreviewVerified {
		t.Fatal("fresh complete capture did not recover exact immutable context", next.Error)
	}
}
