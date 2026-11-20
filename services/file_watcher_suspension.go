package services

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/fsnotify/fsnotify"
)

type fileWatchAdd struct {
	watcher *fsnotify.Watcher
	path    string
	done    chan struct{}
}

type fileWatchSuspension struct{ path string }

func skipWatchDirectory(name string) bool {
	return strings.HasPrefix(name, ".") || name == "node_modules" || name == "vendor" || name == "__pycache__"
}

func watchPathWithin(root, path string) bool {
	rel, err := filepath.Rel(root, path)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel)
}

func (f *FileWatcherService) watchSuspendedLocked(path string) bool {
	for suspension := range f.suspensions {
		if watchPathWithin(suspension.path, path) {
			return true
		}
	}
	return false
}

// beginWatchAdd and finishWatchAdd keep native calls outside mu. A suspension
// first blocks new additions, then waits for additions admitted before it.
func (f *FileWatcherService) beginWatchAdd(watcher *fsnotify.Watcher, path string) (*fileWatchAdd, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.watcher != watcher {
		return nil, fsnotify.ErrClosed
	}
	if f.watchSuspendedLocked(path) {
		f.deferredWatches[path] = struct{}{}
		return nil, nil
	}
	add := &fileWatchAdd{watcher: watcher, path: path, done: make(chan struct{})}
	f.pendingAdds[add] = struct{}{}
	return add, nil
}

func (f *FileWatcherService) finishWatchAdd(add *fileWatchAdd) error {
	err := add.watcher.Add(add.path)
	f.mu.Lock()
	delete(f.pendingAdds, add)
	if err == nil && f.watcher == add.watcher && f.watchSuspendedLocked(add.path) {
		f.deferredWatches[add.path] = struct{}{}
	}
	close(add.done)
	f.mu.Unlock()
	return err
}

func (f *FileWatcherService) addWatch(watcher *fsnotify.Watcher, path string) error {
	add, err := f.beginWatchAdd(watcher, path)
	if err != nil || add == nil {
		return err
	}
	return f.finishWatchAdd(add)
}

// stopWatcher runs under lifecycleMu. Detaching first prevents further Add
// admission; draining admitted Adds before Close avoids racing native requests.
func (f *FileWatcherService) stopWatcher() bool {
	f.mu.Lock()
	watcher := f.watcher
	f.watcher = nil
	f.watchedPath = ""
	f.deferredWatches = make(map[string]struct{})
	var pending []chan struct{}
	for add := range f.pendingAdds {
		if add.watcher == watcher {
			pending = append(pending, add.done)
		}
	}
	f.batchMu.Lock()
	if f.batchTimer != nil {
		f.batchTimer.Stop()
		f.batchTimer = nil
	}
	f.pendingBatch = make(map[string]FileChangeEvent)
	f.batchMu.Unlock()
	f.mu.Unlock()
	for _, done := range pending {
		<-done
	}
	if watcher != nil {
		_ = watcher.Close()
	}
	return watcher != nil
}

