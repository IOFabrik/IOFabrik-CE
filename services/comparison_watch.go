package services

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/fsnotify/fsnotify"
	"iofabrik/internal/acdpair"
)

const comparisonMonitoringNotice = "Changes to this review could not be monitored. Refresh the review to check the current files."
const maxComparisonWatchEntries = 16384

type comparisonWatchScope struct {
	path             string
	recursive, admin bool
}
type comparisonWatch struct {
	id, repo        string
	request         FileComparisonRequest
	watcher         *fsnotify.Watcher
	cancel          context.CancelFunc
	done            chan struct{}
	scanDone        chan struct{}
	rescan          chan struct{}
	op              sync.Mutex // Native Add/Close never runs under the service state lock.
	scopes          []comparisonWatchScope
	revision        uint64
	identity        string
	gitIdentity     string
	contentBaseline string
	changed         bool
	unavailable     bool
	discoverACD     bool
}

// SetFileWatcherService binds captures to the same native handle owner used by
// preview publication. There is no captured-content storage in the watcher.
//
//wails:ignore
func (g *GitService) SetFileWatcherService(f *FileWatcherService) {
	g.fileWatcher = f
	if f != nil {
		f.mu.Lock()
		f.comparisonGit = g
		f.mu.Unlock()
	}
}
func (f *FileWatcherService) comparisonStateLocked(w *comparisonWatch) ComparisonWatchState {
	if w == nil {
		return ComparisonWatchState{State: "released"}
	}
	state := ComparisonWatchState{LeaseID: w.id, State: "watching", Revision: strconv.FormatUint(w.revision, 10), Identity: w.identity, Changed: w.changed}
	if w.unavailable {
		state.State = "unavailable"
		state.Identity = ""
		state.Error = comparisonMonitoringNotice
	}
	return state
}
func (f *FileWatcherService) emitComparisonWatch(state ComparisonWatchState) {
	if f.comparisonEmit != nil {
		f.comparisonEmit(state)
	}
	if f.app != nil {
		f.app.Event.Emit("comparison-watch-changed", state)
	}
}
func (f *FileWatcherService) invalidateComparisonWatch(w *comparisonWatch) {
	f.mu.Lock()
	if f.comparisonWatches[w.id] != w {
		f.mu.Unlock()
		return
	}
	w.revision++
	state := f.comparisonStateLocked(w)
	f.mu.Unlock()
	f.emitComparisonWatch(state)
	select {
	case w.rescan <- struct{}{}:
	default:
	}
}
func (f *FileWatcherService) failComparisonWatch(w *comparisonWatch) {
	f.mu.Lock()
	if f.comparisonWatches[w.id] != w || w.unavailable {
		f.mu.Unlock()
		return
	}
	w.unavailable = true
	w.identity = ""
	w.revision++
	native := w.watcher
	w.watcher = nil
	w.cancel()
	state := f.comparisonStateLocked(w)
	f.mu.Unlock()
	// Native error delivery must remain drainable while Close completes.
	if native != nil {
		go func() { w.op.Lock(); defer w.op.Unlock(); _ = native.Close() }()
	}
	f.emitComparisonWatch(state)
}
func comparisonRequestedScopes(repo string, request FileComparisonRequest) []comparisonWatchScope {
	scopes := []comparisonWatchScope{{path: filepath.Join(repo, ".git")}}
	if request.Kind != "working" {
		return scopes
	}
	// Previous working-row names are historical input, not current filesystem
	// dependencies. Fresh captures bind any actual current project they discover.
	for _, name := range []string{request.Path} {
		if name == "" {
			continue
		}
		scopes = append(scopes, comparisonWatchScope{path: filepath.Join(repo, filepath.FromSlash(name))})
		preview := ""
		if acdpair.SafeSourcePath(name) {
			preview = acdpair.Preview(name)
		} else {
			preview = acdPhysicalPreviewRoot(name)
		}
		if preview != "" {
			scopes = append(scopes, comparisonWatchScope{path: filepath.Join(repo, filepath.FromSlash(preview)), recursive: true})
		}
		for directory := filepath.Dir(filepath.FromSlash(name)); ; directory = filepath.Dir(directory) {
			scopes = append(scopes, comparisonWatchScope{path: filepath.Join(repo, directory, ".gitattributes")})
			if directory == "." || directory == string(filepath.Separator) {
				break
			}
		}
	}
	return scopes
}

