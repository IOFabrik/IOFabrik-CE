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

// An isolated integration session must survive a crash and a restart, because
// the user's decisions live inside it. Everything here is persistence only: no
// git mutation, no ref movement.

const (
	// integrationSessionSchemaVersion guards forward compatibility. A session
	// written by a newer build is ignored rather than misread.
	integrationSessionSchemaVersion = 2

	integrationSessionsSubDir  = "sessions"
	integrationWorkspaceSubDir = "workspaces"

	integrationSessionDirMode  os.FileMode = 0o700
	integrationSessionFileMode os.FileMode = 0o600
)

// Keep the persisted discriminator for interrupted Sync sessions.
const integrationUpdateKindDefaultSync = "default-sync"

// Recovery can only finish or cancel a merge started by an older build.
const integrationKindMergeRecovery = "merge-recovery"

// Session lifecycle states. These mirror the outcome strings drafted in
// services/integration_session_messages_test.go.
const (
	integrationStateScheduled      = "scheduled"
	integrationStateFetching       = "fetching"
	integrationStateStarting       = "starting"
	integrationStateCommitting     = "committing"
	integrationStateSharing        = "sharing"
	integrationStateShared         = "shared"
	integrationStateCancelling     = "cancelling"
	integrationStatePreparing      = "preparing"
	integrationStateNeedsDecisions = "needs-decisions"
	integrationStateUpdated        = "updated"
	integrationStateReady          = "ready"
	integrationStateApplying       = "applying"
	integrationStateBlocked        = "blocked"
	integrationStateCompleted      = "completed"
	integrationStateObsolete       = "obsolete"
	integrationStateFailed         = "failed"
	integrationStateCancelled      = "cancelled"
)

// Merge modes the session can prepare.
const (
	integrationModeRegular = "regular"
	integrationModeSquash  = "squash"
)

// integrationSession is the persisted record of one isolated review.
//
// Readiness is scoped to the immutable tuple of RepositoryCommonDir, SourceOID,
// DestinationRef, DestinationOID, and MergeMode. Any change to a captured OID
// invalidates the session rather than updating it.
type integrationSession struct {
	SchemaVersion int `json:"schemaVersion"`

	SessionID           string `json:"sessionId"`
	RepositoryCommonDir string `json:"repositoryCommonDir"`
	WorktreeID          string `json:"worktreeId,omitempty"`
	OpenProjectPath     string `json:"openProjectPath"`
	WorkspacePath       string `json:"workspacePath"`

	OperationKind string `json:"operationKind"`
	UpdateKind    string `json:"updateKind,omitempty"`
	MergeMode     string `json:"mergeMode"`

	SourceRef             string `json:"sourceRef"`
	SourceOID             string `json:"sourceOid"`
	DestinationRef        string `json:"destinationRef"`
	DestinationOID        string `json:"destinationOid"`
	ResultOID             string `json:"resultOid,omitempty"`
	UpstreamRemote        string `json:"upstreamRemote,omitempty"`
	RemoteName            string `json:"remoteName,omitempty"`
	RemoteDestinationRef  string `json:"remoteDestinationRef,omitempty"`
	RemoteDestinationOID  string `json:"remoteDestinationOid,omitempty"`
	FeatureOIDBeforeMerge string `json:"featureOidBeforeMerge,omitempty"`
	FeatureOIDAfterMerge  string `json:"featureOidAfterMerge,omitempty"`
	ShareRef              string `json:"shareRef,omitempty"`

	// Keep drafts separate from Git until the user explicitly saves the review.
	Plan          *syncPreparation  `json:"syncPreparation,omitempty"`
	MergeIdentity string            `json:"mergeIdentity,omitempty"`
	Review        *SessionReview    `json:"review,omitempty"`
	PushIdentity  string            `json:"pushIdentity,omitempty"`
	PullIdentity  string            `json:"pullIdentity,omitempty"`
	PreparedFiles map[string]string `json:"preparedFiles,omitempty"`
	PreparedIndex string            `json:"preparedIndex,omitempty"`
	PreparedTree  string            `json:"preparedTree,omitempty"`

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

// integrationWorkspaceRoot is where session worktrees are materialized.
func integrationWorkspaceRoot(integrationDir string) string {
	return filepath.Join(integrationDir, integrationWorkspaceSubDir)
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
			// Old prepared results never owned an open project. Leave their
			// records in place without trusting any stored paths for cleanup.
			retired := session.SchemaVersion == 1 || session.SchemaVersion == integrationSessionSchemaVersion &&
				isRetiredFeatureSession(session.UpdateKind, session.RemoteName) && session.featureUpdateFinished()
			if identity == "" || retired && isValidIntegrationSessionID(session.SessionID) && entry.Name() == session.SessionID+".json" {
				continue
			}
			return nil, fmt.Errorf(reviewStoreUnavailable)
		}
		if identity != "" {
			if integrationSessionTerminalStates[session.State] {
				continue
			}
			if len(sessions) != 0 || !filepath.IsAbs(session.RepositoryCommonDir) || !filepath.IsAbs(session.OpenProjectPath) ||
				session.State == "" || !sessionUsesOpenProject(session) && !sessionUsesLegacyWorkspace(session) {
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
	if isRetiredFeatureSession(session.UpdateKind, session.RemoteName) {
		return session, fmt.Errorf("session belongs to the removed feature Update workflow")
	}
	if !isValidIntegrationSessionID(session.SessionID) {
		return session, fmt.Errorf("session has an invalid id")
	}
	return session, nil
}

// Older feature Update records did not always carry an explicit kind.
func isRetiredFeatureSession(kind, remote string) bool {
	return kind == "feature-update" || (kind == "" && remote != "")
}

// An unfinished Update reserves the repository until startup can migrate
// its merge. A linked worktree must not claim it during that interval.
func (session integrationSession) featureUpdateFinished() bool {
	return integrationSessionTerminalStates[session.State] || session.State == integrationStateUpdated || session.State == integrationStateSharing
}
