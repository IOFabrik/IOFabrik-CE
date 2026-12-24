package services

import (
	"crypto/sha256"
	"fmt"
	"maps"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

func (s *IntegrationSessionService) prepareReviewTree(session integrationSession) (string, map[string]string, error) {
	tree, outside, err := composeReviewTree(s.git, session)
	if err != nil {
		return "", nil, err
	}
	if err := checkReviewCheckout(s.git, session.OpenProjectPath, tree); err != nil {
		return "", nil, err
	}
	return tree, outside, nil
}

// composeReviewTree adds the confirmed ACDs to the reviewed files. It also
// returns the new ACDs that Git does not track.
func composeReviewTree(git *CommandRunner, session integrationSession) (string, map[string]string, error) {
	prepared, tree, err := resolveReviewTree(git, session)
	if err != nil {
		return "", nil, err
	}
	tree, outside, failure := prepared.addVerified(git.forMergeRead(), session.OpenProjectPath, tree, session.RebuiltACDs, session.branches())
	if failure != "" {
		return "", nil, fmt.Errorf("%s", failure)
	}
	return tree, outside, nil
}

func (session integrationSession) branches() [2]string {
	return [2]string{strings.TrimPrefix(session.SourceRef, "refs/heads/"), integrationUpstream(session)}
}

// Reproduce the pinned merge and apply choices in a private index.
func resolveReviewTree(git *CommandRunner, session integrationSession) (*preparedMerge, string, error) {
	repo := session.OpenProjectPath
	in, err := readReviewInputs(git, session)
	if err != nil {
		return nil, "", err
	}
	var choices []LocalMergeChoice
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
			return nil, "", fmt.Errorf("Choose a version for every conflicted file before saving.")
		}
		verified := in.version(file.Path, side, true)
		if version.State == "unavailable" || version != verified {
			return nil, "", fmt.Errorf("A chosen version is unavailable. Reopen the review and check the file.")
		}
		choices = append(choices, LocalMergeChoice{Path: file.Path, Side: file.Choice})
	}
	// Reproduce the pinned result even if unreachable objects were collected.
	prepared, err := session.prepareChanges(git)
	if err != nil {
		return nil, "", fmt.Errorf(reviewChanged)
	}
	plan, err := syncPlan(prepared)
	if err != nil || plan.Tree != session.Plan.Tree || !maps.Equal(plan.Renames, session.Plan.Renames) || !slices.Equal(plan.Stages, session.Plan.Stages) {
		return nil, "", fmt.Errorf(reviewChanged)
	}
	tree, failure := prepared.resolveTree(git, repo, choices, plan.Renames)
	if failure != "" {
		return nil, "", fmt.Errorf("%s", failure)
	}
	return prepared, tree, nil
}