// AcquireComparisonWatch arms scoped native coverage before the existing eager
// capture. Each caller owns its lease, including late acquisition responses.
func (f *FileWatcherService) AcquireComparisonWatch(ctx context.Context, repo string, request FileComparisonRequest) ComparisonWatchState {
	var token [16]byte
	if _, err := rand.Read(token[:]); err != nil {
		return ComparisonWatchState{State: "unavailable", Error: comparisonMonitoringNotice}
	}
	id := hex.EncodeToString(token[:])
	repo, err := filepath.Abs(repo)
	request.WatchLeaseID = ""
	if err == nil {
		request.Path, err = comparisonPath(repo, request.Path)
	}
	if err == nil && request.OldPath != "" {
		request.OldPath, err = comparisonPath(repo, request.OldPath)
	}
	leaseCtx, cancel := context.WithCancel(context.Background())
	w := &comparisonWatch{id: id, repo: repo, request: request, cancel: cancel, done: make(chan struct{}), scanDone: make(chan struct{}), rescan: make(chan struct{}, 1), revision: 1}
	w.scopes = comparisonRequestedScopes(repo, request)
	// Publish only fully started native owners to Release/Shutdown. In particular,
	// a late close cannot wait on event-loop channels that have not been started.
	f.lifecycleMu.Lock()
	f.mu.Lock()
	if f.comparisonStopped {
		f.mu.Unlock()
		f.lifecycleMu.Unlock()
		cancel()
		return ComparisonWatchState{State: "unavailable", Error: comparisonMonitoringNotice}
	}

	if f.comparisonWatches == nil {
		f.comparisonWatches = map[string]*comparisonWatch{}
	}
	f.comparisonWatches[id] = w
	git := f.comparisonGit
	f.mu.Unlock()
	if err != nil || git == nil || ctx.Err() != nil {
		cancel()
		close(w.done)
		close(w.scanDone)
		f.lifecycleMu.Unlock()
		f.failComparisonWatch(w)
		return f.CheckComparisonWatch(ctx, id)
	}
	native, err := fsnotify.NewWatcher()
	if err != nil {
		cancel()
		close(w.done)
		close(w.scanDone)
		f.lifecycleMu.Unlock()
		f.failComparisonWatch(w)
		return f.CheckComparisonWatch(ctx, id)
	}
	f.mu.Lock()
	w.watcher = native
	f.mu.Unlock()
	go f.comparisonEventLoop(leaseCtx, w, native)
	go f.comparisonRescanLoop(leaseCtx, w)
	f.lifecycleMu.Unlock()
	return f.CheckComparisonWatch(ctx, id)
}
func (f *FileWatcherService) comparisonEventLoop(ctx context.Context, w *comparisonWatch, native *fsnotify.Watcher) {
	defer close(w.done)
	for {
		select {
		case event, ok := <-native.Events:
			if !ok {
				f.failComparisonWatch(w)
				return
			}
			f.mu.Lock()
			relevant := false
			scopes := append([]comparisonWatchScope(nil), w.scopes...)
			acd := w.discoverACD
			f.mu.Unlock()
			for _, scope := range scopes {
				if comparisonWatchRelevant(scope, event.Name) {
					relevant = true
					break
				}
			}
			if !relevant && acd {
				relevant = comparisonACDSiblingHint(w.repo, scopes, event.Name)
			}
			if !relevant {
				continue
			}
			f.invalidateComparisonWatch(w) // Invalidate before any rescan or frontend coalescing.
		case _, ok := <-native.Errors:
			f.failComparisonWatch(w)
			if !ok {
				return
			}
		}
	}
}
func (f *FileWatcherService) comparisonRescanLoop(ctx context.Context, w *comparisonWatch) {
	defer close(w.scanDone)
	for {
		select {
		case <-ctx.Done():
			return
		case <-w.rescan:
			// Reuse the watcher's event-storm delay. Generations already fence
			// captures immediately; loaded-review verification can coalesce writes.
			timer := time.NewTimer(f.batchDelay)
			select {
			case <-ctx.Done():
				timer.Stop()
				return
			case <-timer.C:
			}
			select {
			case <-w.rescan:
			default:
			}
			state := f.CheckComparisonWatch(ctx, w.id)
			if ctx.Err() == nil {
				f.emitComparisonWatch(state)
			}
		}
	}
}
func comparisonWatchRelevant(scope comparisonWatchScope, path string) bool {
	path = filepath.Clean(path)
	if scope.admin && comparisonAdminExcluded(scope.path, path) {
		return false
	}
	return scope.path == path || watchPathWithin(path, scope.path) || (scope.recursive && watchPathWithin(scope.path, path))
}
func comparisonAdminExcluded(root, path string) bool {
	relative, err := filepath.Rel(root, path)
	if err != nil {
		return false
	}
	first := strings.Split(relative, string(filepath.Separator))[0]
	return first == "objects" || first == "lfs" || first == "hooks" || first == "logs"
}

