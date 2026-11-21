package services

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"iofabrik/internal/acdpair"
)

func TestComparisonDiscoveryRecoveredUnknownACDOwner(t *testing.T) {
	repo, preview := acdComparisonFixture(t)
	body, err := os.ReadFile(filepath.Join(repo, filepath.FromSlash(browseACD)))
	if err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, repo, "rm", browseACD)
	runGitCmd(t, repo, "commit", "-m", "Controlled missing source on both sides")
	selected := acdpair.Preview(browseACD) + "/" + acdpair.ContentRoot + "/Routine.xml"
	writeActionFile(t, preview, acdpair.ContentRoot+"/Routine.xml", []byte("changed readable XML\n"))
	comparisonWatchResignACDFixture(t, preview, browseACD)
	git, watcher := comparisonWatchACDServices(t)
	request := comparisonWatchAcquireACD(t, watcher, repo, FileComparisonRequest{Kind: "working", Path: selected})
	first := git.CaptureACDComparison(t.Context(), repo, request)
	if first.HasError || first.WatchBaseline == nil || first.NewRevision.SourcePath != "" {
		t.Fatalf("initial unknown owner missing: %#v", first)
	}
	before := watcher.CheckComparisonWatch(t.Context(), request.WatchLeaseID)
	writeActionFile(t, repo, browseACD, body)
	runGitCmd(t, repo, "add", browseACD)
	awaitComparisonInvalidation(t, watcher, before)
	after := watcher.CheckComparisonWatch(t.Context(), request.WatchLeaseID)
	fresh := git.CaptureACDComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: selected})
	t.Logf("before=%#v after=%#v oldOwner=%q newOwner=%q oldStatus=%s newStatus=%s", before, after, first.NewRevision.SourcePath, fresh.NewRevision.SourcePath, first.NewRevision.Status, fresh.NewRevision.Status)
	if fresh.HasError || fresh.NewRevision.SourcePath != browseACD {
		t.Fatal("fixture did not recover exact owner", fresh.Error)
	}
	if after.State != "watching" || !after.Changed {
		t.Fatalf("owner recovery was not verified: %#v", after)
	}
}

func TestComparisonDiscoverySourceCaseAlias(t *testing.T) {
	repo, _ := acdComparisonFixture(t)
	git, watcher := comparisonWatchACDServices(t)
	request := comparisonWatchAcquireACD(t, watcher, repo, FileComparisonRequest{Kind: "working", Path: browseACD})
	first := git.CaptureACDComparison(t.Context(), repo, request)
	if first.HasError || first.WatchBaseline == nil || first.NewRevision.Status != ACDPreviewVerified {
		t.Fatal("initial capture unavailable", first.Error)
	}
	before := watcher.CheckComparisonWatch(t.Context(), request.WatchLeaseID)
	alias := strings.TrimSuffix(browseACD, ".ACD") + ".acd"
	if _, err := os.Stat(filepath.Join(repo, filepath.FromSlash(alias))); err == nil {
		t.Skip("requires independently spelled source case aliases")
	}
	if alias == browseACD {
		t.Fatal("alias collision")
	}
	writeActionFile(t, repo, alias, []byte("new ambiguous ACD source\n"))
	runGitCmd(t, repo, "add", alias)
	awaitComparisonInvalidation(t, watcher, before)
	after := watcher.CheckComparisonWatch(t.Context(), request.WatchLeaseID)
	fresh := git.CaptureACDComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: browseACD})
	t.Logf("before=%#v after=%#v oldStatus=%s newStatus=%s freshError=%s", before, after, first.NewRevision.Status, fresh.NewRevision.Status, fresh.Error)
	if fresh.HasError || fresh.NewRevision.Status == ACDPreviewVerified {
		t.Fatal("fixture did not create unsafe source spelling", fresh.Error)
	}
	if after.State != "watching" || !after.Changed {
		t.Fatalf("source alias was not verified: %#v", after)
	}
}

