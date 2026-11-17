package services

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestComparisonWatchWorkingRenameRefreshUsesSavedHEAD(t *testing.T) {
	repo := createTestRepo(t)
	t.Cleanup(func() { cleanupTestRepo(t, repo) })
	writeComparisonFile(t, repo, "Old.L5X", "saved original\n")
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Original source name")
	previous := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	runGitCmd(t, repo, "mv", "Old.L5X", "New.L5X")
	git, watcher := comparisonWatchACDServices(t)
	request := FileComparisonRequest{Kind: "working", Path: "New.L5X", OldPath: "Old.L5X", Status: "renamed"}
	initial := git.CaptureFileComparison(t.Context(), repo, request)
	if initial.HasError || initial.OldRevision.Path != "Old.L5X" || initial.NewRevision.Path != "New.L5X" || initial.FileDiff.Status != "renamed" {
		t.Fatal("initial actual working rename was not preserved", initial.Error)
	}
	freshEdge := git.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "New.L5X", OldPath: "Missing.L5X", Status: "copied"})
	if freshEdge.HasError || freshEdge.OldRevision.Path != "Old.L5X" || freshEdge.FileDiff.Status != "renamed" {
		t.Fatal("stale hint replaced an actual fresh Git rename edge", freshEdge.Error)
	}
	runGitCmd(t, repo, "commit", "-m", "Save source rename")
	current := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	writeComparisonFile(t, repo, "New.L5X", "current edit\n")
	for _, status := range []string{"renamed", "copied"} {
		t.Run(status, func(t *testing.T) {
			logical := request
			logical.Status = status
			state := watcher.AcquireComparisonWatch(t.Context(), repo, logical)
			if state.State != "watching" {
				t.Fatal(state.Error)
			}
			t.Cleanup(func() { watcher.ReleaseComparisonWatch(state.LeaseID) })
			logical.WatchLeaseID = state.LeaseID
			got := git.CaptureFileComparison(t.Context(), repo, logical)
			if got.HasError || got.WatchBaseline == nil || got.OldRevision.Path != "New.L5X" || got.OldRevision.Revision != current || got.OldRevision.Content != "saved original\n" || got.NewRevision.Content != "current edit\n" {
				t.Fatal("saved row blocked Refresh of the actual HEAD/current pair", got.Error)
			}
			if len(got.Files) != 1 || got.Files[0].Path != "New.L5X" || got.Files[0].OldPath != "" || got.Files[0].Status != "modified" || !strings.Contains(got.FileDiff.RawDiff, "-saved original\n+current edit\n") {
				t.Fatal("stale rename/copy metadata replaced current Git evidence")
			}
		})
	}
	immutable := git.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "refs", Path: "New.L5X", OldPath: "Old.L5X", Status: "renamed", OldRef: previous, NewRef: current})
	if immutable.HasError || immutable.OldRevision.Path != "Old.L5X" || immutable.NewRevision.Path != "New.L5X" || immutable.FileDiff.Status != "renamed" {
		t.Fatal("immutable rename evidence was dropped", immutable.Error)
	}
	if initial.OldRevision.Path != "Old.L5X" || initial.NewRevision.Content != "saved original\n" {
		t.Fatal("Refresh mutated retained originals")
	}
}
func TestComparisonWatchWorkingACDRenameRefreshUsesSavedHEAD(t *testing.T) {
	repo, preview := acdComparisonFixture(t)
	nextSource, nextPreview := "Projects/Renamed.ACD", "Projects/Renamed.preview"
	runGitCmd(t, repo, "mv", browseACD, nextSource)
	relative, err := filepath.Rel(repo, preview)
	if err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, repo, "mv", filepath.ToSlash(relative), nextPreview)
	comparisonWatchResignACDFixture(t, filepath.Join(repo, filepath.FromSlash(nextPreview)), nextSource)
	git, watcher := comparisonWatchACDServices(t)
	request := FileComparisonRequest{Kind: "working", Path: nextSource, OldPath: browseACD, Status: "renamed"}
	initial := git.CaptureACDComparison(t.Context(), repo, request)
	if initial.HasError || initial.OldRevision.SourcePath != browseACD || initial.NewRevision.SourcePath != nextSource || initial.OldRevision.Status != ACDPreviewVerified || initial.NewRevision.Status != ACDPreviewVerified {
		t.Fatal("initial Git-backed signed project rename unavailable", initial.Error)
	}
	freshEdge := git.CaptureACDComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: nextSource, OldPath: "Missing.ACD", Status: "copied"})
	if freshEdge.HasError || freshEdge.OldRevision.SourcePath != browseACD || freshEdge.NewRevision.SourcePath != nextSource || freshEdge.OldRevision.Status != ACDPreviewVerified {
		t.Fatal("stale hint replaced a fresh project rename edge", freshEdge.Error)
	}
	runGitCmd(t, repo, "commit", "-am", "Save signed project rename")
	saved := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	state := watcher.AcquireComparisonWatch(t.Context(), repo, request)
	if state.State != "watching" {
		t.Fatal(state.Error)
	}
	request.WatchLeaseID = state.LeaseID
	got := git.CaptureACDComparison(t.Context(), repo, request)
	if got.HasError || got.WatchBaseline == nil || got.OldRevision.Revision != saved || got.OldRevision.SourcePath != nextSource || got.NewRevision.SourcePath != nextSource || got.OldRevision.Status != ACDPreviewVerified || got.NewRevision.Status != ACDPreviewVerified || len(got.Files) != 0 || len(got.FileDiffs) != 0 {
		t.Fatal("saved project row blocked a complete Refresh from actual HEAD", got.Error)
	}
	if initial.OldRevision.SourcePath != browseACD || initial.OldRevision.PreviewPath == nextPreview {
		t.Fatal("Refresh changed retained project roots")
	}
}
func TestComparisonWatchHistoricalLFSPayloadRecovery(t *testing.T) {
	for _, layout := range []string{"default", "absolute-storage"} {
		t.Run(layout, func(t *testing.T) {
			fixture := cachedComparisonLFSFixture(t, layout)
			object := fixture.objects[fixture.oldRef]
			body, err := os.ReadFile(object)
			if err != nil || !bytes.Equal(body, fixture.oldBody) {
				t.Fatal("independent local original missing")
			}
			if err = os.Remove(object); err != nil {
				t.Fatal(err)
			}
			git, watcher := comparisonWatchACDServices(t)
			request := FileComparisonRequest{Kind: "refs", Path: "Controller.L5X", OldRef: fixture.oldRef, NewRef: fixture.newRef}
			state := watcher.AcquireComparisonWatch(t.Context(), fixture.repo, request)
			if state.State != "watching" {
				t.Fatal(state.Error)
			}
			request.WatchLeaseID = state.LeaseID
			first := git.CaptureFileComparison(t.Context(), fixture.repo, request)
			if first.HasError || first.OldRevision.State != "unavailable" || first.NewRevision.State != "present" || first.OldRevision.SourceKind != ComparisonSourceLFSPointer || first.WatchBaseline == nil || !first.FileDiff.HasError {
				t.Fatal("missing historical payload must remain unavailable with retained current original", first.Error)
			}
			baseline := watcher.CheckComparisonWatch(t.Context(), state.LeaseID)
			unrelated := filepath.Join(filepath.Dir(object), strings.Repeat("f", 64))
			if unrelated == object {
				t.Fatal("unrelated cache fixture collides")
			}
			if err = os.WriteFile(unrelated, []byte("unrelated cache bytes\n"), 0600); err != nil {
				t.Fatal(err)
			}
			time.Sleep(40 * time.Millisecond)
			unchanged := watcher.CheckComparisonWatch(t.Context(), state.LeaseID)
			if unchanged.State != "watching" || unchanged.Identity != baseline.Identity || unchanged.Revision != baseline.Revision {
				t.Fatal("unselected LFS payload was treated as a review input")
			}
			if err = os.WriteFile(object, body, 0600); err != nil {
				t.Fatal(err)
			}
			changed := awaitComparisonInvalidation(t, watcher, baseline)
			focused := watcher.CheckComparisonWatch(t.Context(), state.LeaseID)
			if changed.State == "watching" && focused.State == "watching" && focused.Identity == baseline.Identity {
				t.Fatal("metadata focus missed recovered selected local original")
			}
			next := git.CaptureFileComparison(t.Context(), fixture.repo, request)
			if next.HasError || next.OldRevision.State != "present" || next.OldRevision.Content != string(body) || first.OldRevision.State != "unavailable" {
				t.Fatal("recovery failed or mutated the retained unavailable original", next.Error)
			}
		})
	}
}
func TestComparisonWatchHistoricalLFSCacheRootCreation(t *testing.T) {
	fixture := cachedComparisonLFSFixture(t, "absolute-storage")
	object := fixture.objects[fixture.oldRef]
	objects := filepath.Dir(filepath.Dir(filepath.Dir(object)))
	body, err := os.ReadFile(object)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.RemoveAll(objects); err != nil {
		t.Fatal(err)
	}
	git, watcher := comparisonWatchACDServices(t)
	request := FileComparisonRequest{Kind: "refs", Path: "Controller.L5X", OldRef: fixture.oldRef, NewRef: fixture.newRef}
	state := watcher.AcquireComparisonWatch(t.Context(), fixture.repo, request)
	if state.State != "watching" {
		t.Fatal(state.Error)
	}
	request.WatchLeaseID = state.LeaseID
	first := git.CaptureFileComparison(t.Context(), fixture.repo, request)
	if first.HasError || first.WatchBaseline == nil || first.OldRevision.State != "unavailable" || first.NewRevision.State != "unavailable" {
		t.Fatal("missing cache root was represented as an empty original", first.Error)
	}
	before := watcher.CheckComparisonWatch(t.Context(), state.LeaseID)
	if err = os.MkdirAll(filepath.Dir(object), 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(object, body, 0600); err != nil {
		t.Fatal(err)
	}
	awaitComparisonInvalidation(t, watcher, before)
	next := git.CaptureFileComparison(t.Context(), fixture.repo, request)
	if next.HasError || next.OldRevision.State != "present" || next.NewRevision.State != "unavailable" {
		t.Fatal("missing cache sentinel lost independent availability", next.Error)
	}
}
func TestComparisonWatchHistoricalLFSPayloadChangesDuringCapture(t *testing.T) {
	fixture := cachedComparisonLFSFixture(t, "default")
	git, watcher := comparisonWatchACDServices(t)
	request := FileComparisonRequest{Kind: "refs", Path: "Controller.L5X", OldRef: fixture.oldRef, NewRef: fixture.newRef}
	state := watcher.AcquireComparisonWatch(t.Context(), fixture.repo, request)
	if state.State != "watching" {
		t.Fatal(state.Error)
	}
	request.WatchLeaseID = state.LeaseID
	got := git.captureFileComparison(t.Context(), fixture.repo, request, func() {
		if err := os.Remove(fixture.objects[fixture.oldRef]); err != nil {
			t.Fatal(err)
		}
	})
	if !got.HasError || got.WatchBaseline != nil || got.Identity != "" {
		t.Fatal("cached original changed availability inside the final capture fence")
	}
}

func TestComparisonWatchWorkingCopyRetainsExplicitExistingSource(t *testing.T) {
	t.Run("l5x", func(t *testing.T) {
		repo := createTestRepo(t)
		t.Cleanup(func() { cleanupTestRepo(t, repo) })
		writeComparisonFile(t, repo, "Original.L5X", "original source\n")
		runGitCmd(t, repo, "add", ".")
		runGitCmd(t, repo, "commit", "-m", "Original copy source")
		writeComparisonFile(t, repo, "Copy.L5X", "original source\n")
		runGitCmd(t, repo, "add", "Copy.L5X")
		if oracle := actionGit(t, repo, "diff", "--name-status", "-z", "-M", "HEAD"); !strings.Contains(oracle, "A\x00Copy.L5X\x00") {
			t.Fatal("fresh Git pair does not report added destination")
		}
		if oracle := actionGit(t, repo, "diff", "--cached", "--name-status", "-z", "-C", "--find-copies-harder", "HEAD"); !strings.Contains(oracle, "C100\x00Original.L5X\x00Copy.L5X\x00") {
			t.Fatal("surface has no actual Git copy source record")
		}

		git, watcher := comparisonWatchACDServices(t)
		request := comparisonWatchAcquireACD(t, watcher, repo, FileComparisonRequest{Kind: "working", Path: "Copy.L5X", OldPath: "Original.L5X", Status: "copied"})
		got := git.CaptureFileComparison(t.Context(), repo, request)
		if got.HasError || got.WatchBaseline == nil || got.OldRevision.Path != "Original.L5X" || got.OldRevision.Content != "original source\n" || got.NewRevision.Path != "Copy.L5X" || got.FileDiff.Status != "copied" {
			t.Fatal("fresh added destination discarded its explicit existing copy source", got.Error)
		}
		missing := git.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "Copy.L5X", OldPath: "Missing.L5X", Status: "copied"})
		if !missing.HasError || missing.Identity != "" {
			t.Fatal("added copy invented a missing old original")
		}

	})
	t.Run("acd", func(t *testing.T) {
		repo, preview := acdComparisonFixture(t)
		nextSource := "Projects/Copy.ACD"
		nextPreview := filepath.Join(repo, "Projects", "Copy.preview")
		source, err := os.ReadFile(filepath.Join(repo, filepath.FromSlash(browseACD)))
		if err != nil {
			t.Fatal(err)
		}
		writeActionFile(t, repo, nextSource, source)
		if err = os.CopyFS(nextPreview, os.DirFS(preview)); err != nil {
			t.Fatal(err)
		}
		comparisonWatchResignACDFixture(t, nextPreview, nextSource)
		runGitCmd(t, repo, "add", ".")
		if oracle := actionGit(t, repo, "diff", "--name-status", "-z", "-M", "HEAD"); !strings.Contains(oracle, "A\x00"+nextSource+"\x00") {
			t.Fatal("fresh source pair does not report added destination")
		}
		if oracle := actionGit(t, repo, "diff", "--cached", "--name-status", "-z", "-C", "--find-copies-harder", "HEAD"); !strings.Contains(oracle, "C100\x00"+browseACD+"\x00"+nextSource+"\x00") {
			t.Fatal("surface has no actual project copy source record")
		}
		git, watcher := comparisonWatchACDServices(t)
		request := comparisonWatchAcquireACD(t, watcher, repo, FileComparisonRequest{Kind: "working", Path: nextSource, OldPath: browseACD, Status: "copied"})
		got := git.CaptureACDComparison(t.Context(), repo, request)
		if got.HasError || got.WatchBaseline == nil || got.OldRevision.SourcePath != browseACD || got.NewRevision.SourcePath != nextSource || got.OldRevision.Status != ACDPreviewVerified || got.NewRevision.Status != ACDPreviewVerified {
			t.Fatal("fresh added project discarded its explicit existing copy source", got.Error)
		}
		missing := git.CaptureACDComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: nextSource, OldPath: "Missing.ACD", Status: "copied"})
		if !missing.HasError || missing.Identity != "" {
			t.Fatal("added project invented a missing old source")
		}

	})
}

