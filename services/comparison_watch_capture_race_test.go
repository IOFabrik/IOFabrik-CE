//go:build !windows

package services

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"testing"
	"time"
)

// This test pauses the real explicit verifier after it has passed suspension
// admission and acquired lease.op. The gate only delays a Git metadata command;
// all content hashing and lifecycle methods are the branch's real code.
func TestComparisonWatchReleaseDrainsUnavailableVerifier(t *testing.T) {
	repo, git, watcher, state := comparisonWatchFixture(t, "Controller.L5X")
	request := FileComparisonRequest{Kind: "working", Path: "Controller.L5X", WatchLeaseID: state.LeaseID}
	captured := git.CaptureFileComparison(t.Context(), repo, request)
	if captured.HasError || captured.WatchBaseline == nil {
		t.Fatal(captured.Error)
	}
	watcher.mu.Lock()
	lease := watcher.comparisonWatches[state.LeaseID]
	watcher.mu.Unlock()
	watcher.failComparisonWatch(lease)
	<-lease.done
	<-lease.scanDone
	lease.op.Lock()
	lease.op.Unlock()

	gateDir := t.TempDir()
	entered, resume := filepath.Join(gateDir, "entered"), filepath.Join(gateDir, "resume")
	wrapper := filepath.Join(gateDir, "git")
	realGit := GitPath()
	body := "#!/bin/sh\n: > '" + entered + "'\nwhile test ! -e '" + resume + "'; do sleep 0.01; done\nexec '" + realGit + "' \"$@\"\n"
	if err := os.WriteFile(wrapper, []byte(body), 0700); err != nil {
		t.Fatal(err)
	}
	savedGit := resolvedGit
	resolvedGit = wrapper
	defer func() { resolvedGit = savedGit }()
	checked := make(chan ComparisonWatchState, 1)
	go func() { checked <- watcher.CheckComparisonWatch(t.Context(), state.LeaseID) }()
	deadline := time.Now().Add(3 * time.Second)
	for {
		if _, err := os.Stat(entered); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("verifier did not enter gate")
		}
		time.Sleep(5 * time.Millisecond)
	}
	if lease.op.TryLock() {
		lease.op.Unlock()
		t.Fatal("verifier did not own operation lock")
	}
	released := make(chan OperationResult, 1)
	go func() { released <- watcher.ReleaseComparisonWatch(state.LeaseID) }()
	defer os.WriteFile(resume, nil, 0600)
	select {
	case result := <-released:
		_ = os.WriteFile(resume, nil, 0600)
		<-checked
		t.Fatal("release returned before draining an unavailable verifier", result)
	case <-time.After(50 * time.Millisecond):
	}
	publishing := make(chan func(), 1)
	go func() {
		resume, err := watcher.suspendSubtree(filepath.Join(repo, request.Path))
		if err != nil {
			panic(err)
		}
		publishing <- resume
	}()
	select {
	case resume := <-publishing:
		resume()
		t.Fatal("publication passed a still-reading released lease")
	case <-time.After(50 * time.Millisecond):
	}
	if err := os.WriteFile(resume, nil, 0600); err != nil {
		t.Fatal(err)
	}
	result := <-checked
	if result.State != "released" {
		t.Fatal(result)
	}
	if result := <-released; !result.Success {
		t.Fatal(result)
	}
	resumePublication := <-publishing
	defer resumePublication()
	watcher.mu.Lock()
	changed := lease.changed
	watcher.mu.Unlock()
	if changed {
		t.Fatal("unchanged drained verifier claimed a content change")
	}
}

