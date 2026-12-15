package services

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// IntegrationSessionService preserves interrupted Sync and merge reviews
// in the open project. It also retains the legacy isolated preparation and
// Finish helpers, whose save-event scheduler is not attached by the app.

// IntegrationSessionChangedEvent carries a full session snapshot to the
// frontend. Every emission is self-contained; the frontend never merges deltas.
const IntegrationSessionChangedEvent = "integrationSession:changed"

// integrationSessionOutcomeMessages is the user-facing wording for every state
// the workflow can report. Two parts each: what happened, then a next step.
// Locked down in Phase 0 and enforced by tests in
// integration_session_messages_test.go.
var integrationSessionOutcomeMessages = map[string]string{
	integrationStateScheduled:      "Your saved work is waiting for a Sync check. Keep working until the check starts.",
	integrationStateFetching:       "IOFabrik is checking for shared changes. Keep this project open until Sync finishes.",
	integrationStateStarting:       "Sync is adding shared changes to your work. Keep this project open until it finishes.",
	integrationStateNeedsDecisions: "Some files were changed in both your work and the shared project. Open Conflict Review to choose what to keep in each file.",
	integrationStateReady:          "Your review is ready. Resume Sync to save the result on this computer.",
	integrationStateCommitting:     "Your file decisions are complete, and IOFabrik is saving the result. Keep this project open until it finishes.",
	integrationStateUpdated:        "Your work is saved on this computer. Choose Sync to share the result.",
	integrationStateCompleted:      "Your work is saved on this computer. You can keep working on this project as usual.",
	integrationStateSharing:        "Sync is sharing your saved work. Keep this project open until it finishes.",
	integrationStateShared:         "Sync finished successfully. You can keep working on this project as usual.",
	integrationStateBlocked:        "Sync could not continue because this project changed. Save or discard those changes, then try Sync again.",
	integrationStateCancelling:     "IOFabrik is cancelling Sync and restoring your work. Keep this project open until restoration finishes.",
	integrationStateCancelled:      "Sync was cancelled, and your work was restored. Check your files before continuing.",
	integrationStateFailed:         "Sync could not finish safely. Check your files, then try again or contact support.",
}

// integrationGit is the slice of GitService the session service needs: the
// rules that pick the destination branch, and the conflict resolution core.
// Keeping it narrow lets tests drive the service without the rest of GitService.
type integrationGit interface {
	mergeTargetRef(repoPath string) (branch string, ref string, ok bool)
	conflictResolutionData(repoPath string, filePath string, inOperation bool) ConflictResolutionData
	resolveConflictWithContent(repoPath string, filePath string, resolutionToken string, content string, inOperation bool) OperationResult
	resolveConflictWithDecisions(repoPath string, filePath string, resolutionToken string, decisions []ConflictDecision, inOperation bool) OperationResult
	resolveConflictWithStage(repoPath string, filePath string, stage int, sideName string, inOperation bool) OperationResult
}

// IntegrationSessionSnapshot is the complete state the frontend sees. It
// deliberately carries no filesystem path: temporary workspace locations never
// cross the Wails boundary.
type IntegrationSessionSnapshot struct {
	SessionID        string `json:"sessionId"`
	State            string `json:"state"`
	Message          string `json:"message"`
	SourceBranch     string `json:"sourceBranch"`
	SourceOID        string `json:"sourceOid"`
	TargetBranch     string `json:"targetBranch"`
	DestinationOID   string `json:"destinationOid"`
	UpdateKind       string `json:"updateKind,omitempty"`
	Generation       uint64 `json:"generation"`
	ShareDestination string `json:"shareDestination,omitempty"`
	Upstream         string `json:"upstream,omitempty"`
	HasResult        bool   `json:"hasResult"`
	Active           bool   `json:"active"`
	Error            string `json:"error,omitempty"`
	UpdatedAt        int64  `json:"updatedAt"`
}

// integrationGitTimeout bounds every git call this service makes. Preparation
// materializes a whole tree and merges it, and Finish writes that tree into the
// user's project, so the 30-second default is wrong for a large LFS project.
const integrationGitTimeout = 5 * time.Minute

type IntegrationSessionService struct {
	app      *application.App
	git      *CommandRunner
	target   integrationGit
	settings integrationSettings
	store    *integrationSessionStore
	bus      *RepoEventBus

	workspaceRoot string

	// preparing enforces one in-flight preparation per common repository, and
	// scheduled holds the debounce timer per repository path.
	mu        sync.Mutex
	preparing map[string]bool
	scheduled map[string]*time.Timer

	unsubscribe func()

	// Injection points for tests.
	debounce  time.Duration
	afterFunc func(time.Duration, func()) *time.Timer
}

func NewIntegrationSessionService(target integrationGit) *IntegrationSessionService {
	locations := resolveDataLocations()
	runner := NewCommandRunner()
	runner.Timeout = integrationGitTimeout

	return &IntegrationSessionService{
		git:           runner,
		target:        target,
		store:         newIntegrationSessionStore(locations.IntegrationDir),
		workspaceRoot: integrationWorkspaceRoot(locations.IntegrationDir),
		preparing:     map[string]bool{},
		scheduled:     map[string]*time.Timer{},
		debounce:      integrationReadinessDebounce,
		afterFunc:     time.AfterFunc,
	}
}

// SetApp sets the Wails application reference for event emission.
func (s *IntegrationSessionService) SetApp(app *application.App) {
	s.app = app
}

// GuardProjectWrites connects ordinary project mutations to the review store.
// The Sync and recovery runners own their own writes under the repository lock.
//
//wails:ignore
func (s *IntegrationSessionService) GuardProjectWrites(files *FileSystemService, previews *PreviewGenerationService, lfs *LFSService, settings *RepositorySettingsService, cloud ...*GitHubService) {
	if g, ok := s.target.(*GitService); ok {
		g.runner.projectWrite = s.beginProjectWrite
	}
	files.projectWrite = s.beginProjectWrite
	previews.runner.projectWrite = s.beginProjectWrite
	lfs.runner.projectWrite = s.beginProjectWrite
	settings.runner.projectWrite = s.beginProjectWrite
	for _, github := range cloud {
		github.runner.projectWrite = s.beginProjectWrite
	}
}

