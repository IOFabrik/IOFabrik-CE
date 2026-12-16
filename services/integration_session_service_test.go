package services

import (
	"os"
	"testing"
)

func newTestIntegrationService(t *testing.T) *IntegrationSessionService {
	t.Helper()
	service := NewIntegrationSessionService(NewGitService())
	service.store = newTestSessionStore(t)
	return service
}

// newFeatureBranchRepo is the ordinary IOFabrik shape: one project
// directory, the user on a feature branch, the destination checked out nowhere.
func newFeatureBranchRepo(t *testing.T) string {
	t.Helper()
	repo := createTestRepo(t)
	t.Cleanup(func() { os.RemoveAll(repo) })

	runGitCmd(t, repo, "config", "core.autocrlf", "false")
	commitFileAt(t, repo, "shared.txt", "base\n", "base")
	runGitCmd(t, repo, "branch", "-M", "main")
	selectTestDefault(t, repo, "main")
	runGitCmd(t, repo, "checkout", "-b", "feature")
	return repo
}

// Existing integration fixtures assert the number of open sessions and inspect
// historical IDs separately. The app only queries the active project snapshot.
func (s *IntegrationSessionService) ListSessions(repo string) []IntegrationSessionSnapshot {
	snap := s.GetProjectSession(repo)
	if snap.SessionID == "" {
		return nil
	}
	return []IntegrationSessionSnapshot{snap}
}

func (s *IntegrationSessionService) GetSessionReview(id string) SessionReview {
	session, err := s.store.load(id)
	if err != nil {
		return SessionReview{Error: reviewUnreadable}
	}
	snap := s.GetProjectSession(session.OpenProjectPath)
	if snap.SessionID == id && snap.Review != nil {
		return *snap.Review
	}
	if snap.Error != "" {
		return SessionReview{Error: snap.Error}
	}
	if _, removed := reviewLocation(s.git, session); removed {
		return SessionReview{Ended: true, Error: removedOwnerMessage}
	}
	return SessionReview{Error: reviewChanged}
}

// GetSessionState returns the current state of one session. An unknown session
// id yields an empty snapshot rather than an error, because a session can
// legitimately disappear between the frontend reading it and asking about it.
func (s *IntegrationSessionService) GetSessionState(sessionID string) IntegrationSessionSnapshot {
	session, err := s.store.load(sessionID)
	if err != nil {
		return IntegrationSessionSnapshot{}
	}
	return s.snapshot(session)
}