func TestComparisonDiscoveryDeletedSubjectGainsRenameCounterpart(t *testing.T) {
	repo, git, watcher, initial := comparisonWatchFixture(t, "Old.L5X")
	if err := os.Remove(filepath.Join(repo, "Old.L5X")); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, repo, "add", "Old.L5X")
	runGitCmd(t, repo, "update-index", "--refresh")
	watcher.ReleaseComparisonWatch(initial.LeaseID)
	acquired := watcher.AcquireComparisonWatch(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "Old.L5X"})
	request := FileComparisonRequest{Kind: "working", Path: "Old.L5X", WatchLeaseID: acquired.LeaseID}
	first := git.CaptureFileComparison(t.Context(), repo, request)
	if first.HasError || first.WatchBaseline == nil || first.NewRevision.State != "absent" {
		t.Fatal("initial deletion missing", first.Error)
	}
	before := watcher.CheckComparisonWatch(t.Context(), request.WatchLeaseID)
	writeComparisonFile(t, repo, "Moved/New.L5X", "previous\n")
	runGitCmd(t, repo, "add", "Moved/New.L5X")
	awaitComparisonInvalidation(t, watcher, before)
	after := watcher.CheckComparisonWatch(t.Context(), request.WatchLeaseID)
	fresh := git.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "Old.L5X"})
	t.Logf("before=%#v after=%#v oldNewPath=%q oldNewState=%s newNewPath=%q newNewState=%s", before, after, first.NewRevision.Path, first.NewRevision.State, fresh.NewRevision.Path, fresh.NewRevision.State)
	if fresh.HasError || fresh.NewRevision.Path != "Moved/New.L5X" || fresh.NewRevision.State != "present" {
		t.Fatal("fixture did not create unique current rename counterpart", fresh.Error)
	}
	if after.State != "watching" || !after.Changed {
		t.Fatalf("rename counterpart was not verified: %#v", after)
	}
}

func TestComparisonDiscoveryOwnerSiblingControls(t *testing.T) {
	for _, tc := range []struct {
		name, relative string
		expected       ACDPreviewStatus
	}{
		{"preview-leaf-case-alias", "Projects/Controller.PREVIEW/unrelated.txt", ACDPreviewUnsafe},
		{"ancestor-case-alias", "projects/unrelated.txt", ACDPreviewVerified},
		{"unrelated-sibling", "Projects/Unrelated.txt", ACDPreviewVerified},
	} {
		t.Run(tc.name, func(t *testing.T) {
			repo, _ := acdComparisonFixture(t)
			git, watcher := comparisonWatchACDServices(t)
			request := comparisonWatchAcquireACD(t, watcher, repo, FileComparisonRequest{Kind: "working", Path: browseACD})
			first := git.CaptureACDComparison(t.Context(), repo, request)
			if first.HasError || first.WatchBaseline == nil || first.NewRevision.Status != ACDPreviewVerified {
				t.Fatal("initial capture unavailable", first.Error)
			}
			before := watcher.CheckComparisonWatch(t.Context(), request.WatchLeaseID)
			if tc.name == "preview-leaf-case-alias" {
				if _, err := os.Stat(filepath.Join(repo, "Projects/Controller.PREVIEW")); err == nil {
					t.Skip("requires independently spelled preview case aliases")
				}
			}
			writeActionFile(t, repo, tc.relative, []byte("controlled sibling\n"))
			runGitCmd(t, repo, "add", tc.relative)
			awaitComparisonInvalidation(t, watcher, before)
			after := watcher.CheckComparisonWatch(t.Context(), request.WatchLeaseID)
			fresh := git.CaptureACDComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: browseACD})
			t.Logf("unstaged hint before=%#v after=%#v", before, after)
			t.Logf("after=%#v oldStatus=%s newStatus=%s freshError=%s", after, first.NewRevision.Status, fresh.NewRevision.Status, fresh.Error)
			if fresh.HasError || fresh.NewRevision.Status != tc.expected {
				t.Fatalf("unexpected discovery control status: want %s, got %s, %s", tc.expected, fresh.NewRevision.Status, fresh.Error)
			}
			if after.State != "watching" || after.Changed != (tc.expected != ACDPreviewVerified) {
				t.Fatalf("selective sibling verification failed: %#v", after)
			}
		})
	}
}

