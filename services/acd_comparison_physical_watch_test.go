package services

import (
	"bytes"
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"iofabrik/internal/acdpair"
)

func acdCrossRootPhysicalFixture(t *testing.T) (string, string, []byte) {
	t.Helper()
	repo, preview := acdComparisonFixture(t)
	relative := acdpair.ContentRoot + "/Programs/P/Routines/External.st"
	oldPath := acdpair.Preview(browseACD) + "/" + relative
	destination := "Other/Separate.preview/" + relative
	original := []byte(strings.Repeat("SourceValue := 1;\n", 80))
	writeActionFile(t, preview, relative, original)
	comparisonWatchResignACDFixture(t, preview, browseACD)
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Controlled cross-root physical original")
	if err := os.MkdirAll(filepath.Dir(filepath.Join(repo, filepath.FromSlash(destination))), 0700); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, repo, "mv", oldPath, destination)
	comparisonWatchResignACDFixture(t, preview, browseACD)
	oracle := actionGit(t, repo, "diff", "--name-status", "-z", "-M", "HEAD", "--")
	if !strings.Contains(oracle, "R100\x00"+oldPath+"\x00"+destination+"\x00") {
		t.Fatal("fixture has no explicit cross-root Git rename")
	}
	return repo, destination, original
}

func assertACDPhysicalOriginal(t *testing.T, capture ACDComparisonCapture, name string, expected []byte) {
	t.Helper()
	for _, file := range capture.FileDiffs {
		if file.File.Path != name {
			continue
		}
		actual, err := base64.StdEncoding.DecodeString(file.NewContentBase64)
		if err != nil || !bytes.Equal(actual, expected) || file.NewRevision.Path != name {
			t.Fatal("capture lost the exact physical original")
		}
		return
	}
	t.Fatal("capture omitted the cross-root physical original")
}

func TestComparisonWatchACDCrossRootPhysicalOriginalRemainsMonitored(t *testing.T) {
	for _, changed := range []string{"original", "attributes"} {
		t.Run(changed, func(t *testing.T) {
			repo, destination, original := acdCrossRootPhysicalFixture(t)
			g, w := comparisonWatchACDServices(t)
			request := comparisonWatchAcquireACD(t, w, repo, FileComparisonRequest{Kind: "working", Path: browseACD})
			capture := g.CaptureACDComparison(t.Context(), repo, request)
			comparisonWatchAssertACDBaseline(t, w, capture)
			assertACDPhysicalOriginal(t, capture, destination, original)
			before := w.CheckComparisonWatch(t.Context(), request.WatchLeaseID)
			if changed == "attributes" {
				writeActionFile(t, repo, "Other/.gitattributes", []byte("*.st -text\n"))
			} else {
				writeActionFile(t, repo, destination, []byte(strings.Repeat("SourceValue := 2;\n", 80)))
			}
			// Inspect native generation directly. A focus metadata check must not be
			// the first observer of changes to an already published original.
			awaitComparisonInvalidation(t, w, before)
		})
	}
}

func TestComparisonWatchACDCrossRootPhysicalCaptureRejectsRestoredWrites(t *testing.T) {
	for _, changed := range []string{"original", "attributes"} {
		t.Run(changed, func(t *testing.T) {
			repo, destination, original := acdCrossRootPhysicalFixture(t)
			path, beforeBytes, changedBytes := destination, original, []byte(strings.Repeat("SourceValue := 2;\n", 80))
			if changed == "attributes" {
				path, beforeBytes, changedBytes = "Other/.gitattributes", []byte("*.st -text\n"), []byte("*.st text\n")
				writeActionFile(t, repo, path, beforeBytes)
			}
			g, w := comparisonWatchACDServices(t)
			request := comparisonWatchAcquireACD(t, w, repo, FileComparisonRequest{Kind: "working", Path: browseACD})
			invoked := false
			got := g.captureACDComparison(t.Context(), repo, request, func() {
				invoked = true
				w.mu.Lock()
				before := w.comparisonStateLocked(w.comparisonWatches[request.WatchLeaseID])
				w.mu.Unlock()
				file := filepath.Join(repo, filepath.FromSlash(path))
				info, err := os.Stat(file)
				if err != nil {
					t.Fatal(err)
				}
				writeActionFile(t, repo, path, changedBytes)
				writeActionFile(t, repo, path, beforeBytes)
				if err := os.Chtimes(file, info.ModTime(), info.ModTime()); err != nil {
					t.Fatal(err)
				}
				awaitComparisonInvalidation(t, w, before)
			})
			if !invoked || !got.HasError || got.WatchBaseline != nil || got.Identity != "" {
				t.Fatal("a restored physical write escaped the continuously monitored capture fence")
			}
			actual, err := os.ReadFile(filepath.Join(repo, filepath.FromSlash(path)))
			if err != nil || !bytes.Equal(actual, beforeBytes) {
				t.Fatal("controlled restored original differs")
			}
		})
	}
}

func TestComparisonWatchACDCrossRootPhysicalScopeExcludesUncapturedSiblings(t *testing.T) {
	repo, destination, _ := acdCrossRootPhysicalFixture(t)
	sibling := filepath.ToSlash(filepath.Join(filepath.Dir(destination), "Uncaptured.st"))
	writeActionFile(t, repo, sibling, []byte("Uncaptured := 1;\n"))
	g, w := comparisonWatchACDServices(t)
	request := comparisonWatchAcquireACD(t, w, repo, FileComparisonRequest{Kind: "working", Path: browseACD})
	capture := g.CaptureACDComparison(t.Context(), repo, request)
	comparisonWatchAssertACDBaseline(t, w, capture)
	before := w.CheckComparisonWatch(t.Context(), request.WatchLeaseID)
	writeActionFile(t, repo, sibling, []byte("Uncaptured := 2;\n"))
	time.Sleep(100 * time.Millisecond)
	after := w.CheckComparisonWatch(t.Context(), request.WatchLeaseID)
	if after.State != "watching" || after.Revision != before.Revision || after.Identity != before.Identity {
		t.Fatal("uncaptured sibling changed the physical-original lease")
	}
}
