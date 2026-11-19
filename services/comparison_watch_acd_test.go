package services

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"iofabrik/internal/acdpair"
	"iofabrik/internal/acdpairtest"
)

// These are additional acceptance cases for the implemented capture/lease
// contract. The issue's original deep native-watch failure is recorded separately.
func comparisonWatchResignACDFixture(t *testing.T, preview, source string) {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(preview, acdpair.ManifestName))
	if err != nil {
		t.Fatal(err)
	}
	var manifest acdpair.Manifest
	if err = json.Unmarshal(data, &manifest); err != nil {
		t.Fatal(err)
	}
	manifest.Source.Path = source
	manifest.Files = nil
	for _, file := range previewFixtureInventory(t, preview) {
		if file.Path != acdpair.ManifestName {
			manifest.Files = append(manifest.Files, file)
		}
	}
	acdpairtest.Sign(&manifest)
	writeBrowseManifest(t, preview, manifest)
}
func comparisonWatchACDServices(t *testing.T) (*GitService, *FileWatcherService) {
	t.Helper()
	g := NewGitService()
	watcher := NewFileWatcherService()
	g.SetFileWatcherService(watcher)
	t.Cleanup(func() { _ = watcher.ServiceShutdown() })
	return g, watcher
}
func comparisonWatchAcquireACD(t *testing.T, w *FileWatcherService, repo string, request FileComparisonRequest) FileComparisonRequest {
	t.Helper()
	state := w.AcquireComparisonWatch(t.Context(), repo, request)
	if state.State != "watching" || state.Identity == "" || state.LeaseID == "" {
		t.Fatalf("ACD monitoring unavailable: %s", state.Error)
	}
	request.WatchLeaseID = state.LeaseID
	return request
}
func comparisonWatchAssertACDBaseline(t *testing.T, w *FileWatcherService, capture ACDComparisonCapture) {
	t.Helper()
	if capture.HasError || capture.Identity == "" || capture.WatchBaseline == nil {
		t.Fatalf("ACD capture has no continuously monitored baseline: %s", capture.Error)
	}
	baseline := capture.WatchBaseline
	state := w.CheckComparisonWatch(t.Context(), baseline.LeaseID)
	if state.State != "watching" || state.Identity != baseline.Identity || state.Revision != baseline.Revision {
		t.Fatalf("capture baseline differs from live monitoring: %s", state.State)
	}
}
func TestComparisonWatchACDCaptureBindsCompleteSignedPair(t *testing.T) {
	repo, preview := acdComparisonFixture(t)
	previous := acdFixtureBytes(t, preview)
	updateACDComparisonFixture(t, repo, preview, "current")
	current := acdFixtureBytes(t, preview)
	g, w := comparisonWatchACDServices(t)
	request := comparisonWatchAcquireACD(t, w, repo, FileComparisonRequest{Kind: "working", Path: browseACD})
	got := g.CaptureACDComparison(t.Context(), repo, request)
	comparisonWatchAssertACDBaseline(t, w, got)
	if got.OldRevision.Status != ACDPreviewVerified || got.NewRevision.Status != ACDPreviewVerified || got.OldRevision.SourceKind != ComparisonSourceFile || got.NewRevision.SourceKind != ComparisonSourceFile {
		t.Fatal("full signed contexts lost their observed source provenance")
	}
	encoded, err := json.Marshal(got)
	if err != nil {
		t.Fatal(err)
	}
	var contract acdCaptureContract
	if err = json.Unmarshal(encoded, &contract); err != nil {
		t.Fatal(err)
	}
	assertACDRevisionBytes(t, contract.OldRevision, previous)
	assertACDRevisionBytes(t, contract.NewRevision, current)
}
func TestComparisonWatchACDRejectsMutationsInsideFinalCaptureFence(t *testing.T) {
	for _, changed := range []string{"dependency", "source", "manifest"} {
		t.Run(changed, func(t *testing.T) {
			repo, preview := acdComparisonFixture(t)
			dependency := acdpair.ContentRoot + "/AddOnInstructionDefinitions/A/Types/Deep/Dependency.xml"
			writeActionFile(t, preview, dependency, []byte("<DataType Name=\"Healthy\"/>\n"))
			comparisonWatchResignACDFixture(t, preview, browseACD)
			runGitCmd(t, repo, "add", ".")
			runGitCmd(t, repo, "commit", "-m", "Controlled complete nested context")
			g, w := comparisonWatchACDServices(t)
			request := comparisonWatchAcquireACD(t, w, repo, FileComparisonRequest{Kind: "working", Path: browseACD})
			invoked := false
			got := g.captureACDComparison(t.Context(), repo, request, func() {
				invoked = true
				switch changed {
				case "dependency":
					writeActionFile(t, preview, dependency, []byte("<DataType Name=\"Changed\"/>\n"))
				case "source":
					writeActionFile(t, repo, browseACD, []byte("changed current project source"))
				case "manifest":
					data, err := os.ReadFile(filepath.Join(preview, acdpair.ManifestName))
					if err != nil {
						t.Fatal(err)
					}
					writeActionFile(t, preview, acdpair.ManifestName, append(data, '\n'))
				}
			})
			if !invoked || !got.HasError || got.WatchBaseline != nil || got.Identity != "" {
				t.Fatal("capture published old bytes with a newer monitoring baseline")
			}
		})
	}
}
func TestComparisonWatchACDArmsGitRenamedCurrentRootBeforeCaptureBytes(t *testing.T) {
	repo, preview := acdComparisonFixture(t)
	dependency := acdpair.ContentRoot + "/Programs/P/Routines/Deep/Dependency.st"
	original := []byte("Value := 1;\n")
	writeActionFile(t, preview, dependency, original)
	comparisonWatchResignACDFixture(t, preview, browseACD)
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Controlled original context")
	oldRoot := acdpair.Preview(browseACD)
	nextSource := "Moved/Renamed.ACD"
	nextRoot := acdpair.Preview(nextSource)
	if err := os.Mkdir(filepath.Join(repo, "Moved"), 0700); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, repo, "mv", browseACD, nextSource)
	runGitCmd(t, repo, "mv", oldRoot, nextRoot)
	nextPreview := filepath.Join(repo, filepath.FromSlash(nextRoot))
	writeActionFile(t, nextPreview, acdpair.ContentRoot+"/Routine.xml", []byte(strings.Repeat("new current routine body\n", 40)))
	comparisonWatchResignACDFixture(t, nextPreview, nextSource)
	if err := os.Remove(filepath.Join(repo, "Projects")); err != nil {
		t.Fatal(err)
	}
	selected := oldRoot + "/" + acdpair.ContentRoot + "/Routine.xml"
	oracle := actionGit(t, repo, "diff", "--name-status", "-z", "-M", "HEAD", "--")
	if !strings.Contains(oracle, "R100\x00"+browseACD+"\x00"+nextSource+"\x00") || !strings.Contains(oracle, "D\x00"+selected+"\x00") {
		t.Fatal("fixture has no authoritative source rename/deleted physical subject")
	}
	g, w := comparisonWatchACDServices(t)
	request := comparisonWatchAcquireACD(t, w, repo, FileComparisonRequest{Kind: "working", Path: selected})
	healthy := g.CaptureACDComparison(t.Context(), repo, request)
	comparisonWatchAssertACDBaseline(t, w, healthy)
	if healthy.NewRevision.SourcePath != nextSource || healthy.NewRevision.Status != ACDPreviewVerified {
		t.Fatal("Git-associated current root was not retained")
	}
	var physicalDeleted bool
	for _, file := range healthy.FileDiffs {
		if file.File.Path == selected {
			physicalDeleted = true
			if file.NewRevision.State != "absent" || file.NewRevision.Path != selected {
				t.Fatal("deleted physical Raw borrowed current-root bytes")
			}
		}
	}
	if !physicalDeleted {
		t.Fatal("selected deleted physical original missing")
	}
	invoked := false
	got := g.captureACDComparison(t.Context(), repo, request, func() {
		invoked = true
		w.mu.Lock()
		before := w.comparisonStateLocked(w.comparisonWatches[request.WatchLeaseID])
		w.mu.Unlock()
		file := filepath.Join(nextPreview, filepath.FromSlash(dependency))
		info, err := os.Stat(file)
		if err != nil {
			t.Fatal(err)
		}
		writeActionFile(t, nextPreview, dependency, []byte("Value := 2;\n"))
		writeActionFile(t, nextPreview, dependency, original)
		if err = os.Chtimes(file, info.ModTime(), info.ModTime()); err != nil {
			t.Fatal(err)
		}
		// Final content verification sees the original exact bytes/metadata again;
		// only continuously armed native coverage can reject this monitoring race.
		awaitComparisonInvalidation(t, w, before)
	})
	if !invoked || !got.HasError || got.WatchBaseline != nil {
		t.Fatal("current renamed-root native race was missed")
	}
	actual, err := os.ReadFile(filepath.Join(nextPreview, filepath.FromSlash(dependency)))
	if err != nil || !bytes.Equal(actual, original) {
		t.Fatal("controlled restored original differs")
	}
}
func TestComparisonWatchACDProjectLeasesRemainIndependent(t *testing.T) {
	repo, preview := acdComparisonFixture(t)
	otherSource := "Other/Independent.ACD"
	otherPreview := filepath.Join(repo, filepath.FromSlash(acdpair.Preview(otherSource)))
	source, err := os.ReadFile(filepath.Join(repo, filepath.FromSlash(browseACD)))
	if err != nil {
		t.Fatal(err)
	}
	writeActionFile(t, repo, otherSource, source)
	if err = os.CopyFS(otherPreview, os.DirFS(preview)); err != nil {
		t.Fatal(err)
	}
	dependency := acdpair.ContentRoot + "/Programs/P/Routines/Deep/Independent.st"
	writeActionFile(t, otherPreview, dependency, []byte("Value := 1;\n"))
	comparisonWatchResignACDFixture(t, otherPreview, otherSource)
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Controlled independent project contexts")
	g, w := comparisonWatchACDServices(t)
	first := comparisonWatchAcquireACD(t, w, repo, FileComparisonRequest{Kind: "working", Path: browseACD})
	second := comparisonWatchAcquireACD(t, w, repo, FileComparisonRequest{Kind: "working", Path: otherSource})
	if first.WatchLeaseID == second.WatchLeaseID {
		t.Fatal("independent projects share a native lease")
	}
	firstCapture := g.CaptureACDComparison(t.Context(), repo, first)
	comparisonWatchAssertACDBaseline(t, w, firstCapture)
	secondCapture := g.CaptureACDComparison(t.Context(), repo, second)
	comparisonWatchAssertACDBaseline(t, w, secondCapture)
	state := w.CheckComparisonWatch(t.Context(), second.WatchLeaseID)
	if !w.ReleaseComparisonWatch(first.WatchLeaseID).Success {
		t.Fatal("first review did not release")
	}
	writeActionFile(t, otherPreview, dependency, []byte("Value := 2;\n"))
	awaitComparisonInvalidation(t, w, state)
	if w.CheckComparisonWatch(t.Context(), first.WatchLeaseID).State != "released" {
		t.Fatal("closed review retained its lease")
	}
}

