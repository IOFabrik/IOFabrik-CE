package services

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// After a crash or a restart, persisted sessions and the worktrees and refs
// they describe can disagree. Reconciliation reports that disagreement; it
// never resolves it by moving a ref. The user decides what happens to their
// work, always.

// integrationSessionTerminalStates are finished sessions whose records exist
// only until the next startup.
var integrationSessionTerminalStates = map[string]bool{
	integrationStateCompleted: true,
	integrationStateShared:    true,
	integrationStateCancelled: true,
}

// integrationReconcileOutcome describes what happened to one persisted session.
type integrationReconcileOutcome struct {
	SessionID string `json:"sessionId"`
	State     string `json:"state"`
	Discarded bool   `json:"discarded"`
	Reason    string `json:"reason,omitempty"`
}

// reconcileIntegrationSessions pairs every persisted session with the workspace
// and result ref it claims. A session whose workspace is missing, unowned, or
// whose prepared result has vanished becomes a recoverable failure the user is
// told about, rather than something this function silently repairs.
func reconcileIntegrationSessions(runner gitAdminPathRunner, store *integrationSessionStore) ([]integrationReconcileOutcome, error) {
	// A busy or ambiguous project must not suppress recovery in another.
	recoveryErr := cleanSchemaV1Sessions(runner, store)

	sessions, err := store.list()
	if err != nil {
		return nil, err
	}

	outcomes := make([]integrationReconcileOutcome, 0, len(sessions))
	for _, listed := range sessions {
		session, release, err := store.lockRecord(listed)
		if os.IsNotExist(err) {
			continue // Closed while startup was listing reviews.
		}
		if err != nil {
			recoveryErr = err
			continue
		}
		discard := integrationSessionTerminalStates[session.State]
		if discard {
			err = store.delete(session.SessionID)
		} else {
			err = reconcileLockedSession(runner, store, &session)
		}
		release()
		if err != nil {
			recoveryErr = err
			continue
		}
		outcomes = append(outcomes, integrationReconcileOutcome{
			SessionID: session.SessionID, State: session.State, Discarded: discard, Reason: session.Error,
		})
	}
	return outcomes, recoveryErr
}

func reconcileLockedSession(runner gitAdminPathRunner, store *integrationSessionStore, current *integrationSession) error {
	session := *current
	if sessionUsesOpenProject(session) {
		active, err := store.active(session.RepositoryCommonDir)
		if err != nil || active.SessionID != session.SessionID {
			return fmt.Errorf(reviewStoreUnavailable)
		}
		owner, removed := reviewLocation(runner, session)
		if removed || !verifiedReviewOwner(runner, session, owner) {
			return nil // Keep the checkpoint intact until its original checkout is available.
		}
		session.OpenProjectPath = owner
	}
	if session.Plan != nil {
		*current = reconcilePreparedSync(runner, session)
		return store.save(*current)
	}
	if sessionIsMergeRecovery(session) || sessionIsDefaultSync(session) && (session.State == integrationStateCommitting || session.State == integrationStateNeedsDecisions || session.State == integrationStateReady || session.State == integrationStateFailed) {
		*current = reconcileMergeRecovery(runner, session)
		return store.save(*current)
	}
	if session.State == integrationStateSharing {
		session.State = integrationStateUpdated
		session.Error = "Sharing was interrupted. Choose Sync to try again."
		session.UpdatedAt = time.Now().Unix()
	}
	if sessionIsDefaultSync(session) && session.State == integrationStateStarting {
		reconcileRunner, ok := runner.(defaultSyncReconcileGit)
		if !ok {
			session.State = integrationStateFailed
			session.Error = "The interrupted Sync could not be verified. Use repository recovery to inspect it."
		} else {
			updated, needsDecisions, reconcileErr := reconcileDefaultSyncPull(reconcileRunner, session)
			session = updated
			if reconcileErr != nil {
				session.State = integrationStateFailed
				session.Error = "The interrupted Sync could not be verified. Use repository recovery to inspect it."
			} else if needsDecisions {
				if git, ok := runner.(*CommandRunner); ok {
					if err := captureSessionReview(git, &session); err != nil {
						session.State = integrationStateFailed
						session.Error = err.Error()
					}
				}
			} else {
				// Before a successful pull is checkpointed, ancestry is not
				// proof that Sync created the current tip. Leave Git untouched
				// and require a fresh Sync instead of offering a blind push.
				session.State = integrationStateCancelled
				session.Error = ""
			}
		}
		session.UpdatedAt = time.Now().Unix()
	}

	if reason := integrationSessionDamage(runner, session); reason != "" {
		session.State, session.Error = integrationStateFailed, reason
		session.UpdatedAt = time.Now().Unix()
	}
	if session.State == current.State && session.Error == current.Error && session.OpenProjectPath == current.OpenProjectPath {
		return nil
	}
	*current = session
	return store.save(session)
}

// integrationSessionDamage returns a plain-English reason the session can no
// longer be trusted, or an empty string when it is intact.
func integrationSessionDamage(runner gitAdminPathRunner, session integrationSession) string {
	if strings.TrimSpace(session.OpenProjectPath) == "" {
		return "This review lost track of its project."
	}
	if sessionIsDefaultSync(session) {
		return integrationSyncSessionDamage(runner, session)
	}
	if err := verifyIntegrationOwnership(runner, session.WorkspacePath, session.SessionID); err != nil {
		return "The files this review was using are gone."
	}
	if session.ResultOID != "" && !revisionExists(runner, session.OpenProjectPath, session.ResultOID) {
		return "The prepared result for this review is no longer available."
	}
	if !revisionExists(runner, session.OpenProjectPath, session.DestinationOID) ||
		!revisionExists(runner, session.OpenProjectPath, session.SourceOID) {
		return "The saved work this review was based on is no longer available."
	}
	return ""
}

