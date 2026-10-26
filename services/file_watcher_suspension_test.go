package services

import (
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestPreviewWatcherPauseLifecycle(t *testing.T) {
	t.Run("overlapping-scopes", func(t *testing.T) {
		root := t.TempDir()
		watcher := startPublicationWatcher(t, root)
		subtree, child := filepath.Join(root, "Preview"), filepath.Join(root, "Preview", "Child")
		mkdirPublicationWatch(t, watcher, subtree)
		mkdirPublicationWatch(t, watcher, child)
		outer, err := watcher.suspendSubtree(subtree)
		if err != nil {
			t.Fatal(err)
		}
		defer outer()
		inner, err := watcher.suspendSubtree(child)
		if err != nil {
			t.Fatal(err)
		}
		defer inner()
		assertPublicationSubtreeUnwatched(t, watcher, subtree)
		outer()
		waitForPublicationWatch(t, watcher, subtree)
		assertPublicationSubtreeUnwatched(t, watcher, child)
		inner()
		waitForPublicationWatch(t, watcher, child)
	})
	t.Run("replacement-and-stop", func(t *testing.T) {
		root := t.TempDir()
		watcher := startPublicationWatcher(t, root)
		subtree := filepath.Join(root, "Preview")
		mkdirPublicationWatch(t, watcher, subtree)
		resume, err := watcher.suspendSubtree(subtree)
		if err != nil {
			t.Fatal(err)
		}
		defer resume()
		if result := watcher.WatchDirectory(root); !result.Success {
			t.Fatal(result)
		}
		assertPublicationSubtreeUnwatched(t, watcher, subtree)
		resume()
		waitForPublicationWatch(t, watcher, subtree)
		mkdirPublicationWatch(t, watcher, filepath.Join(subtree, "current-session-child"))
		stoppedResume, err := watcher.suspendSubtree(subtree)
		if err != nil {
			t.Fatal(err)
		}
		watcher.StopWatching()
		stoppedResume()
		if watcher.GetWatchedPath() != "" || len(publicationWatchList(watcher)) != 0 {
			t.Fatal("resume reopened a stopped watcher")
		}
	})
	t.Run("switch-project", func(t *testing.T) {
		oldRoot := t.TempDir()
		watcher := startPublicationWatcher(t, oldRoot)
		subtree := filepath.Join(oldRoot, "Preview")
		mkdirPublicationWatch(t, watcher, subtree)
		resume, err := watcher.suspendSubtree(subtree)
		if err != nil {
			t.Fatal(err)
		}
		defer resume()
		otherRoot := t.TempDir()
		if result := watcher.WatchDirectory(otherRoot); !result.Success {
			t.Fatal(result)
		}
		resume()
		if watcher.GetWatchedPath() != otherRoot {
			t.Fatal("resume changed the current project")
		}
		for _, path := range publicationWatchList(watcher) {
			if watchPathWithin(oldRoot, path) {
				t.Fatal("resume restored an old project's watch:", path)
			}
		}
		mkdirPublicationWatch(t, watcher, filepath.Join(otherRoot, "current-project-child"))
	})
}

func TestPreviewWatcherPauseWaitsForAdmittedAdd(t *testing.T) {
	root := t.TempDir()
	watcher := startPublicationWatcher(t, root)
	subtree := filepath.Join(root, "Preview")
	mkdirPublicationWatch(t, watcher, subtree)
	watcher.mu.Lock()
	native := watcher.watcher
	watcher.mu.Unlock()
	add, err := watcher.beginWatchAdd(native, subtree)
	if err != nil || add == nil {
		t.Fatalf("admit native Add: %v", err)
	}
	var finish sync.Once
	complete := func() { finish.Do(func() { _ = watcher.finishWatchAdd(add) }) }
	t.Cleanup(complete)
	type suspensionResult struct {
		resume func()
		err    error
	}
	done := make(chan suspensionResult, 1)
	go func() {
		resume, err := watcher.suspendSubtree(subtree)
		done <- suspensionResult{resume, err}
	}()
	deadline := time.Now().Add(5 * time.Second)
	for {
		watcher.mu.Lock()
		pending := len(watcher.suspensions) != 0
		watcher.mu.Unlock()
		if pending {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("suspension did not reach the admitted Add")
		}
		time.Sleep(time.Millisecond)
	}
	select {
	case <-done:
		t.Fatal("suspension returned before the admitted native Add completed")
	default:
	}
	complete()
	select {
	case result := <-done:
		if result.err != nil {
			t.Fatal(result.err)
		}
		defer result.resume()
		assertPublicationSubtreeUnwatched(t, watcher, subtree)
		result.resume()
		waitForPublicationWatch(t, watcher, subtree)
	case <-time.After(5 * time.Second):
		t.Fatal("suspension did not finish after native Add completed")
	}
}

func startPublicationWatcher(t *testing.T, root string) *FileWatcherService {
	t.Helper()
	watcher := NewFileWatcherService()
	watcher.SetRepoEventBus(NewRepoEventBus())
	if result := watcher.WatchDirectory(root); !result.Success {
		t.Fatalf("start actual repository watcher: %+v", result)
	}
	t.Cleanup(func() { watcher.StopWatching() })
	return watcher
}

func publicationWatchList(watcher *FileWatcherService) []string {
	watcher.mu.Lock()
	native := watcher.watcher
	watcher.mu.Unlock()
	if native == nil {
		return nil
	}
	return native.WatchList()
}

func publicationHasWatch(watcher *FileWatcherService, path string) bool {
	for _, watched := range publicationWatchList(watcher) {
		if strings.EqualFold(filepath.Clean(watched), filepath.Clean(path)) {
			return true
		}
	}
	return false
}

func assertPublicationWatched(t *testing.T, watcher *FileWatcherService, path string) {
	t.Helper()
	if !publicationHasWatch(watcher, path) {
		t.Fatalf("expected native watch for %s: %v", path, publicationWatchList(watcher))
	}
}

func assertPublicationSubtreeUnwatched(t *testing.T, watcher *FileWatcherService, root string) {
	t.Helper()
	for _, path := range publicationWatchList(watcher) {
		if watchPathWithin(root, path) {
			t.Fatalf("paused subtree still has native watch: root=%s watched=%s", root, path)
		}
	}
}

func waitForPublicationWatch(t *testing.T, watcher *FileWatcherService, path string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !publicationHasWatch(watcher, path) {
		if time.Now().After(deadline) {
			t.Fatalf("native Create event did not register %s: %v", path, publicationWatchList(watcher))
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func mkdirPublicationWatch(t *testing.T, watcher *FileWatcherService, path string) {
	t.Helper()
	if err := os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	waitForPublicationWatch(t, watcher, path)
}