// This opt-in reporter reuses the exact original fixture manifest used by the
// independent byte-oracle query test. It never mutates those repositories.
func TestComparisonWatchRealACDFixtures(t *testing.T) {
	manifest := os.Getenv("IOFABRIK_ACD_COMPARISON_FIXTURES")
	if manifest == "" {
		t.Skip("external exact ACD comparison fixtures are not configured")
	}
	data, err := os.ReadFile(manifest)
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name, RepoPath               string
		Request                      FileComparisonRequest
		OldStatus, NewStatus         ACDPreviewStatus
		OldSourceKind, NewSourceKind ComparisonSourceKind
	}
	if err = json.Unmarshal(data, &cases); err != nil || len(cases) == 0 {
		t.Fatal("invalid external fixture manifest")
	}
	for _, tc := range cases {
		t.Run(tc.Name, func(t *testing.T) {
			g, w := comparisonWatchACDServices(t)
			request := comparisonWatchAcquireACD(t, w, tc.RepoPath, tc.Request)
			actual := g.CaptureACDComparison(t.Context(), tc.RepoPath, request)
			comparisonWatchAssertACDBaseline(t, w, actual)
			if actual.OldRevision.Status != tc.OldStatus || actual.NewRevision.Status != tc.NewStatus {
				t.Fatal("watch capture changed independently specified preview availability")
			}
			// Original AB/Delta corpus cases contain full local source bodies. New
			// fixtures can explicitly declare canonical pointers/proven source absence.
			oldKind, newKind := tc.OldSourceKind, tc.NewSourceKind
			if oldKind == "" {
				oldKind = ComparisonSourceFile
			}
			if newKind == "" {
				newKind = ComparisonSourceFile
			}
			if actual.OldRevision.SourceKind != oldKind || actual.NewRevision.SourceKind != newKind {
				t.Fatal("actual source evidence differs from the external fixture contract")
			}
			if directory := os.Getenv("COMPARISON_WATCH_REPORT_DIR"); directory != "" {
				absolute, err := filepath.Abs(directory)
				if err != nil {
					t.Fatal(err)
				}
				checkout, err := os.Getwd()
				if err != nil {
					t.Fatal(err)
				}
				relative, err := filepath.Rel(filepath.Dir(checkout), absolute)
				if err != nil || relative == "." || relative != ".." && !strings.HasPrefix(relative, ".."+string(os.PathSeparator)) {
					t.Fatal("watch reports must stay outside the public checkout")
				}
				if filepath.Base(tc.Name) != tc.Name || tc.Name == "." || tc.Name == ".." {
					t.Fatal("invalid external report name")
				}
				if err = os.MkdirAll(absolute, 0700); err != nil {
					t.Fatal(err)
				}
				encoded, err := json.Marshal(actual)
				if err != nil {
					t.Fatal(err)
				}
				file, err := os.OpenFile(filepath.Join(absolute, tc.Name+".json"), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
				if err != nil {
					t.Fatal("watch report already exists or cannot be created")
				}
				_, writeErr := file.Write(encoded)
				closeErr := file.Close()
				if writeErr != nil || closeErr != nil {
					t.Fatal("watch report could not be completed")
				}
			}
		})
	}
}
