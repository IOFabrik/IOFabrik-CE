package services

import (
	"context"
	"fmt"
	"path/filepath"
	"reflect"
	"strconv"
)

type comparisonCaptureFence struct {
	service      *FileWatcherService
	lease        *comparisonWatch
	baseline     *ComparisonWatchBaseline
	expected     *ComparisonWatchBaseline
	dependencies map[comparisonWatchScope]string
	changed      bool
}

func (g *GitService) comparisonCaptureWatch(ctx context.Context, repo string, request FileComparisonRequest, paths ...comparisonWatchScope) (*comparisonCaptureFence, error) {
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
	healthy := !w.unavailable
	f.mu.Unlock()
	fence := &comparisonCaptureFence{service: f, lease: w}
	if healthy {
		checked := f.CheckComparisonWatch(ctx, w.id)
		if checked.State == "released" {
			return nil, fmt.Errorf("comparison monitoring released")
		}
		if checked.State == "watching" {
			fence.expected = comparisonWatchBaseline(checked)
		}

		// Failed monitoring may still accompany inspectable immutable originals, but
		// never a baseline that claims continuous native coverage.
	}
	return fence, nil
}
func (fence *comparisonCaptureFence) sample(ctx context.Context) error {
	if fence == nil {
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
	// Install the byte baseline only after the captured originals and all race
	// fences are complete. Activity during this scan cannot be acknowledged away.
	w := fence.lease
	w.op.Lock()
	content, err := fence.service.comparisonContentIdentity(ctx, w)
	fence.service.mu.Lock()
	state = fence.service.comparisonStateLocked(w)
	if err == nil && comparisonWatchMatches(state, fence.baseline) {
		w.contentBaseline = content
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

func comparisonWatchBaseline(state ComparisonWatchState) *ComparisonWatchBaseline {
	return &ComparisonWatchBaseline{LeaseID: state.LeaseID, Revision: state.Revision, Identity: state.Identity}
}
func comparisonWatchMatches(state ComparisonWatchState, baseline *ComparisonWatchBaseline) bool {
	return baseline != nil && state.State == "watching" && state.LeaseID == baseline.LeaseID && state.Revision == baseline.Revision && state.Identity == baseline.Identity
}

// bindInputScope arms a discovered captured input before its bytes are read.
// Missing inputs use ancestor sentinels; LFS payload scopes are exact files.
func (fence *comparisonCaptureFence) bindInputScope(ctx context.Context, scope comparisonWatchScope) error {
	if fence == nil {
		return nil
	}
	fail := func() error { fence.changed = true; return fmt.Errorf("comparison dependency changed") }
	before := fence.service.CheckComparisonWatch(ctx, fence.lease.id)
	if before.State == "released" {
		return fail()
	}
	if before.State != "watching" {
		return nil
	}
	if !comparisonWatchMatches(before, fence.expected) {
		return fail()
	}
	service := fence.service
	service.mu.Lock()
	found := false
	for _, existing := range fence.lease.scopes {
		if existing == scope {
			found = true
			break
		}
	}
	if !found {
		fence.lease.scopes = append(fence.lease.scopes, scope)
	}
	service.mu.Unlock()
	after := service.CheckComparisonWatch(ctx, fence.lease.id)
	if after.State == "released" {
		return fail()
	}
	if after.State != "watching" {
		return nil
	}
	// Adding an input changes the metadata fingerprint once. Native events are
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
	observed, _, err := comparisonMetadata(ctx, fence.lease.repo, []comparisonWatchScope{scope})
	if err != nil {
		service.failComparisonWatch(fence.lease)
		return nil
	}
	if fence.dependencies == nil {
		fence.dependencies = map[comparisonWatchScope]string{}
	}
	if previous, exists := fence.dependencies[scope]; exists && previous != observed {
		return fail()
	}
	fence.dependencies[scope] = observed
	fence.expected = comparisonWatchBaseline(after)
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
	return fence.bindInputScope(ctx, comparisonWatchScope{path: name})
}
func (fence *comparisonCaptureFence) bindWorkingPath(ctx context.Context, repo, name string) error {
	if fence == nil {
		return nil
	}
	for _, scope := range comparisonRequestedScopes(repo, FileComparisonRequest{Kind: "working", Path: name}) {
		if err := fence.bindInputScope(ctx, scope); err != nil {
			return err
		}
	}
	return nil
}