func TestComparisonWatchOutgoingWorkingRenameFollowsActualDestination(t *testing.T) {
	repo, git, _ := comparisonIdentityFixture(t)
	runGitCmd(t, repo, "mv", "Controller.L5X", "New.L5X")
	runGitCmd(t, repo, "commit", "-m", "Saved first name")
	watcher := NewFileWatcherService()
	git.SetFileWatcherService(watcher)
	t.Cleanup(func() { _ = watcher.ServiceShutdown() })
	logical := FileComparisonRequest{Kind: "working", Path: "New.L5X", OldPath: "Controller.L5X", Status: "renamed"}
	retained := git.CaptureFileComparison(t.Context(), repo, logical)
	if retained.HasError || retained.NewRevision.Path != "New.L5X" {
		t.Fatal("retained saved subject unavailable", retained.Error)
	}
	destination := "new/deep/Third.L5X"
	if err := os.MkdirAll(filepath.Join(repo, "new", "deep"), 0700); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, repo, "mv", "New.L5X", destination)
	if oracle := actionGit(t, repo, "diff", "--name-status", "-z", "-M", "HEAD"); !strings.Contains(oracle, "R100\x00New.L5X\x00"+destination+"\x00") {
		t.Fatal("no authoritative outgoing rename")
	}
	acquired := watcher.AcquireComparisonWatch(t.Context(), repo, logical)
	if acquired.State != "watching" {
		t.Fatal(acquired.Error)
	}
	request := logical
	request.WatchLeaseID = acquired.LeaseID
	got := git.CaptureFileComparison(t.Context(), repo, request)
	if got.HasError || got.WatchBaseline == nil || got.OldRevision.Path != "New.L5X" || got.NewRevision.Path != destination || got.NewRevision.State != "present" || got.NewRevision.Content != "native source\n" || got.FileDiff.Status != "renamed" {
		t.Fatal("Refresh lost the unique outgoing Git destination", got.Error)
	}
	before := watcher.CheckComparisonWatch(t.Context(), acquired.LeaseID)
	writeComparisonFile(t, repo, "new/deep/.gitattributes", "*.L5X text eol=crlf\n")
	awaitComparisonInvalidation(t, watcher, before)
	focused := watcher.CheckComparisonWatch(t.Context(), acquired.LeaseID)
	if focused.State != "watching" || focused.Identity == before.Identity {
		t.Fatal("learned destination parent conversion input was omitted", focused)
	}
	file := filepath.Join(repo, filepath.FromSlash(destination))
	info, err := os.Stat(file)
	if err != nil {
		t.Fatal(err)
	}
	writeComparisonFile(t, repo, destination, "native change\n")
	if err = os.Chtimes(file, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	awaitComparisonInvalidation(t, watcher, focused)
	if retained.NewRevision.Path != "New.L5X" || retained.NewRevision.Content != "native source\n" {
		t.Fatal("outgoing rename mutated the retained originals")
	}
}
func TestComparisonWatchWorkingDeletionAndRetainedCopyRemainDistinct(t *testing.T) {
	for _, kind := range []string{"deletion", "retained-copy"} {
		t.Run(kind, func(t *testing.T) {
			repo, git, request := comparisonIdentityFixture(t)
			switch kind {
			case "deletion":
				if err := os.Remove(filepath.Join(repo, request.Path)); err != nil {
					t.Fatal(err)
				}
			case "retained-copy":
				writeComparisonFile(t, repo, "Copy.L5X", "native source\n")
				runGitCmd(t, repo, "add", "Copy.L5X")
				if oracle := actionGit(t, repo, "diff", "--cached", "--name-status", "-z", "-C", "--find-copies-harder", "HEAD"); !strings.Contains(oracle, "C100\x00"+request.Path+"\x00Copy.L5X\x00") {
					t.Fatal("no actual retained-source copy edge")
				}
			}
			got := git.CaptureFileComparison(t.Context(), repo, request)
			if got.HasError || got.OldRevision.Path != request.Path || got.NewRevision.Path != request.Path {
				t.Fatal("nonrename borrowed a different current file", got.Error)
			}
			if kind == "deletion" && (got.NewRevision.State != "absent" || got.FileDiff.Status != "deleted") {
				t.Fatal("actual deletion followed an invented destination")
			}
			if kind == "retained-copy" && (got.NewRevision.State != "present" || got.NewRevision.Content != "native source\n") {
				t.Fatal("retained copy source followed its destination")
			}
		})
	}
}

