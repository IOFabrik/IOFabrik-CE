package services

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestComparisonWatchVerifiesCapturedPathsAndBytes(t *testing.T) {
	tests := []struct {
		name    string
		changed bool
		mutate  func(*testing.T, string, string)
	}{
		{"reads", false, func(t *testing.T, repo, file string) {
			_, err := os.ReadFile(file)
			if err != nil {
				t.Fatal(err)
			}
		}},
		{"filesystem timestamp", false, func(t *testing.T, repo, file string) {
			if err := os.Chtimes(file, time.Now(), time.Now().Add(time.Hour)); err != nil {
				t.Fatal(err)
			}
		}},
		{"same bytes rewritten", false, func(t *testing.T, repo, file string) {
			data, err := os.ReadFile(file)
			if err != nil {
				t.Fatal(err)
			}
			if err = os.WriteFile(file, data, 0600); err != nil {
				t.Fatal(err)
			}
		}},
		{"content timestamp", true, func(t *testing.T, repo, file string) {
			writeActionFile(t, repo, filepath.ToSlash(mustComparisonRelative(t, repo, file)), []byte(`<Routine ExportDate="2026-11-20"/>`))
		}},
		{"edit restored filesystem timestamp", true, func(t *testing.T, repo, file string) {
			before, err := os.Stat(file)
			if err != nil {
				t.Fatal(err)
			}
			if err = os.WriteFile(file, []byte("different exported bytes"), 0600); err != nil {
				t.Fatal(err)
			}
			if err = os.Chtimes(file, before.ModTime(), before.ModTime()); err != nil {
				t.Fatal(err)
			}
		}},
		{"deep addition outside selection", true, func(t *testing.T, repo, file string) {
			name := filepath.Join(filepath.Dir(file), "Programs", "P", "Routines", "Deep.st")
			if err := os.MkdirAll(filepath.Dir(name), 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(name, []byte("new export"), 0600); err != nil {
				t.Fatal(err)
			}
		}},
		{"deep deletion outside selection", true, func(t *testing.T, repo, file string) {
			if err := os.Remove(file); err != nil {
				t.Fatal(err)
			}
		}},
		{"deep rename outside selection", true, func(t *testing.T, repo, file string) {
			if err := os.Rename(file, filepath.Join(filepath.Dir(file), "Renamed.xml")); err != nil {
				t.Fatal(err)
			}
		}},
		{"unrelated preview parent file", false, func(t *testing.T, repo, file string) {
			preview := strings.TrimSuffix(filepath.FromSlash(browseACD), filepath.Ext(browseACD)) + ".preview"
			if err := os.WriteFile(filepath.Join(repo, preview, "unrelated.txt"), []byte("not an exported input"), 0600); err != nil {
				t.Fatal(err)
			}
		}},
		{"unrelated project", false, func(t *testing.T, repo, file string) { writeComparisonFile(t, repo, "Other.L5X", "unrelated") }},
		{"same source bytes rewritten", false, func(t *testing.T, repo, file string) {
			name := filepath.Join(repo, filepath.FromSlash(browseACD))
			data, err := os.ReadFile(name)
			if err != nil {
				t.Fatal(err)
			}
			if err = os.WriteFile(name, data, 0600); err != nil {
				t.Fatal(err)
			}
		}},
		{"source bytes changed", true, func(t *testing.T, repo, file string) {
			writeActionFile(t, repo, browseACD, []byte("changed ACD source"))
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			repo, preview := acdComparisonFixture(t)
			deep := "RSLogix5000Content/Programs/P/Routines/Deep.st"
			writeActionFile(t, preview, deep, []byte("ExportDate := '2026-11-19';\n"))
			comparisonWatchResignACDFixture(t, preview, browseACD)
			git, watcher := comparisonWatchACDServices(t)
			request := comparisonWatchAcquireACD(t, watcher, repo, FileComparisonRequest{Kind: "working", Path: browseACD})
			captured := git.CaptureACDComparison(t.Context(), repo, request)
			if captured.HasError || captured.WatchBaseline == nil {
				t.Fatal("missing captured byte baseline", captured.Error)
			}
			file := filepath.Join(preview, filepath.FromSlash(deep))
			tt.mutate(t, repo, file)
			state := watcher.CheckComparisonWatch(t.Context(), request.WatchLeaseID)
			if state.State != "watching" || state.Changed != tt.changed {
				t.Fatalf("verified result = %#v, expected changed=%t", state, tt.changed)
			}
			if captured.Identity == "" || captured.NewRevision.Status != ACDPreviewVerified {
				t.Fatal("monitoring changed retained captured originals")
			}
		})
	}
}

func TestComparisonWatchContentReadFailureIsUncertain(t *testing.T) {
	repo, git, watcher, state := comparisonWatchFixture(t, "Controller.L5X")
	request := FileComparisonRequest{Kind: "working", Path: "Controller.L5X", WatchLeaseID: state.LeaseID}
	capture := git.CaptureFileComparison(t.Context(), repo, request)
	if capture.HasError || capture.WatchBaseline == nil {
		t.Fatal(capture.Error)
	}
	name := filepath.Join(repo, request.Path)
	if err := os.Chmod(name, 0000); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(name, 0600) })
	checked := watcher.CheckComparisonWatch(t.Context(), state.LeaseID)
	if checked.State != "unavailable" || checked.Changed || capture.NewRevision.Content != "previous\n" {
		t.Fatal("read failure claimed changed/current content or discarded originals", checked)
	}
}