// CheckComparisonWatch verifies paths and bytes after capture. A native
// coverage error remains sticky even if metadata later looks unchanged.
func (f *FileWatcherService) CheckComparisonWatch(ctx context.Context, id string) ComparisonWatchState {
	return f.checkComparisonWatch(ctx, id, "")
}

// A capture that adds a path passes the Git identity it started from. The scan
// still compares the metadata of every Git control file, without asking Git again.
func (f *FileWatcherService) checkComparisonWatch(ctx context.Context, id, gitIdentity string) ComparisonWatchState {
	f.mu.Lock()
	w := f.comparisonWatches[id]
	if w == nil {
		f.mu.Unlock()
		return ComparisonWatchState{LeaseID: id, State: "released"}
	}
	git := f.comparisonGit
	f.mu.Unlock()
	if git == nil {
		f.failComparisonWatch(w)
		f.mu.Lock()
		state := f.comparisonStateLocked(w)
		f.mu.Unlock()
		return state
	}
	ctx, cancel := context.WithTimeout(ctx, git.runner.Timeout)
	defer cancel()
	w.op.Lock()
	f.mu.Lock()
	if f.comparisonWatches[id] != w {
		f.mu.Unlock()
		w.op.Unlock()
		return ComparisonWatchState{LeaseID: id, State: "released"}
	}
	unavailable := w.unavailable
	f.mu.Unlock()
	var identity string
	var err error
	if !unavailable {
		identity, _, err = f.scanComparisonWatch(ctx, w, true, gitIdentity)
	}
	if err == nil {
		f.mu.Lock()
		if !unavailable {
			if w.identity != "" && w.identity != identity {
				w.revision++
			}
			w.identity = identity
		}
		baseline, changed := w.contentBaseline, w.changed
		f.mu.Unlock()
		// Publication closes native owners. A later explicit check can still
		// prove changed bytes, but it cannot restore continuous watch coverage.
		if baseline != "" && !changed {
			for retry := 0; retry < 2; retry++ {
				f.mu.Lock()
				generation := w.revision
				f.mu.Unlock()
				var actual string
				actual, err = f.comparisonContentIdentity(ctx, w)
				f.mu.Lock()
				if err == nil && actual != baseline {
					w.changed = true
				}
				stable := generation == w.revision
				f.mu.Unlock()
				if err == nil && (actual != baseline || stable) {
					break
				}
				if err == nil {
					err = fmt.Errorf("comparison verification changed")
				}
			}
		}
	}
	w.op.Unlock()
	if err != nil {
		f.failComparisonWatch(w)
	}
	f.mu.Lock()
	state := f.comparisonStateLocked(w)
	if f.comparisonWatches[id] != w {
		state = ComparisonWatchState{LeaseID: id, State: "released"}
	}
	f.mu.Unlock()
	return state
}
func (f *FileWatcherService) ReleaseComparisonWatch(id string) OperationResult {
	f.lifecycleMu.Lock()
	defer f.lifecycleMu.Unlock()
	f.mu.Lock()
	w := f.comparisonWatches[id]
	delete(f.comparisonWatches, id)
	var native *fsnotify.Watcher
	if w != nil {
		native = w.watcher
		w.watcher = nil
		w.cancel()
	}
	f.mu.Unlock()
	if w != nil {
		w.op.Lock()
		if native != nil {
			_ = native.Close()
		}
		w.op.Unlock()
	}
	if w != nil {
		<-w.done
		<-w.scanDone
	}
	return OperationResult{Success: true}
}
func (f *FileWatcherService) ServiceShutdown() error {
	f.mu.Lock()
	f.comparisonStopped = true
	unsubscribe := f.comparisonBusUnsubscribe
	f.comparisonBusUnsubscribe = nil
	ids := make([]string, 0, len(f.comparisonWatches))
	for id := range f.comparisonWatches {
		ids = append(ids, id)
	}
	f.mu.Unlock()
	if unsubscribe != nil {
		unsubscribe()
	}
	for _, id := range ids {
		f.ReleaseComparisonWatch(id)
	}
	f.StopWatching()
	return nil
}

