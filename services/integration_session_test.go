package services

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func newTestSessionStore(t *testing.T) *integrationSessionStore {
	t.Helper()
	return newIntegrationSessionStore(t.TempDir())
}

func TestIntegrationSessionStoreRoundTrip(t *testing.T) {
	store := newTestSessionStore(t)
	sessionID, _ := newIntegrationSessionID()
	session := integrationSession{SessionID: sessionID, State: integrationStateUpdated, UpdateKind: integrationUpdateKindDefaultSync, FeatureOIDAfterMerge: "saved", CreatedAt: 10}

	if err := store.save(session); err != nil {
		t.Fatalf("save: %v", err)
	}

	loaded, err := store.load(sessionID)
	if err != nil {
		t.Fatalf("load: %v", err)
	}
	if loaded.SessionID != sessionID || loaded.State != integrationStateUpdated {
		t.Fatalf("unexpected session: %+v", loaded)
	}
	if loaded.SchemaVersion != integrationSessionSchemaVersion {
		t.Fatalf("expected schema version %d, got %d", integrationSessionSchemaVersion, loaded.SchemaVersion)
	}

	path, _ := store.sessionPath(sessionID)
	info, err := os.Stat(path)
	if err != nil {
		t.Fatalf("stat session file: %v", err)
	}
	if mode := info.Mode().Perm(); mode != integrationSessionFileMode {
		t.Fatalf("expected mode %v, got %v", integrationSessionFileMode, mode)
	}
}

func TestIntegrationSessionStoreRejectsUnsafeIDs(t *testing.T) {
	store := newTestSessionStore(t)
	for _, sessionID := range []string{"", "..", "../escape", strings.Repeat("z", 32)} {
		if err := store.save(integrationSession{SessionID: sessionID}); err == nil {
			t.Fatalf("expected %q to be rejected", sessionID)
		}
	}
}

func TestIntegrationSessionStoreSkipsUnreadableRecords(t *testing.T) {
	store := newTestSessionStore(t)
	good, _ := newIntegrationSessionID()
	if err := store.save(integrationSession{SessionID: good, UpdateKind: integrationUpdateKindDefaultSync, State: integrationStateUpdated, FeatureOIDAfterMerge: "saved", CreatedAt: 1}); err != nil {
		t.Fatalf("save: %v", err)
	}

	future, _ := newIntegrationSessionID()
	payload, _ := json.Marshal(map[string]any{"schemaVersion": integrationSessionSchemaVersion + 1, "sessionId": future})
	if err := os.WriteFile(filepath.Join(store.root, future+".json"), payload, 0o600); err != nil {
		t.Fatalf("write future session: %v", err)
	}
	if err := os.WriteFile(filepath.Join(store.root, "garbage.json"), []byte("{"), 0o600); err != nil {
		t.Fatalf("write garbage: %v", err)
	}

	sessions, err := store.list()
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(sessions) != 1 || sessions[0].SessionID != good {
		t.Fatalf("expected only the readable session, got %+v", sessions)
	}
}

func TestSyncStoreRejectsIncompleteCheckpoints(t *testing.T) {
	store := newTestSessionStore(t)
	id, _ := newIntegrationSessionID()
	for _, state := range []string{integrationStateNeedsDecisions, integrationStateApplying, integrationStateUpdated, integrationStateReady} {
		s := integrationSession{SessionID: id, UpdateKind: integrationUpdateKindDefaultSync, State: state}
		if err := store.save(s); err != nil {
			t.Fatal(err)
		}
		if _, err := store.load(id); err == nil {
			t.Fatalf("accepted unfinished %s record", state)
		}
	}
}

func TestIntegrationSessionStoreDeleteIsIdempotent(t *testing.T) {
	store := newTestSessionStore(t)
	sessionID, _ := newIntegrationSessionID()
	if err := store.save(integrationSession{SessionID: sessionID}); err != nil {
		t.Fatalf("save: %v", err)
	}
	for attempt := 0; attempt < 2; attempt++ {
		if err := store.delete(sessionID); err != nil {
			t.Fatalf("delete attempt %d: %v", attempt, err)
		}
	}
}
