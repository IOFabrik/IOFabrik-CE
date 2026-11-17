// Package services provides backend functionality for the IOFabrik application.
// This file contains the FileWatcherService which watches directories for changes
// and emits events to the frontend for event-based UI refresh.
package services

import (
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/fsnotify/fsnotify"
	"github.com/wailsapp/wails/v3/pkg/application"
)

// FileWatcherService watches directories for file changes and emits events
type FileWatcherService struct {
	app                      *application.App
	bus                      *RepoEventBus
	watcher                  *fsnotify.Watcher
	comparisonWatches        map[string]*comparisonWatch
	comparisonGit            *GitService
	comparisonStopped        bool
	comparisonEmit           func(ComparisonWatchState)
	comparisonBusUnsubscribe func()
	mu                       sync.Mutex
	// Lifecycle changes must not hold mu while native watcher operations wait
	// for the event loop to drain. Suspensions also serialize their removal step.
	lifecycleMu     sync.Mutex
	suspensions     map[*fileWatchSuspension]struct{}
	pendingAdds     map[*fileWatchAdd]struct{}
	deferredWatches map[string]struct{}

	// Coalescing batch: accumulate FS events, emit after a quiet period.
	// This prevents event storms on Windows where fsnotify/ReadDirectoryChangesW
	// fires multiple events per file operation.
	batchDelay   time.Duration
	batchTimer   *time.Timer
	batchMu      sync.Mutex
	pendingBatch map[string]FileChangeEvent

	// Currently watched path
	watchedPath string
}

// FileChangeEvent represents a file change event sent to the frontend
type FileChangeEvent struct {
	Path      string `json:"path"`
	EventType string `json:"eventType"` // "create", "write", "remove", "rename"
	IsDir     bool   `json:"isDir"`
	Timestamp int64  `json:"timestamp"` // Unix milliseconds
}

// NewFileWatcherService creates a new FileWatcherService instance
func NewFileWatcherService() *FileWatcherService {
	return &FileWatcherService{
		batchDelay:      300 * time.Millisecond, // Coalesce events within 300ms quiet period
		pendingBatch:    make(map[string]FileChangeEvent),
		suspensions:     make(map[*fileWatchSuspension]struct{}),
		pendingAdds:     make(map[*fileWatchAdd]struct{}),
		deferredWatches: make(map[string]struct{}),
	}
}

// SetApp sets the Wails application reference for event emission
func (f *FileWatcherService) SetApp(app *application.App) {
	f.app = app
}

// SetRepoEventBus wires the watcher to the repository event bus, so changes
// made outside the app (a terminal merge, an editor saving a resolved file)
// invalidate the services that cache repository state.
func (f *FileWatcherService) SetRepoEventBus(bus *RepoEventBus) {
	if f.comparisonBusUnsubscribe != nil {
		f.comparisonBusUnsubscribe()
	}
	f.bus = bus
	f.comparisonBusUnsubscribe = bus.Subscribe(func(event RepoMutated) {
		// Native scoped events cover working files; the explorer bus is broader.
		if event.Reason == RepoMutationWorkingTree {
			return
		}
		f.mu.Lock()
		var leases []*comparisonWatch
		for _, lease := range f.comparisonWatches {
			if filepath.Clean(lease.repo) == filepath.Clean(event.RepoPath) {
				leases = append(leases, lease)
			}
		}
		f.mu.Unlock()
		for _, lease := range leases {
			f.invalidateComparisonWatch(lease)
		}
	})
}

// WatchDirectory starts watching a directory for changes
// Returns an error if the directory cannot be watched
func (f *FileWatcherService) WatchDirectory(path string) OperationResult {
	f.lifecycleMu.Lock()
	defer f.lifecycleMu.Unlock()
	f.stopWatcher()

	// Validate path
	info, err := os.Stat(path)
	if err != nil {
		return OperationResult{
			Success: false,
			Error:   "Directory not found: " + path,
		}
	}
	if !info.IsDir() {
		return OperationResult{
			Success: false,
			Error:   "Path is not a directory: " + path,
		}
	}

	// Create new watcher
	watcher, err := fsnotify.NewWatcher()
	if err != nil {
		return OperationResult{
			Success: false,
			Error:   "Failed to create file watcher: " + err.Error(),
		}
	}

	f.mu.Lock()
	f.watcher = watcher
	f.watchedPath = path
	f.mu.Unlock()
	// Start draining before Add: Windows watcher operations share the native
	// reader thread with event delivery.
	go f.eventLoop(watcher)

	// Add the root directory and immediate subdirectories (non-recursive for performance)
	err = f.addWatchPath(watcher, path)
	if err != nil {
		f.stopWatcher()
		return OperationResult{
			Success: false,
			Error:   "Failed to watch directory: " + err.Error(),
		}
	}

	return OperationResult{
		Success: true,
		Message: "Watching directory: " + path,
	}
}