func (f *FileWatcherService) scanComparisonWatch(ctx context.Context, w *comparisonWatch, arm bool, gitIdentity string) (string, []string, error) {
	f.mu.Lock()
	git := f.comparisonGit
	native := w.watcher
	scopes := append([]comparisonWatchScope(nil), w.scopes...)
	healthy := !w.unavailable && f.comparisonWatches[w.id] == w
	f.mu.Unlock()
	if !healthy || native == nil || git == nil {
		return "", nil, fmt.Errorf("coverage unavailable")
	}
	var adminPaths []string
	if gitIdentity == "" {
		var err error
		gitIdentity, adminPaths, err = git.comparisonWatchGitIdentity(ctx, w.repo, w.request)
		if err != nil {
			return "", nil, err
		}
	}
	for _, admin := range adminPaths {
		scopes = append(scopes, comparisonWatchScope{path: admin, recursive: true, admin: true})
	}
	// Store actual admin roots as event subjects as well as arming their handles.
	f.mu.Lock()
	w.gitIdentity = gitIdentity
	for _, scope := range scopes {
		found := false
		for _, existing := range w.scopes {
			if existing == scope {
				found = true
				break
			}
		}
		if !found {
			w.scopes = append(w.scopes, scope)
		}
	}
	f.mu.Unlock()
	before, dirs, err := comparisonMetadata(ctx, w.repo, scopes)
	if err != nil {
		return "", nil, err
	}
	if arm {
		for _, dir := range dirs {
			f.mu.Lock()
			closed := w.watcher != native || w.unavailable
			suspended := f.watchSuspendedLocked(dir)
			f.mu.Unlock()
			if closed || suspended {
				return "", nil, fmt.Errorf("coverage suspended")
			}
			if err := native.Add(dir); err != nil {
				return "", nil, err
			}
		}
		after, _, err := comparisonMetadata(ctx, w.repo, scopes)
		if err != nil || before != after {
			return "", nil, fmt.Errorf("coverage changed during registration")
		}
	}
	return comparisonWatchIdentity(gitIdentity, before), dirs, nil
}
func comparisonWatchIdentity(gitIdentity, metadata string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(gitIdentity+"\x00"+metadata)))
}
func comparisonMetadata(ctx context.Context, repo string, scopes []comparisonWatchScope) (string, []string, error) {
	records := map[string]string{}
	dirs := map[string]bool{}
	add := func(name string, info fs.FileInfo) error {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if len(records) >= maxComparisonWatchEntries {
			return fmt.Errorf("coverage limit")
		}
		if info.Mode()&os.ModeSymlink != 0 || previewSnapshotReparse(info) {
			return fmt.Errorf("unsafe coverage")
		}
		records[name] = fmt.Sprintf("%q:%d:%d:%d:%s", name, info.Mode(), info.Size(), info.ModTime().UnixNano(), previewSnapshotIdentity(info))
		if info.IsDir() {
			dirs[name] = true
		}
		return nil
	}
	addSentinel := func(name string, info fs.FileInfo) error {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if len(records) >= maxComparisonWatchEntries {
			return fmt.Errorf("coverage limit")
		}
		if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 || previewSnapshotReparse(info) {
			return fmt.Errorf("unsafe coverage sentinel")
		}
		// A sibling creation changes its parent's size/mtime without changing the
		// selected project. Sentinels prove parent identity; scoped entries below
		// retain full metadata and native events provide write continuity.
		records["sentinel:"+name] = fmt.Sprintf("parent:%q:%d:%s", name, info.Mode(), previewSnapshotIdentity(info))
		dirs[name] = true
		return nil
	}
	for _, scope := range scopes {
		// Watch safe ancestor sentinels before enumeration so deletion, retargeting
		// and recreation of missing source/context paths cannot pass silently.
		for current := scope.path; ; current = filepath.Dir(current) {
			info, err := os.Lstat(current)
			if err == nil {
				if current == scope.path {
					err = add(current, info)
				} else {
					err = addSentinel(current, info)
				}
				if err != nil {
					return "", nil, err
				}
				if info.IsDir() {
					break
				}
			} else if comparisonPathAbsent(err) {
				records[current] = "absent"
			} else {
				return "", nil, err
			}
			parent := filepath.Dir(current)
			if parent == current {
				return "", nil, fmt.Errorf("coverage root missing")
			}
		}
		// Every directory component between the repository and subject has a native
		// sentinel, including .git files in linked worktrees.
		for parent := filepath.Dir(scope.path); watchPathWithin(repo, parent); parent = filepath.Dir(parent) {
			if info, err := os.Lstat(parent); err == nil {
				if err = addSentinel(parent, info); err != nil {
					return "", nil, err
				}
			} else if !comparisonPathAbsent(err) {
				return "", nil, err
			}
			if parent == repo {
				break
			}
		}
		if !scope.recursive {
			continue
		}
		err := filepath.WalkDir(scope.path, func(current string, entry fs.DirEntry, walkErr error) error {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if walkErr != nil {
				if current == scope.path && comparisonPathAbsent(walkErr) {
					return nil
				}
				return walkErr
			}
			if scope.admin && current != scope.path && comparisonAdminExcluded(scope.path, current) {
				if entry.IsDir() {
					return filepath.SkipDir
				}
				return nil
			}
			info, err := entry.Info()
			if err != nil {
				return err
			}
			return add(current, info)
		})
		if err != nil {
			return "", nil, err
		}
	}
	keys := make([]string, 0, len(records))
	for name := range records {
		keys = append(keys, name)
	}
	sort.Strings(keys)
	hash := sha256.New()
	for _, name := range keys {
		fmt.Fprintln(hash, records[name])
	}
	paths := make([]string, 0, len(dirs))
	for dir := range dirs {
		paths = append(paths, dir)
	}
	sort.Strings(paths)
	return hex.EncodeToString(hash.Sum(nil)), paths, nil
}
