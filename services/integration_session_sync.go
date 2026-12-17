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

// Only the checked-out branch and a remote branch with the same name can
// participate in Sync. Never persist URLs, which may contain credentials.
type syncTarget struct {
	sourceRef, sourceOID                string
	remote, endpoint, remoteTrackingRef string
	worktreeID, address                 string
	first                               bool
}

type SyncPreview struct {
	Branch               string `json:"branch"`
	Destination          string `json:"destination"`
	FirstPublish         bool   `json:"firstPublish"`
	RequiresConfirmation bool   `json:"requiresConfirmation"`
	Revision             string `json:"revision"`
	Error                string `json:"error"`
}

// PrepareSync reads only local state. Bind the prompt to this working copy,
// saved revision, connection and operation, without retaining a pending task.
func (s *IntegrationSessionService) PrepareSync(repo string) SyncPreview {
	if err := cleanForReview(s.git, repo); err != nil {
		return SyncPreview{Error: err.Error()}
	}
	target, err := resolveSyncTarget(s.git, repo)
	if err != nil {
		return SyncPreview{Error: err.Error()}
	}
	branch := strings.TrimPrefix(target.sourceRef, "refs/heads/")
	return SyncPreview{
		Branch: branch, Destination: target.remote + "/" + branch, FirstPublish: target.first,
		RequiresConfirmation: target.first || requiresSyncConfirmation(s.git, repo, branch),
		Revision:             target.revision(),
	}
}

func (t syncTarget) revision() string {
	data := strings.Join([]string{t.worktreeID, t.sourceRef, t.sourceOID, t.remote, t.endpoint, t.remoteTrackingRef}, "\x00")
	return fmt.Sprintf("%x", sha256.Sum256([]byte(data)))
}

func requiresSyncConfirmation(runner *CommandRunner, repoPath, branch string) bool {
	settings := NewRepositorySettingsService()
	settings.runner = runner
	identity := settings.GetProjectDefaultBranch(repoPath)
	return identity.Identity != ProjectDefaultKnown || identity.EffectiveBranch == branch
}

// Pass the checked address only to the command that uses it. No URL is
// written to the session, even if it includes credentials.
type syncCommand func(syncTarget, ...string) CommandResult

func (s *IntegrationSessionService) newReview(repo, kind, branch, tip, worktree string) (integrationSession, error) {
	identity, err := repositoryIdentity(s.git, repo)
	if err != nil {
		return integrationSession{}, fmt.Errorf(reviewUnreadable)
	}
	if err := cleanForReview(s.git, repo); err != nil {
		return integrationSession{}, err
	}
	id, err := newIntegrationSessionID()
	if err != nil {
		return integrationSession{}, fmt.Errorf(reviewUnreadable)
	}
	now := time.Now().Unix()
	return integrationSession{
		SessionID:           id,
		RepositoryCommonDir: identity,
		OpenProjectPath:     repo,
		WorktreeID:          worktree,
		UpdateKind:          kind,
		SourceRef:           branch,
		SourceOID:           tip,
		Generation:          uint64(now),
		CreatedAt:           now,
		UpdatedAt:           now,
	}, nil
}

