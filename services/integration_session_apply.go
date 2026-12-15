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

// Build the complete result against a private copy of the real index. Clean
// merges and resolutions staged in a previous build survive byte for byte.
func (s *IntegrationSessionService) prepareReviewTree(session integrationSession) (string, error) {
	repo := session.OpenProjectPath
	in, err := readReviewInputs(s.git, session)
	if err != nil {
		return "", err
	}
	chosen := make(map[string]int)
	for _, file := range session.Review.Files {
		if !file.Conflicted {
			continue
		}
		side := 1
		version := file.Current
		switch file.Choice {
		case "current":
		case "incoming":
			side = 2
			version = file.Incoming
		default:
			return "", fmt.Errorf("Choose a version for every conflicted file before saving.")
		}
		verified := in.version(file.Path, side, true)
		if version.Mode == "" { // A choice saved before reviews included file modes.
			version.Mode = verified.Mode
		}
		if version.State == "unavailable" || version != verified {
			return "", fmt.Errorf("A chosen version is unavailable. Reopen the review and check the file.")
		}
		chosen[file.Path] = side
	}
	index, err := gitAdminPath(s.git, repo, "index")
	if err != nil {
		return "", fmt.Errorf(reviewUnreadable)
	}
	draft, cleanup, err := reviewIndex(s.git, index)
	if err != nil {
		return "", err
	}
	defer cleanup()
	if session.Plan != nil {
		// Reproduce the pinned result, including after unreachable objects
		// were collected while a review was closed.
		plan, err := prepareIsolatedMerge(s.git, repo, session.SourceOID, session.RemoteDestinationOID)
		if err != nil || plan.Tree != session.Plan.Tree || !slices.Equal(plan.Stages, session.Plan.Stages) || !draft.RunGit(repo, "read-tree", plan.Tree).Success {
			return "", fmt.Errorf(reviewChanged)
		}
	}
	tracked := draft.RunGit(repo, "ls-files", "-z")
	if !tracked.Success {
		return "", fmt.Errorf(reviewUnreadable)
	}
	paths := map[string]bool{}
	for _, name := range strings.Split(tracked.Stdout, "\x00") {
		if chosen[reviewOwner(name, in.owners)] != 0 {
			paths[name] = true
		}
	}
	for i := 1; i <= 2; i++ {
		for name := range in.trees[i].files {
			if chosen[reviewOwner(name, in.owners)] == i && !paths[name] {
				paths[name] = true
			}
		}
	}
	var entries strings.Builder
	for name := range paths {
		side := chosen[reviewOwner(name, in.owners)]
		tree, source := in.trees[side], name
		if paths, renamed := in.renames[name]; renamed {
			source = paths[side]
		}
		version := tree.objects[source]
		mode := tree.files[source].Mode
		if version == "" && mode != "" || mode != "" && mode != "100644" && mode != "100755" {
			return "", fmt.Errorf(reviewUnreadable)
		}
		fmt.Fprintf(&entries, "0 %s\t%s\x00", strings.Repeat("0", len(session.SourceOID)), name)
		if version != "" {
			fmt.Fprintf(&entries, "%s %s\t%s\x00", mode, version, name)
		}
	}
	if entries.Len() > 0 && !draft.RunGitWithStdin(repo, entries.String(), "update-index", "-z", "--index-info").Success {
		return "", fmt.Errorf(reviewUnreadable)
	}
	tree := draft.RunGit(repo, "write-tree")
	if !tree.Success {
		return "", fmt.Errorf("Some files are still unresolved. Check your choices before saving.")
	}
	result := strings.TrimSpace(tree.Stdout)
	if err := checkReviewAdditions(s.git, repo, result); err != nil {
		return "", err
	}
	return result, nil
}

