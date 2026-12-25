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

// IntegrationSessionChangedEvent carries a full session snapshot to the
// frontend. Every emission is self-contained; the frontend never merges deltas.
const IntegrationSessionChangedEvent = "integrationSession:changed"

var integrationSessionOutcomeMessages = map[string]string{
	integrationStateNeedsDecisions: "Some files were changed in both your work and the shared project. Open Conflict Review to choose what to keep in each file.",
	integrationStateReady:          "Your review is ready. Resume Sync to save the result on this computer.",
	integrationStateUpdated:        "Your work is saved on this computer. Choose Sync to share the result.",
	integrationStateShared:         "Sync finished successfully. You can keep working on this project as usual.",
	integrationStateCancelled:      "Sync was cancelled, and your work was restored. Check your files before continuing.",
	integrationStateFailed:         "Sync could not finish safely. Check your files, then try again or contact support.",
}

// IntegrationSessionSnapshot carries the current Sync state without filesystem paths.
type IntegrationSessionSnapshot struct {
	RestoreOID       string         `json:"restoreOid,omitempty"`
	Review           *SessionReview `json:"review,omitempty"`
	Outstanding      int            `json:"outstanding"`
	BlocksSave       bool           `json:"blocksSave"`
	CanChoose        bool           `json:"canChoose"`
	CanFinish        bool           `json:"canFinish"`
	CanShare         bool           `json:"canShare"`
	CancelAction     string         `json:"cancelAction"`
	UnsavedACDs      string         `json:"unsavedAcds,omitempty"`
	SessionID        string         `json:"sessionId"`
	State            string         `json:"state"`
	Message          string         `json:"message"`
	SourceBranch     string         `json:"sourceBranch"`
	SourceOID        string         `json:"sourceOid"`
	TargetBranch     string         `json:"targetBranch"`
	DestinationOID   string         `json:"destinationOid"`
	UpdateKind       string         `json:"updateKind,omitempty"`
	Generation       uint64         `json:"generation"`
	ShareDestination string         `json:"shareDestination,omitempty"`
	Upstream         string         `json:"upstream,omitempty"`
	HasResult        bool           `json:"hasResult"`
	Active           bool           `json:"active"`
	Error            string         `json:"error,omitempty"`
	UpdatedAt        int64          `json:"updatedAt"`
}

// integrationGitTimeout bounds every git call this service makes, and every git
// call that saves a rebuilt ACD. Preparation materializes a whole tree and merges
// it, and Finish writes that tree into the user's project, so the 30-second
// default is wrong for a large LFS project. CommandRunner.timeout uses it for the
// same reason.
const integrationGitTimeout = 5 * time.Minute

type IntegrationSessionService struct {
	app    *application.App
	git    *CommandRunner
	target *GitService
	store  *integrationSessionStore
	bus    *RepoEventBus

	mu                   sync.Mutex
	localMergeReviews    map[string]*localMergeDraft
	localMergeGeneration uint64
}