func TestComparisonWatchLearnedACDParentConversionInputs(t *testing.T) {
	repo, preview := acdComparisonFixture(t)
	source := "Moved/Deep/Renamed.ACD"
	nextPreview := filepath.Join(repo, "Moved", "Deep", "Renamed.preview")
	if err := os.MkdirAll(filepath.Dir(nextPreview), 0700); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, repo, "mv", browseACD, source)
	relative, err := filepath.Rel(repo, preview)
	if err != nil {
		t.Fatal(err)
	}
	target, err := filepath.Rel(repo, nextPreview)
	if err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, repo, "mv", filepath.ToSlash(relative), filepath.ToSlash(target))
	comparisonWatchResignACDFixture(t, nextPreview, source)
	git, watcher := comparisonWatchACDServices(t)
	request := FileComparisonRequest{Kind: "working", Path: browseACD}
	state := watcher.AcquireComparisonWatch(t.Context(), repo, request)
	if state.State != "watching" {
		t.Fatal(state.Error)
	}
	request.WatchLeaseID = state.LeaseID
	got := git.CaptureACDComparison(t.Context(), repo, request)
	if got.HasError || got.WatchBaseline == nil || got.NewRevision.SourcePath != source || got.NewRevision.Status != ACDPreviewVerified {
		t.Fatal("associated current project could not be captured", got.Error)
	}
	baseline := watcher.CheckComparisonWatch(t.Context(), state.LeaseID)
	writeComparisonFile(t, repo, "Moved/Deep/.gitattributes", "*.ACD -text\n")
	awaitComparisonInvalidation(t, watcher, baseline)
	focused := watcher.CheckComparisonWatch(t.Context(), state.LeaseID)
	if focused.State != "watching" || focused.Identity == baseline.Identity {
		t.Fatal("learned ACD parent conversion input was not covered", focused)
	}
}
func TestComparisonOutgoingWorkingRenameRejectsAmbiguousRecords(t *testing.T) {
	cases := []struct {
		name      string
		files     []FileStatus
		target    string
		ambiguous bool
	}{
		{"unique", []FileStatus{{Path: "Deep/Third.L5X", OldPath: "New.L5X", Status: "renamed"}}, "Deep/Third.L5X", false},
		{"retained-copy", []FileStatus{{Path: "Copy.L5X", OldPath: "New.L5X", Status: "copied"}}, "New.L5X", false},
		{"deleted", []FileStatus{{Path: "New.L5X", Status: "deleted"}}, "New.L5X", false},
		{"ambiguous", []FileStatus{{Path: "A.L5X", OldPath: "New.L5X", Status: "renamed"}, {Path: "B.L5X", OldPath: "New.L5X", Status: "renamed"}}, "", true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			target, ambiguous := comparisonOutgoingWorkingRename("New.L5X", tc.files)
			if target != tc.target || ambiguous != tc.ambiguous {
				t.Fatal("correspondence uncertainty was guessed", target, ambiguous)
			}
		})
	}
}
