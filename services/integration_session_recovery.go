package services

import (
	"fmt"
	"strings"
	"time"
)

func sessionIsMergeRecovery(session integrationSession) bool {
	return session.UpdateKind == integrationKindMergeRecovery
}

func sessionUsesOpenProject(session integrationSession) bool {
	return sessionIsDefaultSync(session) || sessionIsMergeRecovery(session)
}

// Aborting and repeating the same merge can reproduce every stage and byte.
// The original operation file must still be in place, including after restart.
func mergeIdentity(runner gitAdminPathRunner, repo string) (string, error) {
	name, err := gitAdminPath(runner, repo, "MERGE_HEAD")
	if err != nil {
		return "", err
	}
	return operationFileIdentity(name)
}

// validateRecoveryMerge uses the captured revisions, never a newly selected
// destination. In particular, the receiving branch is SourceRef in old Update
// records. Do not let recovery resolve or abort a different merge.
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
		head == "" || head != session.FeatureOIDBeforeMerge || len(heads) != 1 || heads[0] != session.RemoteDestinationOID {
		return fmt.Errorf("This project no longer matches the interrupted merge. Reopen the original project and check its recovery options.")
	}
	return nil
}

// reconcileMergeRecovery reads only Git state. Even a fully staged merge waits
// for an explicit Finish action; startup never commits the user's decisions.
func reconcileMergeRecovery(runner gitAdminPathRunner, session integrationSession) integrationSession {
	session.Error = ""
	recoverReviewLock(runner, session)
	// A crash can happen after commit but before the completed record is saved.
	// Recognize only the exact captured merge, without publishing or moving refs.
	heads, err := readMergeHeads(runner, session.OpenProjectPath)
	if err == nil && len(heads) == 0 {
		branch := strings.TrimSpace(runner.RunGit(session.OpenProjectPath, "symbolic-ref", "--quiet", "HEAD").Stdout)
		parents := strings.Fields(runner.RunGit(session.OpenProjectPath, "rev-list", "--parents", "-n", "1", "HEAD").Stdout)
		// Parentage alone cannot prove who chose the content. The old
		// local-only recovery path never offers to publish a result.
		saved := sessionIsMergeRecovery(session) && session.PreparedTree == ""
		if session.PreparedTree != "" && session.State == integrationStateCommitting {
			saved = strings.TrimSpace(runner.RunGit(session.OpenProjectPath, "rev-parse", "HEAD^{tree}").Stdout) == session.PreparedTree
		}
		if saved && branch == session.SourceRef && len(parents) == 3 && parents[1] == session.FeatureOIDBeforeMerge && parents[2] == session.RemoteDestinationOID {
			session.State, session.FeatureOIDAfterMerge, session.ResultOID = integrationStateCompleted, parents[0], parents[0]
			if sessionIsDefaultSync(session) {
				session.State = integrationStateUpdated
			}
			session.UpdatedAt = time.Now().Unix()
			return session
		}
	}
	if err := validateRecoveryMerge(runner, session); err != nil {
		session.State, session.Error = integrationStateFailed, err.Error()
	} else if entries := runner.RunGit(session.OpenProjectPath, "ls-files", "--unmerged", "-z"); !entries.Success {
		session.State = integrationStateFailed
		session.Error = "Couldn't read the remaining file decisions. Close and reopen the project, then try again."
	} else if entries.Stdout != "" {
		session.State = integrationStateNeedsDecisions
	} else {
		session.State = integrationStateReady
	}
	if session.State != integrationStateFailed {
		if session.PreparedTree != "" && session.Review != nil {
			// An unchanged draft needs no restore. A completed installation
			// needs only the commit. A pending checkout is verified separately.
			if stamp, err := reviewRevision(runner, session.OpenProjectPath); err == nil {
				if session.State == integrationStateReady {
					tree := runner.RunGit(session.OpenProjectPath, "write-tree")
					if tree.Success && strings.TrimSpace(tree.Stdout) == session.PreparedTree {
						session.Review.Revision = stamp
						session.PreparedIndex, session.PreparedFiles = "", nil
					}
				} else if stamp == session.Review.Revision {
					session.PreparedTree, session.PreparedIndex, session.PreparedFiles = "", "", nil
				}
			}
		}
		if git, ok := runner.(*CommandRunner); ok {
			if err := captureSessionReview(git, &session); err != nil {
				session.State = integrationStateFailed
				session.Error = err.Error()
			}
		}
	}
	session.UpdatedAt = time.Now().Unix()
	return session
}

func recoveryMessage(state string) string {
	switch state {
	case integrationStateNeedsDecisions:
		return "Finish the remaining file decisions for the interrupted merge. Choose Finish merge to save it on this computer."
	case integrationStateReady:
		return "Your file decisions are ready. Choose Finish merge to save the result on this computer."
	case integrationStateCommitting:
		return "Saving the recovered merge. Keep this project open until it finishes."
	case integrationStateCompleted:
		return "The recovered merge is saved on this computer. Use Sync when you are ready to share it."
	default:
		return "The interrupted merge needs attention. Review the project before continuing."
	}
}

// Startup only recognizes completed work. Never start, finish, restore or
// share a prepared Sync automatically.
func reconcilePreparedSync(git gitAdminPathRunner, session integrationSession) integrationSession {
	if session.State == integrationStateUpdated {
		return session
	}
	repo := session.OpenProjectPath
	session.Error = ""
	recoverReviewLock(git, session)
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
				session.FeatureOIDAfterMerge, session.ResultOID, session.State = tip, tip, integrationStateUpdated
			} else {
				session.Error = "Sync stopped before the update finished. Check your files and close this review before starting a new Sync."
			}
			return session
		}
		if session.Review == nil || session.PreparedTree == "" {
			session.Error = reviewUnreadable
			return session
		}
		if session.MergeIdentity == "" && mergeInProgress(git, repo) {
			if err := bindPreparedMerge(git, &session); err != nil {
				session.Error = err.Error()
				return session
			}
		}
		if session.MergeIdentity != "" && session.PreparedIndex == "" && !mergeInProgress(git, repo) {
			parents := git.RunGit(repo, "rev-list", "--parents", "-n", "1", tip)
			tree := git.RunGit(repo, "rev-parse", tip+"^{tree}")
			if parents.Success && strings.TrimSpace(parents.Stdout) == tip+" "+session.SourceOID+" "+session.RemoteDestinationOID &&
				tree.Success && strings.TrimSpace(tree.Stdout) == session.PreparedTree {
				session.FeatureOIDAfterMerge, session.ResultOID, session.State = tip, tip, integrationStateUpdated
				return session
			}
		}
		if session.MergeIdentity != "" && session.PreparedIndex != "" && validateRecoveryMerge(git, session) == nil {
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
	if err := validateSessionReview(git, session); err != nil {
		session.Error = err.Error()
	}
	return session
}
