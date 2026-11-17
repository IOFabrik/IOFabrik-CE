package services

import (
	"context"
	"fmt"
	"path/filepath"
	"reflect"
)

type comparisonCaptureFence struct {
	service  *FileWatcherService
	lease    *comparisonWatch
	baseline *ComparisonWatchBaseline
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
	if state.State == "watching" {
		fence.baseline = &ComparisonWatchBaseline{LeaseID: state.LeaseID, Revision: state.Revision, Identity: state.Identity}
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
	if state.Revision != fence.baseline.Revision || state.Identity != fence.baseline.Identity {
		return nil, fmt.Errorf("comparison monitoring changed")
	}
	return fence.baseline, nil
}
