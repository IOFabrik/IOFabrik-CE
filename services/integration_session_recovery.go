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

// validateRecoveryMerge uses the captured revisions, never a newly selected
// destination. In particular, the receiving branch is SourceRef in old Update
// records. Do not let recovery resolve or abort a different merge.
func validateRecoveryMerge(runner gitAdminPathRunner, session integrationSession) error {
	repo := session.OpenProjectPath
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
	// A crash can happen after commit but before the completed record is saved.
	// Recognize only the exact captured merge, without publishing or moving refs.
	heads, err := readMergeHeads(runner, session.OpenProjectPath)
	if err == nil && len(heads) == 0 {
		branch := strings.TrimSpace(runner.RunGit(session.OpenProjectPath, "symbolic-ref", "--quiet", "HEAD").Stdout)
		parents := strings.Fields(runner.RunGit(session.OpenProjectPath, "rev-list", "--parents", "-n", "1", "HEAD").Stdout)
		if branch == session.SourceRef && len(parents) == 3 && parents[1] == session.FeatureOIDBeforeMerge && parents[2] == session.RemoteDestinationOID {
			session.State, session.FeatureOIDAfterMerge, session.ResultOID = integrationStateCompleted, parents[0], parents[0]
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
	session.UpdatedAt = time.Now().Unix()
	return session
}

func (s *IntegrationSessionService) finishMergeRecovery(sessionID string) OperationResult {
	session, err := s.store.load(sessionID)
	if err != nil {
		return failedOp("This review is no longer available. Refresh the project and check its status.")
	}
	release := sharedRepositoryCoordinator.lockRepo(session.OpenProjectPath)
	defer release()
	session, err = s.store.load(sessionID)
	if err != nil || !sessionIsMergeRecovery(session) {
		return failedOp("This review is no longer available. Refresh the project and check its status.")
	}
	if session.State != integrationStateReady && session.State != integrationStateFailed {
		return failedOp("Finish the remaining file decisions before saving this merge.")
	}
	if err := s.completeOpenProjectMerge(&session); err != nil {
		session.State, session.Error = integrationStateFailed, err.Error()
	}
	if err := s.store.save(session); err != nil {
		return failedOp("Couldn't save the recovery status. Close and reopen the project before continuing.")
	}
	s.publishMutation(session.OpenProjectPath)
	s.emit(session)
	if session.Error != "" {
		return failedOp(session.Error)
	}
	return successOp("The recovered merge is saved on this computer. Use Sync when you are ready to share it.")
}

func recoveryMessage(state string) string {
	switch state {
	case integrationStateNeedsDecisions:
		return "Finish the remaining file decisions for the interrupted merge. The result will be saved on this computer."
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
