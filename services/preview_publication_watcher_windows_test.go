//go:build windows

package services

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"iofabrik/internal/acdpair"
	"iofabrik/internal/acdpairtest"
	"iofabrik/internal/ldsdkprotocol"
)

// TestPreviewWindowsPublicationWatcherBoundary uses five small synthetic files,
// no SDK and no external corpus. Each case keeps one actual watcher handle,
// attempts publication, stops that watcher and attempts publication again.
func TestPreviewWindowsPublicationWatcherBoundary(t *testing.T) {
	for _, boundary := range []string{"preview-root", "content-child"} {
		t.Run(boundary, func(t *testing.T) {
			s, root, source := previewTestService(t)
			output := filepath.Join(t.TempDir(), "output")
			writePreviewFixture(t, output, "unused")
			if err := os.Remove(filepath.Join(output, acdpair.ContentRoot, "Routine.xml")); err != nil {
				t.Fatal(err)
			}
			sourceBytes, err := os.ReadFile(source)
			if err != nil {
				t.Fatal(err)
			}
			manifest := acdpair.Manifest{SchemaVersion: acdpair.SchemaVersion,
				Source: acdpair.File{Path: "Controller.ACD", Digest: acdpair.HashBytes(sourceBytes)},
				Generator: acdpair.Generator{HelperVersion: ldsdkprotocol.HelperVersion,
					VendorRevision: ldsdkprotocol.VendorRevision, FormatVersion: 2},
				Files: previewFixtureInventory(t, output)}
			for _, file := range manifest.Files {
				if file.Path == acdpair.OptionsPath {
					manifest.Generator.ConfigurationSHA256 = file.SHA256
				}
			}
			acdpairtest.Sign(&manifest)
			if err := previewWriteJSON(filepath.Join(output, acdpair.ManifestName), manifest); err != nil {
				t.Fatal(err)
			}
			if err := ldsdkprotocol.ValidateArtifacts(output, manifest); err != nil {
				t.Fatal("invalid minimal signed fixture:", err)
			}
			destination := filepath.Join(root, "Controller.preview")
			if err := copyPreviewTree(output, destination); err != nil {
				t.Fatal(err)
			}
			runGitCmd(t, root, "add", "--all")
			runGitCmd(t, root, "commit", "-m", "Minimal watched preview")
			watchPath := destination
			if boundary == "content-child" {
				watchPath = filepath.Join(destination, acdpair.ContentRoot)
			}
			watcher := NewFileWatcherService()
			watcher.SetRepoEventBus(NewRepoEventBus())
			if result := watcher.WatchDirectory(watchPath); !result.Success {
				t.Fatalf("start actual watcher: %+v", result)
			}
			t.Cleanup(func() { watcher.StopWatching() })
			if boundary == "preview-root" {
				// The public entrypoint also adds the immediate content child.
				// Remove just that watch to isolate the preview-root handle.
				if err := watcher.watcher.Remove(filepath.Join(destination, acdpair.ContentRoot)); err != nil {
					t.Fatal("isolate root watch:", err)
				}
			}
			paths := watcher.watcher.WatchList()
			if len(paths) != 1 || !strings.EqualFold(filepath.Clean(paths[0]), filepath.Clean(watchPath)) {
				t.Fatalf("expected exactly the isolated %s watch: %v", boundary, paths)
			}
			// Preserve the observed visible-at-checkout, then Hidden history.
			if err := setPreviewHidden(destination); err != nil {
				t.Fatal(err)
			}
			s.fileWatcher = watcher
			before, err := capturePreviewContext(s.runner, root, destination, source)
			if err != nil {
				t.Fatal(err)
			}
			activeErr := s.publishPreview(before, output, newPreviewOperationID())
			if activeErr == nil {
				waitForPublicationWatch(t, watcher, watchPath)
			}
			if stopped := watcher.StopWatching(); !stopped.Success {
				t.Fatalf("stop isolated watcher: %+v", stopped)
			}
			afterStop, err := capturePreviewContext(s.runner, root, destination, source)
			if err != nil {
				t.Fatal(err)
			}
			stoppedErr := s.publishPreview(afterStop, output, newPreviewOperationID())
			t.Logf("boundary=%s watched=%v activeError=%v stoppedError=%v", boundary, paths, activeErr, stoppedErr)
			if stoppedErr != nil {
				t.Fatalf("publication still fails after StopWatching: %v", stoppedErr)
			}
			if err := ldsdkprotocol.ValidateArtifacts(destination, manifest); err != nil {
				t.Fatal("stopped-watcher publication changed signed bytes:", err)
			}
			if got, err := previewHashFile(source); err != nil || got != before.SourceHash {
				t.Fatalf("source changed: hash=%s error=%v", got, err)
			}
			if got, err := previewHashFile(filepath.Join(root, ".git", "index")); err != nil || got != before.IndexHash {
				t.Fatalf("index changed: hash=%s error=%v", got, err)
			}
			if activeErr != nil {
				t.Errorf("publication with isolated %s watcher failed: %v; nativeAccessDenied=%v; identical publication succeeds after StopWatching",
					boundary, activeErr, os.IsPermission(activeErr))
			}
		})
	}
}