func TestComparisonWatchVerifiesPublishedBytesAfterCoverageGap(t *testing.T) {
	for _, changed := range []bool{false, true} {
		t.Run(map[bool]string{false: "same bytes", true: "changed bytes"}[changed], func(t *testing.T) {
			repo, preview := acdComparisonFixture(t)
			path := "RSLogix5000Content/Programs/P/Routines/Published.st"
			writeActionFile(t, preview, path, []byte("Value := 1;\n"))
			comparisonWatchResignACDFixture(t, preview, browseACD)
			git, watcher := comparisonWatchACDServices(t)
			request := comparisonWatchAcquireACD(t, watcher, repo, FileComparisonRequest{Kind: "working", Path: browseACD})
			captured := git.CaptureACDComparison(t.Context(), repo, request)
			if captured.HasError || captured.WatchBaseline == nil {
				t.Fatal("missing captured byte baseline", captured.Error)
			}
			resume, err := watcher.suspendSubtree(preview)
			if err != nil {
				t.Fatal(err)
			}
			defer resume()
			content := "Value := 1;\n"
			if changed {
				content = "Value := 2;\n"
			}
			writeActionFile(t, preview, path, []byte(content))
			during := watcher.CheckComparisonWatch(t.Context(), request.WatchLeaseID)
			if during.State != "unavailable" || during.Changed {
				t.Fatal("verification inspected an unfinished publication", during)
			}
			resume()
			state := watcher.CheckComparisonWatch(t.Context(), request.WatchLeaseID)
			if state.State != "unavailable" || state.Changed != changed {
				t.Fatalf("publication result = %#v, expected separate uncertainty and changed=%t", state, changed)
			}
		})
	}
}

func mustComparisonRelative(t *testing.T, root, file string) string {
	t.Helper()
	name, err := filepath.Rel(root, file)
	if err != nil {
		t.Fatal(err)
	}
	return name
}

func TestComparisonWatchVerifiedChangeLatchesUntilFreshCapture(t *testing.T) {
	repo, git, watcher, state := comparisonWatchFixture(t, "Controller.L5X")
	request := FileComparisonRequest{Kind: "working", Path: "Controller.L5X", WatchLeaseID: state.LeaseID}
	first := git.CaptureFileComparison(t.Context(), repo, request)
	if first.HasError || first.WatchBaseline == nil {
		t.Fatal(first.Error)
	}
	writeComparisonFile(t, repo, request.Path, "changed\n")
	if state = watcher.CheckComparisonWatch(t.Context(), state.LeaseID); !state.Changed {
		t.Fatal("actual bytes were not verified")
	}
	writeComparisonFile(t, repo, request.Path, "previous\n")
	if state = watcher.CheckComparisonWatch(t.Context(), state.LeaseID); !state.Changed {
		t.Fatal("reversion cleared verified stale evidence")
	}
	request.WatchLeaseID = ""
	// Settle Git's stat-cache refresh for the restored original before arming
	// the new lease. An index replacement during capture correctly rejects it.
	runGitCmd(t, repo, "update-index", "--refresh")
	next := watcher.AcquireComparisonWatch(t.Context(), repo, request)
	request.WatchLeaseID = next.LeaseID
	fresh := git.CaptureFileComparison(t.Context(), repo, request)
	if fresh.HasError || fresh.WatchBaseline == nil || watcher.CheckComparisonWatch(t.Context(), next.LeaseID).Changed {
		t.Fatal("fresh capture retained old stale evidence", fresh.Error)
	}
}

