package services

import (
	"fmt"
	"os"
)

// RecoverSessions inspects the active Sync in each repository at startup.
// One busy project must not prevent other projects from resuming their reviews.
func (s *IntegrationSessionService) RecoverSessions() OperationResult {
	done := LogMethod("IntegrationSessionService.RecoverSessions", nil)
	sessions, failure := s.store.list()
	for _, listed := range sessions {
		session, release, err := s.store.lockRecord(listed)
		if os.IsNotExist(err) {
			continue // Closed while startup was listing reviews.
		}
		if err != nil {
			failure = err
			continue
		}
		session, err = s.recoverLocked(session)
		release()
		if err != nil {
			failure = err
			continue
		}
		if session.SessionID != "" {
			s.emit(session)
		}
	}
	if failure != nil {
		result := failedOp("IOFabrik couldn't check every unfinished review. Wait for other operations to finish, then reopen the project.")
		done(result, failure)
		return result
	}
	result := successOp("Checked for unfinished Sync reviews.")
	done(result, nil)
	return result
}

func (s *IntegrationSessionService) recoverLocked(session integrationSession) (integrationSession, error) {
	active, err := s.store.active(session.RepositoryCommonDir)
	if err != nil || active.SessionID != session.SessionID {
		return integrationSession{}, fmt.Errorf(reviewStoreUnavailable)
	}
	owner, removed := reviewLocation(s.git, session)
	if removed || !verifiedReviewOwner(s.git, session, owner) {
		// Keep the checkpoint intact until the owner is available.
		return integrationSession{}, nil
	}
	session.OpenProjectPath = owner
	session = s.reconcilePreparedSync(session)
	if session.SessionID == "" {
		return integrationSession{}, nil
	}
	if session.isRestore() && session.State == integrationStateUpdated {
		return integrationSession{}, s.store.delete(session.SessionID)
	}
	return session, s.store.save(session)
}
