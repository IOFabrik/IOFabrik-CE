package services

import (
	"fmt"
	"path/filepath"
)

const reviewStoreUnavailable = "IOFabrik couldn't verify which review owns this project. Check local review storage before trying again."
const reviewEnvironmentError = "Git settings from the launch environment override the project folder or index. Restart IOFabrik without those settings and reopen the project."
const reviewBusy = "Another operation is using this project. Wait for it to finish, then try again."

// The same OS lock protects the gap between checking for a session and
// writing the project in every app process. The saved record reserves the
// repository between actions. Never keep a file descriptor open for review.
func (s *integrationSessionStore) lockWriter(identity string) (func(), error) {
	if mergeRepositoryOverridden() {
		return nil, fmt.Errorf(reviewEnvironmentError)
	}
	if !filepath.IsAbs(identity) {
		return nil, fmt.Errorf(reviewStoreUnavailable)
	}
	path := filepath.Join(s.root, "locks", previewPathKey(identity)+".lock")
	release, err := acquirePreviewFileLock(path, true, false)
	if err != nil {
		if previewLockBusy(err) {
			return nil, fmt.Errorf(reviewBusy)
		}
		return nil, fmt.Errorf(reviewStoreUnavailable)
	}
	return release, nil
}

func (s *integrationSessionStore) active(identity string) (integrationSession, error) {
	records, err := s.records(identity)
	if err != nil {
		return integrationSession{}, fmt.Errorf(reviewStoreUnavailable)
	}
	if len(records) == 0 {
		return integrationSession{}, nil
	}
	return records[0], nil
}

// Lock the recorded repository even if a different checkout took its path.
// Reload under both locks so a delayed action cannot resurrect a closed review.
func (s *integrationSessionStore) lockRecord(listed integrationSession) (integrationSession, func(), error) {
	unlock := sharedRepositoryCoordinator.lockRepo(listed.OpenProjectPath)
	release, err := s.lockWriter(listed.RepositoryCommonDir)
	if err != nil {
		unlock()
		return integrationSession{}, nil, err
	}
	done := func() { release(); unlock() }
	current, err := s.load(listed.SessionID)
	if err != nil || current.RepositoryCommonDir != listed.RepositoryCommonDir {
		done()
		if err == nil {
			err = fmt.Errorf(reviewChanged)
		}
		return integrationSession{}, nil, err
	}
	return current, done, nil
}

// An action must still belong to the single active review. Keep an offline
// owner's record intact. Only closing a proven removed owner needs no checkout.
func (s *IntegrationSessionService) lockSession(id string, allowRemoved bool) (integrationSession, func(), error) {
	listed, err := s.store.load(id)
	if err != nil {
		return integrationSession{}, nil, err
	}
	current, done, err := s.store.lockRecord(listed)
	if err != nil {
		return integrationSession{}, nil, err
	}
	active, err := s.store.active(current.RepositoryCommonDir)
	if err == nil && (active.SessionID != id || current.State != listed.State || current.Generation != listed.Generation) {
		err = fmt.Errorf(reviewChanged)
	}
	if err == nil {
		owner, removed := reviewLocation(s.git, current)
		if removed && !allowRemoved || !removed && (!sameWorkingCopy(owner, current.OpenProjectPath) || !verifiedReviewOwner(s.git, current, owner)) {
			err = fmt.Errorf(reviewChanged)
		}
	}
	if err != nil {
		done()
		return integrationSession{}, nil, err
	}
	return current, done, nil
}

func verifiedReviewOwner(git gitAdminPathRunner, session integrationSession, owner string) bool {
	common, err := repositoryIdentity(git, owner)
	return err == nil && common == session.RepositoryCommonDir &&
		session.WorktreeID != "" && reviewWorktreeID(git, owner) == session.WorktreeID
}

// Ordinary Git commands and direct file writes have the same reservation.
// Callers may already hold the in-process coordinator during Sync.
type projectWriteGuard func(string) (func(), error)

func (guard projectWriteGuard) begin(repo string) (func(), error) {
	if guard == nil {
		return func() {}, nil
	}
	return guard(repo)
}

// Combine the review reservation with the existing preview protection for
// operations that edit files directly or perform a sequence of Git commands.
func (guard projectWriteGuard) mutationLease(repo string) (func(), error) {
	release, err := guard.begin(repo)
	if err != nil {
		return nil, err
	}
	closePreview, err := previewMutationLease(repo)
	if err != nil {
		release()
		return nil, err
	}
	return func() { closePreview(); release() }, nil
}

func (guard projectWriteGuard) check(repo string) error {
	done, err := guard.begin(repo)
	if err == nil {
		done()
	}
	return err
}

func (s *IntegrationSessionService) beginProjectWrite(repo string) (func(), error) {
	return s.reserveWriter(repo, false)
}

// Only token-checked recovery actions may change a live app operation.
// They still compete for the same repository lock and respect active Syncs.
func (s *IntegrationSessionService) beginRecoveryWrite(repo string) (func(), error) {
	return s.reserveWriter(repo, true)
}

func (s *IntegrationSessionService) reserveWriter(repo string, recovery bool) (func(), error) {
	identity, err := repositoryIdentity(s.git, repo)
	if err != nil {
		return nil, fmt.Errorf(reviewStoreUnavailable)
	}
	release, err := s.store.lockWriter(identity)
	if err != nil {
		return nil, err
	}
	if current, err := repositoryIdentity(s.git, repo); err != nil || current != identity {
		release()
		return nil, fmt.Errorf(reviewChanged)
	}
	if err := s.checkLockedProjectWrite(repo, identity, recovery); err != nil {
		release()
		return nil, err
	}
	return release, nil
}

func reviewActionError(err error) string {
	switch err.Error() {
	case reviewStoreUnavailable, reviewBusy, reviewChanged, reviewEnvironmentError:
		return err.Error()
	}
	return reviewUnreadable
}

// Composite actions must hold the reservation across their direct file writes
// and Git commands. Only this operation's private runner can skip reacquiring it.
func (g *GitService) reserveProject(repo string) (*GitService, func(), error) {
	return g.reserveWrite(repo, g.runner.projectWrite)
}

func (g *GitService) reserveWrite(repo string, guard projectWriteGuard) (*GitService, func(), error) {
	release, err := guard.mutationLease(repo)
	if err != nil {
		return nil, nil, err
	}
	operation, runner := *g, *g.runner
	runner.projectWrite = nil
	operation.runner = &runner
	return &operation, release, nil
}