func TestComparisonWatchBusAndMonitoringFailureDoNotProveChanges(t *testing.T) {
	repo, git, watcher, state := comparisonWatchFixture(t, "Controller.L5X")
	request := FileComparisonRequest{Kind: "working", Path: "Controller.L5X", WatchLeaseID: state.LeaseID}
	if captured := git.CaptureFileComparison(t.Context(), repo, request); captured.HasError || captured.WatchBaseline == nil {
		t.Fatal(captured.Error)
	}
	watcher.mu.Lock()
	lease := watcher.comparisonWatches[state.LeaseID]
	watcher.mu.Unlock()
	bus := NewRepoEventBus()
	watcher.SetRepoEventBus(bus)
	bus.Publish(RepoMutated{RepoPath: repo, Reason: RepoMutationOther})
	checked := watcher.CheckComparisonWatch(t.Context(), state.LeaseID)
	if checked.Changed || checked.State != "watching" {
		t.Fatal("notification without changed bytes marked stale", checked)
	}
	watcher.failComparisonWatch(lease)
	checked = watcher.CheckComparisonWatch(t.Context(), state.LeaseID)
	if checked.Changed || checked.State != "unavailable" {
		t.Fatal("monitoring loss was treated as changed content", checked)
	}
}

func TestComparisonWatchVerifiesNativeChangesWithoutFocus(t *testing.T) {
	repo, git, watcher, state := comparisonWatchFixture(t, "Controller.L5X")
	request := FileComparisonRequest{Kind: "working", Path: "Controller.L5X", WatchLeaseID: state.LeaseID}
	if capture := git.CaptureFileComparison(t.Context(), repo, request); capture.HasError || capture.WatchBaseline == nil {
		t.Fatal(capture.Error)
	}
	verified := make(chan ComparisonWatchState, 1)
	watcher.comparisonEmit = func(state ComparisonWatchState) {
		if state.Changed {
			select {
			case verified <- state:
			default:
			}
		}
	}
	writeComparisonFile(t, repo, request.Path, "actual new source\n")
	select {
	case state := <-verified:
		if state.State != "watching" {
			t.Fatal("change was not verified", state)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("native notification never verified actual source bytes")
	}
}

func TestComparisonWatchVerifiesGitAndExternalControlChanges(t *testing.T) {
	for _, change := range []string{"HEAD", "external attributes"} {
		t.Run(change, func(t *testing.T) {
			repo, git, watcher, state := comparisonWatchFixture(t, "Controller.L5X")
			attributes := filepath.Join(t.TempDir(), "attributes")
			if change == "external attributes" {
				if err := os.WriteFile(attributes, []byte("*.L5X text\n"), 0600); err != nil {
					t.Fatal(err)
				}
				runGitCmd(t, repo, "config", "core.attributesFile", attributes)
			}
			request := FileComparisonRequest{Kind: "working", Path: "Controller.L5X", WatchLeaseID: state.LeaseID}
			if capture := git.CaptureFileComparison(t.Context(), repo, request); capture.HasError || capture.WatchBaseline == nil {
				t.Fatal(capture.Error)
			}
			if change == "HEAD" {
				runGitCmd(t, repo, "commit", "--allow-empty", "-m", "Actual new revision")
			} else {
				info, err := os.Stat(attributes)
				if err != nil {
					t.Fatal(err)
				}
				if err = os.Chtimes(attributes, info.ModTime(), info.ModTime().Add(time.Hour)); err != nil {
					t.Fatal(err)
				}
				if unchanged := watcher.CheckComparisonWatch(t.Context(), state.LeaseID); unchanged.Changed || unchanged.State != "watching" {
					t.Fatal("control timestamp falsely changed review", unchanged)
				}
				if err = os.WriteFile(attributes, []byte("*.L5X -text\n"), 0600); err != nil {
					t.Fatal(err)
				}
			}
			if checked := watcher.CheckComparisonWatch(t.Context(), state.LeaseID); !checked.Changed || checked.State != "watching" {
				t.Fatal("actual Git/control change was missed", checked)
			}
		})
	}
}