// Delay native delivery through the existing event sink, then delay only the
// last Git command before the final byte check. Both are legal production interleavings.
func TestComparisonCaptureRejectsUncapturedFinalBytes(t *testing.T) {
	repo, git, watcher, state := comparisonWatchFixture(t, "Controller.L5X")
	request := FileComparisonRequest{Kind: "working", Path: "Controller.L5X", WatchLeaseID: state.LeaseID}
	delivered, allowNative := make(chan struct{}, 1), make(chan struct{})
	watcher.comparisonEmit = func(ComparisonWatchState) {
		select {
		case delivered <- struct{}{}:
		default:
		}
		<-allowNative
	}
	var onceNative sync.Once
	unblockNative := func() { onceNative.Do(func() { close(allowNative) }) }
	defer unblockNative()
	source := filepath.Join(repo, request.Path)
	if err := os.WriteFile(source, []byte("captured\n"), 0600); err != nil {
		t.Fatal(err)
	}
	select {
	case <-delivered:
	case <-time.After(3 * time.Second):
		t.Fatal("native delivery not gated")
	}
	originalInfo, err := os.Stat(source)
	if err != nil {
		t.Fatal(err)
	}

	gateDir := t.TempDir()
	entered, resume := filepath.Join(gateDir, "entered"), filepath.Join(gateDir, "resume")
	wrapper := filepath.Join(gateDir, "git")
	realGit := GitPath()
	body := "#!/bin/sh\ncase \"$*\" in\n*'diff --no-index'*) : > '" + entered + "'; while test ! -e '" + resume + "'; do sleep 0.01; done ;;\nesac\nexec '" + realGit + "' \"$@\"\n"
	if err := os.WriteFile(wrapper, []byte(body), 0700); err != nil {
		t.Fatal(err)
	}
	savedGit := resolvedGit
	resolvedGit = wrapper
	defer func() { resolvedGit = savedGit }()
	defer os.WriteFile(resume, nil, 0600)
	captured := make(chan FileComparisonCapture, 1)
	go func() { captured <- git.CaptureFileComparison(t.Context(), repo, request) }()
	deadline := time.Now().Add(5 * time.Second)
	for {
		if _, err := os.Stat(entered); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the patch of the captured bytes was not gated")
		}
		time.Sleep(5 * time.Millisecond)
	}
	if err := os.WriteFile(source, []byte("changed!\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(source, originalInfo.ModTime(), originalInfo.ModTime()); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(resume, nil, 0600); err != nil {
		t.Fatal(err)
	}
	result := <-captured
	unblockNative()
	if !result.HasError || result.WatchBaseline != nil {
		t.Fatalf("late uncaptured bytes received a current baseline: %#v", result)
	}
}