func TestComparisonDiscoveryUnstagedOwnerRecovery(t *testing.T) {
	repo, preview := acdComparisonFixture(t)
	body, err := os.ReadFile(filepath.Join(repo, filepath.FromSlash(browseACD)))
	if err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, repo, "rm", browseACD)
	runGitCmd(t, repo, "commit", "-m", "Controlled missing source on both sides")
	selected := acdpair.Preview(browseACD) + "/" + acdpair.ContentRoot + "/Routine.xml"
	writeActionFile(t, preview, acdpair.ContentRoot+"/Routine.xml", []byte("changed readable XML\n"))
	comparisonWatchResignACDFixture(t, preview, browseACD)
	git, watcher := comparisonWatchACDServices(t)
	request := comparisonWatchAcquireACD(t, watcher, repo, FileComparisonRequest{Kind: "working", Path: selected})
	first := git.CaptureACDComparison(t.Context(), repo, request)
	if first.HasError || first.WatchBaseline == nil || first.NewRevision.SourcePath != "" {
		t.Fatalf("initial unknown owner missing: %#v", first)
	}
	before := watcher.CheckComparisonWatch(t.Context(), request.WatchLeaseID)
	writeActionFile(t, repo, browseACD, body)
	// No staging: the native sibling hint must schedule verification.
	awaitComparisonInvalidation(t, watcher, before)
	after := watcher.CheckComparisonWatch(t.Context(), request.WatchLeaseID)
	fresh := git.CaptureACDComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: selected})
	t.Logf("before=%#v after=%#v oldOwner=%q newOwner=%q oldStatus=%s newStatus=%s", before, after, first.NewRevision.SourcePath, fresh.NewRevision.SourcePath, first.NewRevision.Status, fresh.NewRevision.Status)
	if fresh.HasError || fresh.NewRevision.SourcePath != browseACD {
		t.Fatal("fixture did not recover exact owner", fresh.Error)
	}
	if after.State != "watching" || !after.Changed {
		t.Fatalf("owner recovery was not verified: %#v", after)
	}
}

func TestComparisonDiscoveryUnstagedSiblingHints(t *testing.T) {
	for _, tc := range []struct {
		name, path string
		changed    bool
	}{
		{"source-case", "Projects/Controller.acd", true},
		{"preview-case", "Projects/Controller.PREVIEW/unrelated.txt", true},
		{"unrelated", "Projects/Unrelated.txt", false},
		{"ancestor-case", "projects/unrelated.txt", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			repo, _ := acdComparisonFixture(t)
			git, watcher := comparisonWatchACDServices(t)
			request := comparisonWatchAcquireACD(t, watcher, repo, FileComparisonRequest{Kind: "working", Path: browseACD})
			first := git.CaptureACDComparison(t.Context(), repo, request)
			if first.HasError || first.WatchBaseline == nil || first.NewRevision.Status != ACDPreviewVerified {
				t.Fatal(first.Error)
			}
			before := watcher.CheckComparisonWatch(t.Context(), request.WatchLeaseID)
			if tc.changed {
				check := tc.path
				if tc.name == "preview-case" {
					check = "Projects/Controller.PREVIEW"
				}
				if _, err := os.Stat(filepath.Join(repo, filepath.FromSlash(check))); err == nil {
					t.Skip("requires independently spelled case aliases")
				}
			}
			writeActionFile(t, repo, tc.path, []byte("unstaged sibling\n"))
			if tc.changed {
				deadline := time.Now().Add(3 * time.Second)
				for {
					watcher.mu.Lock()
					state := watcher.comparisonStateLocked(watcher.comparisonWatches[request.WatchLeaseID])
					watcher.mu.Unlock()
					if state.Changed {
						break
					}
					if time.Now().After(deadline) {
						t.Fatal("unstaged sibling hint did not verify changed inputs", state)
					}
					time.Sleep(5 * time.Millisecond)
				}
			} else {
				time.Sleep(40 * time.Millisecond)
			}
			after := watcher.CheckComparisonWatch(t.Context(), request.WatchLeaseID)
			t.Logf("native hint before=%#v after=%#v", before, after)
			fresh := git.CaptureACDComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: browseACD})
			if fresh.HasError {
				t.Fatal(fresh.Error)
			}
			if after.Changed != tc.changed {
				t.Fatalf("selective native result=%#v", after)
			}
			if (fresh.NewRevision.Status != ACDPreviewVerified) != tc.changed {
				t.Fatal("native predicate differed from actual capture", fresh.NewRevision.Status)
			}
		})
	}
}

