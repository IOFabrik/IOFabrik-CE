package services

import "time"

// SessionConflictSnapshot is the complete, self-contained queue state for one
// session. Generation lets the frontend drop a snapshot belonging to a review
// that has since been replaced.
type SessionConflictSnapshot struct {
	SessionID  string               `json:"sessionId"`
	Generation uint64               `json:"generation"`
	Entries    []ConflictQueueEntry `json:"entries"`
	ScannedAt  int64                `json:"scannedAt"`
	Error      string               `json:"error,omitempty"`
}

// GetSessionConflicts returns the files this review is currently asking about.
func (s *IntegrationSessionService) GetSessionConflicts(sessionID string) SessionConflictSnapshot {
	session, err := s.store.load(sessionID)
	if err != nil || !verifiedReviewOwner(s.git, session, session.OpenProjectPath) {
		return SessionConflictSnapshot{}
	}
	if session.State != integrationStateNeedsDecisions || session.Plan == nil {
		return s.conflictSnapshot(session, nil, nil)
	}
	paths, err := parseUnmergedEntries(session.Plan.Stages)
	if err != nil {
		return s.conflictSnapshot(session, nil, err)
	}
	return s.conflictSnapshot(session, buildConflictEntries(s.git, session.OpenProjectPath, paths, ConflictStatePredicted), nil)
}

func sessionIsDefaultSync(session integrationSession) bool {
	return session.UpdateKind == integrationUpdateKindDefaultSync
}

func (s *IntegrationSessionService) conflictSnapshot(session integrationSession, entries []ConflictQueueEntry, err error) SessionConflictSnapshot {
	snapshot := SessionConflictSnapshot{
		SessionID:  session.SessionID,
		Generation: session.Generation,
		Entries:    entries,
		ScannedAt:  time.Now().UnixMilli(),
	}
	if snapshot.Entries == nil {
		snapshot.Entries = []ConflictQueueEntry{}
	}
	if err != nil {
		snapshot.Entries = []ConflictQueueEntry{}
		snapshot.Error = err.Error()
	}
	return snapshot
}