// Equal pre/post hashes cannot certify a different original read in between.
// The actual capture is either rejected at byte association or at the final
// barrier. Native notifications stay delayed throughout both equal-size writes.
func TestComparisonCaptureRejectsRestoredBytesAroundDifferentOriginal(t *testing.T) {
	repo, git, watcher, state := comparisonWatchFixture(t, "Controller.L5X")
	source := filepath.Join(repo, "Controller.L5X")
	a, b := []byte("\xef\xbb\xbfA\r\nüx\n"), []byte("\xef\xbb\xbfB\r\nýy\n")
	delivered, allowNative := make(chan struct{}, 1), make(chan struct{})
	watcher.comparisonEmit = func(ComparisonWatchState) {
		select {
		case delivered <- struct{}{}:
		default:
		}
		<-allowNative
	}
	var once sync.Once
	unblock := func() { once.Do(func() { close(allowNative) }) }
	defer unblock()
	if err := os.WriteFile(source, b, 0600); err != nil {
		t.Fatal(err)
	}
	select {
	case <-delivered:
	case <-time.After(3 * time.Second):
		t.Fatal("native gate")
	}
	info, err := os.Stat(source)
	if err != nil {
		t.Fatal(err)
	}
	directory := t.TempDir()
	first, resumeFirst := filepath.Join(directory, "first"), filepath.Join(directory, "resume-first")
	final, resumeFinal := filepath.Join(directory, "final"), filepath.Join(directory, "resume-final")
	wrapper := filepath.Join(directory, "git")
	realGit := GitPath()
	script := "#!/bin/sh\ncase \"$*\" in\n*'check-attr'*) if test ! -e '" + first + "'; then : > '" + first + "'; while test ! -e '" + resumeFirst + "'; do sleep 0.01; done; fi ;;\n*'diff --no-index'*) : > '" + final + "'; while test ! -e '" + resumeFinal + "'; do sleep 0.01; done ;;\nesac\nexec '" + realGit + "' \"$@\"\n"
	if err := os.WriteFile(wrapper, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	saved := resolvedGit
	resolvedGit = wrapper
	defer func() { resolvedGit = saved }()
	defer os.WriteFile(resumeFirst, nil, 0600)
	defer os.WriteFile(resumeFinal, nil, 0600)
	result := make(chan FileComparisonCapture, 1)
	go func() {
		result <- git.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "Controller.L5X", WatchLeaseID: state.LeaseID})
	}()
	deadline := time.Now().Add(5 * time.Second)
	for {
		if _, e := os.Stat(first); e == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("capture did not reach pre-read gate")
		}
		time.Sleep(time.Millisecond)
	}
	if err := os.WriteFile(source, a, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(source, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(resumeFirst, nil, 0600); err != nil {
		t.Fatal(err)
	}
	var captured FileComparisonCapture
	for {
		select {
		case captured = <-result:
			goto finished
		default:
		}
		if _, e := os.Stat(final); e == nil {
			if err := os.WriteFile(source, b, 0600); err != nil {
				t.Fatal(err)
			}
			if err := os.Chtimes(source, info.ModTime(), info.ModTime()); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(resumeFinal, nil, 0600); err != nil {
				t.Fatal(err)
			}
			captured = <-result
			goto finished
		}
		if time.Now().After(deadline) {
			t.Fatal("capture did not finish or reach its final gate")
		}
		time.Sleep(time.Millisecond)
	}
finished:
	if err := os.WriteFile(source, b, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(source, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	unblock()
	if !captured.HasError || captured.WatchBaseline != nil {
		t.Fatalf("equal B baselines certified captured A: %#v", captured)
	}
}

// The Git state changes after the last Git command of the capture, without a
// native notification. Only the local pass over the Git control files is left.
func TestComparisonRejectsGitChangesAfterTheLastCommand(t *testing.T) {
	for _, load := range comparisonLoads() {
		for name, change := range map[string]string{
			"HEAD":          "git commit --quiet --allow-empty -m Later",
			"branch":        "git switch --quiet -c other",
			"configuration": "git config core.autocrlf input",
			"attributes":    "echo \"*.L5X text\" > .git/info/attributes",
		} {
			t.Run(load.name+"/"+name, func(t *testing.T) {
				repo := load.prepare(t)
				var identity string
				var baseline *ComparisonWatchBaseline
				var failed bool
				changeAfterLastComparisonCommand(t, repo, change, func() func() {
					if failed {
						t.Fatal("the comparison fails without a change")
					}
					git, watcher := comparisonWatchACDServices(t)
					request := comparisonWatchAcquireACD(t, watcher, repo, load.request)
					stopNativeComparisonEvents(t, watcher, request.WatchLeaseID)
					return func() { identity, baseline, failed = load.capture(t, git, repo, request, nil) }
				})
				if !failed || baseline != nil || identity != "" {
					t.Fatal("published a comparison that changed before publication")
				}
			})
		}
	}
}

// The capture withholds the bytes of a damaged L5X file, but it still must notice
// that the file on disk is no longer the one it reported.
func TestComparisonRejectsRepairedL5XAfterTheLastCommand(t *testing.T) {
	const damaged, repaired = "<Tag Name=\"\xff\xff\"/>\n", "<Tag Name=\"ok\"/>\n"
	for _, change := range []string{"true", "cp -p Repaired.txt Plant.L5X"} {
		t.Run(change, func(t *testing.T) {
			repo := comparisonLoads()[0].prepare(t)
			writeComparisonFile(t, repo, "Plant.L5X", damaged)
			writeComparisonFile(t, repo, "Repaired.txt", repaired)
			info, err := os.Stat(filepath.Join(repo, "Plant.L5X"))
			if err != nil {
				t.Fatal(err)
			}
			if err := os.Chtimes(filepath.Join(repo, "Repaired.txt"), info.ModTime(), info.ModTime()); err != nil {
				t.Fatal(err)
			}
			var watcher *FileWatcherService
			var request FileComparisonRequest
			var got FileComparisonCapture
			changeAfterLastComparisonCommand(t, repo, change, func() func() {
				var git *GitService
				git, watcher = comparisonWatchACDServices(t)
				request = comparisonWatchAcquireACD(t, watcher, repo, comparisonLoads()[0].request)
				stopNativeComparisonEvents(t, watcher, request.WatchLeaseID)
				return func() { got = git.CaptureFileComparison(t.Context(), repo, request) }
			})
			if change == "true" {
				if got.HasError || got.WatchBaseline == nil || got.NewRevision.Error != unsupportedTextEncoding {
					t.Fatalf("a damaged file has no monitored comparison: %#v", got)
				}
				if state := watcher.CheckComparisonWatch(t.Context(), request.WatchLeaseID); state.State != "watching" || state.Changed {
					t.Fatalf("an unchanged damaged file is reported as changed: %+v", state)
				}
			} else if !got.HasError || got.WatchBaseline != nil {
				t.Fatalf("a repaired file kept the damaged result: %#v", got)
			}
		})
	}
}

func TestComparisonWatchAcceptsHardLinks(t *testing.T) {
	for _, load := range comparisonLoads()[:2] {
		t.Run(load.name, func(t *testing.T) {
			repo, links := load.prepare(t), t.TempDir()
			// git-lfs links objects from a reference repository. Users can link projects.
			paths := []string{filepath.Join(repo, load.request.Path)}
			objects, err := filepath.Glob(filepath.Join(repo, ".git/lfs/objects/*/*/*"))
			if err != nil {
				t.Fatal(err)
			}
			for i, path := range append(paths, objects...) {
				if err := os.Link(path, filepath.Join(links, strconv.Itoa(i))); err != nil {
					t.Skip("hard links are unavailable:", err)
				}
			}
			git, watcher := comparisonWatchACDServices(t)
			request := comparisonWatchAcquireACD(t, watcher, repo, load.request)
			if got := git.CaptureFileComparison(t.Context(), repo, request); got.HasError || got.WatchBaseline == nil {
				t.Fatalf("a hard link prevents the comparison: %#v", got)
			}
		})
	}
}

func stopNativeComparisonEvents(t *testing.T, watcher *FileWatcherService, id string) {
	t.Helper()
	watcher.mu.Lock()
	native := watcher.comparisonWatches[id].watcher
	watcher.mu.Unlock()
	for _, directory := range native.WatchList() {
		if err := native.Remove(directory); err != nil {
			t.Fatal(err)
		}
	}
}

// Load a comparison twice from the same state. The first time counts its Git
// commands. The second time runs the change as soon as that many have finished,
// so only the local checks of the capture can still see it.
func changeAfterLastComparisonCommand(t *testing.T, repo, change string, open func() (capture func())) {
	t.Helper()
	saved := resolvedGit
	defer func() { resolvedGit = saved }()
	capture := func(last int) int {
		capture, finished := open(), t.TempDir()
		wrapper, realGit := filepath.Join(t.TempDir(), "git"), GitPath()
		script := "#!/bin/sh\n'" + realGit + "' \"$@\"\nstatus=$?\n: > '" + finished + "'/$$\n" +
			"if test $(ls '" + finished + "' | wc -l) = " + strconv.Itoa(last) + " && mkdir '" + finished + "/changed' 2>/dev/null; then\n" +
			"cd '" + repo + "' && env -i PATH=\"$PATH\" HOME=\"$HOME\" sh -c '" + change + "' </dev/null >/dev/null 2>&1 || rmdir '" + finished + "/changed'\nfi\nexit $status\n"
		if err := os.WriteFile(wrapper, []byte(script), 0700); err != nil {
			t.Fatal(err)
		}
		resolvedGit = wrapper
		capture()
		resolvedGit = saved
		entries, err := os.ReadDir(finished)
		if err != nil {
			t.Fatal(err)
		}
		return len(entries)
	}
	last := capture(0)
	if got := capture(last); last == 0 || got != last+1 {
		t.Fatalf("the change was not applied after the last of %d commands: %d", last, got-1)
	}
}

type comparisonAdmissionContext struct {
	context.Context
	admitted chan struct{}
	once     sync.Once
}

func (c *comparisonAdmissionContext) Deadline() (time.Time, bool) {
	c.once.Do(func() { close(c.admitted) })
	return c.Context.Deadline()
}

func TestComparisonWatchReleasedLookupCannotStartVerification(t *testing.T) {
	repo, git, watcher, state := comparisonWatchFixture(t, "Controller.L5X")
	capture := git.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "Controller.L5X", WatchLeaseID: state.LeaseID})
	if capture.HasError || capture.WatchBaseline == nil {
		t.Fatal(capture.Error)
	}
	watcher.mu.Lock()
	lease := watcher.comparisonWatches[state.LeaseID]
	watcher.mu.Unlock()
	watcher.failComparisonWatch(lease)
	<-lease.done
	<-lease.scanDone
	lease.op.Lock()
	var unlock sync.Once
	releaseOp := func() { unlock.Do(lease.op.Unlock) }
	defer releaseOp()
	ctx := &comparisonAdmissionContext{Context: t.Context(), admitted: make(chan struct{})}
	directory := t.TempDir()
	marker := filepath.Join(directory, "read")
	wrapper := filepath.Join(directory, "git")
	if err := os.WriteFile(wrapper, []byte("#!/bin/sh\n: > '"+marker+"'\nexec '"+GitPath()+"' \"$@\"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	saved := resolvedGit
	resolvedGit = wrapper
	defer func() { resolvedGit = saved }()
	checked := make(chan ComparisonWatchState, 1)
	go func() { checked <- watcher.CheckComparisonWatch(ctx, state.LeaseID) }()
	select {
	case <-ctx.admitted:
	case <-time.After(time.Second):
		t.Fatal("lookup was not admitted before op lock")
	}
	released := make(chan OperationResult, 1)
	go func() { released <- watcher.ReleaseComparisonWatch(state.LeaseID) }()
	deadline := time.Now().Add(time.Second)
	for {
		watcher.mu.Lock()
		removed := watcher.comparisonWatches[state.LeaseID] == nil
		watcher.mu.Unlock()
		if removed {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("release did not revoke ownership")
		}
		time.Sleep(time.Millisecond)
	}
	releaseOp()
	if result := <-checked; result.State != "released" {
		t.Fatal(result)
	}
	if result := <-released; !result.Success {
		t.Fatal(result)
	}
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatal("released lookup read Git or files after op admission", err)
	}
}