// One active review per common repository. A linked worktree cannot
// operate on its sibling's review, so tell the user where to resume it.
func activeReviewError(git gitAdminPathRunner, active integrationSession, repo string) error {
	owner, removed := reviewLocation(git, active)
	if removed {
		return fmt.Errorf(removedOwnerMessage)
	}
	if sessionUsesOpenProject(active) && !sameWorkingCopy(repo, owner) {
		if _, err := os.Stat(owner); os.IsNotExist(err) {
			return fmt.Errorf("The original working copy is unavailable. Reconnect it or close its review if it was removed.")
		}
		return fmt.Errorf("Open %s and finish or cancel its review before changing this project.", owner)
	}
	return fmt.Errorf("Finish or cancel the current review before changing this project.")
}

func (s *IntegrationSessionService) checkLockedProjectWrite(repo, identity string) error {
	active, err := s.store.active(identity)
	if err != nil {
		return err
	}
	if active.SessionID != "" && !(sessionUsesLegacyWorkspace(active) && sameWorkingCopy(repo, active.WorkspacePath)) {
		return activeReviewError(s.git, active, repo)
	}
	state := (&GitService{runner: s.git}).GetMergeState(repo)
	if (!state.AppOperation && (state.InMerge || state.InSquashMerge || state.InRevert)) || state.InRebase || state.InAM || state.InCherryPick || state.InBisect {
		return fmt.Errorf("Finish or cancel the current operation where it was started.")
	}
	return nil
}

// SetRepoEventBus lets a successful Finish announce that the repository moved,
// so the conflict queue and the file watcher refresh.
func (s *IntegrationSessionService) SetRepoEventBus(bus *RepoEventBus) {
	s.bus = bus
}