// integrationSyncSessionDamage reconciles an interrupted Sync against the open
// project's real merge state. It reports damage; it never moves a ref.
func integrationSyncSessionDamage(runner gitAdminPathRunner, session integrationSession) string {
	if !revisionExists(runner, session.OpenProjectPath, session.FeatureOIDBeforeMerge) {
		return "The saved work this Sync was based on is no longer available."
	}
	switch session.State {
	case integrationStateNeedsDecisions:
		if !mergeInProgress(runner, session.OpenProjectPath) {
			return "This Sync was interrupted before it finished. Check the project status and try Sync again."
		}
	case integrationStateUpdated, integrationStateSharing, integrationStateShared:
		if !revisionExists(runner, session.OpenProjectPath, session.FeatureOIDAfterMerge) {
			return "The updated work for this review is no longer available."
		}
	}
	return ""
}

// cleanSchemaV1Sessions retires feature Update bookkeeping and removes older
// prepared-result records. Only schema-1 records clean an isolated workspace
// and private result ref; feature Update retirement never mutates Git state.
func cleanSchemaV1Sessions(runner gitAdminPathRunner, store *integrationSessionStore) error {
	entries, err := os.ReadDir(store.root)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return fmt.Errorf("failed to read the session directory: %w", err)
	}

	var migrationErr error
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".json") {
			continue
		}
		path := filepath.Join(store.root, entry.Name())
		payload, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		var record legacySchemaRecord
		if err := json.Unmarshal(payload, &record); err != nil {
			continue
		}
		// Preserve unfinished merges as recovery-only reviews before retiring
		// the old operation. Completed records need no replacement.
		if record.SchemaVersion == integrationSessionSchemaVersion && isRetiredFeatureSession(record.UpdateKind, record.RemoteName) {
			var session integrationSession
			if err := json.Unmarshal(payload, &session); err != nil || !isValidIntegrationSessionID(session.SessionID) || entry.Name() != session.SessionID+".json" {
				continue
			}
			unlock := sharedRepositoryCoordinator.lockRepo(session.OpenProjectPath)
			closeFile, err := store.lockWriter(session.RepositoryCommonDir)
			if err != nil {
				unlock()
				migrationErr = err
				continue
			}
			release := func() { closeFile(); unlock() }
			// A second startup may have migrated this record while we waited.
			if current, err := os.ReadFile(path); err != nil || !bytes.Equal(current, payload) {
				release()
				continue
			}
			heads, readErr := readMergeHeads(runner, session.OpenProjectPath)
			completed := integrationSessionTerminalStates[session.State] || session.State == integrationStateUpdated || session.State == integrationStateSharing
			if !completed && (readErr != nil || len(heads) > 0) {
				session.UpdateKind = integrationKindMergeRecovery
				// Recovery never publishes or creates another merge.
				session.RemoteName, session.ShareRef = "", ""
				session = reconcileMergeRecovery(runner, session)
				err = store.save(session)
				release()
				if err != nil {
					migrationErr = err
				}
				continue
			}
			if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
				release()
				migrationErr = err
				continue
			}
			release()
			continue
		}
		if record.SchemaVersion != 1 || !isValidIntegrationSessionID(record.SessionID) || entry.Name() != record.SessionID+".json" {
			continue
		}

		if strings.TrimSpace(record.OpenProjectPath) != "" {
			if strings.TrimSpace(record.WorkspacePath) != "" {
				forceRemoveIntegrationWorkspace(runner, record.OpenProjectPath, record.WorkspacePath)
			}
			if ref, err := integrationResultRef(record.SessionID); err == nil {
				runner.RunGit(record.OpenProjectPath, "update-ref", "-d", ref)
				runner.RunGit(record.OpenProjectPath, "update-ref", "-d", "refs/controlzebra/integration/"+record.SessionID)
			}
		}
		os.Remove(path)
	}
	return migrationErr
}

func deleteIntegrationResultRefs(runner gitAdminPathRunner, repoPath, sessionID string) error {
	ref, err := integrationResultRef(sessionID)
	if err != nil {
		return err
	}
	runner.RunGit(repoPath, "update-ref", "-d", ref)
	runner.RunGit(repoPath, "update-ref", "-d", "refs/controlzebra/integration/"+sessionID)
	return nil
}

// legacySchemaRecord is the minimal shape needed to clean a pre-pivot record
// whose full schema this build no longer parses.
type legacySchemaRecord struct {
	UpdateKind      string `json:"updateKind"`
	RemoteName      string `json:"remoteName"`
	SchemaVersion   int    `json:"schemaVersion"`
	SessionID       string `json:"sessionId"`
	OpenProjectPath string `json:"openProjectPath"`
	WorkspacePath   string `json:"workspacePath"`
}

func revisionExists(runner gitAdminPathRunner, repoPath string, oid string) bool {
	if strings.TrimSpace(oid) == "" {
		return false
	}
	return runner.RunGit(repoPath, "cat-file", "-e", oid+"^{commit}").Success
}

// integrationResultRef is the private namespace a prepared result lives in,
// deliberately outside refs/heads so it is unreachable from any branch.
func integrationResultRef(sessionID string) (string, error) {
	if !isValidIntegrationSessionID(sessionID) {
		return "", fmt.Errorf("invalid session id")
	}
	return "refs/iofabrik/integration/" + sessionID, nil
}
