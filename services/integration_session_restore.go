package services

import (
	"context"
	"fmt"
	"strings"
)

func (session integrationSession) isRestore() bool {
	return session.UpdateKind == integrationUpdateKindRestore
}

// StartRestore prepares the inverse of one save. The selected save is the
// three-way base, so changes made after it remain on the Current side.
// No revert, checkout or branch update runs until the user confirms the draft.
func (s *IntegrationSessionService) StartRestore(repo, selected string) OperationResult {
	release := sharedRepositoryCoordinator.lockRepo(repo)
	defer release()
	unlock, err := s.beginProjectWrite(repo)
	if err != nil {
		return failedOp(err.Error())
	}
	defer unlock()
	branch := localMergeHead(s.git, repo)
	if !strings.HasPrefix(branch, "refs/heads/") {
		return failedOp("Switch to a branch before restoring a save.")
	}
	current := localMergeBranchRevision(s.git, repo, branch)
	if current == "" || !historyObjectID(selected) {
		return failedOp(reviewUnreadable)
	}
	session, err := s.newReview(repo, integrationUpdateKindRestore, branch, current, reviewWorktreeID(s.git, repo))
	if err != nil {
		return failedOp(err.Error())
	}
	git := &GitService{runner: s.git.forMergeRead()}
	oid, parents, err := git.historyCommitIdentity(context.Background(), repo, selected)
	if err != nil || oid != selected || !git.runner.RunGit(repo, "merge-base", "--is-ancestor", selected, current).Success {
		return failedOp("Choose an available save from the current branch history.")
	}
	session.RestoreOID = selected
	switch len(parents) {
	case 0:
		empty := git.runner.RunGitWithStdin(repo, "", "mktree")
		if !empty.Success {
			return failedOp(reviewUnreadable)
		}
		session.RestoreParent = strings.TrimSpace(empty.Stdout)
	case 1:
		session.RestoreParent = parents[0]
	default:
		return failedOp("This save combined two histories. Choose an earlier individual save to restore.")
	}
	prepared, err := session.prepareChanges(s.git)
	if err != nil {
		return failedOp(err.Error())
	}
	if prepared.Tree == prepared.TargetTree && len(prepared.Stages) == 0 {
		return successOp("These changes are already undone. Your project is unchanged.")
	}
	if err := s.captureDraft(&session, prepared); err != nil {
		return failedOp(err.Error())
	}
	if err := s.store.save(session); err != nil {
		return failedOp(reviewUnreadable)
	}
	s.emit(session)
	return successOp("Review the changes before saving the restore.")
}

func (session integrationSession) prepareChanges(git *CommandRunner) (*preparedMerge, error) {
	if !session.isRestore() {
		return prepareSyncMerge(git, session.OpenProjectPath, session.SourceOID, session.RemoteDestinationOID)
	}
	prepared, err := prepareTree(git, session.OpenProjectPath, session.SourceOID, session.RestoreParent, session.RestoreOID)
	if err != nil || prepared.HasPathConflicts {
		return nil, fmt.Errorf("Could not prepare this restore. Check the saved versions and file locations, then try again.")
	}
	return prepared, nil
}

func (s *IntegrationSessionService) captureDraft(session *integrationSession, prepared *preparedMerge) error {
	plan, err := syncPlan(prepared)
	if err != nil {
		return err
	}
	session.Plan = plan
	session.State = integrationStateNeedsDecisions
	if !verifiedReviewOwner(s.git, *session, session.OpenProjectPath) || cleanForReview(s.git, session.OpenProjectPath) != nil {
		return fmt.Errorf(reviewChanged)
	}
	return captureSessionReview(s.git, session, prepared)
}

// A partially applied restore still has its original index and proof of
// both file versions. Once the inverse is staged, reverse that proof before
// writing any original files. A restart can then only continue cancellation.
func (s *IntegrationSessionService) beginRestoreCancellation(session *integrationSession) error {
	if session.restoreOnly() {
		return nil
	}
	session.Review.RestoreOnly = true
	session.Error = ""
	repo := session.OpenProjectPath
	if session.PreparedIndex != "" && reviewIndexDigest(s.git, repo) == session.PreparedIndex {
		if err := s.store.save(*session); err != nil {
			return fmt.Errorf(reviewUnreadable)
		}
		return nil
	}
	tree := localMergeRevision(s.git, repo, session.SourceOID, "tree")
	if tree == "" {
		return fmt.Errorf(reviewUnreadable)
	}
	if err := checkReviewAdditions(s.git, repo, tree); err != nil {
		return err
	}
	return s.checkpointCheckout(session, tree)
}

func (s *IntegrationSessionService) closeRestore(session integrationSession, message string) OperationResult {
	if err := s.store.delete(session.SessionID); err != nil {
		return failedOp("Could not close the restore review. Reopen the project and check its saved history.")
	}
	session.State = integrationStateCancelled
	s.emit(session)
	s.publishMutation(session.OpenProjectPath)
	return successOp(message)
}