// read-tree can overwrite ignored files. Compare the destination with the
// current index, then check every incoming path and its parent directories.
func checkReviewAdditions(git gitAdminPathRunner, repo, tree string) error {
	// The comparison runs from the destination to the current index, so A
	// paths will disappear and D paths will be checked out.
	diff := git.RunGit(repo, "diff", "--cached", "--no-ext-diff", "--no-renames", "--name-status", "--diff-filter=ADU", "-z", tree, "--")
	if !diff.Success {
		return fmt.Errorf(reviewUnreadable)
	}
	removed := map[string]bool{}
	var added []string
	for fields := diff.Stdout; fields != ""; {
		status, rest, ok := strings.Cut(fields, "\x00")
		name, remaining, complete := strings.Cut(rest, "\x00")
		file := filepath.FromSlash(name)
		if !ok || !complete || !filepath.IsLocal(file) {
			return fmt.Errorf(reviewUnreadable)
		}
		switch status {
		case "A":
			removed[file] = true
		case "D":
			added = append(added, file)
		case "U":
			// Abort also restores unresolved entries. A folder here
			// may contain ignored work that is absent from Git status.
			info, err := os.Lstat(filepath.Join(repo, file))
			if !os.IsNotExist(err) && (err != nil || !info.Mode().IsRegular()) {
				return fmt.Errorf(reviewChanged)
			}
		}
		fields = remaining
	}
	blocked := fmt.Errorf("A file in this project would be overwritten. Move the local file to a safe place before trying again.")
	for _, file := range added {
		for part := file; part != "."; part = filepath.Dir(part) {
			info, err := os.Lstat(filepath.Join(repo, part))
			if comparisonPathAbsent(err) {
				continue
			}
			if err != nil {
				return blocked
			}
			if part != file {
				if info.IsDir() || info.Mode().IsRegular() && removed[part] {
					continue
				}
				return blocked
			}
			// A tracked folder may become a file, but only if every file
			// below it is tracked and scheduled for removal, including ignored work.
			if !info.IsDir() {
				return blocked
			}
			if err := filepath.WalkDir(filepath.Join(repo, file), func(name string, entry os.DirEntry, err error) error {
				if err != nil {
					return blocked
				}
				rel, err := filepath.Rel(repo, name)
				if err != nil || !entry.IsDir() && !removed[rel] {
					return blocked
				}
				return nil
			}); err != nil {
				return blocked
			}
		}
	}
	return nil
}

func reviewIndex(git *CommandRunner, index string) (*CommandRunner, func(), error) {
	data, err := os.ReadFile(index)
	if err != nil {
		return nil, nil, fmt.Errorf(reviewUnreadable)
	}
	dir, err := os.MkdirTemp(filepath.Dir(index), "iofabrik-review-")
	if err != nil {
		return nil, nil, fmt.Errorf(reviewUnreadable)
	}
	cleanup := func() { _ = os.RemoveAll(dir) }
	draft := *git
	draft.indexFile = filepath.Join(dir, "index")
	if err := os.WriteFile(draft.indexFile, data, 0600); err != nil {
		cleanup()
		return nil, nil, fmt.Errorf(reviewUnreadable)
	}
	return &draft, cleanup, nil
}

func reviewLockMarker(session integrationSession) string {
	return "IOFabrik review " + session.SessionID
}

func removeReviewLock(lock *os.File) {
	info, err := lock.Stat()
	lock.Close()
	if current, statErr := os.Lstat(lock.Name()); err == nil && statErr == nil && os.SameFile(info, current) {
		_ = os.Remove(lock.Name())
	}
}

// A crash releases the OS lock. Only reclaim our own marker for this
// checkpoint, never an index lock belonging to Git or a live writer.
func recoverReviewLock(git gitAdminPathRunner, session integrationSession) {
	if session.PreparedTree == "" {
		return
	}
	name, err := gitAdminPath(git, session.OpenProjectPath, "index.lock")
	if err != nil {
		return
	}
	marker := reviewLockMarker(session)
	if info, err := os.Lstat(name); err != nil || !info.Mode().IsRegular() || info.Size() != int64(len(marker)) {
		return
	}
	lock, err := os.OpenFile(name, os.O_RDWR, 0)
	if err != nil {
		return
	}
	data := make([]byte, len(marker))
	if lockPreviewFile(lock, true, false) == nil {
		if _, err := lock.ReadAt(data, 0); err == nil && string(data) == marker {
			removeReviewLock(lock)
			return
		}
	}
	lock.Close()
}

// After a partial checkout a newly written file is still untracked in
// the original index. Compare it to the selected blob in a private index.
// Never stage the bytes found on disk as the expected contents.
func trackCheckoutAdditions(draft *CommandRunner, session integrationSession) error {
	if session.Plan == nil {
		return nil
	}
	missing := fmt.Sprintf("%x", sha256.Sum256([]byte(missingReviewFile)))
	var paths strings.Builder
	for name, before := range session.PreparedFiles {
		if before != missing {
			continue
		}
		info, err := os.Lstat(filepath.Join(session.OpenProjectPath, filepath.FromSlash(name)))
		if comparisonPathAbsent(err) || err == nil && info.IsDir() {
			continue
		}
		if err != nil || !info.Mode().IsRegular() {
			return fmt.Errorf(reviewChanged)
		}
		paths.WriteString(name)
		paths.WriteByte(0)
	}
	if paths.Len() > 0 && !draft.RunGitWithStdin(session.OpenProjectPath, paths.String(),
		"--literal-pathspecs", "restore", "--staged", "--source="+session.PreparedTree, "--pathspec-from-file=-", "--pathspec-file-nul").Success {
		return fmt.Errorf(reviewChanged)
	}
	return nil
}