func TestComparisonDiscoveryRenameControls(t *testing.T) {
	for _, mode := range []string{"unrelated-add", "index-stat-refresh", "existing-copy-source"} {
		t.Run(mode, func(t *testing.T) {
			repo, git, watcher, initial := comparisonWatchFixture(t, "Old.L5X")
			if mode != "existing-copy-source" {
				if err := os.Remove(filepath.Join(repo, "Old.L5X")); err != nil {
					t.Fatal(err)
				}
				runGitCmd(t, repo, "add", "Old.L5X")
			}
			runGitCmd(t, repo, "update-index", "--refresh")
			watcher.ReleaseComparisonWatch(initial.LeaseID)
			state := watcher.AcquireComparisonWatch(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "Old.L5X"})
			request := FileComparisonRequest{Kind: "working", Path: "Old.L5X", WatchLeaseID: state.LeaseID}
			first := git.CaptureFileComparison(t.Context(), repo, request)
			if first.HasError || first.WatchBaseline == nil {
				t.Fatal(first.Error)
			}
			switch mode {
			case "unrelated-add":
				writeComparisonFile(t, repo, "Moved/Unrelated.L5X", "different original\n")
				runGitCmd(t, repo, "add", "Moved/Unrelated.L5X")
			case "existing-copy-source":
				writeComparisonFile(t, repo, "Moved/Copy.L5X", "previous\n")
				runGitCmd(t, repo, "add", "Moved/Copy.L5X")
			case "index-stat-refresh":
				runGitCmd(t, repo, "update-index", "--refresh")
			}
			after := watcher.CheckComparisonWatch(t.Context(), request.WatchLeaseID)
			fresh := git.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "Old.L5X"})
			if fresh.HasError || fresh.NewRevision != first.NewRevision || after.Changed {
				t.Fatalf("unrelated correspondence became stale: %#v %s", after, fresh.Error)
			}
		})
	}
}

func TestComparisonDiscoveryCaptureBindsOwnerPredicates(t *testing.T) {
	repo, preview := acdComparisonFixture(t)
	source, err := os.ReadFile(filepath.Join(repo, filepath.FromSlash(browseACD)))
	if err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, repo, "rm", browseACD)
	runGitCmd(t, repo, "commit", "-m", "Orphan preview baseline")
	selected := acdpair.Preview(browseACD) + "/" + acdpair.ContentRoot + "/Routine.xml"
	writeActionFile(t, preview, acdpair.ContentRoot+"/Routine.xml", []byte("changed XML\n"))
	comparisonWatchResignACDFixture(t, preview, browseACD)
	git, watcher := comparisonWatchACDServices(t)
	request := comparisonWatchAcquireACD(t, watcher, repo, FileComparisonRequest{Kind: "working", Path: selected})
	result := git.captureACDComparison(t.Context(), repo, request, func() { writeActionFile(t, repo, browseACD, source) })
	if !result.HasError || result.WatchBaseline != nil {
		t.Fatal("capture certified an earlier owner-discovery predicate")
	}
}

func TestComparisonDiscoveryCanceledVerification(t *testing.T) {
	repo, git, watcher, state := comparisonWatchFixture(t, "Old.L5X")
	capture := git.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "Old.L5X", WatchLeaseID: state.LeaseID})
	if capture.HasError || capture.WatchBaseline == nil {
		t.Fatal(capture.Error)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	checked := watcher.CheckComparisonWatch(ctx, state.LeaseID)
	if checked.Changed {
		t.Fatal("cancellation alone claimed a verified change")
	}
}
