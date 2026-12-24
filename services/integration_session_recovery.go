package services

import (
	"fmt"
	"strings"
)

// Aborting and repeating the same merge can reproduce every stage and byte.
// The original operation file must still be in place, including after restart.
func mergeIdentity(runner gitAdminPathRunner, repo string) (string, error) {
	name, err := gitAdminPath(runner, repo, "MERGE_HEAD")
	if err != nil {
		return "", err
	}
	return operationFileIdentity(name)
}

// Validate the exact merge opened by this Sync before continuing or restoring it.
func validateRecoveryMerge(runner gitAdminPathRunner, session integrationSession) error {
	repo := session.OpenProjectPath
	if session.MergeIdentity != "" {
		if identity, err := mergeIdentity(runner, repo); err != nil || identity != session.MergeIdentity {
			return fmt.Errorf(reviewChanged)
		}
	}
	branch := strings.TrimSpace(runner.RunGit(repo, "symbolic-ref", "--quiet", "HEAD").Stdout)
	head := strings.TrimSpace(runner.RunGit(repo, "rev-parse", "--verify", "HEAD^{commit}").Stdout)
	heads, err := readMergeHeads(runner, repo)
	if err != nil || !strings.HasPrefix(session.SourceRef, "refs/heads/") || branch != session.SourceRef ||
		head == "" || head != session.SourceOID || len(heads) != 1 || heads[0] != session.RemoteDestinationOID {
		return fmt.Errorf("This project no longer matches the interrupted merge. Reopen the original project and check its recovery options.")
	}
	return nil
}

// A successful save and a restart after commit must prove the same result.
func verifiedReviewCommit(git gitAdminPathRunner, session integrationSession, tip string) bool {
	repo := session.OpenProjectPath
	parents := git.RunGit(repo, "rev-list", "--parents", "-n", "1", tip)
	tree := git.RunGit(repo, "rev-parse", "--verify", tip+"^{tree}")
	want := tip + " " + session.SourceOID
	if !session.isRestore() {
		want += " " + session.RemoteDestinationOID
	}
	return parents.Success && strings.TrimSpace(parents.Stdout) == want &&
		tree.Success && strings.TrimSpace(tree.Stdout) == session.PreparedTree
}

// Startup can retire an edited draft or recognize completed work. Never
// start, finish, restore or share a prepared Sync automatically.
func (s *IntegrationSessionService) reconcilePreparedSync(session integrationSession) integrationSession {
	git := s.git
	if session.State == integrationStateUpdated {
		return session
	}
	repo := session.OpenProjectPath
	session.Error = ""
	recoverReviewLock(git, session)
	if session.Cancelling {
		// The pending tree now describes cancellation, never a new save.
		return session
	}
	if session.State == integrationStateApplying {
		branch := git.RunGit(repo, "symbolic-ref", "-q", "HEAD")
		head := git.RunGit(repo, "rev-parse", "--verify", "HEAD^{commit}")
		tip := strings.TrimSpace(head.Stdout)
		if !branch.Success || strings.TrimSpace(branch.Stdout) != session.SourceRef || !head.Success {
			session.Error = reviewChanged
			return session
		}
		if session.Plan.FastForward {
			if tip == session.RemoteDestinationOID {
				session.FeatureOIDAfterMerge, session.State = tip, integrationStateUpdated
				session.PreparedIndex, session.PreparedFiles = "", nil
			} else if err := validateSessionReview(git, session); err != nil {
				session.Error = err.Error()
			}
			return session
		}
		if session.Review == nil || session.PreparedTree == "" {
			session.Error = reviewUnreadable
			return session
		}
		if !session.isRestore() && session.MergeIdentity == "" && mergeInProgress(git, repo) {
			if err := bindPreparedMerge(git, &session); err != nil {
				session.Error = err.Error()
				return session
			}
		}
		if (session.isRestore() || session.MergeIdentity != "") && session.PreparedIndex == "" && !mergeInProgress(git, repo) {
			if verifiedReviewCommit(git, session, tip) {
				_, session.Error = session.saveOutsideACDs()
				session.FeatureOIDAfterMerge, session.State = tip, integrationStateUpdated
				return session
			}
		}
		if session.PreparedIndex != "" && (session.isRestore() && validateReviewOrigin(git, session) == nil || session.MergeIdentity != "" && validateRecoveryMerge(git, session) == nil) {
			// A crash can land after installing the index and before saving
			// its new stamp. Recognize only the selected tree and clean files.
			if tree := git.RunGit(repo, "write-tree"); tree.Success && strings.TrimSpace(tree.Stdout) == session.PreparedTree {
				if stamp, err := reviewRevision(git, repo); err == nil {
					session.PreparedIndex, session.PreparedFiles = "", nil
					session.Review.Revision = stamp
				}
			}
		}
	}
	if err := s.validateLockedReview(session); err == errDraftCleared {
		return integrationSession{}
	} else if err != nil {
		session.Error = err.Error()
	}
	return session
}

// When the original index is still installed, its checkpoint already proves
// both versions of each file. Otherwise record the reverse checkout before
// writing the first original file. A retry may only finish cancellation.
func (s *IntegrationSessionService) beginCheckoutCancellation(session *integrationSession) error {
	if session.Cancelling {
		return nil
	}
	session.Cancelling = true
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
	if err := checkReviewCheckout(s.git, repo, tree); err != nil {
		return err
	}
	return s.checkpointCheckout(session, tree)
}

func (s *IntegrationSessionService) closeLocalReview(session integrationSession, message string) OperationResult {
	if err := s.store.delete(session.SessionID); err != nil {
		return failedOp("Could not close the review. Reopen the project and check its saved history.")
	}
	session.State = integrationStateCancelled
	s.emit(session)
	s.publishMutation(session.OpenProjectPath)
	return successOp(message)
}

// mergeInProgress reports whether the open project is mid-merge, i.e. MERGE_HEAD
// exists.
func mergeInProgress(runner gitAdminPathRunner, repoPath string) bool {
	return runner.RunGit(repoPath, "rev-parse", "--verify", "--quiet", "MERGE_HEAD").Success
}
