package services

import (
	"context"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"

	"iofabrik/internal/acdpair"
)

type comparisonCaptureFence struct {
	service      *FileWatcherService
	lease        *comparisonWatch
	baseline     *ComparisonWatchBaseline
	expected     *ComparisonWatchBaseline
	dependencies map[comparisonWatchScope]string
	inputs       map[string]string // Digests only. Never retain project bytes in a lease.
	snapshot     bool              // The lease state starts the capture and local bytes finish it.
	changed      bool
}

func (g *GitService) comparisonCaptureWatch(ctx context.Context, repo string, request FileComparisonRequest, acd bool, paths ...comparisonWatchScope) (*comparisonCaptureFence, error) {
	if request.WatchLeaseID == "" {
		return nil, nil
	}
	f := g.fileWatcher
	if f == nil {
		return nil, fmt.Errorf("comparison monitoring unavailable")
	}
	repo, err := filepath.Abs(repo)
	if err != nil {
		return nil, err
	}
	expected := request
	expected.WatchLeaseID = ""
	f.mu.Lock()
	w := f.comparisonWatches[request.WatchLeaseID]
	if w == nil || w.repo != repo || !reflect.DeepEqual(w.request, expected) {
		f.mu.Unlock()
		return nil, fmt.Errorf("comparison monitoring scope changed")
	}
	w.discoverACD = acd
	originalScopes := len(w.scopes)
	for _, scope := range paths {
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
	fence := &comparisonCaptureFence{service: f, lease: w}
	// The lease covers the source, attributes and Git administration paths, so
	// its state can start the capture without reading the same inputs again. A
	// working ACD also needs a verified pair, because other files decide its owner.
	reuse := w.contentBaseline == "" && (!acd || request.Kind != "working" ||
		request.Status == "modified" && request.OldPath == "" && acdpair.SafeSourcePath(request.Path))
	fresh := w.revision == 1 && w.identity != "" && len(w.scopes) == originalScopes
	state := f.comparisonStateLocked(w)
	f.mu.Unlock()
	if state.State == "watching" && !(reuse && fresh) {
		state = f.CheckComparisonWatch(ctx, w.id)
	}
	if state.State == "released" {
		return nil, fmt.Errorf("comparison monitoring released")
	}
	if state.State != "watching" {
		// Failed monitoring may still accompany inspectable immutable originals, but
		// never a baseline that claims continuous native coverage.
		return fence, nil
	}
	fence.expected = comparisonWatchBaseline(state)
	if !reuse {
		return fence, fence.captureInputs(ctx)
	}
	f.mu.Lock()
	fence.snapshot = true
	fence.inputs = map[string]string{"git": w.gitIdentity}
	f.mu.Unlock()
	return fence, nil
}
func (fence *comparisonCaptureFence) sample(ctx context.Context) error {
	if fence == nil || fence.snapshot {
		return nil
	}
	state := fence.service.CheckComparisonWatch(ctx, fence.lease.id)
	if state.State == "released" {
		return fmt.Errorf("comparison monitoring released")
	}
	if fence.changed {
		return fmt.Errorf("comparison dependency changed")
	}
	if state.State == "watching" {
		if !comparisonWatchMatches(state, fence.expected) {
			return fmt.Errorf("comparison monitoring changed")
		}
		if err := fence.checkDependencies(ctx); err != nil {
			return err
		}
		fence.baseline = comparisonWatchBaseline(state)
	}
	return nil
}
func (fence *comparisonCaptureFence) finish(ctx context.Context) (*ComparisonWatchBaseline, error) {
	if fence == nil {
		return nil, nil
	}
	if fence.snapshot {
		return fence.finishSnapshot(ctx)
	}
	state := fence.service.CheckComparisonWatch(ctx, fence.lease.id)
	if state.State == "released" {
		return nil, fmt.Errorf("comparison monitoring released")
	}
	if fence.baseline == nil || state.State != "watching" {
		return nil, nil
	}
	if !comparisonWatchMatches(state, fence.baseline) || fence.changed {
		return nil, fmt.Errorf("comparison monitoring changed")
	}
	if err := fence.checkDependencies(ctx); err != nil {
		return nil, err
	}
	// Verify the pre-read inputs, then install that original identity. A late
	// live scan must never acknowledge bytes that were not returned by capture.
	w := fence.lease
	w.op.Lock()
	inputs, err := fence.service.comparisonContentInputs(ctx, w)
	if err == nil && !reflect.DeepEqual(inputs, fence.inputs) {
		err = fmt.Errorf("comparison inputs changed")
	}
	fence.service.mu.Lock()
	state = fence.service.comparisonStateLocked(w)
	if err == nil && fence.service.comparisonWatches[w.id] == w && comparisonWatchMatches(state, fence.baseline) {
		w.contentBaseline = comparisonContentDigest(fence.inputs)
		w.changed = false
	} else if err == nil {
		err = fmt.Errorf("comparison monitoring changed")
	}
	fence.service.mu.Unlock()
	w.op.Unlock()
	if err != nil {
		return nil, err
	}
	return fence.baseline, nil
}

// Reconcile the captured digests with local bytes. Studio can save a project
// without advancing its timestamp or delivering a native notification yet.
func (fence *comparisonCaptureFence) finishSnapshot(ctx context.Context) (*ComparisonWatchBaseline, error) {
	f, w := fence.service, fence.lease
	w.op.Lock()
	defer w.op.Unlock()
	f.mu.Lock()
	if f.comparisonWatches[w.id] == w && w.unavailable && !fence.changed {
		f.mu.Unlock()
		return nil, nil
	}
	if f.comparisonWatches[w.id] != w || !comparisonWatchMatches(f.comparisonStateLocked(w), fence.expected) {
		f.mu.Unlock()
		return nil, fmt.Errorf("comparison monitoring changed")
	}
	scopes := append([]comparisonWatchScope(nil), w.scopes...)
	f.mu.Unlock()
	siblings, acd := fence.inputs["siblings:"+w.request.Path]
	var verified map[string]string
	if acd {
		verified = fence.inputs // Only a verified ACD refuses hard links.
	}
	inputs, err := comparisonContentPaths(ctx, w.repo, scopes, make(map[string]string), verified)
	if err != nil {
		return nil, err
	}
	// A case alias can be ignored by Git and absent from the watched paths.
	if acd && comparisonACDSiblings(ctx, w.repo, w.request.Path) != siblings {
		return nil, fmt.Errorf("comparison ownership changed")
	}
	for name, captured := range fence.inputs {
		if filepath.IsAbs(name) && inputs[name] != captured {
			return nil, fmt.Errorf("comparison inputs changed")
		}
		inputs[name] = captured
	}
	metadata, _, err := comparisonMetadata(ctx, w.repo, scopes)
	if err != nil || fence.changed || comparisonWatchIdentity(inputs["git"], metadata) != fence.expected.Identity {
		return nil, fmt.Errorf("comparison inputs changed")
	}
	digest := comparisonContentDigest(inputs)
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.comparisonWatches[w.id] != w || w.contentBaseline != "" || !comparisonWatchMatches(f.comparisonStateLocked(w), fence.expected) {
		return nil, fmt.Errorf("comparison monitoring changed")
	}
	w.contentBaseline = digest
	return fence.expected, nil
}

func comparisonWatchBaseline(state ComparisonWatchState) *ComparisonWatchBaseline {
	return &ComparisonWatchBaseline{LeaseID: state.LeaseID, Revision: state.Revision, Identity: state.Identity}
}
func comparisonWatchMatches(state ComparisonWatchState, baseline *ComparisonWatchBaseline) bool {
	return baseline != nil && state.State == "watching" && state.LeaseID == baseline.LeaseID && state.Revision == baseline.Revision && state.Identity == baseline.Identity
}

// bindInputScopes arms discovered captured inputs before their bytes are read.
// Missing inputs use ancestor sentinels; LFS payload scopes are exact files.
// Pass all inputs together: each call checks the watch twice and can read every input.
func (fence *comparisonCaptureFence) bindInputScopes(ctx context.Context, scopes ...comparisonWatchScope) error {
	if fence == nil || len(scopes) == 0 {
		return nil
	}
	fail := func() error { fence.changed = true; return fmt.Errorf("comparison dependency changed") }
	service := fence.service
	gitIdentity := ""
	if fence.snapshot {
		gitIdentity = fence.inputs["git"]
	}
	before := service.checkComparisonWatch(ctx, fence.lease.id, gitIdentity)
	if before.State == "released" {
		return fail()
	}
	if before.State != "watching" {
		return nil
	}
	if !comparisonWatchMatches(before, fence.expected) {
		return fail()
	}
	service.mu.Lock()
	for _, scope := range scopes {
		if !slices.Contains(fence.lease.scopes, scope) {
			fence.lease.scopes = append(fence.lease.scopes, scope)
		}
	}
	service.mu.Unlock()
	after := service.checkComparisonWatch(ctx, fence.lease.id, gitIdentity)
	if after.State == "released" {
		return fail()
	}
	if after.State != "watching" {
		return nil
	}
	// Adding inputs changes the metadata fingerprint once. Native events are
	// additional generations and must never be acknowledged by that expansion.
	generation, err := strconv.ParseUint(before.Revision, 10, 64)
	if err != nil {
		return fail()
	}
	if after.Identity != before.Identity {
		generation++
	}
	if after.Revision != strconv.FormatUint(generation, 10) {
		return fail()
	}
	if fence.dependencies == nil {
		fence.dependencies = map[comparisonWatchScope]string{}
	}
	for _, scope := range scopes {
		observed, _, err := comparisonMetadata(ctx, fence.lease.repo, []comparisonWatchScope{scope})
		if err != nil {
			service.failComparisonWatch(fence.lease)
			return nil
		}
		if previous, exists := fence.dependencies[scope]; exists && previous != observed {
			return fail()
		}
		fence.dependencies[scope] = observed
	}
	fence.expected = comparisonWatchBaseline(after)
	if fence.snapshot {
		return nil
	}
	return fence.captureInputs(ctx)
}

// Scope expansion may add hashes, but cannot replace an already armed input.
func (fence *comparisonCaptureFence) captureInputs(ctx context.Context) error {
	w, service := fence.lease, fence.service
	w.op.Lock()
	service.mu.Lock()
	active := service.comparisonWatches[w.id] == w && !w.unavailable
	service.mu.Unlock()
	if !active {
		w.op.Unlock()
		return nil
	}
	inputs, err := service.comparisonContentInputs(ctx, w)
	w.op.Unlock()
	if err != nil {
		service.failComparisonWatch(w)
		return nil
	}
	for name, expected := range fence.inputs {
		if inputs[name] != expected {
			fence.changed = true
			return fmt.Errorf("comparison inputs changed")
		}
	}
	fence.inputs = inputs
	return nil
}

func (fence *comparisonCaptureFence) capturedInput(name, digest string) {
	// Keys also include logical predicates with Git paths, such as siblings:.
	// Physical paths are already normalized when their inputs are armed.
	if fence == nil || fence.inputs == nil {
		return
	}
	if _, exists := fence.inputs[name]; fence.snapshot && !exists {
		fence.inputs[name] = digest
	} else if fence.inputs[name] != digest {
		fence.changed = true
	}
}

func (fence *comparisonCaptureFence) capturedBytes(name string, data []byte) {
	if fence == nil || fence.inputs == nil {
		return
	}
	fence.capturedInput(name, fmt.Sprintf("%x", sha256.Sum256(data)))
}

func (fence *comparisonCaptureFence) capturedPair(old, current string) {
	fence.capturedInput("pair", fmt.Sprintf("%q:%q", old, current))
}

func (fence *comparisonCaptureFence) capturedRevision(ctx context.Context, repo string, revision ComparisonRevision) {
	if fence == nil {
		return
	}
	name := filepath.Join(repo, filepath.FromSlash(revision.Path))
	if revision.State == "present" {
		// ComparisonRevision.Content is the original Go byte string, without
		// frontend decoding, newline conversion, or model normalization.
		fence.capturedBytes(name, []byte(revision.Content))
	}
	if revision.State == "absent" {
		fence.capturedInput(name, "absent")
	}
	if revision.State == "unavailable" && fence.snapshot {
		// The revision withholds a damaged or oversized file. Hash the file now, so
		// that the second read confirms the state of the bytes in the baseline.
		info, err := os.Lstat(name)
		if err == nil {
			var digest string
			if digest, err = comparisonContentFile(ctx, name, info, false); err == nil {
				fence.capturedInput(name, digest)
			}
		}
		if err != nil {
			fence.service.failComparisonWatch(fence.lease)
		}
	}
}

func (fence *comparisonCaptureFence) captureLFSInput(ctx context.Context, name, digest string) error {
	if digest == "" {
		return fence.bindReadPath(ctx, name)
	}
	fence.capturedInput(name, digest)
	if fence.changed {
		return fmt.Errorf("comparison payload changed")
	}
	return nil
}
func (fence *comparisonCaptureFence) checkDependencies(ctx context.Context) error {
	for scope, expected := range fence.dependencies {
		actual, _, err := comparisonMetadata(ctx, fence.lease.repo, []comparisonWatchScope{scope})
		if err != nil || actual != expected {
			return fmt.Errorf("comparison dependency changed")
		}
	}
	return nil
}

// A failed immutable Git read can recover through object storage without any
// ref change. Until that storage is covered, useful captured bytes may remain
// inspectable but this lease cannot certify continuous availability.
func (fence *comparisonCaptureFence) immutableInputUnavailable() {
	if fence != nil {
		fence.service.failComparisonWatch(fence.lease)
	}
}

func (fence *comparisonCaptureFence) bindReadPath(ctx context.Context, name string) error {
	return fence.bindInputScopes(ctx, comparisonWatchScope{path: name})
}
func (fence *comparisonCaptureFence) bindWorkingPath(ctx context.Context, repo, name string) error {
	return fence.bindInputScopes(ctx, comparisonRequestedScopes(repo, FileComparisonRequest{Kind: "working", Path: name})...)
}