// addWatchPath adds a path and its immediate subdirectories to the watcher
func (f *FileWatcherService) addWatchPath(watcher *fsnotify.Watcher, path string) error {
	// Add the root path
	err := f.addWatch(watcher, path)
	if err != nil {
		return err
	}

	// Add immediate subdirectories (one level deep for performance)
	entries, err := os.ReadDir(path)
	if err != nil {
		return nil // Non-fatal, continue with root only
	}

	for _, entry := range entries {
		if entry.IsDir() {
			name := entry.Name()
			// Skip hidden directories and common large directories
			if skipWatchDirectory(name) {
				continue
			}
			subPath := filepath.Join(path, name)
			_ = f.addWatch(watcher, subPath) // Ignore errors for subdirectories
		}
	}

	return nil
}

// StopWatching stops watching the current directory
func (f *FileWatcherService) StopWatching() OperationResult {
	f.lifecycleMu.Lock()
	defer f.lifecycleMu.Unlock()
	if f.stopWatcher() {
		return OperationResult{
			Success: true,
			Message: "Stopped watching",
		}
	}

	return OperationResult{
		Success: true,
		Message: "No active watcher",
	}
}

// GetWatchedPath returns the currently watched path
func (f *FileWatcherService) GetWatchedPath() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.watchedPath
}

// eventLoop processes file system events and emits them to the frontend
func (f *FileWatcherService) eventLoop(watcher *fsnotify.Watcher) {
	for {
		select {
		case event, ok := <-watcher.Events:
			if !ok {
				return // Watcher closed
			}
			f.handleEvent(watcher, event)

		case err, ok := <-watcher.Errors:
			if !ok {
				return // Watcher closed
			}
			// Log error but continue watching
			if f.app != nil {
				f.app.Event.Emit("files-watcher-error", err.Error())
			}
		}
	}
}

// handleEvent processes a single file system event using coalescing batch.
// Events are accumulated and emitted together after a quiet period, preventing
// the event storms that cause UI flickering on Windows.
func (f *FileWatcherService) handleEvent(watcher *fsnotify.Watcher, event fsnotify.Event) {
	// Determine event type
	var eventType string
	switch {
	case event.Op&fsnotify.Create != 0:
		eventType = "create"
	case event.Op&fsnotify.Write != 0:
		eventType = "write"
	case event.Op&fsnotify.Remove != 0:
		eventType = "remove"
	case event.Op&fsnotify.Rename != 0:
		eventType = "rename"
	case event.Op&fsnotify.Chmod != 0:
		return // Ignore chmod events
	default:
		return
	}

	// Skip temporary files and editor swap files
	name := filepath.Base(event.Name)
	if strings.HasPrefix(name, ".") && (strings.HasSuffix(name, ".swp") || strings.HasSuffix(name, ".swx")) {
		return
	}
	if strings.HasSuffix(name, "~") || strings.HasPrefix(name, "#") {
		return
	}

	// Check if path is a directory
	isDir := false
	if info, err := os.Stat(event.Name); err == nil {
		isDir = info.IsDir()
	}

	// If a new directory was created, start watching it
	if eventType == "create" && isDir {
		dirName := filepath.Base(event.Name)
		if !skipWatchDirectory(dirName) {
			// Register before dispatching so a suspension can wait for every
			// already-admitted Add. Keep this reader available to drain events.
			if add, _ := f.beginWatchAdd(watcher, event.Name); add != nil {
				go func() { _ = f.finishWatchAdd(add) }()
			}
		}
	}

	// Add to coalescing batch (dedupes by path — latest event type wins)
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.watcher != watcher || f.watchSuspendedLocked(event.Name) {
		return
	}
	f.batchMu.Lock()
	f.pendingBatch[event.Name] = FileChangeEvent{
		Path:      event.Name,
		EventType: eventType,
		IsDir:     isDir,
		Timestamp: time.Now().UnixMilli(),
	}
	// Reset the coalescing timer — waits for a quiet period before flushing
	if f.batchTimer != nil {
		f.batchTimer.Stop()
	}
	f.batchTimer = time.AfterFunc(f.batchDelay, func() { f.flushBatch(watcher) })
	f.batchMu.Unlock()
}

// flushBatch emits all accumulated file change events to the frontend.
// Called after the coalescing quiet period expires.
func (f *FileWatcherService) flushBatch(watcher *fsnotify.Watcher) {
	f.mu.Lock()
	if f.watcher != watcher {
		f.mu.Unlock()
		return
	}
	watchedPath := f.watchedPath
	f.batchMu.Lock()
	batch := f.pendingBatch
	f.pendingBatch = make(map[string]FileChangeEvent)
	f.batchMu.Unlock()
	f.mu.Unlock()

	if len(batch) == 0 {
		return
	}

	if watchedPath != "" {
		f.bus.Publish(RepoMutated{RepoPath: watchedPath, Reason: RepoMutationWorkingTree})
	}

	if f.app == nil {
		return
	}

	// Emit individual events for consumers that need per-file detail (e.g. RepoContext)
	for _, evt := range batch {
		f.app.Event.Emit("files-changed", evt)
	}
}
