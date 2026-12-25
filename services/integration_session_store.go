package services

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
)

// One active review reserves its repository between explicit user actions.
// The only durable phases are a draft, an interrupted save and a saved result.
const (
	integrationSessionSchemaVersion             = 1
	integrationSessionsSubDir                   = "sync"
	integrationSessionDirMode       os.FileMode = 0o700
	integrationSessionFileMode      os.FileMode = 0o600

	integrationUpdateKindDefaultSync = "default-sync"
	integrationUpdateKindRestore     = "restore"

	integrationStateNeedsDecisions = "needs-decisions"
	integrationStateApplying       = "applying"
	integrationStateUpdated        = "updated"

	// These states are derived for display or emitted when a record closes.
	integrationStateReady     = "ready"
	integrationStateFailed    = "failed"
	integrationStateShared    = "shared"
	integrationStateCancelled = "cancelled"
)

type integrationSession struct {
	SchemaVersion       int    `json:"schemaVersion"`
	SessionID           string `json:"sessionId"`
	RepositoryCommonDir string `json:"repositoryCommonDir"`
	WorktreeID          string `json:"worktreeId"`
	OpenProjectPath     string `json:"openProjectPath"`
	UpdateKind          string `json:"updateKind"`

	RestoreOID           string `json:"restoreOid,omitempty"`
	RestoreParent        string `json:"restoreParent,omitempty"`
	SourceRef            string `json:"sourceRef"`
	SourceOID            string `json:"sourceOid"`
	RemoteName           string `json:"remoteName"`
	RemoteDestinationRef string `json:"remoteDestinationRef"`
	RemoteDestinationOID string `json:"remoteDestinationOid"`
	FeatureOIDAfterMerge string `json:"featureOidAfterMerge,omitempty"`

	// Keep drafts separate from Git until the user explicitly saves the review.
	Plan               *syncPreparation `json:"syncPreparation,omitempty"`
	MergeIdentity      string           `json:"mergeIdentity,omitempty"`
	Review             *SessionReview   `json:"review,omitempty"`
	PushIdentity       string           `json:"pushIdentity,omitempty"`
	PublicationPending bool             `json:"publicationPending,omitempty"`
	ConnectingBranch   bool             `json:"connectingBranch,omitempty"`

	// A deleted server branch may still have a local tracking ref in a narrow clone.
	FirstTrackingOID string            `json:"firstTrackingOid,omitempty"`
	PreparedFiles    map[string]string `json:"preparedFiles,omitempty"`
	Cancelling       bool              `json:"cancelling,omitempty"`
	PreparedIndex    string            `json:"preparedIndex,omitempty"`
	PreparedTree     string            `json:"preparedTree,omitempty"`
	// Name the confirmed ACDs in PreparedTree, so it can be composed again.
	RebuiltACDs []string `json:"rebuiltAcds,omitempty"`
	// Locate the built ACDs that Git does not track. They are saved beside the
	// project after the merge, and nothing is shared while one is still here.
	OutsideACDs map[string]string `json:"outsideAcds,omitempty"`
	// Keep what happened to these ACDs until the review closes. A later step can
	// fail, or the app can stop, before the engineer sees it.
	ACDNotice string `json:"acdNotice,omitempty"`

	State      string `json:"state"`
	Generation uint64 `json:"generation"`
	Error      string `json:"error,omitempty"`

	CreatedAt int64 `json:"createdAt"`
	UpdatedAt int64 `json:"updatedAt"`
}

// newIntegrationSessionID returns an opaque, unguessable identifier. It is the
// only handle the frontend ever receives, so it must not be enumerable.
func newIntegrationSessionID() (string, error) {
	raw := make([]byte, 16)
	if _, err := rand.Read(raw); err != nil {
		return "", fmt.Errorf("failed to generate a session id: %w", err)
	}
	return hex.EncodeToString(raw), nil
}

// isValidIntegrationSessionID rejects anything that could escape the store
// directory. Session ids are hex, so this is strict on purpose.
func isValidIntegrationSessionID(sessionID string) bool {
	if len(sessionID) != 32 {
		return false
	}
	_, err := hex.DecodeString(sessionID)
	return err == nil
}

// integrationSessionStore persists sessions as one file each, written
// atomically so a crash mid-write cannot leave a half-parsed session.
type integrationSessionStore struct {
	root string

	mu sync.Mutex
}

func newIntegrationSessionStore(integrationDir string) *integrationSessionStore {
	return &integrationSessionStore{root: filepath.Join(integrationDir, integrationSessionsSubDir)}
}

// defaultIntegrationSessionStore uses the resolved application data layout.
func defaultIntegrationSessionStore() *integrationSessionStore {
	return newIntegrationSessionStore(resolveDataLocations().IntegrationDir)
}

func (s *integrationSessionStore) sessionPath(sessionID string) (string, error) {
	if !isValidIntegrationSessionID(sessionID) {
		return "", fmt.Errorf("invalid session id")
	}
	return filepath.Join(s.root, sessionID+".json"), nil
}