func NewIntegrationSessionService(target *GitService) *IntegrationSessionService {
	runner := NewCommandRunner()
	runner.Timeout = integrationGitTimeout
	return &IntegrationSessionService{git: runner, target: target, store: defaultIntegrationSessionStore()}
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
	if s.target != nil {
		s.target.runner.projectWrite = s.beginProjectWrite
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
	if !sameWorkingCopy(repo, owner) {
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
	if active.SessionID != "" {
		return activeReviewError(s.git, active, repo)
	}
	state := (&GitService{runner: s.git}).GetMergeState(repo)
	if state.operationInProgress() {
		if state.HasLockFile && state.UserMessage != "" {
			return fmt.Errorf("%s", state.UserMessage)
		}
		return fmt.Errorf("Finish or cancel the current operation where it was started.")
	}
	return nil
}

// SetRepoEventBus lets a successful Finish announce that the repository moved,
// so the project view and file watcher refresh.
func (s *IntegrationSessionService) SetRepoEventBus(bus *RepoEventBus) {
	s.bus = bus
}

// Follow an existing registration, never a lookalike checkout. An offline
// registered owner retains its review. Only a confirmed removal can be closed.
func reviewLocation(git gitAdminPathRunner, session integrationSession) (path string, removed bool) {
	original := session.OpenProjectPath
	if session.WorktreeID == "" {
		return original, false
	}
	// Git keeps its administrative directory when a linked working copy moves.
	matches := func(candidate string) bool { return reviewWorktreeID(git, candidate) == session.WorktreeID }
	if _, err := os.Lstat(filepath.Join(original, ".git")); err == nil || !os.IsNotExist(err) {
		if common, err := gitCommonDirPath(git, original); err == nil && sameWorkingCopy(common, session.RepositoryCommonDir) && matches(original) {
			return original, false
		}
	}
	list := git.RunGit(session.RepositoryCommonDir, "worktree", "list", "--porcelain", "-z")
	if !list.Success || !strings.HasPrefix(list.Stdout, "worktree ") {
		return original, false
	}
	for _, field := range strings.Split(list.Stdout, "\x00") {
		candidate, ok := strings.CutPrefix(field, "worktree ")
		if !ok {
			continue
		}
		if !sameWorkingCopy(candidate, original) && matches(candidate) {
			return candidate, false
		}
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

const removedOwnerMessage = "The original working copy was removed. Close this review to continue. Saved work stays on its branch."

// GetProjectSession reads one record for both the project and its open review.
// Events invalidate this snapshot. Actions recheck ownership under the write lock.
func (s *IntegrationSessionService) GetProjectSession(repoPath string) IntegrationSessionSnapshot {
	if repoPath == "" {
		return IntegrationSessionSnapshot{}
	}
	if mergeRepositoryOverridden() {
		return IntegrationSessionSnapshot{Error: reviewEnvironmentError, BlocksSave: true}
	}
	unlock := sharedRepositoryCoordinator.lockRepo(repoPath)
	defer unlock()
	identity, err := repositoryIdentity(s.git, repoPath)
	if err != nil {
		return IntegrationSessionSnapshot{Error: reviewUnreadable, BlocksSave: true}
	}
	session, err := s.store.active(identity)
	if err != nil {
		return IntegrationSessionSnapshot{Error: reviewStoreUnavailable, BlocksSave: true}
	}
	if session.SessionID == "" {
		return IntegrationSessionSnapshot{}
	}
	owner, removed := reviewLocation(s.git, session)
	if removed {
		session.State, session.Error = integrationStateFailed, removedOwnerMessage
		snapshot := s.snapshot(session)
		snapshot.Review = &SessionReview{Ended: true, Error: removedOwnerMessage, Files: []SessionReviewFile{}}
		snapshot.CancelAction, snapshot.BlocksSave = "ended", true
		return snapshot
	}
	if !sameWorkingCopy(repoPath, owner) || !verifiedReviewOwner(s.git, session, repoPath) {
		return IntegrationSessionSnapshot{Error: activeReviewError(s.git, session, repoPath).Error(), BlocksSave: true}
	}
	moved := !sameWorkingCopy(owner, session.OpenProjectPath)
	if moved || session.editableDraft() {
		release, err := s.store.lockWriter(identity)
		if err != nil {
			return IntegrationSessionSnapshot{Error: reviewActionError(err), BlocksSave: true}
		}
		defer release()
		current, err := s.store.active(identity)
		if err != nil || current.SessionID != session.SessionID || !verifiedReviewOwner(s.git, current, repoPath) {
			return IntegrationSessionSnapshot{Error: reviewChanged, BlocksSave: true}
		}
		if moved {
			current.OpenProjectPath = owner
			if s.store.save(current) != nil {
				return IntegrationSessionSnapshot{Error: reviewStoreUnavailable, BlocksSave: true}
			}
		}
		session = current
	}
	snapshot := s.snapshot(session)
	snapshot.BlocksSave = true
	if session.State == integrationStateUpdated {
		snapshot.CanShare, snapshot.CancelAction = session.hasSyncRoute(), "saved"
		snapshot.UnsavedACDs = session.unsavedACDs()
		if snapshot.CanShare {
			if _, err := checkSyncShare(s.git, session); err != nil {
				snapshot.CanShare, snapshot.Error = false, err.Error()
			}
		}
		return snapshot
	}
	validation := s.validateLockedReview(session)
	if validation == errDraftCleared {
		return IntegrationSessionSnapshot{Message: validation.Error()}
	}
	review := s.sessionReview(session, validation)
	snapshot.Review = &review
	for _, file := range review.Files {
		if file.Conflicted && file.Choice == "" {
			snapshot.Outstanding++
		}
	}
	switch {
	case review.Ended:
		snapshot.CancelAction = "ended"
	case review.Draft:
		snapshot.CancelAction = "draft"
	case review.Error == "":
		snapshot.CancelAction = "restore"
	}
	// A later fetch can invalidate Save while the original checkout is
	// still safe to restore. Keep the cancellation action in that case.
	if snapshot.CancelAction == "restore" && !review.RestoreOnly && session.MergeIdentity != "" {
		if err := validateSyncUpstream(s.git, session); err != nil {
			review.Error = err.Error()
		}
	}
	if review.Error != "" {
		snapshot.Error = review.Error
	} else if !review.Ended && !review.RestoreOnly {
		snapshot.CanChoose = review.Draft && session.PreparedTree == ""
		snapshot.CanFinish = session.Review.choicesComplete()
	}
	return snapshot
}

// PlanSessionRebuild lists the projects that need a new ACD after the saved
// choices. It saves nothing.
func (s *IntegrationSessionService) PlanSessionRebuild(sessionID string, expectedChoices ...string) ACDRebuildPlan {
	fail := func(message string) ACDRebuildPlan { return ACDRebuildPlan{OperationResult: failedOp(message)} }
	session, release, err := s.lockSession(sessionID, false)
	if err != nil {
		return fail(reviewActionError(err))
	}
	defer release()
	if session.Review == nil || !session.Review.matchesChoices(expectedChoices) {
		return fail("The file choices changed. Review them again before saving.")
	}
	// An interrupted save already fixed its files. A retry must not change them.
	if session.isRestore() || session.PreparedTree != "" {
		return ACDRebuildPlan{OperationResult: successOp(""), Tree: session.PreparedTree, Projects: []ACDRebuild{}}
	}
	prepared, tree, err := resolveReviewTree(s.git, session)
	if err != nil {
		return fail(err.Error())
	}
	return prepared.plan(s.git.forMergeRead(), session.OpenProjectPath, tree, session.branches())
}

// FinishSession applies the confirmed choices and saves locally.
func (s *IntegrationSessionService) FinishSession(sessionID string, expectedChoices ...string) OperationResult {
	return s.FinishRebuiltSession(sessionID, nil, expectedChoices...)
}

// FinishRebuiltSession also saves the built ACDs of the projects in verified, in
// the same commit.
func (s *IntegrationSessionService) FinishRebuiltSession(sessionID string, verified []string, expectedChoices ...string) OperationResult {
	done := LogMethod("IntegrationSessionService.FinishSession", map[string]interface{}{"sessionId": sessionID})

	session, release, err := s.lockSession(sessionID, false)
	if err != nil {
		return failedOp(reviewActionError(err))
	}
	defer release()
	result := s.finishLocked(session, expectedChoices, verified...)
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
	if session.UpdateKind != integrationUpdateKindDefaultSync || session.State != integrationStateUpdated {
		return failedOp(s.messageFor(session.State))
	}

	if !session.hasSyncRoute() {
		return failedOp(reviewUnreadable)
	}
	return s.shareLocked(session, func(target syncTarget, args ...string) CommandResult {
		return runner.forSyncTarget(target).RunGit(session.OpenProjectPath, args...)
	})
}

// Both the initial Sync and an explicit retry publish only the captured
// commit. A crash during push leaves the local save available for retry.
func (s *IntegrationSessionService) shareLocked(session integrationSession, run syncCommand) OperationResult {
	repo := session.OpenProjectPath
	first := session.RemoteDestinationRef == ""
	fail := func(message string) OperationResult {
		if (!first || session.PublicationPending) && s.transition(&session, integrationStateUpdated, message) == nil {
			s.emit(session)
		}
		return failedOp(message)
	}
	if failure := session.saveOutsideACDs(); failure != "" {
		return fail(failure)
	}
	target, err := checkSyncShare(s.git, session)
	if err != nil {
		return fail(err.Error())
	}
	// A plain object ID is also a legal branch or tag name. Force Git
	// to resolve the saved commit even when a ref has that exact name.
	refspec := session.FeatureOIDAfterMerge + "^{commit}:" + session.SourceRef
	args := []string{"push", "--progress", "--porcelain", "--no-follow-tags", "--recurse-submodules=no"}
	// The lease makes the comparison atomic. It may never turn an update
	// into a history rewrite, even if the remote moved during the review.
	expected := session.RemoteDestinationOID
	if !first && (expected == "" || !s.git.RunGit(repo, "--no-replace-objects", "merge-base", "--is-ancestor", expected, session.FeatureOIDAfterMerge).Success) {
		return fail(syncDestinationChanged)
	}
	args = append(args, "--force-with-lease="+session.SourceRef+":"+expected)
	// Git can record a successful push before the app receives its reply.
	// Once tracking has moved, only verify the server. Reusing the original
	// lease could otherwise republish a branch that was subsequently rewound.
	verifyOnly := session.PublicationPending
	if !first {
		tracked := s.git.RunGit(repo, "show-ref", "--hash", "--verify", session.RemoteDestinationRef)
		if !tracked.Success {
			return fail(syncDestinationChanged)
		}
		verifyOnly = verifyOnly || strings.TrimSpace(tracked.Stdout) != expected
	}
	tracking := "refs/remotes/" + session.RemoteName + "/" + strings.TrimPrefix(session.SourceRef, "refs/heads/")
	if first && !verifyOnly {
		// Record a first attempt only after confirming the branch was absent.
		// Never offer to connect a branch that existed before this Sync.
		if tip, verified := s.syncPublishedTip(session); !verified || tip != "" {
			return failedOp("This branch already exists or could not be checked. Check its connection in Repository Settings.")
		}
		// The server lease still requires a new branch. Record the separate
		// local value so a narrow clone can repair it after a lost reply.
		tracked := s.git.RunGit(repo, "show-ref", "--hash", "--verify", tracking)
		if tracked.Success {
			session.FirstTrackingOID = strings.TrimSpace(tracked.Stdout)
		} else if s.git.RunGit(repo, "show-ref", "--verify", "--quiet", tracking).ExitCode != 1 {
			return failedOp(reviewUnreadable)
		}
	}
	var pushed CommandResult
	if !verifyOnly {
		// A narrow clone may never advance its tracking ref. Persist the
		// uncertainty before starting Git, even on a first publication.
		session.PublicationPending = true
		if err := s.transition(&session, integrationStateUpdated, ""); err != nil {
			return failedOp(reviewUnreadable)
		}
		pushed = run(target, append(args, "--", session.RemoteName, refspec)...)
		if first && pushed.Success && !strings.Contains("\n"+pushed.Stdout, "\n*\t"+refspec+"\t") {
			// Git reports success for an already matching branch, even with
			// an empty lease. A concurrent creator must not be adopted.
			if err := s.store.delete(session.SessionID); err != nil {
				return failedOp(reviewUnreadable)
			}
			return failedOp("This branch already exists or its creation could not be verified. Check its connection in Repository Settings.")
		}
	}
	if !pushed.Success {
		tip, verified := s.syncPublishedTip(session)
		switch {
		case first && !verifyOnly:
			if verified && tip == "" {
				if err := s.store.delete(session.SessionID); err != nil {
					return failedOp(reviewUnreadable)
				}
				return failedOp("Could not publish this branch. Check your connection and access, then try Sync again.")
			}
			return fail("The first Sync was interrupted. Check the shared branch before connecting it to this save.")
		case verified && tip == session.FeatureOIDAfterMerge:
			// The server already has this save. Only repair local metadata.
		case verified && (verifyOnly || tip != expected):
			return fail(syncDestinationChanged)
		default:
			// A lost transport reply followed by the old tip can be a
			// successful push and a subsequent rewind. Allow an in-place
			// retry only for a local refusal before any transfer.
			if verified && !verifyOnly && refusedBeforeTransfer(s.git, repo, pushed, target) {
				session.PublicationPending = false
			} else if verified {
				return fail(syncDestinationChanged)
			}
			return fail("Your work is saved locally. Check your connection and sharing destination before trying Sync again.")
		}
	}
	if _, err := checkSyncShare(s.git, session); err != nil {
		return fail(err.Error())
	}
	// A narrow clone only updates tracking refs covered by its fetch mapping.
	// Remember every published tip so a later server rewind cannot go unnoticed.
	// Verify it before writing either half of a new branch connection.
	previous := expected
	if first {
		previous = session.FirstTrackingOID
	}
	published := session.FeatureOIDAfterMerge
	if tip, ok := s.revision(repo, tracking); !ok || tip != published {
		if !s.git.RunGit(repo, "update-ref", "--no-deref", tracking, published, previous).Success {
			return fail("Your work was shared, but the branch changed locally. Check its connection in Repository Settings.")
		}
	}
	if first {
		session.ConnectingBranch = true
		if err := s.store.save(session); err != nil {
			return failedOp(reviewUnreadable)
		}
		key := "branch." + strings.TrimPrefix(session.SourceRef, "refs/heads/")
		if !s.git.RunGit(repo, "config", key+".remote", session.RemoteName).Success ||
			!s.git.RunGit(repo, "config", key+".merge", session.SourceRef).Success {
			return fail("The branch was published. Check its connection in Repository Settings before syncing again.")
		}
	}
	if err := s.store.delete(session.SessionID); err != nil {
		return failedOp("Your work was shared, but IOFabrik couldn't save that status. Refresh the project before sharing again.")
	}
	session.State, session.Error = integrationStateShared, ""
	s.emit(session)
	if first {
		return successOp("Branch connected successfully.")
	}
	return successOp(integrationSessionOutcomeMessages[integrationStateShared] + session.ACDNotice)
}

// With --progress and --porcelain a silent pre-push veto produces just
// this local diagnostic. Any transport output or missing reply is ambiguous.
func refusedBeforeTransfer(git gitAdminPathRunner, repo string, result CommandResult, target syncTarget) bool {
	if result.ExitCode != 1 || result.Stdout != "" ||
		strings.TrimSpace(result.Stderr) != "error: failed to push some refs to '"+target.address+"'" {
		return false
	}
	hook, err := gitAdminPath(git, repo, "hooks/pre-push")
	if err != nil {
		return false
	}
	info, err := os.Stat(hook)
	return err == nil && info.Mode().IsRegular()
}

// A first publication can stop between setting the remote and the merge ref.
// Keep complete connections and any independently edited settings intact.
func (s *IntegrationSessionService) discardPartialConnection(session integrationSession) error {
	repo := session.OpenProjectPath
	key := "branch." + strings.TrimPrefix(session.SourceRef, "refs/heads/") + "."
	merge := s.git.RunGit(repo, "config", "--get-all", key+"merge")
	remote := s.git.RunGit(repo, "config", "--local", "--get-all", key+"remote")
	if merge.ExitCode == 1 && remote.Success && strings.TrimSuffix(remote.Stdout, "\n") == session.RemoteName {
		if !s.git.RunGit(repo, "config", "--local", "--fixed-value", "--unset", key+"remote", session.RemoteName).Success {
			return fmt.Errorf("Could not clear the incomplete connection. Check Repository Settings and try again.")
		}
	}
	return nil
}

// CancelSession performs only the action the user confirmed. A stale
// confirmation to discard a draft cannot turn into a live merge abort.
func (s *IntegrationSessionService) CancelSession(sessionID, action string, expectedChoices ...string) OperationResult {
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
	saved := session.State == integrationStateUpdated
	switch action {
	case "draft":
		if !draft {
			return failedOp(reviewChanged)
		}
		if !session.Review.matchesChoices(expectedChoices) {
			return failedOp("The file choices changed. Review them again before cancelling.")
		}
		// The merge may have started before its identity was persisted.
		if session.State == integrationStateApplying && mergeInProgress(s.git, session.OpenProjectPath) {
			return failedOp("Sync has started saving. Reopen IOFabrik to verify the merge before cancelling.")
		}
	case "saved":
		if !saved {
			return failedOp(reviewChanged)
		}
	case "without-acd":
		if !saved || len(session.OutsideACDs) == 0 {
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
	if action == "saved" && session.connectingFirstPublish() && session.ConnectingBranch {
		if err := s.discardPartialConnection(session); err != nil {
			return failedOp(err.Error())
		}
	}
	// Closing the review forgets a new ACD that Git does not track. Never write it
	// after a review ended, because another project can use a removed folder.
	switch action {
	case "saved":
		if failure := session.saveOutsideACDs(); failure != "" {
			return failedOp(failure)
		}
	case "ended", "without-acd":
		if unsaved := session.unsavedACDs(); unsaved != "" {
			session.ACDNotice += fmt.Sprintf(" The new ACD of %s was not saved.", unsaved)
		}
	}
	if action != "restore" {
		if err := s.store.delete(session.SessionID); err != nil {
			result := failedOp("IOFabrik couldn't close this review. Check local storage access and try again.")
			done(result, err)
			return result
		}
		session.State = integrationStateCancelled
		s.emit(session)
		result := successOp("Review closed. The project is unchanged." + session.ACDNotice)
		done(result, nil)
		return result
	}

	if err := validateSessionReview(s.git, session); err != nil {
		return failedOp(err.Error())
	}
	if err := s.beginCheckoutCancellation(&session); err != nil {
		return failedOp(err.Error())
	}
	if err := s.applyReviewTree(session, session.SourceOID); err != nil {
		return failedOp(err.Error())
	}
	if err := validateReviewOrigin(s.git, session); err != nil {
		return failedOp(err.Error())
	}
	// The private index already restored the checkout. Only clear our own
	// merge metadata, without asking Git to write the working files again.
	repo := session.OpenProjectPath
	if session.MergeIdentity != "" && !s.git.RunGit(repo, "merge", "--quit").Success {
		return failedOp("Couldn't finish cancelling the merge. Reopen the project and try again.")
	}
	if cleanForReview(s.git, repo) != nil {
		return failedOp(reviewChanged)
	}
	message := integrationSessionOutcomeMessages[integrationStateCancelled]
	if session.isRestore() {
		message = "Restore cancelled. Your saved files are back in place."
	}
	result := s.closeLocalReview(session, message)
	done(result, nil)
	return result
}

// savePreparedReview saves the confirmed tree after verifying the working copy again.
func (s *IntegrationSessionService) savePreparedReview(session *integrationSession) error {
	runner := *s.git
	runner.saveSelection = &saveSelection{
		Ref: session.SourceRef, Base: session.SourceOID, WorktreeID: session.WorktreeID,
		MergeTree: session.PreparedTree, MergeParent: session.RemoteDestinationOID,
	}
	repo := session.OpenProjectPath
	if err := s.validateReviewWrite(*session); err != nil {
		return err
	}
	entries := s.git.RunGit(repo, "ls-files", "-u", "-z")
	if !entries.Success {
		return fmt.Errorf("IOFabrik couldn't inspect the files needing a decision. Close and reopen the project, then try again.")
	}
	if entries.Stdout != "" {
		return fmt.Errorf("Some files still need a decision. Open Conflict Review before saving.")
	}

	session.UpdatedAt = time.Now().Unix()
	if saveErr := s.store.save(*session); saveErr != nil {
		return fmt.Errorf("IOFabrik couldn't save the review status. Keep the project open, then close and reopen IOFabrik.")
	}
	s.emit(*session)

	message := "Merge " + integrationUpstream(*session) + " into " + strings.TrimPrefix(session.SourceRef, "refs/heads/")
	if session.isRestore() {
		message = "Undo changes from save " + session.RestoreOID
	}
	if !runner.RunGit(repo, "commit", "-m", message).Success {
		return fmt.Errorf("The changes could not be saved. Check your project requirements, then try again.")
	}

	// A completed write and a restart must prove the same tree and parents.
	after, ok := s.revision(repo, session.SourceRef)
	if !ok || !verifiedReviewCommit(s.git, *session, after) {
		return fmt.Errorf(reviewChanged)
	}
	session.FeatureOIDAfterMerge = after
	session.State = integrationStateUpdated
	session.Error = ""
	return nil
}

func (s *IntegrationSessionService) revision(repoPath string, rev string) (string, bool) {
	result := s.git.RunGit(repoPath, "rev-parse", "--verify", "--quiet", rev+"^{commit}")
	oid := strings.TrimSpace(result.Stdout)
	return oid, result.Success && oid != ""
}

// A detached worktree can still reserve a branch for an operation. It must
// never be treated as a checked-out destination by recovery.
func destinationWorktrees(runner gitAdminPathRunner, repoPath string, destinationRef string) (owner string, detached bool, err error) {
	result := runner.RunGit(repoPath, "worktree", "list", "--porcelain", "-z")
	if !result.Success {
		return "", false, fmt.Errorf("failed to list working copies: %s", getErrorMessage(result))
	}

	current := ""
	for _, line := range strings.Split(result.Stdout, "\x00") {
		if path, found := strings.CutPrefix(line, "worktree "); found {
			current = path
			continue
		}
		if branch, found := strings.CutPrefix(line, "branch "); found && branch == destinationRef {
			return current, detached, nil
		}
		if line == "detached" {
			detached = true
		}
	}
	return "", detached, nil
}

// sameWorkingCopy compares two working directory paths. git reports the
// resolved path, so a project opened through a symlink would otherwise look
// like a different project entirely.
func sameWorkingCopy(left string, right string) bool {
	return sameRepositoryPath(normalizeRepositoryKey(left), normalizeRepositoryKey(right))
}

// --- session bookkeeping ---------------------------------------------------

func (s *IntegrationSessionService) transition(session *integrationSession, state string, failure string) error {
	session.State = state
	session.Error = failure
	session.UpdatedAt = time.Now().Unix()
	return s.store.save(*session)
}

func (s *IntegrationSessionService) publishMutation(repoPath string) {
	if s.bus != nil {
		s.bus.Publish(RepoMutated{RepoPath: repoPath, Reason: RepoMutationMerge})
	}
}

// --- snapshots -------------------------------------------------------------

func (s *IntegrationSessionService) snapshot(session integrationSession) IntegrationSessionSnapshot {
	// Readiness is a view of the draft, never another persisted Sync phase.
	restoreOnly := session.restoreOnly()
	if session.Plan != nil && session.State == integrationStateApplying && !restoreOnly ||
		session.State == integrationStateNeedsDecisions && session.Review.choicesComplete() {
		session.State = integrationStateReady
	}
	active := restoreOnly || session.State == integrationStateNeedsDecisions || session.State == integrationStateReady || session.State == integrationStateUpdated
	branch := strings.TrimPrefix(session.SourceRef, "refs/heads/")
	share := ""
	if session.hasSyncRoute() {
		share = integrationUpstream(session)
	}
	message := s.messageFor(session.State) + session.ACDNotice
	if session.isRestore() {
		message = "Review the changes to undo this save. Choose what to keep before saving."
	}
	if restoreOnly && session.isRestore() {
		message = "Finish cancelling the restore to return to your saved files."
	} else if restoreOnly {
		message = "Sync stopped while updating files. Open the review to restore your saved files."
	}
	return IntegrationSessionSnapshot{
		SessionID:        session.SessionID,
		State:            session.State,
		Message:          message,
		ShareDestination: share,
		Upstream:         integrationUpstream(session),
		SourceBranch:     branch,
		SourceOID:        session.SourceOID,
		TargetBranch:     branch,
		DestinationOID:   session.RemoteDestinationOID,
		UpdateKind:       session.UpdateKind,
		RestoreOID:       session.RestoreOID,
		Generation:       session.Generation,
		HasResult:        session.PreparedTree != "" || strings.TrimSpace(session.FeatureOIDAfterMerge) != "",
		Active:           active,
		Error:            session.Error,
		UpdatedAt:        session.UpdatedAt,
	}
}

func integrationUpstream(session integrationSession) string {
	if session.isRestore() {
		return ""
	}
	return session.RemoteName + "/" + strings.TrimPrefix(session.SourceRef, "refs/heads/")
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
