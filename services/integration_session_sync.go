package services

import (
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// syncTarget captures routes independently of the project's default identity.
type syncTarget struct {
	sourceRef         string
	sourceOID         string
	pullRemoteName    string
	pullRef           string
	pushRemoteName    string
	remoteTrackingRef string
	shareRef          string
}

// RequiresSyncConfirmation uses only the shared local identity/cache. Unknown
// identity gets the same confirmation and recovery as the effective default.
func (s *IntegrationSessionService) RequiresSyncConfirmation(repoPath string) bool {
	branch := strings.TrimSpace(s.git.RunGit(repoPath, "branch", "--show-current").Stdout)
	return requiresSyncConfirmation(s.git, repoPath, branch)
}

func requiresSyncConfirmation(runner *CommandRunner, repoPath, branch string) bool {
	settings := NewRepositorySettingsService()
	settings.runner = runner
	identity := settings.GetProjectDefaultBranch(repoPath)
	return identity.Identity != ProjectDefaultKnown || identity.EffectiveBranch == branch
}

// beginSync records the restoration baseline using the routes ProgressService
// will execute. Confirmation varies by branch, recovery does not.
func (s *IntegrationSessionService) beginSync(repoPath string, target syncTarget) (string, error) {
	release := sharedRepositoryCoordinator.lockRepo(repoPath)
	defer release()

	identity := repositoryLockKey(s.git, repoPath)
	if existing, found := s.currentSession(identity); found {
		if sessionUsesOpenProject(existing) || integrationSessionIsUsable(existing) {
			return "", fmt.Errorf("another review is already active. Finish or cancel it before syncing")
		}
		if err := s.store.delete(existing.SessionID); err != nil {
			return "", fmt.Errorf("The previous Sync record could not be replaced. Check local storage access and reopen the project.")
		}
	}

	if err := cleanForSync(s.git, repoPath); err != nil {
		return "", err
	}
	if target.pullRef == "" {
		return "", nil
	}
	pushIdentity := syncPushIdentity(s.git, repoPath, target.pushRemoteName)
	if pushIdentity == "" {
		return "", fmt.Errorf("Check this branch's sharing destination before syncing.")
	}

	sessionID, err := newIntegrationSessionID()
	if err != nil {
		return "", fmt.Errorf("Sync could not start its recovery record. Reopen the project and try again.")
	}
	now := time.Now().Unix()
	remoteOID, _ := s.revision(repoPath, target.remoteTrackingRef)
	session := integrationSession{
		SessionID:             sessionID,
		RepositoryCommonDir:   identity,
		OpenProjectPath:       repoPath,
		OperationKind:         "merge",
		UpdateKind:            integrationUpdateKindDefaultSync,
		SourceRef:             target.sourceRef,
		SourceOID:             target.sourceOID,
		DestinationRef:        target.remoteTrackingRef,
		DestinationOID:        remoteOID,
		RemoteName:            target.pushRemoteName,
		RemoteDestinationRef:  target.remoteTrackingRef,
		RemoteDestinationOID:  remoteOID,
		FeatureOIDBeforeMerge: target.sourceOID,
		ShareRef:              target.shareRef,
		PushIdentity:          pushIdentity,
		State:                 integrationStateStarting,
		Generation:            uint64(now),
		CreatedAt:             now,
		UpdatedAt:             now,
	}
	if err := s.store.save(session); err != nil {
		return "", fmt.Errorf("The Sync recovery record could not be saved. Check local storage access and try again.")
	}
	s.emit(session)
	return sessionID, nil
}

// ReconcileSyncPull adopts an owned conflict or checkpoints a completed pull
// before pushing. Git state, not command output text, is authoritative.
//
//wails:ignore
func (s *IntegrationSessionService) ReconcileSyncPull(sessionID string, pullSucceeded bool) (bool, error) {
	session, err := s.store.load(sessionID)
	if err != nil {
		return false, err
	}
	if !sessionIsDefaultSync(session) {
		return false, fmt.Errorf("session is not a default-branch sync")
	}

	release := sharedRepositoryCoordinator.lockRepo(session.OpenProjectPath)
	defer release()

	updated, needsDecisions, err := reconcileDefaultSyncPull(s.git, session)
	if err != nil {
		return false, err
	}
	if !needsDecisions {
		if !pullSucceeded {
			return false, nil
		}
		updated, err = recoverCompletedDefaultSync(s.git, session)
		if err != nil {
			return false, err
		}
		updated.State = integrationStateSharing
	}
	if needsDecisions {
		if err := captureSessionReview(s.git, &updated); err != nil {
			updated.Error = err.Error()
		}
	}
	if err := s.store.save(updated); err != nil {
		return false, err
	}
	s.emit(updated)
	if !needsDecisions {
		return false, nil
	}
	entries, classifyErr := classifyConflictQueue(s.git, updated.OpenProjectPath)
	if classifyErr != nil {
		return false, classifyErr
	}
	s.emitConflicts(s.conflictSnapshot(updated, entries, nil))
	return true, nil
}

// CompleteSyncShare records the ordinary conflict-free pull-and-push path as
// terminal. The next startup removes the record with other shared sessions.
//
//wails:ignore
func (s *IntegrationSessionService) CompleteSyncShare(sessionID string) error {
	if strings.TrimSpace(sessionID) == "" {
		return nil
	}
	session, err := s.store.load(sessionID)
	if err != nil {
		return err
	}
	if !sessionIsDefaultSync(session) {
		return fmt.Errorf("session is not a default-branch sync")
	}
	if session.State != integrationStateSharing || session.FeatureOIDAfterMerge == "" {
		return fmt.Errorf("couldn't verify the saved Sync result")
	}
	session.ResultOID = session.FeatureOIDAfterMerge
	session.State = integrationStateShared
	session.Error = ""
	session.UpdatedAt = time.Now().Unix()
	if err := s.store.save(session); err != nil {
		return err
	}
	s.emit(session)
	return nil
}

// FailSync preserves a completed pull for explicit sharing after a failed push.
// An intent that never became an owned pull is discarded; incompatible Git
// operations remain with ordinary recovery.
//
//wails:ignore
func (s *IntegrationSessionService) FailSync(sessionID string, _ error) {
	if strings.TrimSpace(sessionID) == "" {
		return
	}
	session, err := s.store.load(sessionID)
	if err != nil || !sessionIsDefaultSync(session) || session.State == integrationStateNeedsDecisions || session.State == integrationStateUpdated {
		return
	}
	if session.State == integrationStateSharing {
		session.State = integrationStateUpdated
		session.Error = "Your work is saved on this computer. Check your connection and access, then choose Sync."
		session.UpdatedAt = time.Now().Unix()
		if s.store.save(session) == nil {
			s.emit(session)
		}
		return
	}
	if s.store.delete(sessionID) == nil {
		// Publish a non-visible terminal snapshot so a frontend that observed the
		// pre-pull intent does not retain stale "starting" status after a normal
		// Sync error.
		session.State = integrationStateCancelled
		session.UpdatedAt = time.Now().Unix()
		s.emit(session)
	}
}

// resolveSyncTarget resolves an upstream even when a narrow fetch mapping has
// not mirrored it. The explicit pull refspec makes that captured ref available
// for conflict ownership and restart checks. No default branch enters routing.
func resolveSyncTarget(runner *CommandRunner, repoPath string) (syncTarget, error) {
	target := syncTarget{}
	target.sourceRef = strings.TrimSpace(runner.RunGit(repoPath, "symbolic-ref", "--quiet", "HEAD").Stdout)
	if !strings.HasPrefix(target.sourceRef, "refs/heads/") {
		return target, fmt.Errorf("Switch to a branch before syncing.")
	}
	branch := strings.TrimPrefix(target.sourceRef, "refs/heads/")
	target.sourceOID = strings.TrimSpace(runner.RunGit(repoPath, "rev-parse", "--verify", target.sourceRef+"^{commit}").Stdout)
	target.pullRemoteName = strings.TrimSpace(runner.RunGit(repoPath, "config", "--get", "branch."+branch+".remote").Stdout)
	target.pullRef = strings.TrimSpace(runner.RunGit(repoPath, "config", "--get", "branch."+branch+".merge").Stdout)
	if target.sourceOID == "" || target.pullRemoteName == "" || !strings.HasPrefix(target.pullRef, "refs/heads/") || strings.ContainsAny(target.pullRef, "\r\n") {
		return target, fmt.Errorf("The branch's Sync connection could not be read. Check Repository Settings and try again.")
	}
	target.remoteTrackingRef = strings.TrimSpace(runner.RunGit(repoPath, "for-each-ref", "--format=%(upstream)", target.sourceRef).Stdout)
	if target.remoteTrackingRef == "" {
		target.remoteTrackingRef = "refs/remotes/" + target.pullRemoteName + "/" + strings.TrimPrefix(target.pullRef, "refs/heads/")
	}
	target.pushRemoteName, target.shareRef = resolveBranchPushTarget(runner, repoPath, target.sourceRef)
	if target.pushRemoteName == "" {
		return target, fmt.Errorf("The branch's sharing destination could not be determined. Check its sharing settings before syncing.")
	}
	return target, nil
}

type defaultSyncReconcileGit interface {
	gitAdminPathRunner
	conflictQueueGit
}

func reconcileDefaultSyncPull(runner defaultSyncReconcileGit, session integrationSession) (integrationSession, bool, error) {
	entries, err := classifyConflictQueue(runner, session.OpenProjectPath)
	if err != nil {
		return session, false, err
	}
	mergeHeads, err := readMergeHeads(runner, session.OpenProjectPath)
	if err != nil {
		return session, false, err
	}
	if len(mergeHeads) == 0 {
		if len(entries) > 0 {
			return session, false, fmt.Errorf("unmerged entries exist without an active merge")
		}
		return session, false, nil
	}
	if len(mergeHeads) != 1 || len(entries) == 0 {
		return session, false, fmt.Errorf("the pull did not leave one compatible conflicted merge")
	}

	head := strings.TrimSpace(runner.RunGit(session.OpenProjectPath, "rev-parse", "--verify", "HEAD^{commit}").Stdout)
	branch := strings.TrimSpace(runner.RunGit(session.OpenProjectPath, "symbolic-ref", "--quiet", "HEAD").Stdout)
	origHead := strings.TrimSpace(runner.RunGit(session.OpenProjectPath, "rev-parse", "--verify", "ORIG_HEAD^{commit}").Stdout)
	upstream := strings.TrimSpace(runner.RunGit(session.OpenProjectPath, "rev-parse", "--verify", session.RemoteDestinationRef+"^{commit}").Stdout)
	if branch != session.SourceRef || head != session.FeatureOIDBeforeMerge || origHead != session.FeatureOIDBeforeMerge || upstream == "" || mergeHeads[0] != upstream {
		return session, false, fmt.Errorf("the active merge does not match the captured Sync pull")
	}

	session.DestinationOID = upstream
	session.RemoteDestinationOID = upstream
	session.State = integrationStateNeedsDecisions
	session.Error = ""
	session.UpdatedAt = time.Now().Unix()
	return session, true, nil
}

// recoverCompletedDefaultSync converts a captured, no-longer-merging pull into
// an explicit-share checkpoint. This covers a restart after a conflict-free
// pull but before ProgressService recorded or completed its automatic push.
func recoverCompletedDefaultSync(runner gitAdminPathRunner, session integrationSession) (integrationSession, error) {
	currentRef := strings.TrimSpace(runner.RunGit(session.OpenProjectPath, "symbolic-ref", "--quiet", "HEAD").Stdout)
	if currentRef != session.SourceRef {
		return session, fmt.Errorf("the checked-out branch changed during Sync")
	}
	head := strings.TrimSpace(runner.RunGit(session.OpenProjectPath, "rev-parse", "--verify", "HEAD^{commit}").Stdout)
	upstream := strings.TrimSpace(runner.RunGit(session.OpenProjectPath, "rev-parse", "--verify", session.RemoteDestinationRef+"^{commit}").Stdout)
	if head == "" || upstream == "" {
		return session, fmt.Errorf("the Sync revisions could not be verified")
	}
	if !runner.RunGit(session.OpenProjectPath, "merge-base", "--is-ancestor", upstream, head).Success {
		return session, fmt.Errorf("the local branch does not contain the fetched branch")
	}
	if head != session.FeatureOIDBeforeMerge &&
		!runner.RunGit(session.OpenProjectPath, "merge-base", "--is-ancestor", session.FeatureOIDBeforeMerge, head).Success {
		return session, fmt.Errorf("the local branch no longer contains the captured pre-pull revision")
	}

	session.DestinationOID = upstream
	session.RemoteDestinationOID = upstream
	session.FeatureOIDAfterMerge = head
	session.ResultOID = head
	session.State = integrationStateUpdated
	session.Error = ""
	session.UpdatedAt = time.Now().Unix()
	return session, nil
}

func readMergeHeads(runner gitAdminPathRunner, repoPath string) ([]string, error) {
	gitPath := runner.RunGit(repoPath, "rev-parse", "--git-path", "MERGE_HEAD")
	if !gitPath.Success {
		return nil, fmt.Errorf("couldn't locate MERGE_HEAD")
	}
	path := strings.TrimSpace(gitPath.Stdout)
	if !filepath.IsAbs(path) {
		path = filepath.Join(repoPath, path)
	}
	payload, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return strings.Fields(string(payload)), nil
}

func cleanForSync(git *CommandRunner, repo string) error {
	status := git.RunGit(repo, "status", "--porcelain", "-z", "--untracked-files=normal")
	if !status.Success || status.Stdout != "" {
		return fmt.Errorf("Save or discard your changes before syncing.")
	}
	if mergeInProgress(git, repo) || externalOperationInProgress(git, repo) {
		return fmt.Errorf("Finish or cancel the current operation where it was started before syncing.")
	}
	return nil
}

// Store only a digest. A configured URL can contain credentials.
func syncPushIdentity(git *CommandRunner, repo, remote string) string {
	url := git.RunGit(repo, "remote", "get-url", "--push", "--all", remote)
	value := strings.TrimSpace(url.Stdout)
	if !url.Success || value == "" || strings.ContainsAny(value, "\r\n") {
		return ""
	}
	return fmt.Sprintf("%x", sha256.Sum256([]byte(value)))
}

func checkSyncShare(git *CommandRunner, session integrationSession) error {
	repo := session.OpenProjectPath
	if err := cleanForSync(git, repo); err != nil {
		return err
	}
	target, err := resolveSyncTarget(git, repo)
	if err != nil || target.sourceRef != session.SourceRef || target.sourceOID != session.FeatureOIDAfterMerge ||
		target.pushRemoteName != session.RemoteName || target.shareRef != session.ShareRef ||
		session.PushIdentity == "" || syncPushIdentity(git, repo, session.RemoteName) != session.PushIdentity {
		return fmt.Errorf("The branch, saved work, or sharing destination changed. Choose Keep local, then start a new Sync.")
	}
	return nil
}