func TestPreviewWindowsGenerationWithDynamicWatcher(t *testing.T) {
	for _, rollback := range []bool{false, true} {
		name := "publish"
		if rollback {
			name = "rollback"
		}
		t.Run(name, func(t *testing.T) {
			_, root, source := previewTestService(t)
			watcher := startPublicationWatcher(t, root)
			destination := filepath.Join(root, "Controller.preview")
			content := filepath.Join(destination, acdpair.ContentRoot)
			mkdirPublicationWatch(t, watcher, destination)
			mkdirPublicationWatch(t, watcher, content)
			outside := filepath.Join(root, "Controller.preview-other")
			mkdirPublicationWatch(t, watcher, outside)
			writePreviewFixture(t, destination, "previous output")
			if err := setPreviewHidden(destination); err != nil {
				t.Fatal(err)
			}
			runGitCmd(t, root, "add", "--all")
			runGitCmd(t, root, "commit", "-m", "Dynamically watched preview")
			oldHash, err := previewHashTree(destination)
			if err != nil {
				t.Fatal(err)
			}
			indexHash, err := previewHashFile(filepath.Join(root, ".git", "index"))
			if err != nil {
				t.Fatal(err)
			}
			sourceHash, err := previewHashFile(source)
			if err != nil {
				t.Fatal(err)
			}
			s := NewPreviewGenerationService(watcher)
			s.stateDir = t.TempDir()
			s.platformReady = func() error { return nil }
			s.resolveHelper = func() (string, error) { return "replay-only", nil }
			s.bootID = func() (string, error) { return "private-watcher-test", nil }
			s.runHelper = previewFakeHelper(t, nil)
			paused := false
			s.publicationFault = func(phase string) error {
				if phase == "prepared" {
					paused = true
					assertPublicationSubtreeUnwatched(t, watcher, destination)
					assertPublicationWatched(t, watcher, root)
					assertPublicationWatched(t, watcher, outside)
				}
				if rollback && phase == "moved-previous" {
					return errors.New("injected publication failure after moving the previous preview")
				}
				return nil
			}
			result := generateTestPreview(t, s, root, source)
			if !paused || result.Success == rollback {
				t.Fatalf("unexpected publication result: rollback=%v paused=%v result=%+v", rollback, paused, result)
			}
			if rollback {
				if got, err := previewHashTree(destination); err != nil || got != oldHash {
					t.Fatalf("rollback did not restore previous contents: hash=%s error=%v", got, err)
				}
			}
			waitForPublicationWatch(t, watcher, content)
			// A watch-list entry alone could refer to a handle on the replaced
			// directory. A newly delivered Create event proves current coverage.
			mkdirPublicationWatch(t, watcher, filepath.Join(content, "created-after-publication"))
			for path, expected := range map[string]string{source: sourceHash, filepath.Join(root, ".git", "index"): indexHash} {
				if got, err := previewHashFile(path); err != nil || got != expected {
					t.Fatalf("publication changed protected file %s: hash=%s error=%v", path, got, err)
				}
			}
			if rollback {
				s.publicationFault = nil
				requirePreviewSuccess(t, generateTestPreview(t, s, root, source))
				waitForPublicationWatch(t, watcher, content)
			}
		})
	}
}
