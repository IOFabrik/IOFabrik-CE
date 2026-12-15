package services

import (
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"slices"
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
	pushIdentity      string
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

// Fetching and sharing are transient operations. Record only a draft, an
// apply checkpoint or a saved result. A failed transfer cannot lose a save.
type syncCommand func(...string) CommandResult

func (s *IntegrationSessionService) newSync(repo string, target syncTarget) (integrationSession, error) {
	identity := repositoryLockKey(s.git, repo)
	sessions, err := s.store.list()
	if err != nil {
		return integrationSession{}, fmt.Errorf(reviewUnreadable)
	}
	for _, active := range sessions {
		if active.RepositoryCommonDir == identity && !integrationSessionTerminalStates[active.State] {
			return integrationSession{}, activeReviewError(s.git, active, repo)
		}
	}
	if err := cleanForSync(s.git, repo); err != nil {
		return integrationSession{}, err
	}
	id, err := newIntegrationSessionID()
	if err != nil {
		return integrationSession{}, fmt.Errorf(reviewUnreadable)
	}
	now := time.Now().Unix()
	return integrationSession{
		SessionID:             id,
		RepositoryCommonDir:   identity,
		OpenProjectPath:       repo,
		WorktreeID:            reviewWorktreeID(s.git, repo),
		OperationKind:         "merge",
		UpdateKind:            integrationUpdateKindDefaultSync,
		SourceRef:             target.sourceRef,
		SourceOID:             target.sourceOID,
		FeatureOIDBeforeMerge: target.sourceOID,
		DestinationRef:        target.pullRef,
		UpstreamRemote:        target.pullRemoteName,
		RemoteDestinationRef:  target.remoteTrackingRef,
		RemoteName:            target.pushRemoteName,
		ShareRef:              target.shareRef,
		PushIdentity:          target.pushIdentity,
		Generation:            uint64(now),
		CreatedAt:             now,
		UpdatedAt:             now,
	}, nil
}

func (s *IntegrationSessionService) syncProject(repo string, prune, tags bool, branch string, confirmed bool, run syncCommand) SyncResult {
	release := sharedRepositoryCoordinator.lockRepo(repo)
	defer release()
	target, err := resolveSyncTarget(s.git, repo)
	if err != nil {
		return failedSync(err.Error())
	}
	// A checkout or default-branch change can occur while the user is
	// answering the confirmation prompt. Never transfer a different branch.
	if target.sourceRef != "refs/heads/"+branch || !confirmed && requiresSyncConfirmation(s.git, repo, branch) {
		return failedSync("The branch or its settings changed. Refresh the project and start Sync again.")
	}
	session, err := s.newSync(repo, target)
	if err != nil {
		return failedSync(err.Error())
	}
	if target.pullRef == "" {
		session.FeatureOIDAfterMerge = target.sourceOID
	} else {
		args := []string{"fetch", "--progress", "--no-recurse-submodules", "--refmap="}
		if prune {
			args = append(args, "--prune")
		}
		if tags {
			args = append(args, "--tags")
		}
		args = append(args, "--", target.pullRemoteName, "+"+target.pullRef+":"+target.remoteTrackingRef)
		if !run(args...).Success {
			return failedSync("Could not check for shared changes. Check your connection and access, then try Sync again.")
		}
		current, err := resolveSyncTarget(s.git, repo)
		if err != nil || current != target || cleanForSync(s.git, repo) != nil {
			return failedSync(reviewChanged)
		}
		incoming, ok := s.revision(repo, target.remoteTrackingRef)
		if !ok {
			return failedSync(reviewUnreadable)
		}
		session.DestinationOID, session.RemoteDestinationOID = incoming, incoming
		pause, err := s.prepareSync(&session, run)
		if err != nil {
			return failedSync(err.Error())
		}
		if pause {
			return SyncResult{Outcome: syncOutcomeNeedsDecisions, Message: s.snapshot(session).Message}
		}
	}
	result := s.shareLocked(session, run)
	if !result.Success {
		return failedSync(result.Error)
	}
	return SyncResult{Success: true, Outcome: syncOutcomeSynced, Message: result.Message}
}

func mergeOptionsKey(ref string) string {
	return "branch." + strings.TrimPrefix(ref, "refs/heads/") + ".mergeOptions"
}

// Pull forwards branch merge options to Git's merge command. Replace them
// so an automatic update cannot squash history or overwrite ignored work.
func fastForwardPullArgs(git *CommandRunner, repo string) ([]string, error) {
	if err := cleanForSync(git, repo); err != nil {
		return nil, err
	}
	head := git.RunGit(repo, "symbolic-ref", "--quiet", "HEAD")
	ref := strings.TrimSpace(head.Stdout)
	if !head.Success || !strings.HasPrefix(ref, "refs/heads/") {
		return nil, fmt.Errorf("Switch to a branch before updating.")
	}
	remote, _, ok := configuredBranchUpstream(git, repo, strings.TrimPrefix(ref, "refs/heads/"))
	if !ok || remote == "" || remote == "." {
		return nil, fmt.Errorf("Check this branch's connection in Repository Settings before updating.")
	}
	if err := checkSyncTrackingRefs(git, repo, remote); err != nil {
		return nil, err
	}
	return []string{"-c", mergeOptionsKey(ref) + "=--no-overwrite-ignore", "pull", "--ff-only", "--no-rebase", "--no-autostash", "--no-recurse-submodules"}, nil
}

func (s *IntegrationSessionService) prepareSync(session *integrationSession, run syncCommand) (bool, error) {
	repo, local, upstream := session.OpenProjectPath, session.SourceOID, session.RemoteDestinationOID
	base := s.git.RunGit(repo, "merge-base", "--all", local, upstream)
	if !base.Success || len(strings.Fields(base.Stdout)) != 1 {
		return false, fmt.Errorf("These branches need one common starting point. Check their history before syncing.")
	}
	switch strings.TrimSpace(base.Stdout) {
	case upstream:
		session.FeatureOIDAfterMerge = local
	case local:
		// A fast-forward cannot leave a conflicted index. Pin the exact tip
		// before moving the branch so a restart can recognize the result.
		session.Plan = &syncPreparation{FastForward: true}
		session.State = integrationStateApplying
		if err := s.store.save(*session); err != nil {
			return false, fmt.Errorf(reviewUnreadable)
		}
		if validateReviewOrigin(s.git, *session) != nil || cleanForSync(s.git, repo) != nil ||
			!run("-c", mergeOptionsKey(session.SourceRef)+"=", "merge", "--ff-only", "--no-autostash", "--no-overwrite-ignore", "--no-edit", upstream).Success {
			// A refused fast-forward has no file choices. Retire only a
			// verified no-op so the user can fix the obstruction and retry.
			if validateReviewOrigin(s.git, *session) == nil && cleanForSync(s.git, repo) == nil {
				if err := s.store.delete(session.SessionID); err != nil {
					return false, fmt.Errorf(reviewUnreadable)
				}
			}
			return false, fmt.Errorf("Could not update the project. Check your files and reopen Sync.")
		}
		if after, ok := s.revision(repo, "HEAD"); !ok || after != upstream {
			return false, fmt.Errorf(reviewChanged)
		}
		session.FeatureOIDAfterMerge = upstream
	default:
		plan, err := prepareIsolatedMerge(s.git, repo, local, upstream)
		if err != nil {
			return false, err
		}
		session.Plan = plan
		session.State = integrationStateNeedsDecisions
		if cleanForSync(s.git, repo) != nil {
			return false, fmt.Errorf(reviewChanged)
		}
		if err := captureSessionReview(s.git, session); err != nil {
			return false, err
		}
		options := s.git.RunGit(repo, "config", "--get", mergeOptionsKey(session.SourceRef))
		if len(plan.Stages) > 0 || slices.Contains(strings.Fields(options.Stdout), "--no-commit") {
			if err := s.store.save(*session); err != nil {
				return false, fmt.Errorf(reviewUnreadable)
			}
			s.emit(*session)
			return true, nil
		}
		// A clean result needs no review. Apply the same checked tree and
		// use the same local save and publication paths as an explicit Sync.
		if saved := s.finishLocked(*session, nil, true); !saved.Success {
			return false, fmt.Errorf("%s", saved.Error)
		}
		*session, err = s.store.load(session.SessionID)
		if err != nil {
			return false, fmt.Errorf(reviewUnreadable)
		}
		run("hook", "run", "--ignore-missing", "post-merge", "--", "0")
		return false, nil
	}
	session.ResultOID = session.FeatureOIDAfterMerge
	if err := s.transition(session, integrationStateUpdated, ""); err != nil {
		return false, fmt.Errorf(reviewUnreadable)
	}
	return false, nil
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
	var ok bool
	target.pullRemoteName, target.pullRef, ok = configuredBranchUpstream(runner, repoPath, branch)
	if target.sourceOID == "" || !ok || target.pullRemoteName == "." {
		return target, fmt.Errorf("The branch's Sync connection could not be read. Check Repository Settings and try again.")
	}
	first := target.pullRef == ""
	target.pushRemoteName, target.shareRef = resolvePublicationTarget(runner, repoPath, target.sourceRef, first)
	if target.pushRemoteName == "" || first && target.shareRef != target.sourceRef {
		return target, fmt.Errorf("The branch's sharing destination could not be determined. Check its sharing settings before syncing.")
	}
	if err := checkSyncTrackingRefs(runner, repoPath, target.pullRemoteName, target.pushRemoteName); err != nil {
		return target, err
	}
	target.pushIdentity = syncPushIdentity(runner, repoPath, target.pushRemoteName)
	if target.pushIdentity == "" {
		return target, fmt.Errorf("Check this branch's sharing destination before syncing.")
	}
	if first {
		return target, nil
	}
	target.remoteTrackingRef = strings.TrimSpace(runner.RunGit(repoPath, "for-each-ref", "--format=%(upstream)", target.sourceRef).Stdout)
	if target.remoteTrackingRef == "" {
		// A custom fetch mapping may already use origin/<branch> for another
		// branch. Keep the fetched commit available for recovery in a private ref.
		key := sha256.Sum256([]byte(target.pullRemoteName + "\x00" + target.pullRef))
		target.remoteTrackingRef = fmt.Sprintf("refs/iofabrik/sync/%x", key)
	} else if !strings.HasPrefix(target.remoteTrackingRef, "refs/remotes/") || strings.ContainsAny(target.remoteTrackingRef, "\r\n") {
		return target, fmt.Errorf("Check the remote branch in Repository Settings before syncing.")
	}
	// A narrow clone uses a private ref outside refs/remotes. A dangling
	// symbolic ref also escapes for-each-ref. Check the exact fetch target.
	if alias := runner.RunGit(repoPath, "symbolic-ref", "--quiet", target.remoteTrackingRef); alias.ExitCode != 1 {
		return target, fmt.Errorf("This connection could change another branch. Check the remote settings before syncing.")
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
	if len(mergeHeads) != 1 {
		return session, false, fmt.Errorf("the pull did not leave one compatible merge")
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
	if len(entries) == 0 {
		session.State = integrationStateReady
	}
	session.Error = ""
	session.UpdatedAt = time.Now().Unix()
	return session, true, nil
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

// Git can also update local tracking refs on push. Refuse mappings or
// symbolic refs that would let either transfer move an unrelated local branch.
func checkSyncTrackingRefs(git *CommandRunner, repo string, remotes ...string) error {
	unsafe := fmt.Errorf("This connection could change another branch. Check the remote settings before syncing.")
	for i, remote := range remotes {
		if remote == "" || slices.Contains(remotes[:i], remote) {
			continue
		}
		mappings := git.RunGit(repo, "config", "--null", "--get-all", "remote."+remote+".fetch")
		if !mappings.Success && mappings.ExitCode != 1 {
			return unsafe
		}
		for _, spec := range strings.Split(mappings.Stdout, "\x00") {
			_, dest, _ := strings.Cut(spec, ":")
			if dest != "" && !strings.HasPrefix(dest, "refs/remotes/") {
				return unsafe
			}
		}
	}
	aliases := git.RunGit(repo, "for-each-ref", "--format=%(symref)", "refs/remotes/")
	if !aliases.Success {
		return unsafe
	}
	for _, ref := range strings.Fields(aliases.Stdout) {
		if !strings.HasPrefix(ref, "refs/remotes/") {
			return unsafe
		}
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
		target.remoteTrackingRef != session.RemoteDestinationRef || target.pushIdentity != session.PushIdentity ||
		session.UpstreamRemote != "" && (target.pullRemoteName != session.UpstreamRemote || target.pullRef != session.DestinationRef) {
		return fmt.Errorf("The branch, saved work, or sharing destination changed. Choose Keep local, then start a new Sync.")
	}
	return nil
}
