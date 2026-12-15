package services

import "testing"

func TestSessionConflictQueueListsTheFilesNeedingADecision(t *testing.T) {
	s, _, session := pausedSync(t)
	snapshot := s.GetSessionConflicts(session.SessionID)
	if snapshot.Error != "" || snapshot.SessionID != session.SessionID || len(snapshot.Entries) != 1 || snapshot.Entries[0].Path != "shared.txt" {
		t.Fatalf("unexpected Sync conflicts: %+v", snapshot)
	}
}

func TestSessionConflictsAreEmptyForAnUnknownSession(t *testing.T) {
	service := newTestIntegrationService(t)

	if conflicts := service.GetSessionConflicts("deadbeefdeadbeefdeadbeefdeadbeef"); conflicts.SessionID != "" {
		t.Fatalf("expected an empty snapshot, got %+v", conflicts)
	}
}