// prepareReadinessLegacy runs an authoritative integration check for the work
// currently checked out in repoPath.
//
// It returns an empty snapshot, silently, when there is no destination worth
// checking against: a detached HEAD, an integration branch nobody merges from,
// or a destination that exists only on the remote. Nothing has gone wrong in
// those cases, so there is nothing to report.
func (s *IntegrationSessionService) prepareReadinessLegacy(repoPath string, squashMerge bool) IntegrationSessionSnapshot {
	done := LogMethod("IntegrationSessionService.PrepareReadiness", map[string]interface{}{"repoPath": repoPath, "squashMerge": squashMerge})

	repoPath = strings.TrimSpace(repoPath)
	if repoPath == "" {
		done(IntegrationSessionSnapshot{}, nil)
		return IntegrationSessionSnapshot{}
	}

	mode := integrationModeRegular
	if squashMerge {
		mode = integrationModeSquash
	}
	identity := repositoryLockKey(s.git, repoPath)
	release, err := s.store.lockWriter(identity)
	if err != nil {
		return s.failedSnapshot(err)
	}
	defer release()
	existing, err := s.store.active(identity)
	if err != nil {
		return s.failedSnapshot(err)
	}
	if sessionUsesOpenProject(existing) || (integrationSessionIsUsable(existing) && existing.MergeMode == mode && s.revisionsStillMatch(existing)) {
		return s.snapshot(existing)
	}
	target, ok := s.resolveTarget(repoPath)
	if !ok {
		done(IntegrationSessionSnapshot{}, nil)
		return IntegrationSessionSnapshot{}
	}

	if !s.claimPreparation(identity) {
		snapshot := IntegrationSessionSnapshot{State: integrationStatePreparing, Message: integrationSessionOutcomeMessages[integrationStatePreparing]}
		done(snapshot, nil)
		return snapshot
	}
	defer s.releasePreparation(identity)

	if existing.SessionID != "" {
		if s.sessionMatchesTarget(existing, target, mode) && integrationSessionIsUsable(existing) {
			snapshot := s.snapshot(existing)
			done(snapshot, nil)
			return snapshot
		}
		s.replaceSession(existing)
	}

	session, err := s.newSession(repoPath, identity, target, mode)
	if err != nil {
		snapshot := s.failedSnapshot(err)
		done(snapshot, err)
		return snapshot
	}

	entries, err := s.prepare(&session)
	if err != nil {
		session.State = integrationStateFailed
		session.Error = err.Error()
	}
	session.UpdatedAt = time.Now().Unix()
	if saveErr := s.store.save(session); saveErr != nil {
		snapshot := s.failedSnapshot(saveErr)
		done(snapshot, saveErr)
		return snapshot
	}

	snapshot := s.emit(session)
	if session.State == integrationStateNeedsDecisions {
		s.emitConflicts(s.conflictSnapshot(session, entries, nil))
	}
	done(snapshot, nil)
	return snapshot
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

// The administrative directory stays put when Git moves a linked worktree.
func reviewWorktreeID(git gitAdminPathRunner, repo string) string {
	dir, err := gitDirPath(git, repo)
	if err != nil {
		return ""
	}
	id, _ := previewFileIdentity(dir)
	return id
}

// Follow an existing registration, never a lookalike checkout. An offline
// registered owner retains its review. Only a confirmed removal can be closed.
func reviewLocation(git gitAdminPathRunner, session integrationSession) (path string, removed bool) {
	original := session.OpenProjectPath
	if !sessionUsesOpenProject(session) || integrationSessionTerminalStates[session.State] {
		return original, false
	}
	// A replacement at the old path can belong to the same repository.
	// Prefer the worktree directory, which survives both a move and a commit.
	matches := func(candidate string) bool {
		if session.WorktreeID != "" {
			return reviewWorktreeID(git, candidate) == session.WorktreeID
		}
		if session.MergeIdentity != "" && session.State != integrationStateUpdated {
			id, err := mergeIdentity(git, candidate)
			return err == nil && id == session.MergeIdentity
		}
		return sameWorkingCopy(candidate, original)
	}
	if _, err := os.Lstat(filepath.Join(original, ".git")); err == nil || !os.IsNotExist(err) {
		if common, err := gitCommonDirPath(git, original); err == nil && sameWorkingCopy(common, session.RepositoryCommonDir) && matches(original) {
			return original, false
		}
	}
	list := git.RunGit(session.RepositoryCommonDir, "worktree", "list", "--porcelain", "-z")
	if !list.Success || !strings.HasPrefix(list.Stdout, "worktree ") {
		return original, false
	}
	registered := false
	for _, field := range strings.Split(list.Stdout, "\x00") {
		candidate, ok := strings.CutPrefix(field, "worktree ")
		if !ok {
			continue
		}
		if sameWorkingCopy(candidate, original) {
			// A registered drive can be offline. Look for a moved owner
			// before falling back to the original registration.
			registered = true
		} else if matches(candidate) {
			return candidate, false
		}
	}
	if session.WorktreeID == "" {
		return original, !registered
	}
	// A path can be reused while a moved owner is offline. Check Git's
	// administrative directories before treating the original as removed.
	return original, reviewRegistrationRemoved(session)
}

func reviewRegistrationRemoved(session integrationSession) bool {
	common := session.RepositoryCommonDir
	if id, err := previewFileIdentity(common); err != nil || id == session.WorktreeID {
		return false
	}
	root := filepath.Join(common, "worktrees")
	entries, err := os.ReadDir(root)
	if err != nil {
		return os.IsNotExist(err)
	}
	for _, entry := range entries {
		if id, err := previewFileIdentity(filepath.Join(root, entry.Name())); err != nil || id == session.WorktreeID {
			return false
		}
	}
	return true
}

const olderSyncGuidance = "Saved locally. Choose Keep local, then start a new Sync to check where to share this work."
const removedOwnerMessage = "The original working copy was removed. Close this review to continue. Saved work stays on its branch."

// ListSessions limits open-project reviews to the worktree that owns them.
// Isolated workspaces still belong to the common repository.
func (s *IntegrationSessionService) ListSessions(repoPath string) []IntegrationSessionSnapshot {
	snapshots := []IntegrationSessionSnapshot{}
	repoPath = strings.TrimSpace(repoPath)
	if repoPath == "" {
		return snapshots
	}

	identity := repositoryLockKey(s.git, repoPath)
	sessions, err := s.store.list()
	if err != nil {
		return snapshots
	}
	for _, session := range sessions {
		if session.RepositoryCommonDir != identity {
			continue
		}
		if sessionUsesOpenProject(session) {
			owner, removed := reviewLocation(s.git, session)
			if removed {
				session.State, session.Error = integrationStateFailed, removedOwnerMessage
			} else if !sameWorkingCopy(repoPath, owner) {
				continue
			} else if !sameWorkingCopy(owner, session.OpenProjectPath) {
				// A move can happen while the app stays open. Recheck under
				// the repository lock before updating the recorded path.
				current, release, err := s.store.lockRecord(session)
				if err != nil {
					continue
				}
				current.OpenProjectPath, removed = reviewLocation(s.git, current)
				active, err := s.store.active(identity)
				if err == nil && active.SessionID == current.SessionID && !removed && sameWorkingCopy(repoPath, current.OpenProjectPath) && verifiedReviewOwner(s.git, current, repoPath) {
					err = s.store.save(current)
				} else {
					err = fmt.Errorf(reviewChanged)
				}
				release()
				if err != nil {
					continue
				}
				session = current
			}
		}
		snapshots = append(snapshots, s.snapshot(session))
	}
	return snapshots
}

// FinishSession applies the confirmed choices and saves locally. Recovery
// finishes only its original merge. A prepared Sync opens its merge here.
func (s *IntegrationSessionService) FinishSession(sessionID string, expectedChoices ...string) OperationResult {
	done := LogMethod("IntegrationSessionService.FinishSession", map[string]interface{}{"sessionId": sessionID})

	session, release, err := s.lockSession(sessionID, false)
	if err != nil {
		return failedOp(reviewActionError(err))
	}
	defer release()
	var result OperationResult
	if sessionUsesOpenProject(session) {
		result = s.finishLocked(session, expectedChoices, false)
	} else {
		result = s.finish(&session)
	}
	done(result, nil)
	return result
}

// ShareSession finishes an interrupted Sync by publishing its resolved revision.
// The local merge commit remains intact when sharing fails so the user can
// retry without repeating conflict decisions.
func (s *IntegrationSessionService) ShareSession(sessionID string) OperationResult {
	runner := s.git.forGitOperation()
	session, release, err := s.lockSession(sessionID, false)
	if err != nil {
		return failedOp(reviewActionError(err))
	}
	defer release()
	if !sessionIsDefaultSync(session) || (session.State != integrationStateUpdated && session.State != integrationStateSharing) {
		return failedOp(s.messageFor(session.State))
	}

	if !session.hasSyncRoute() {
		return failedOp(olderSyncGuidance)
	}
	return s.shareLocked(session, func(args ...string) CommandResult { return runner.RunGit(session.OpenProjectPath, args...) })
}

// Both the initial Sync and an explicit retry publish only the captured
// commit. A crash during push leaves the local save available for retry.
func (s *IntegrationSessionService) shareLocked(session integrationSession, run syncCommand) OperationResult {
	repo := session.OpenProjectPath
	first := session.RemoteDestinationRef == ""
	fail := func(message string) OperationResult {
		if !first && s.transition(&session, integrationStateUpdated, message) == nil {
			s.emit(session)
		}
		return failedOp(message)
	}
	if err := checkSyncShare(s.git, session); err != nil {
		return fail(err.Error())
	}
	// A plain object ID is also a legal branch or tag name. Force Git
	// to resolve the saved commit even when a ref has that exact name.
	refspec := session.FeatureOIDAfterMerge + "^{commit}:" + session.ShareRef
	args := []string{"push", "--progress", "--porcelain", "--no-follow-tags", "--recurse-submodules=no"}
	// A lease checks the remote at the write. Never use it to bypass the
	// fast-forward rule. Only the same endpoint and branch have a fetched tip.
	expected := ""
	if !first && session.DestinationRef == session.ShareRef && session.PullIdentity == session.PushIdentity {
		expected = session.RemoteDestinationOID
		if expected == "" || !s.git.RunGit(repo, "--no-replace-objects", "merge-base", "--is-ancestor", expected, session.FeatureOIDAfterMerge).Success {
			return fail(syncDestinationChanged)
		}
	}
	if first || expected != "" {
		args = append(args, "--force-with-lease="+session.ShareRef+":"+expected)
	}
	pushed := run(append(args, "--", session.RemoteName, refspec)...)
	if !pushed.Success {
		if first {
			return failedOp("Could not publish this branch. Check whether it already exists and verify your access before trying again.")
		}
		// ls-remote uses the fetch URL. A separate push URL could name a
		// different server, so never use that response as proof of delivery.
		tip, verified := s.syncPublishedTip(session)
		switch {
		case verified && tip == session.FeatureOIDAfterMerge:
			// A previous attempt reached the server but lost its reply.
		case verified && expected != "" && tip != expected:
			return fail(syncDestinationChanged)
		default:
			return fail("Your work is saved locally. Check your connection and sharing destination before trying Sync again.")
		}
	}
	if first {
		// A matching tip also succeeds with an empty lease. Only a new
		// branch status proves this operation created the destination.
		if !strings.Contains("\n"+pushed.Stdout, "\n*\t"+refspec+"\t") {
			return failedOp("This branch already exists or its creation could not be verified. Check its connection in Repository Settings.")
		}
		key := "branch." + strings.TrimPrefix(session.SourceRef, "refs/heads/")
		if !s.git.RunGit(repo, "config", key+".remote", session.RemoteName).Success ||
			!s.git.RunGit(repo, "config", key+".merge", session.ShareRef).Success {
			return failedOp("The branch was published. Check its connection in Repository Settings before syncing again.")
		}
		return successOp("Branch published successfully")
	}
	if err := s.store.delete(session.SessionID); err != nil {
		return failedOp("Your work was shared, but IOFabrik couldn't save that status. Refresh the project before sharing again.")
	}
	session.State, session.Error = integrationStateShared, ""
	s.emit(session)
	return successOp(integrationSessionOutcomeMessages[integrationStateShared])
}

// CancelSession performs only the action the user confirmed. A stale
// confirmation to discard a draft cannot turn into a live merge abort.
func (s *IntegrationSessionService) CancelSession(sessionID, action string) OperationResult {
	done := LogMethod("IntegrationSessionService.CancelSession", map[string]interface{}{"sessionId": sessionID})

	session, release, err := s.lockSession(sessionID, action == "ended")
	if err != nil {
		if os.IsNotExist(err) {
			return successOp(integrationSessionOutcomeMessages[integrationStateCancelled])
		}
		return failedOp(reviewActionError(err))
	}
	defer release()
	draft := session.isSyncDraft()
	saved := sessionIsDefaultSync(session) && session.State == integrationStateUpdated
	switch action {
	case "draft":
		if !draft {
			return failedOp(reviewChanged)
		}
		// The merge may have started before its identity was persisted.
		if session.State == integrationStateApplying && mergeInProgress(s.git, session.OpenProjectPath) {
			return failedOp("Sync has started saving. Reopen IOFabrik to verify the merge before cancelling.")
		}
	case "saved":
		if !saved {
			return failedOp(reviewChanged)
		}
	case "ended":
		if !reviewEnded(s.git, session) {
			return failedOp(reviewChanged)
		}
	case "restore":
		if draft || saved {
			return failedOp(reviewChanged)
		}
	default:
		return failedOp(reviewChanged)
	}
	if action != "restore" {
		if err := s.store.delete(session.SessionID); err != nil {
			result := failedOp("IOFabrik couldn't close this review. Check local storage access and try again.")
			done(result, err)
			return result
		}
		session.State = integrationStateCancelled
		s.emit(session)
		result := successOp("Review closed. The project is unchanged.")
		done(result, nil)
		return result
	}

	if sessionUsesOpenProject(session) {
		if err := validateSessionReview(s.git, session); err != nil {
			return failedOp(err.Error())
		}
		// During a partial checkout Git still holds the original index. A
		// plain abort would leave the files already written as local edits.
		if session.Plan != nil && session.PreparedIndex != "" && matchesPendingCheckout(s.git, session) {
			if err := s.applyReviewTree(session, session.SourceOID); err != nil {
				return failedOp(err.Error())
			}
		}
		if err := cancelSyncSession(s.git, s.store, session); err != nil {
			result := failedOp(err.Error())
			done(result, err)
			return result
		}
		result := successOp(integrationSessionOutcomeMessages[integrationStateCancelled])
		if sessionIsMergeRecovery(session) {
			result = successOp("The interrupted merge was cancelled. Your work was restored.")
		}
		session.State = integrationStateCancelled
		s.emit(session)
		s.publishMutation(session.OpenProjectPath)
		done(result, nil)
		return result
	}

	if err := cancelIntegrationSession(s.git, s.store, session); err != nil {
		result := failedOp("Couldn't fully clean up this review. Close and reopen the project, then try again.")
		done(result, err)
		return result
	}

	result := successOp(integrationSessionOutcomeMessages[integrationStateCancelled])
	done(result, nil)
	return result
}

// RecoverSessions reconciles persisted sessions with the worktrees and refs
// they claim. Called once at startup. It never moves a ref.
func (s *IntegrationSessionService) RecoverSessions() OperationResult {
	done := LogMethod("IntegrationSessionService.RecoverSessions", nil)

	outcomes, err := reconcileIntegrationSessions(s.git, s.store)
	recovered := 0
	for _, outcome := range outcomes {
		if !outcome.Discarded {
			recovered++
			if session, err := s.store.load(outcome.SessionID); err == nil && sessionUsesOpenProject(session) {
				// Startup runs asynchronously; notify a project already open.
				s.emit(session)
			}
		}
	}
	if err != nil {
		result := failedOp("IOFabrik couldn't check every unfinished review. Wait for other operations to finish, then reopen the project.")
		done(result, err)
		return result
	}
	if recovered == 0 {
		result := successOp("No unfinished reviews were found.")
		done(result, nil)
		return result
	}

	result := successOp(integrationSessionOutcomeMessages["recovered"])
	done(result, nil)
	return result
}

// --- preparation -----------------------------------------------------------

// integrationTarget is the immutable tuple readiness is scoped to.
type integrationTarget struct {
	sourceRef      string
	sourceOID      string
	targetBranch   string
	destinationRef string
	destinationOID string
}

// completeOpenProjectMerge creates the interrupted merge commit once every conflicted file has a
// decision. It re-scans authoritatively rather than trusting the caller, then
// runs git commit --no-edit in the open project so the real merge finishes.
func (s *IntegrationSessionService) completeOpenProjectMerge(session *integrationSession) error {
	runner := *s.git
	runner.saveSelection = &saveSelection{
		Ref: session.SourceRef, Base: session.FeatureOIDBeforeMerge,
		MergeTree: session.PreparedTree, MergeParent: session.RemoteDestinationOID,
	}
	repo := session.OpenProjectPath
	if err := validateSessionReview(s.git, *session); err != nil {
		return err
	}

	if session.Plan != nil {
		if err := validateSyncUpstream(s.git, *session); err != nil {
			return err
		}
	}
	entries, err := classifyConflictQueue(s.git, repo)
	if err != nil {
		return fmt.Errorf("IOFabrik couldn't inspect the files needing a decision. Close and reopen the project, then try again.")
	}
	if len(entries) > 0 {
		return fmt.Errorf("Some files still need a decision. Open Conflict Review before finishing the merge.")
	}

	if session.Plan == nil {
		session.State = integrationStateCommitting
	}
	session.UpdatedAt = time.Now().Unix()
	if saveErr := s.store.save(*session); saveErr != nil {
		return fmt.Errorf("IOFabrik couldn't save the review status. Keep the project open, then close and reopen IOFabrik.")
	}
	s.emit(*session)

	args := []string{"commit", "--no-edit"}
	if session.Plan != nil {
		args = []string{"commit", "-m", "Merge " + integrationUpstream(*session) + " into " + strings.TrimPrefix(session.SourceRef, "refs/heads/")}
	}
	commit := runner.RunGit(repo, args...)
	if !commit.Success {
		return fmt.Errorf("The merge could not be saved. Check your project requirements, then try again.")
	}

	return s.finalizeOpenProjectMerge(session)
}

// finalizeOpenProjectMerge verifies the merge topology and current branch, then records the
// resolved Sync or recovery result. Recovery completes locally.
func (s *IntegrationSessionService) finalizeOpenProjectMerge(session *integrationSession) error {
	afterOID, ok := s.revision(session.OpenProjectPath, session.SourceRef)
	if !ok {
		return fmt.Errorf("IOFabrik couldn't verify the updated work. Close and reopen the project before continuing.")
	}
	if session.PreparedTree != "" && strings.TrimSpace(s.git.RunGit(session.OpenProjectPath, "rev-parse", afterOID+"^{tree}").Stdout) != session.PreparedTree {
		return fmt.Errorf(reviewChanged)
	}
	if afterOID == session.FeatureOIDBeforeMerge {
		containsShared := s.git.RunGit(
			session.OpenProjectPath,
			"merge-base",
			"--is-ancestor",
			session.RemoteDestinationOID,
			afterOID,
		).Success
		if !containsShared {
			return fmt.Errorf("The updated work doesn't include the shared updates as expected. Close and reopen the project, then check your files.")
		}
	} else {
		if err := s.verifyDefaultSyncTopology(session.OpenProjectPath, *session, afterOID); err != nil {
			return err
		}
	}
	session.FeatureOIDAfterMerge = afterOID
	session.ResultOID = afterOID
	session.State = integrationStateUpdated
	if sessionIsMergeRecovery(*session) || session.RemoteName == "" || session.ShareRef == "" {
		session.State = integrationStateCompleted
	}
	session.UpdatedAt = time.Now().Unix()
	session.Error = ""
	return nil
}

// verifyDefaultSyncTopology requires a conflicted pull to finish as the exact
// two-parent merge Git started: the captured local revision first and the
// fetched upstream default revision second.
func (s *IntegrationSessionService) verifyDefaultSyncTopology(repo string, session integrationSession, afterOID string) error {
	if err := s.verifySyncMergeTopology(repo, session, afterOID); err != nil {
		return err
	}
	containsUpstream := s.git.RunGit(repo, "merge-base", "--is-ancestor", session.RemoteDestinationOID, afterOID).Success
	if !containsUpstream {
		return fmt.Errorf("The updated default branch doesn't include the fetched shared work. Close and reopen the project, then check your files.")
	}
	return nil
}

// verifySyncMergeTopology confirms the merge commit combines exactly the work this
// session captured: first parent the local work before Sync, second parent
// the fetched shared destination. A mismatch means something else moved the
// current branch, so the Sync result is not trusted.
func (s *IntegrationSessionService) verifySyncMergeTopology(repo string, session integrationSession, afterOID string) error {
	first, ok := s.revision(repo, afterOID+"^1")
	if !ok || first != session.FeatureOIDBeforeMerge {
		return fmt.Errorf("The updated work doesn't include your saved work as expected. Close and reopen the project, then check your files.")
	}
	second, ok := s.revision(repo, afterOID+"^2")
	if !ok || second != session.RemoteDestinationOID {
		return fmt.Errorf("The updated work doesn't include the shared updates as expected. Close and reopen the project, then check your files.")
	}
	return nil
}

// resolveTarget captures local revisions only. Phase 2 does not fetch, so a
// readiness result describes the destination as this computer currently knows
// it. A destination that moved is detected at Finish and refreshes the review.
func (s *IntegrationSessionService) resolveTarget(repoPath string) (integrationTarget, bool) {
	targetBranch, _, ok := s.target.mergeTargetRef(repoPath)
	if !ok {
		return integrationTarget{}, false
	}

	sourceRefResult := s.git.RunGit(repoPath, "symbolic-ref", "--quiet", "HEAD")
	sourceRef := strings.TrimSpace(sourceRefResult.Stdout)
	if !sourceRefResult.Success || sourceRef == "" {
		return integrationTarget{}, false
	}

	// The local branch is the only thing Finish can update, so a destination
	// that exists only on the remote is not a destination yet.
	destinationRef := "refs/heads/" + targetBranch
	destinationOID, ok := s.revision(repoPath, destinationRef)
	if !ok {
		return integrationTarget{}, false
	}
	sourceOID, ok := s.revision(repoPath, sourceRef)
	if !ok {
		return integrationTarget{}, false
	}

	return integrationTarget{
		sourceRef:      sourceRef,
		sourceOID:      sourceOID,
		targetBranch:   targetBranch,
		destinationRef: destinationRef,
		destinationOID: destinationOID,
	}, true
}

func (s *IntegrationSessionService) revision(repoPath string, rev string) (string, bool) {
	result := s.git.RunGit(repoPath, "rev-parse", "--verify", "--quiet", rev+"^{commit}")
	oid := strings.TrimSpace(result.Stdout)
	return oid, result.Success && oid != ""
}

func (s *IntegrationSessionService) newSession(repoPath string, identity string, target integrationTarget, mode string) (integrationSession, error) {
	sessionID, err := newIntegrationSessionID()
	if err != nil {
		return integrationSession{}, err
	}

	now := time.Now().Unix()
	return integrationSession{
		SessionID:           sessionID,
		RepositoryCommonDir: identity,
		OpenProjectPath:     repoPath,
		WorkspacePath:       filepath.Join(s.workspaceRoot, sessionID),
		OperationKind:       "merge",
		MergeMode:           mode,
		SourceRef:           target.sourceRef,
		SourceOID:           target.sourceOID,
		DestinationRef:      target.destinationRef,
		DestinationOID:      target.destinationOID,
		State:               integrationStatePreparing,
		Generation:          uint64(now),
		CreatedAt:           now,
		UpdatedAt:           now,
	}, nil
}

// prepare materializes the workspace, runs the real merge, and classifies the
// outcome. On any failure the workspace is unwound so nothing is left behind.
// The classified entries come back so the caller can publish them without
// rescanning.
func (s *IntegrationSessionService) prepare(session *integrationSession) ([]ConflictQueueEntry, error) {
	runner := s.git.forGitOperation()
	empty := []ConflictQueueEntry{}

	// Work already contained in the destination has nothing to integrate. The
	// destination revision is its own result, so Finish becomes a no-op rather
	// than an empty merge commit nobody asked for.
	if runner.RunGit(session.OpenProjectPath, "merge-base", "--is-ancestor", session.SourceOID, session.DestinationOID).Success {
		session.State = integrationStateReady
		session.ResultOID = session.DestinationOID
		return empty, nil
	}

	if err := createIntegrationWorkspace(runner, session.OpenProjectPath, session.SessionID, session.DestinationOID, session.WorkspacePath); err != nil {
		return empty, err
	}

	args := []string{"merge", "--no-commit", "--no-ff", session.SourceOID}
	if session.MergeMode == integrationModeSquash {
		args = []string{"merge", "--squash", session.SourceOID}
	}
	mergeResult := runner.RunGit(session.WorkspacePath, args...)

	entries, err := classifyConflictQueue(runner, session.WorkspacePath)
	if err != nil {
		forceRemoveIntegrationWorkspace(runner, session.OpenProjectPath, session.WorkspacePath)
		return empty, fmt.Errorf("failed to inspect the checked files: %w", err)
	}
	if len(entries) > 0 {
		session.State = integrationStateNeedsDecisions
		return entries, nil
	}
	if !mergeResult.Success {
		// No unmerged files, so this was a real failure rather than a conflict.
		forceRemoveIntegrationWorkspace(runner, session.OpenProjectPath, session.WorkspacePath)
		return empty, fmt.Errorf("failed to check this work against the shared project: %s", getErrorMessage(mergeResult))
	}

	return empty, s.createResult(session)
}

// createResult writes the prepared result into the private integration
// namespace. commit-tree is the primitive because it takes explicit parents and
// cannot run repository hooks, so a project's pre-commit hook never sees a
// commit the user did not make.
func (s *IntegrationSessionService) createResult(session *integrationSession) error {
	// A result may only be built from a fully resolved workspace, so every
	// caller pays for one authoritative check rather than trusting its own.
	entries, err := classifyConflictQueue(s.git, session.WorkspacePath)
	if err != nil {
		return fmt.Errorf("failed to inspect the checked files: %w", err)
	}
	if len(entries) > 0 {
		return fmt.Errorf("some files still need a decision")
	}

	treeResult := s.git.RunGit(session.WorkspacePath, "write-tree")
	treeOID := strings.TrimSpace(treeResult.Stdout)
	if !treeResult.Success || treeOID == "" {
		return fmt.Errorf("failed to prepare the combined files: %s", getErrorMessage(treeResult))
	}

	args := []string{"commit-tree", treeOID, "-p", session.DestinationOID}
	if session.MergeMode == integrationModeRegular {
		args = append(args, "-p", session.SourceOID)
	}
	args = append(args, "-m", integrationResultMessage(*session))

	commitResult := s.git.RunGit(session.WorkspacePath, args...)
	resultOID := strings.TrimSpace(commitResult.Stdout)
	if !commitResult.Success || resultOID == "" {
		return fmt.Errorf("failed to prepare the combined result: %s", getErrorMessage(commitResult))
	}

	ref, err := integrationResultRef(session.SessionID)
	if err != nil {
		return err
	}
	if updateResult := s.git.RunGit(session.OpenProjectPath, "update-ref", ref, resultOID); !updateResult.Success {
		return fmt.Errorf("failed to store the prepared result: %s", getErrorMessage(updateResult))
	}

	session.ResultOID = resultOID
	session.State = integrationStateReady
	return nil
}

func integrationResultMessage(session integrationSession) string {
	source := strings.TrimPrefix(session.SourceRef, "refs/heads/")
	destination := strings.TrimPrefix(session.DestinationRef, "refs/heads/")
	if session.MergeMode == integrationModeSquash {
		return fmt.Sprintf("Squashed changes from %s into %s", source, destination)
	}
	return fmt.Sprintf("Merge %s into %s", source, destination)
}

// --- finish ----------------------------------------------------------------

// finish is the ten-step protocol. Numbered comments map to the plan.
func (s *IntegrationSessionService) finish(session *integrationSession) OperationResult {
	runner := s.git
	// 1. The session must hold a prepared result.
	if session.State != integrationStateReady && session.State != integrationStateBlocked {
		return failedOp(s.messageFor(session.State))
	}
	if strings.TrimSpace(session.ResultOID) == "" {
		return failedOp("This work hasn't finished being checked yet. Wait for the check to finish, then choose Finish again.")
	}

	// 2. The captured revisions must still be current.
	if !s.revisionsStillMatch(*session) {
		s.replaceSession(*session)
		return failedOp(integrationSessionOutcomeMessages[integrationStateObsolete])
	}

	// 3. Record the attempt before mutating anything, so a crash here is
	// recoverable rather than invisible.
	if err := s.transition(session, integrationStateApplying, ""); err != nil {
		return failedOp("Couldn't start combining your work. Try again in a moment.")
	}

	owner, err := destinationWorktreePath(s.git, session.OpenProjectPath, session.DestinationRef)
	if err != nil {
		s.transition(session, integrationStateReady, "")
		return failedOp("Couldn't check which project is using the shared work. Try again in a moment.")
	}

	// Another Git client can move a branch while the app holds its lock.
	if !s.revisionsStillMatch(*session) {
		s.replaceSession(*session)
		return failedOp(integrationSessionOutcomeMessages[integrationStateObsolete])
	}

	// 6, 7, 8. Apply through whichever primitive is safe for this destination.
	if err := s.applyResult(*session, owner, runner); err != nil {
		s.transition(session, integrationStateBlocked, err.Error())
		s.emit(*session)
		return failedOp(err.Error())
	}

	// 9. Verify before declaring success.
	if err := s.verifyApplied(*session, owner); err != nil {
		s.transition(session, integrationStateFailed, err.Error())
		s.emit(*session)
		return failedOp(err.Error())
	}

	// 10. Publish, clean up, and report.
	s.transition(session, integrationStateCompleted, "")
	s.publishMutation(session.OpenProjectPath)
	if owner != "" {
		s.publishMutation(owner)
	}
	s.cleanUpAfterFinish(*session)
	s.emit(*session)

	return successOp(integrationSessionOutcomeMessages[integrationStateCompleted])
}

// applyResult picks the primitive that matches how the destination is being
// used, because no single Git command is correct for all three cases.
func (s *IntegrationSessionService) applyResult(session integrationSession, owner string, runner *CommandRunner) error {
	switch {
	case owner == "":
		// Nothing has the destination checked out, so there are no working
		// files to disturb. update-ref with an expected old value is a true
		// compare-and-swap: if anything moved the destination since step 5,
		// this fails instead of overwriting it.
		result := runner.RunGit(session.OpenProjectPath, "update-ref", session.DestinationRef, session.ResultOID, session.DestinationOID)
		if !result.Success {
			return fmt.Errorf("the shared project changed while we were combining your work. Check your files again, then choose Finish")
		}
		return nil

	case sameWorkingCopy(owner, session.OpenProjectPath):
		// The result was built on the captured destination revision, so a
		// fast-forward updates the ref, files, and staged state together. Git
		// refuses on its own when local work would be replaced, which is
		// stricter and race-free compared with checking first and then merging.
		result := runner.forGitOperation().RunGit(session.OpenProjectPath, "merge", "--ff-only", session.ResultOID)
		if !result.Success {
			return fmt.Errorf("%s", integrationSessionOutcomeMessages[integrationStateBlocked])
		}
		return nil

	default:
		return fmt.Errorf("another open copy of this project is using the shared work. Close it, then choose Finish again")
	}
}

// verifyApplied confirms the destination really landed where it should, rather
// than trusting the exit code of the command that moved it.
func (s *IntegrationSessionService) verifyApplied(session integrationSession, owner string) error {
	applied, ok := s.revision(session.OpenProjectPath, session.DestinationRef)
	if !ok || applied != session.ResultOID {
		return fmt.Errorf("your work couldn't be combined with the shared project. Nothing was changed, so you can safely try again")
	}
	if owner != "" && !s.git.RunGit(owner, "diff", "--quiet", "HEAD").Success {
		return fmt.Errorf("your files don't match the combined result yet. Close and reopen the project, then check your files")
	}
	return nil
}

// cleanUpAfterFinish removes the workspace and the private result ref. The
// session record itself survives until the next startup, where reconciliation
// discards it, so a crash during cleanup still leaves a trail.
func (s *IntegrationSessionService) cleanUpAfterFinish(session integrationSession) {
	removeIntegrationWorkspace(s.git, session.OpenProjectPath, session.SessionID, session.WorkspacePath)
	deleteIntegrationResultRefs(s.git, session.OpenProjectPath, session.SessionID)
}

// destinationWorktreePath reports which working directory has destinationRef
// checked out, or an empty string when none does.
func destinationWorktreePath(runner gitAdminPathRunner, repoPath string, destinationRef string) (string, error) {
	result := runner.RunGit(repoPath, "worktree", "list", "--porcelain")
	if !result.Success {
		return "", fmt.Errorf("failed to list working copies: %s", getErrorMessage(result))
	}

	current := ""
	for _, line := range strings.Split(result.Stdout, "\n") {
		line = strings.TrimRight(line, "\r")
		if path, found := strings.CutPrefix(line, "worktree "); found {
			current = path
			continue
		}
		if branch, found := strings.CutPrefix(line, "branch "); found && branch == destinationRef {
			return current, nil
		}
	}
	return "", nil
}

// sameWorkingCopy compares two working directory paths. git reports the
// resolved path, so a project opened through a symlink would otherwise look
// like a different project entirely.
func sameWorkingCopy(left string, right string) bool {
	return sameRepositoryPath(normalizeRepositoryKey(left), normalizeRepositoryKey(right))
}

// --- session bookkeeping ---------------------------------------------------

func (s *IntegrationSessionService) revisionsStillMatch(session integrationSession) bool {
	source, sourceOK := s.revision(session.OpenProjectPath, session.SourceRef)
	destination, destinationOK := s.revision(session.OpenProjectPath, session.DestinationRef)
	return sourceOK && destinationOK && source == session.SourceOID && destination == session.DestinationOID
}

func (s *IntegrationSessionService) sessionMatchesTarget(session integrationSession, target integrationTarget, mode string) bool {
	return session.MergeMode == mode &&
		session.SourceRef == target.sourceRef &&
		session.SourceOID == target.sourceOID &&
		session.DestinationRef == target.destinationRef &&
		session.DestinationOID == target.destinationOID
}

// integrationSessionIsUsable reports whether a session still has an answer the
// user can act on, as opposed to one that needs redoing.
func integrationSessionIsUsable(session integrationSession) bool {
	switch session.State {
	case integrationStateFetching,
		integrationStateApplying,
		integrationStateCommitting,
		integrationStateStarting,
		integrationStateNeedsDecisions,
		integrationStateUpdated,
		integrationStateSharing,
		integrationStateBlocked,
		integrationStateReady:
		return true
	default:
		return false
	}
}

// replaceSession retires a session whose answer no longer applies. It is marked
// obsolete before cleanup begins, so a late result can be recognized and
// dropped by session id rather than being mistaken for the current one.
func (s *IntegrationSessionService) replaceSession(session integrationSession) {
	session.State = integrationStateObsolete
	session.UpdatedAt = time.Now().Unix()
	if err := s.store.save(session); err != nil {
		return
	}
	s.emit(session)
	cancelIntegrationSession(s.git, s.store, session)
}

func (s *IntegrationSessionService) transition(session *integrationSession, state string, failure string) error {
	session.State = state
	session.Error = failure
	session.UpdatedAt = time.Now().Unix()
	return s.store.save(*session)
}

func (s *IntegrationSessionService) claimPreparation(identity string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.preparing[identity] {
		return false
	}
	s.preparing[identity] = true
	return true
}

func (s *IntegrationSessionService) releasePreparation(identity string) {
	s.mu.Lock()
	delete(s.preparing, identity)
	s.mu.Unlock()
}

func (s *IntegrationSessionService) publishMutation(repoPath string) {
	if s.bus != nil {
		s.bus.Publish(RepoMutated{RepoPath: repoPath, Reason: RepoMutationMerge})
	}
}

// --- snapshots -------------------------------------------------------------

func (s *IntegrationSessionService) snapshot(session integrationSession) IntegrationSessionSnapshot {
	// Readiness is a view of the draft, never another persisted Sync phase.
	if session.Plan != nil && session.State == integrationStateApplying ||
		session.State == integrationStateNeedsDecisions && session.Review.choicesComplete() {
		session.State = integrationStateReady
	}
	active := integrationSessionIsUsable(session)
	message := s.messageFor(session.State)
	if sessionIsMergeRecovery(session) {
		message = recoveryMessage(session.State)
	}
	var share, upstream string
	if sessionIsDefaultSync(session) {
		if session.hasSyncRoute() {
			share = session.RemoteName + "/" + strings.TrimPrefix(session.ShareRef, "refs/heads/")
		} else if session.State == integrationStateUpdated {
			message = olderSyncGuidance
		}
		upstream = integrationUpstream(session)
	}
	return IntegrationSessionSnapshot{
		SessionID:        session.SessionID,
		State:            session.State,
		Message:          message,
		ShareDestination: share,
		Upstream:         upstream,
		SourceBranch:     strings.TrimPrefix(session.SourceRef, "refs/heads/"),
		SourceOID:        session.SourceOID,
		TargetBranch:     integrationDestinationBranch(session),
		DestinationOID:   session.DestinationOID,
		UpdateKind:       session.UpdateKind,
		Generation:       session.Generation,
		HasResult:        session.PreparedTree != "" || strings.TrimSpace(session.ResultOID) != "",
		Active:           active,
		Error:            session.Error,
		UpdatedAt:        session.UpdatedAt,
	}
}

func integrationUpstream(session integrationSession) string {
	if session.UpstreamRemote != "" {
		return session.UpstreamRemote + "/" + integrationDestinationBranch(session)
	}
	return strings.TrimPrefix(session.DestinationRef, "refs/remotes/")
}

func integrationDestinationBranch(session integrationSession) string {
	if remoteRef, remote := strings.CutPrefix(session.DestinationRef, "refs/remotes/"); remote {
		_, branch, _ := strings.Cut(remoteRef, "/")
		return branch
	}
	return strings.TrimPrefix(session.DestinationRef, "refs/heads/")
}

func (s *IntegrationSessionService) failedSnapshot(err error) IntegrationSessionSnapshot {
	return IntegrationSessionSnapshot{
		State:     integrationStateFailed,
		Message:   integrationSessionOutcomeMessages[integrationStateFailed],
		Error:     err.Error(),
		UpdatedAt: time.Now().Unix(),
	}
}

func (s *IntegrationSessionService) messageFor(state string) string {
	if message, found := integrationSessionOutcomeMessages[state]; found {
		return message
	}
	return integrationSessionOutcomeMessages[integrationStateFailed]
}

func (s *IntegrationSessionService) emit(session integrationSession) IntegrationSessionSnapshot {
	snapshot := s.snapshot(session)
	if s.app != nil {
		s.app.Event.Emit(IntegrationSessionChangedEvent, snapshot)
	}
	return snapshot
}