// save writes the session atomically: a temporary file in the same directory,
// then a replace. Readers therefore see either the old record or the new one.
func (s *integrationSessionStore) save(session integrationSession) error {
	path, err := s.sessionPath(session.SessionID)
	if err != nil {
		return err
	}
	session.SchemaVersion = integrationSessionSchemaVersion

	payload, err := json.MarshalIndent(session, "", "  ")
	if err != nil {
		return fmt.Errorf("failed to encode session: %w", err)
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if err := os.MkdirAll(s.root, integrationSessionDirMode); err != nil {
		return fmt.Errorf("failed to create the session directory: %w", err)
	}

	temp, err := os.CreateTemp(s.root, session.SessionID+".*.tmp")
	if err != nil {
		return fmt.Errorf("failed to stage the session file: %w", err)
	}
	tempPath := temp.Name()
	defer os.Remove(tempPath)

	if err := temp.Chmod(integrationSessionFileMode); err != nil {
		temp.Close()
		return fmt.Errorf("failed to secure the session file: %w", err)
	}
	if _, err := temp.Write(payload); err != nil {
		temp.Close()
		return fmt.Errorf("failed to write the session file: %w", err)
	}
	if err := temp.Sync(); err != nil {
		temp.Close()
		return fmt.Errorf("failed to flush the session file: %w", err)
	}
	if err := temp.Close(); err != nil {
		return fmt.Errorf("failed to close the session file: %w", err)
	}

	if err := replaceFileAtomic(tempPath, path); err != nil {
		return fmt.Errorf("failed to store the session file: %w", err)
	}
	return nil
}

func (s *integrationSessionStore) load(sessionID string) (integrationSession, error) {
	path, err := s.sessionPath(sessionID)
	if err != nil {
		return integrationSession{}, err
	}

	payload, err := os.ReadFile(path)
	if err != nil {
		return integrationSession{}, err
	}
	session, err := decodeIntegrationSession(payload)
	if err != nil || session.SessionID != sessionID {
		return integrationSession{}, fmt.Errorf(reviewStoreUnavailable)
	}
	return session, nil
}

// list returns every readable session, sorted by creation time. Unreadable or
// future-schema files are skipped rather than failing the whole listing, so one
// corrupt file cannot hide every other active review.
func (s *integrationSessionStore) list() ([]integrationSession, error) {
	return s.records("")
}

// A list may omit broken entries for display. A write must account for every
// possible owner of this repository, including records from newer versions.
func (s *integrationSessionStore) records(identity string) ([]integrationSession, error) {
	entries, err := os.ReadDir(s.root)
	if err != nil {
		if os.IsNotExist(err) {
			return []integrationSession{}, nil
		}
		return nil, fmt.Errorf("failed to read the session directory: %w", err)
	}

	sessions := []integrationSession{}
	for _, entry := range entries {
		if !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		payload, err := os.ReadFile(filepath.Join(s.root, entry.Name()))
		if err != nil {
			if identity != "" && !os.IsNotExist(err) {
				return nil, fmt.Errorf(reviewStoreUnavailable)
			}
			continue
		}
		session, err := decodeIntegrationSession(payload)
		if identity != "" && filepath.IsAbs(session.RepositoryCommonDir) && normalizeRepositoryKey(session.RepositoryCommonDir) != identity {
			continue
		}
		if err != nil || entry.Name() != session.SessionID+".json" {
			if identity == "" {
				continue
			}
			return nil, fmt.Errorf(reviewStoreUnavailable)
		}
		if identity != "" {
			if len(sessions) != 0 || !filepath.IsAbs(session.RepositoryCommonDir) || !filepath.IsAbs(session.OpenProjectPath) || session.WorktreeID == "" {
				return nil, fmt.Errorf(reviewStoreUnavailable)
			}
		}
		sessions = append(sessions, session)
	}

	sort.Slice(sessions, func(i, j int) bool {
		if sessions[i].CreatedAt == sessions[j].CreatedAt {
			return sessions[i].SessionID < sessions[j].SessionID
		}
		return sessions[i].CreatedAt < sessions[j].CreatedAt
	})
	return sessions, nil
}

// delete removes a session record. Deleting a session that is already gone
// succeeds, so cancellation can be retried safely.
func (s *integrationSessionStore) delete(sessionID string) error {
	path, err := s.sessionPath(sessionID)
	if err != nil {
		return err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("failed to remove the session file: %w", err)
	}
	return nil
}

func decodeIntegrationSession(payload []byte) (integrationSession, error) {
	session := integrationSession{}
	if err := json.Unmarshal(payload, &session); err != nil {
		return integrationSession{}, fmt.Errorf("failed to decode session: %w", err)
	}
	// Preserve the parsed identity for filtering unsupported foreign records.
	// Callers must never act on the session when validation fails.
	if session.SchemaVersion != integrationSessionSchemaVersion {
		return session, fmt.Errorf("session uses unsupported schema version %d", session.SchemaVersion)
	}
	if session.isRestore() {
		if !historyObjectID(session.RestoreOID) || !historyObjectID(session.RestoreParent) ||
			session.Plan == nil || session.Plan.FastForward || session.Review == nil || session.State == integrationStateUpdated ||
			session.MergeIdentity != "" || session.RemoteDestinationOID != "" || session.RemoteName != "" {
			return session, fmt.Errorf("invalid Restore record")
		}
	} else if session.UpdateKind != integrationUpdateKindDefaultSync {
		return session, fmt.Errorf("unrecognized review record")
	}
	switch session.State {
	case integrationStateNeedsDecisions, integrationStateApplying:
		if session.Plan == nil {
			return session, fmt.Errorf("missing Sync preparation")
		}
	case integrationStateUpdated:
		if session.FeatureOIDAfterMerge == "" {
			return session, fmt.Errorf("missing saved Sync revision")
		}
	default:
		return session, fmt.Errorf("invalid Sync state")
	}
	if !isValidIntegrationSessionID(session.SessionID) {
		return session, fmt.Errorf("session has an invalid id")
	}
	return session, nil
}