// suspendSubtree releases only watches at or below path. Windows can refuse
// moving a directory to a different parent while a child directory is watched.
// The service-level scope survives navigation, so a replacement watcher cannot
// reopen the subtree until publication and its deferred recovery are finished.
func (f *FileWatcherService) suspendSubtree(path string) (func(), error) {
	f.lifecycleMu.Lock()
	defer f.lifecycleMu.Unlock()
	suspension := &fileWatchSuspension{path: filepath.Clean(path)}
	f.mu.Lock()
	f.suspensions[suspension] = struct{}{}
	// Review coverage has a gap when publication removes native handles. Close
	// every affected owner before the swap; only a fresh lease can restore trust.
	type suspendedComparison struct {
		lease  *comparisonWatch
		native *fsnotify.Watcher
		state  ComparisonWatchState
	}
	var reviews []suspendedComparison
	for _, lease := range f.comparisonWatches {
		for _, scope := range lease.scopes {
			if comparisonWatchRelevant(scope, suspension.path) {
				lease.unavailable = true
				lease.identity = ""
				lease.revision++
				native := lease.watcher
				lease.watcher = nil
				lease.cancel()
				reviews = append(reviews, suspendedComparison{lease, native, f.comparisonStateLocked(lease)})
				break
			}
		}
	}
	watcher := f.watcher
	var pending []chan struct{}
	for add := range f.pendingAdds {
		if watchPathWithin(suspension.path, add.path) {
			pending = append(pending, add.done)
		}
	}
	f.mu.Unlock()
	for _, review := range reviews {
		// Drain admitted verification reads even when an earlier coverage gap
		// already closed this owner's native handles. No file may reopen mid-swap.
		review.lease.op.Lock()
		if review.native != nil {
			_ = review.native.Close()
		}
		review.lease.op.Unlock()
		f.emitComparisonWatch(review.state)
	}
	var once sync.Once
	resume := func() { once.Do(func() { f.resumeSubtree(suspension) }) }
	for _, done := range pending {
		<-done
	}
	if watcher == nil {
		return resume, nil
	}
	for _, watched := range watcher.WatchList() {
		// Remember a directly observed destination even when it is new. A
		// whole-tree rename delivers only the root create event to its parent.
		parentRelative, parentErr := filepath.Rel(watched, filepath.Dir(suspension.path))
		if watchPathWithin(suspension.path, watched) || (parentErr == nil && parentRelative == ".") {
			f.mu.Lock()
			if f.watcher == watcher {
				candidate := watched
				if !watchPathWithin(suspension.path, watched) {
					candidate = suspension.path
				}
				f.deferredWatches[candidate] = struct{}{}
			}
			f.mu.Unlock()
		}
		if !watchPathWithin(suspension.path, watched) {
			continue
		}
		if err := watcher.Remove(watched); err != nil && !errors.Is(err, fsnotify.ErrNonExistentWatch) {
			resume()
			return nil, err
		}
	}
	return resume, nil
}

func (f *FileWatcherService) resumeSubtree(suspension *fileWatchSuspension) {
	f.mu.Lock()
	delete(f.suspensions, suspension)
	watcher := f.watcher
	var paths []string
	for path := range f.deferredWatches {
		if !f.watchSuspendedLocked(path) {
			paths = append(paths, path)
			delete(f.deferredWatches, path)
		}
	}
	f.mu.Unlock()
	if watcher == nil {
		return
	}
	seen := make(map[string]bool)
	var restoreErr error
	recordError := func(err error) {
		// Removed old paths and navigation are expected during restoration.
		if err != nil && !os.IsNotExist(err) && !errors.Is(err, fsnotify.ErrClosed) && restoreErr == nil {
			restoreErr = err
		}
	}
	for _, path := range paths {
		// Rescan only the suspended subtree. Replacement output can contain
		// different child directories; restoring old paths alone misses them.
		err := filepath.WalkDir(path, func(current string, entry os.DirEntry, err error) error {
			if err != nil {
				recordError(err)
				return nil
			}
			if entry.Type()&os.ModeSymlink != 0 || !entry.IsDir() {
				return nil
			}
			if current != path && skipWatchDirectory(entry.Name()) {
				return filepath.SkipDir
			}
			if !seen[current] {
				seen[current] = true
				if err := f.addWatch(watcher, current); errors.Is(err, fsnotify.ErrClosed) {
					return filepath.SkipAll
				} else {
					recordError(err)
				}
			}
			return nil
		})
		recordError(err)
	}
	f.mu.Lock()
	current := f.watcher == watcher
	f.mu.Unlock()
	if restoreErr != nil && current {
		GetDebugLogger().Log(LogLevelError, LogCategoryError, "FileWatcherService.Resume",
			"Directory watching could not be fully restored after preview publication.", LogDetails{Error: restoreErr.Error()}, 0)
		if f.app != nil {
			f.app.Event.Emit("files-watcher-error", restoreErr.Error())
		}
	}
}