// Hold Git's real index lock from the checkpoint recheck through installation.
// Resolve conflict markers only in the private index so a two-tree checkout
// can reject new local edits instead of force-resetting the working copy.
func (s *IntegrationSessionService) applyReviewTree(session integrationSession, destination string) error {
	repo := session.OpenProjectPath
	index, err := gitAdminPath(s.git, repo, "index")
	if err != nil {
		return fmt.Errorf(reviewUnreadable)
	}
	lock, err := os.OpenFile(index+".lock", os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if err != nil {
		return fmt.Errorf("Another operation is using this project. Wait for it to finish and try again.")
	}
	defer removeReviewLock(lock)
	if err := lockPreviewFile(lock, true, false); err != nil {
		return fmt.Errorf(reviewUnreadable)
	}
	if _, err := lock.WriteString(reviewLockMarker(session)); err != nil {
		return fmt.Errorf(reviewUnreadable)
	}
	draft, cleanup, err := reviewIndex(s.git, index)
	if err != nil {
		return err
	}
	defer cleanup()
	if err := validateSessionReview(s.git, session); err != nil {
		return err
	}
	if err := trackCheckoutAdditions(draft, session); err != nil {
		return err
	}
	unresolved := draft.RunGit(repo, "diff", "--name-only", "--no-renames", "--no-ext-diff", "-z")
	if !unresolved.Success || unresolved.Stdout != "" && !draft.RunGitWithStdin(repo, unresolved.Stdout,
		"--literal-pathspecs", "add", "-u", "--pathspec-from-file=-", "--pathspec-file-nul").Success {
		return fmt.Errorf(reviewUnreadable)
	}
	baseline := draft.RunGit(repo, "write-tree")
	if !baseline.Success {
		return fmt.Errorf(reviewUnreadable)
	}
	if err := validateSessionReview(s.git, session); err != nil {
		return err
	}
	if err := checkReviewAdditions(draft, repo, destination); err != nil {
		return err
	}
	if !draft.RunGit(repo, "read-tree", "-m", "-u", strings.TrimSpace(baseline.Stdout), destination).Success ||
		replaceFileAtomic(draft.indexFile, index) != nil {
		return fmt.Errorf("Could not apply the file choices. Check the project and reopen the review.")
	}
	return nil
}

func (s *IntegrationSessionService) finishSessionReview(id string, expectedChoices []string) OperationResult {
	session, err := s.store.load(id)
	if err != nil {
		return failedOp(reviewUnreadable)
	}
	release := sharedRepositoryCoordinator.lockRepo(session.OpenProjectPath)
	defer release()
	session, err = s.store.load(id)
	if err != nil {
		return failedOp(reviewUnreadable)
	}
	return s.finishLocked(session, expectedChoices, false)
}

func (s *IntegrationSessionService) finishLocked(session integrationSession, expectedChoices []string, automatic bool) OperationResult {
	if err := validateSessionReview(s.git, session); err != nil {
		return failedOp(err.Error())
	}
	if session.Plan != nil && session.MergeIdentity != "" {
		if err := validateSyncUpstream(s.git, session); err != nil {
			return failedOp(err.Error())
		}
	}
	if session.Review.Files == nil {
		return failedOp(reviewUnreadable)
	}
	// The conflict list is fixed and ordered for the lifetime of the review.
	// An older window must not commit choices that it never displayed.
	for _, file := range session.Review.Files {
		if !file.Conflicted {
			continue
		}
		if len(expectedChoices) == 0 || expectedChoices[0] != file.Choice {
			return failedOp("The file choices changed. Review them again before saving.")
		}
		expectedChoices = expectedChoices[1:]
	}
	if len(expectedChoices) != 0 {
		return failedOp(reviewChanged)
	}
	repo := session.OpenProjectPath
	if session.PreparedTree == "" {
		tree, err := s.prepareReviewTree(session)
		if err != nil {
			return failedOp(err.Error())
		}
		session.PreparedFiles, err = pendingReviewFiles(s.git, repo, tree)
		if err != nil {
			return failedOp(err.Error())
		}
		session.PreparedIndex = reviewIndexDigest(s.git, repo)
		if session.PreparedIndex == "" || validateSessionReview(s.git, session) != nil {
			return failedOp(reviewChanged)
		}
		session.PreparedTree = tree
		if session.Plan != nil {
			session.State = integrationStateApplying
		}
		if err := s.store.save(session); err != nil {
			return failedOp("Could not save the review. Check local storage and try again.")
		}
	}
	if session.Plan != nil && session.MergeIdentity == "" {
		if err := s.startPreparedMerge(&session); err != nil {
			return failedOp(err.Error())
		}
	}
	if session.PreparedIndex != "" {
		if err := s.applyReviewTree(session, session.PreparedTree); err != nil {
			if stamp, checkErr := reviewRevision(s.git, repo); session.Plan != nil || checkErr != nil || stamp != session.Review.Revision {
				// Keep the evidence for an interrupted checkout and for
				// detecting any additional edits before retry or cancellation.
				return failedOp(err.Error())
			}
			session.PreparedTree, session.PreparedIndex, session.PreparedFiles = "", "", nil
			if err := s.store.save(session); err != nil {
				return failedOp(reviewUnreadable)
			}
			return failedOp(err.Error())
		}
	}
	session.PreparedIndex, session.PreparedFiles = "", nil
	actual := s.git.RunGit(repo, "write-tree")
	if !actual.Success || strings.TrimSpace(actual.Stdout) != session.PreparedTree {
		return failedOp(reviewChanged)
	}
	stamp, err := reviewRevision(s.git, repo)
	if err != nil {
		return failedOp(err.Error())
	}
	session.Review.Revision = stamp
	if session.Plan == nil {
		session.State = integrationStateReady
	}
	session.Error = ""
	// Git skips the automatic merge check for --no-commit. Run it on
	// the installed tree before allowing toolbar Sync to save and share.
	if automatic && !s.git.RunGit(repo, "hook", "run", "--ignore-missing", "pre-merge-commit").Success {
		err = fmt.Errorf("A project check stopped Sync. Review the files and project requirements before saving.")
	} else {
		err = s.completeOpenProjectMerge(&session)
	}
	if err != nil {
		if session.Plan == nil {
			session.State = integrationStateFailed
		}
		session.Error = err.Error()
	}
	session.UpdatedAt = time.Now().Unix()
	if err := s.store.save(session); err != nil {
		return failedOp("Could not save the review status. Reopen the project before continuing.")
	}
	s.publishMutation(repo)
	s.emit(session)
	if session.Error != "" {
		return failedOp(session.Error)
	}
	if sessionIsMergeRecovery(session) {
		return successOp("The recovered merge is saved on this computer.")
	}
	if session.PushIdentity == "" {
		return successOp(olderSyncGuidance)
	}
	return successOp("Saved locally. Choose Sync to share this result.")
}

// Only after choices are frozen, ask Git to open a two-parent merge without
// touching file contents. The checked tree is installed by applyReviewTree.
// A unique message identifies a crash before MERGE_HEAD was checkpointed.
func (s *IntegrationSessionService) startPreparedMerge(session *integrationSession) error {
	repo := session.OpenProjectPath
	if err := validateSessionReview(s.git, *session); err != nil {
		return err
	}
	if err := cleanForSync(s.git, repo); err != nil {
		return err
	}
	if err := checkReviewAdditions(s.git, repo, session.PreparedTree); err != nil {
		return err
	}
	message := "IOFabrik Sync " + session.SessionID
	if !s.git.RunGit(repo, "-c", mergeOptionsKey(session.SourceRef)+"=", "-c", "rerere.enabled=false", "merge", "--no-log", "--strategy=ours", "--no-ff", "--no-commit", "--no-autostash", "--no-edit", "-m", message, session.RemoteDestinationOID).Success {
		return fmt.Errorf("Sync could not start saving the prepared files. Check the project and reopen Sync.")
	}
	if err := bindPreparedMerge(s.git, session); err != nil {
		return err
	}
	if err := s.store.save(*session); err != nil {
		return fmt.Errorf(reviewUnreadable)
	}
	return nil
}

func bindPreparedMerge(git gitAdminPathRunner, session *integrationSession) error {
	repo := session.OpenProjectPath
	message, err := gitAdminPath(git, repo, "MERGE_MSG")
	if err != nil {
		return fmt.Errorf(reviewUnreadable)
	}
	data, err := os.ReadFile(message)
	if err != nil || strings.TrimSpace(string(data)) != "IOFabrik Sync "+session.SessionID {
		return fmt.Errorf(reviewChanged)
	}
	identity, err := mergeIdentity(git, repo)
	if err != nil || validateRecoveryMerge(git, *session) != nil {
		return fmt.Errorf(reviewChanged)
	}
	session.MergeIdentity = identity
	return validateSessionReview(git, *session)
}