func (s *IntegrationSessionService) syncProject(repo, revision string, confirmed bool, run syncCommand) SyncResult {
	release := sharedRepositoryCoordinator.lockRepo(repo)
	defer release()
	unlock, err := s.beginProjectWrite(repo)
	if err != nil {
		return failedSync(err.Error())
	}
	defer unlock()
	target, err := resolveSyncTarget(s.git, repo)
	if err != nil {
		return failedSync(err.Error())
	}
	// A checkout or default-branch change can occur while the user is
	// answering the confirmation prompt. Never transfer a different branch.
	if target.revision() != revision || !confirmed && (target.first || requiresSyncConfirmation(s.git, repo, strings.TrimPrefix(target.sourceRef, "refs/heads/"))) {
		return failedSync("The branch or its settings changed. Refresh the project and start Sync again.")
	}
	session, err := s.newReview(repo, integrationUpdateKindDefaultSync, target.sourceRef, target.sourceOID, target.worktreeID)
	session.RemoteDestinationRef, session.RemoteName, session.PushIdentity = target.remoteTrackingRef, target.remote, target.endpoint
	if err != nil {
		return failedSync(err.Error())
	}
	if target.first {
		session.FeatureOIDAfterMerge = target.sourceOID
	} else {
		// FETCH_HEAD is shared with every fetch in this checkout, including
		// ones started outside IOFabrik. Read only this operation's result.
		fetched := "refs/iofabrik/sync/" + session.SessionID
		defer s.git.RunGit(repo, "update-ref", "--no-deref", "-d", fetched)
		args := []string{"fetch", "--progress", "--no-recurse-submodules", "--no-tags", "--no-prune", "--refmap=",
			"--no-write-fetch-head", "--", target.remote, target.sourceRef + ":" + fetched}
		if !run(target, args...).Success {
			return failedSync("Could not check for shared changes. Check your connection and access, then try Sync again.")
		}
		current, err := resolveSyncTarget(s.git, repo)
		if err != nil || current != target || cleanForReview(s.git, repo) != nil {
			return failedSync(reviewChanged)
		}
		incoming, ok := s.revision(repo, fetched)
		if !ok {
			return failedSync(reviewUnreadable)
		}
		// Keep the last known shared revision until the server proves a
		// fast-forward. A rewrite must not become normal on the next Sync.
		old := s.git.RunGit(repo, "show-ref", "--verify", "--hash", target.remoteTrackingRef)
		before := strings.TrimSpace(old.Stdout)
		if old.Success {
			if !s.git.RunGit(repo, "--no-replace-objects", "merge-base", "--is-ancestor", before, incoming).Success {
				return failedSync("Shared history changed. Check this branch with your team before syncing again.")
			}
		} else if s.git.RunGit(repo, "show-ref", "--verify", "--quiet", target.remoteTrackingRef).ExitCode != 1 {
			return failedSync(reviewUnreadable)
		}
		if !s.git.RunGit(repo, "update-ref", "--no-deref", target.remoteTrackingRef, incoming, before).Success {
			return failedSync(reviewChanged)
		}
		session.RemoteDestinationOID = incoming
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

func (s *IntegrationSessionService) prepareSync(session *integrationSession, run syncCommand) (bool, error) {
	repo, local, upstream := session.OpenProjectPath, session.SourceOID, session.RemoteDestinationOID
	base := s.git.RunGit(repo, "merge-base", "--all", local, upstream)
	if !base.Success || len(strings.Fields(base.Stdout)) != 1 {
		return false, fmt.Errorf("These branches need one common starting point. Check their history before starting a review.")
	}
	switch strings.TrimSpace(base.Stdout) {
	case upstream:
		session.FeatureOIDAfterMerge = local
	case local:
		// Git can install some or all of the incoming files before the
		// branch transaction fails. Keep the same checkout proof as a merge.
		tree := localMergeRevision(s.git, repo, upstream, "tree")
		if tree == "" {
			return false, fmt.Errorf(reviewUnreadable)
		}
		current, currentOK := readLocalMergeTree(s.git, repo, local)
		incoming, incomingOK := readLocalMergeTree(s.git, repo, tree)
		if !currentOK || !incomingOK {
			return false, fmt.Errorf(reviewUnreadable)
		}
		if validateControllerPaths(current, incoming) != nil {
			return false, fmt.Errorf(syncLocations)
		}
		if err := checkReviewCheckout(s.git, repo, tree); err != nil {
			return false, err
		}
		files, err := pendingReviewFiles(s.git, repo, tree)
		if err != nil {
			return false, err
		}
		session.PreparedIndex = reviewIndexDigest(s.git, repo)
		if session.PreparedIndex == "" || validateReviewOrigin(s.git, *session) != nil || cleanForReview(s.git, repo) != nil {
			return false, fmt.Errorf(reviewChanged)
		}
		session.PreparedTree, session.PreparedFiles = tree, files
		session.Plan = &syncPreparation{FastForward: true}
		session.State = integrationStateApplying
		if err := s.store.save(*session); err != nil {
			return false, fmt.Errorf(reviewUnreadable)
		}
		if validateReviewOrigin(s.git, *session) != nil || validateSyncUpstream(s.git, *session) != nil || cleanForReview(s.git, repo) != nil ||
			!run(syncTarget{}, "-c", mergeOptionsKey(session.SourceRef)+"=", "merge", "--ff-only", "--no-autostash", "--no-overwrite-ignore", "--no-edit", upstream).Success {
			// A refused fast-forward has no file choices. Retire only a
			// verified no-op so the user can fix the obstruction and retry.
			if validateReviewOrigin(s.git, *session) == nil && cleanForReview(s.git, repo) == nil {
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
		session.PreparedIndex, session.PreparedFiles = "", nil
	default:
		prepared, err := prepareSyncMerge(s.git, repo, local, upstream)
		if err != nil {
			return false, err
		}
		if err := s.captureDraft(session, prepared); err != nil {
			return false, err
		}
		options := s.git.RunGit(repo, "config", "--get", mergeOptionsKey(session.SourceRef))
		if len(session.Plan.Stages) > 0 || slices.Contains(strings.Fields(options.Stdout), "--no-commit") {
			if err := s.store.save(*session); err != nil {
				return false, fmt.Errorf(reviewUnreadable)
			}
			s.emit(*session)
			return true, nil
		}
		// A clean result needs no review. Apply the same checked tree and
		// use the same local save and publication paths as an explicit Sync.
		if saved := s.finishLocked(*session, nil); !saved.Success {
			return false, fmt.Errorf("%s", saved.Error)
		}
		*session, err = s.store.load(session.SessionID)
		if err != nil {
			return false, fmt.Errorf(reviewUnreadable)
		}
		run(syncTarget{}, "hook", "run", "--ignore-missing", "post-merge", "--", "0")
		return false, nil
	}
	if err := s.transition(session, integrationStateUpdated, ""); err != nil {
		return false, fmt.Errorf(reviewUnreadable)
	}
	return false, nil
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

// Both mechanisms can make unrelated saved commits look like ancestors.
func unmodifiedSyncHistory(git *CommandRunner, repo string) bool {
	// A custom namespace bypasses the refs/replace check below and can
	// make Git fast-forward across diverged histories.
	if _, set := os.LookupEnv("GIT_REPLACE_REF_BASE"); set {
		return false
	}
	replacements := git.RunGit(repo, "for-each-ref", "--count=1", "--format=%(refname)", "refs/replace")
	grafts, err := gitAdminPath(git, repo, "info/grafts")
	if !replacements.Success || replacements.Stdout != "" || err != nil {
		return false
	}
	info, err := os.Stat(grafts)
	return os.IsNotExist(err) || err == nil && info.Mode().IsRegular() && info.Size() == 0
}

func cleanForReview(git *CommandRunner, repo string) error {
	if mergeRepositoryOverridden() {
		return fmt.Errorf(reviewEnvironmentError)
	}
	if !unmodifiedSyncHistory(git, repo) {
		return fmt.Errorf("This review needs the original branch history. Check this project for replacement commits or grafts.")
	}
	status := git.RunGit(repo, "status", "--porcelain", "-z", "--untracked-files=normal", "--ignore-submodules=none")
	if status.Success && status.Stdout == "" {
		status = reviewHiddenStatus(&GitService{runner: git.forMergeRead()}, repo, "HEAD")
	}
	if !status.Success || status.Stdout != "" {
		return fmt.Errorf("Save or discard your changes before starting a review.")
	}
	if mergeInProgress(git, repo) || externalOperationInProgress(git, repo) {
		return fmt.Errorf("Finish or cancel the current operation where it was started before starting a review.")
	}
	return nil
}

func (session integrationSession) hasSyncRoute() bool {
	return session.RemoteName != "" && session.PushIdentity != "" &&
		(session.RemoteDestinationOID != "" && session.RemoteDestinationRef != "" || session.connectingFirstPublish())
}

func (session integrationSession) connectingFirstPublish() bool {
	return session.PublicationPending && session.RemoteDestinationRef == "" && session.RemoteDestinationOID == ""
}

func checkSyncShare(git *CommandRunner, session integrationSession) (syncTarget, error) {
	repo := session.OpenProjectPath
	if err := cleanForReview(git, repo); err != nil {
		return syncTarget{}, err
	}
	target, err := resolvePublicationTarget(git, repo, session.connectingFirstPublish())
	if err != nil || target.sourceRef != session.SourceRef || target.sourceOID != session.FeatureOIDAfterMerge ||
		target.worktreeID != session.WorktreeID || target.remote != session.RemoteName ||
		target.endpoint != session.PushIdentity || !session.connectingFirstPublish() && target.remoteTrackingRef != session.RemoteDestinationRef {
		return syncTarget{}, fmt.Errorf("The branch, saved work, or sharing destination changed. Choose Keep local, then start a new Sync.")
	}
	return target, nil
}

const syncDestinationChanged = "The shared branch changed or was removed. Choose Keep local, then start a new Sync."

func (s *IntegrationSessionService) syncPublishedTip(session integrationSession) (string, bool) {
	repo := session.OpenProjectPath
	target, err := checkSyncShare(s.git, session)
	if err != nil {
		return "", false
	}
	remote := s.git.forGitOperation().forSyncTarget(target).RunGit(repo, "ls-remote", "--refs", "--", session.RemoteName, session.SourceRef)
	if !remote.Success || remote.Stdout == "" {
		return "", remote.Success
	}
	oid, ref, ok := strings.Cut(strings.TrimSpace(remote.Stdout), "\t")
	return oid, ok && ref == session.SourceRef
}