// Check both directions before writing any file. Cancellation must be able
// to verify the installed files, and read-tree can overwrite ignored files.
func checkReviewCheckout(git gitAdminPathRunner, repo, tree string) error {
	// The comparison runs from the destination to the current index, so A
	// paths will disappear and D paths will be checked out.
	diff := git.RunGit(repo, "diff", "--cached", "--no-ext-diff", "--no-renames", "--raw", "-z", tree, "--")
	if !diff.Success {
		return fmt.Errorf(reviewUnreadable)
	}
	removed := map[string]bool{}
	var added []string
	for fields := diff.Stdout; fields != ""; {
		header, rest, ok := strings.Cut(fields, "\x00")
		name, remaining, complete := strings.Cut(rest, "\x00")
		record := strings.Fields(header)
		file := filepath.FromSlash(name)
		if !ok || !complete || len(record) != 5 || !filepath.IsLocal(file) {
			return fmt.Errorf(reviewUnreadable)
		}
		if record[0] == ":120000" || record[1] == "120000" {
			return fmt.Errorf("This update changes a symbolic link. Complete it in Git before trying again.")
		}
		// Git would replace only part of the project if it finds this out later.
		if record[4] != "D" && strings.EqualFold(filepath.Ext(file), ".acd") && fileInUse(filepath.Join(repo, file)) {
			return fmt.Errorf("%s is open in another program. Close it in Studio 5000, then try again.", filepath.Base(file))
		}
		switch record[4] {
		case "A":
			removed[file] = true
		case "D":
			added = append(added, file)
		case "U":
			return fmt.Errorf(reviewChanged)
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
			if info.Mode().IsRegular() && replacesCaseAlias(repo, file, info, removed) {
				continue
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

// On a case-insensitive checkout the incoming name can still resolve to
// the tracked entry Git will remove. SameFile alone also accepts hard links.
func replacesCaseAlias(repo, name string, found os.FileInfo, removed map[string]bool) bool {
	for old := range removed {
		if !strings.EqualFold(old, name) {
			continue
		}
		previous, err := os.Lstat(filepath.Join(repo, old))
		if err != nil || !os.SameFile(previous, found) {
			continue
		}
		dir := filepath.Dir(filepath.Join(repo, name))
		oldDir, err := os.Stat(filepath.Dir(filepath.Join(repo, old)))
		parent, parentErr := os.Stat(dir)
		if err != nil || parentErr != nil || !os.SameFile(oldDir, parent) {
			return false
		}
		entries, err := os.ReadDir(dir)
		if err != nil {
			return false
		}
		matches := 0
		for _, entry := range entries {
			if strings.EqualFold(entry.Name(), filepath.Base(name)) {
				matches++
			}
		}
		return matches == 1
	}
	return false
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
	draft := git.forReviewIndex(dir)
	if err := os.WriteFile(draft.indexFile, data, 0600); err != nil {
		cleanup()
		return nil, nil, fmt.Errorf(reviewUnreadable)
	}
	return draft, cleanup, nil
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

// A case-only rename can record the same original file under both names.
// Once its bytes change, compare both paths to the destination in the private
// index. A genuine outside edit will still differ from the selected blob.
func caseRenameChanged(repo, a, b, before string) (bool, error) {
	file, other := filepath.FromSlash(a), filepath.FromSlash(b)
	info, err := os.Lstat(filepath.Join(repo, file))
	if comparisonPathAbsent(err) {
		file, other = other, file
		info, err = os.Lstat(filepath.Join(repo, file))
	}
	if err != nil || !info.Mode().IsRegular() {
		return false, fmt.Errorf(reviewChanged)
	}
	if _, err := os.Lstat(filepath.Join(repo, other)); !comparisonPathAbsent(err) &&
		!replacesCaseAlias(repo, file, info, map[string]bool{other: true}) {
		return false, fmt.Errorf(reviewChanged)
	}
	hash := sha256.New()
	if err := hashReviewFile(hash, repo, file, true); err != nil {
		return false, err
	}
	return fmt.Sprintf("%x", hash.Sum(nil)) != before, nil
}

// After a partial checkout a newly written file is still untracked in
// the original index. Compare it to the selected blob in a private index.
// Never stage the bytes found on disk as the expected contents.
func trackCheckoutAdditions(draft *CommandRunner, session integrationSession) error {
	missing := fmt.Sprintf("%x", sha256.Sum256([]byte(missingReviewFile)))
	var paths strings.Builder
	seen := make(map[string]string)
	for name, before := range session.PreparedFiles {
		if before != missing {
			key := previewCaseKey(name)
			other, found := seen[key]
			seen[key] = name
			if found && session.PreparedFiles[other] == before {
				changed, err := caseRenameChanged(session.OpenProjectPath, name, other, before)
				if err != nil {
					return err
				}
				if changed {
					paths.WriteString(other + "\x00" + name + "\x00")
				}
			}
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
		"-c", "core.ignoreCase=false", "--literal-pathspecs", "restore", "--staged", "--source="+session.PreparedTree, "--pathspec-from-file=-", "--pathspec-file-nul").Success {
		return fmt.Errorf(reviewChanged)
	}
	return nil
}

// A write must still target the reviewed checkout and incoming revision.
// Cancellation only needs the original checkout, even after another fetch.
func (s *IntegrationSessionService) validateReviewWrite(session integrationSession) error {
	if session.isFastForward() && session.State != integrationStateApplying {
		if err := validateReviewOrigin(s.git, session); err != nil {
			return err
		}
	} else if err := s.validateLockedReview(session); err != nil {
		return err
	}
	if session.Cancelling || session.isRestore() {
		return nil
	}
	if session.isFastForward() {
		if err := cleanForReview(s.git, session.OpenProjectPath); err != nil {
			return err
		}
	}
	if session.isFastForward() || session.MergeIdentity != "" {
		return validateSyncUpstream(s.git, session)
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
	if err := checkReviewCheckout(draft, repo, destination); err != nil {
		return err
	}
	if err := s.validateReviewWrite(session); err != nil {
		return err
	}
	// Updating the worktree can launch Git LFS to download a missing object.
	if !draft.forGitOperation().RunGit(repo, "read-tree", "-m", "-u", strings.TrimSpace(baseline.Stdout), destination).Success ||
		replaceFileAtomic(draft.indexFile, index) != nil {
		return fmt.Errorf("Could not apply the file choices. Check the project and reopen the review.")
	}
	return nil
}

// Capture the starting index and files before checking out either the result
// or the original save. Recheck the old checkpoint before replacing it.
func (s *IntegrationSessionService) checkpointCheckout(session *integrationSession, tree string) error {
	repo := session.OpenProjectPath
	files, err := pendingReviewFiles(s.git, repo, tree)
	if err != nil {
		return err
	}
	index := reviewIndexDigest(s.git, repo)
	if index == "" {
		return fmt.Errorf(reviewUnreadable)
	}
	if err := s.validateReviewWrite(*session); err != nil {
		return err
	}
	session.PreparedTree, session.PreparedIndex, session.PreparedFiles = tree, index, files
	session.State = integrationStateApplying
	if err := s.store.save(*session); err != nil {
		return fmt.Errorf("Could not save the review. Check local storage and try again.")
	}
	return nil
}

// saveOutsideACDs writes the new ACDs that the saved merge describes but Git does
// not track. After a failure the session keeps them, so Sync can try again.
func (session *integrationSession) saveOutsideACDs() (failure string) {
	for project, acd := range session.OutsideACDs {
		if _, err := os.Stat(acd); os.IsNotExist(err) {
			// IOFabrik removes old builds. Waiting for one would block Sync forever.
			delete(session.OutsideACDs, project)
			session.ACDNotice += fmt.Sprintf(" The new ACD of %s is no longer available.", path.Base(project))
		}
	}
	saved, _, failure := saveOutsideGit(session.OpenProjectPath, session.OutsideACDs)
	if failure != "" {
		return "The merge is saved on this computer, but it is not complete. " + failure
	}
	session.ACDNotice += saved
	session.OutsideACDs = nil
	return ""
}

// unsavedACDs names the new ACDs that are not in the project folder yet. After a
// saved merge, the engineer can close the review without them.
func (session integrationSession) unsavedACDs() string {
	names := []string{}
	for _, project := range slices.Sorted(maps.Keys(session.OutsideACDs)) {
		names = append(names, path.Base(project))
	}
	return strings.Join(names, ", ")
}

func (s *IntegrationSessionService) finishLocked(session integrationSession, expectedChoices []string, verified ...string) OperationResult {
	if session.restoreOnly() {
		return failedOp(reviewChanged)
	}
	if err := s.validateReviewWrite(session); err != nil {
		return failedOp(err.Error())
	}
	if session.Review == nil || session.Review.Files == nil {
		return failedOp(reviewUnreadable)
	}
	if !session.Review.matchesChoices(expectedChoices) {
		return failedOp("The file choices changed. Review them again before saving.")
	}
	repo := session.OpenProjectPath
	if session.PreparedTree == "" {
		if err := cleanForReview(s.git, repo); err != nil {
			return failedOp(err.Error())
		}
		session.RebuiltACDs = verified
		tree, outside, err := s.prepareReviewTree(session)
		if err != nil {
			return failedOp(err.Error())
		}
		if session.isRestore() && tree == localMergeRevision(s.git, repo, session.SourceOID, "tree") {
			return s.closeLocalReview(session, "Your choices keep the current files. No save was needed.")
		}
		session.OutsideACDs = outside
		if err := s.checkpointCheckout(&session, tree); err != nil {
			return failedOp(err.Error())
		}
	} else if len(verified) != 0 && !slices.Equal(verified, session.RebuiltACDs) {
		return failedOp("The files for this save are already fixed, so the new ACD cannot be added. Save without it, or cancel Sync to start again.")
	}
	if !session.isRestore() && session.MergeIdentity == "" {
		if err := s.startPreparedMerge(&session); err != nil {
			return failedOp(err.Error())
		}
	}
	if session.PreparedIndex != "" {
		if err := s.applyReviewTree(session, session.PreparedTree); err != nil {
			// Keep the checkpoint to verify any partial checkout before retry or cancellation.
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
	session.Error = ""
	// Git skips the clean merge check for --no-commit. Derive it from
	// the persisted plan so a retry or restart cannot skip a failed hook.
	if !session.isRestore() && len(session.Plan.Stages) == 0 && !s.git.RunGit(repo, "hook", "run", "--ignore-missing", "pre-merge-commit").Success {
		err = fmt.Errorf("A project check stopped Sync. Review the files and project requirements before saving.")
	} else {
		err = s.savePreparedReview(&session)
	}
	message := "Saved locally. Choose Sync to share this result."
	if err != nil {
		session.Error = err.Error()
	} else if session.isRestore() {
		return s.closeLocalReview(session, "Restore saved on this computer.")
	} else {
		// A new file before the commit would look like an edit of the review.
		// Recovery saves these files if the app stops before the next store.save.
		session.Error = session.saveOutsideACDs()
		message += session.ACDNotice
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
	return successOp(message)
}

// Only after choices are frozen, ask Git to open a two-parent merge without
// touching file contents. The checked tree is installed by applyReviewTree.
// A unique message identifies a crash before MERGE_HEAD was checkpointed.
func (s *IntegrationSessionService) startPreparedMerge(session *integrationSession) error {
	repo := session.OpenProjectPath
	if err := validateSessionReview(s.git, *session); err != nil {
		return err
	}
	if err := cleanForReview(s.git, repo); err != nil {
		return err
	}
	if err := checkReviewCheckout(s.git, repo, session.PreparedTree); err != nil {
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
