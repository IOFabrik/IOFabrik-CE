package services

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

type LocalMergeReview struct {
	ID             string                 `json:"id"`
	WorktreeID     string                 `json:"worktreeId"`
	SourceBranch   string                 `json:"sourceBranch"`
	TargetBranch   string                 `json:"targetBranch"`
	SourceRevision string                 `json:"sourceRevision"`
	TargetRevision string                 `json:"targetRevision"`
	Files          []LocalMergeFile       `json:"files"`
	Status         LocalMergeReviewStatus `json:"status"`
}

type LocalMergeReviewStatus struct {
	OperationResult
	State          string `json:"state"`
	Reason         string `json:"reason,omitempty"`
	ResultRevision string `json:"resultRevision,omitempty"`
}

type LocalMergeChoice struct {
	Path string `json:"path"`
	Side string `json:"side"` // current is the target, incoming is the source
}

type localMergeDraft struct {
	review               LocalMergeReview
	repoPath, repoKey    string
	generation           uint64
	sourceRef, targetRef string
	prepared             *preparedMerge
	completed            *LocalMergeReviewStatus
}

const localMergeBranchPrefix = "refs/heads/"

func localMergeStatus(state, reason, message string) LocalMergeReviewStatus {
	result := successOp(message)
	if state != "ready" && state != "applied" && state != "noop" {
		result = failedOp(message)
		result.Message = message
	}
	return LocalMergeReviewStatus{OperationResult: result, State: state, Reason: reason}
}

// PrepareLocalMergeReview captures whole-branch evidence for the current app session.
// merge-tree writes Git objects without checking out files, changing refs or staging paths.
func (s *IntegrationSessionService) PrepareLocalMergeReview(repoPath, expectedSourceBranch, targetBranch string) LocalMergeReview {
	s.mu.Lock()
	s.localMergeGeneration++
	generation := s.localMergeGeneration
	s.mu.Unlock()
	review := LocalMergeReview{SourceBranch: expectedSourceBranch, TargetBranch: targetBranch, Files: []LocalMergeFile{}}
	if mergeRepositoryOverridden() {
		review.Status = localMergeStatus("blocked", "repository_override", reviewEnvironmentError)
		return review
	}
	runner := s.git.forMergeRead()
	review.WorktreeID = reviewWorktreeID(runner, repoPath)
	if review.WorktreeID == "" {
		review.Status = localMergeStatus("blocked", "status_unavailable", "The open project could not be verified. Reopen the project before merging.")
		return review
	}
	sourceRef := localMergeBranchPrefix + expectedSourceBranch
	targetRef := localMergeBranchPrefix + targetBranch
	if expectedSourceBranch == "" || localMergeHead(runner, repoPath) != sourceRef {
		review.Status = localMergeStatus("stale", "checkout_changed", "The open project is on a different branch. Open Merge again from the branch you want to merge.")
		return review
	}
	if targetBranch == "" || sourceRef == targetRef || !runner.RunGit(repoPath, "check-ref-format", targetRef).Success {
		review.Status = localMergeStatus("error", "target_unavailable", "Choose another local branch to receive the merge.")
		return review
	}
	review.SourceRevision = localMergeBranchRevision(runner, repoPath, sourceRef)
	review.TargetRevision = localMergeBranchRevision(runner, repoPath, targetRef)
	if review.SourceRevision == "" || review.TargetRevision == "" {
		review.Status = localMergeStatus("stale", "refs_changed", "A branch is no longer available. Open Merge again and choose an available branch.")
		return review
	}
	prepared, err := prepareTree(runner, repoPath, review.TargetRevision, review.SourceRevision, "")
	if err != nil {
		switch err {
		case errMergeUnrelated:
			review.Status = localMergeStatus("error", "unrelated", "These branches have no shared history. Choose a different branch.")
		case errMergeLocations:
			review.Status = localMergeStatus("blocked", "unsupported_conflict", "This merge has a conflict that cannot be resolved by choosing file versions. Resolve the file locations on the branches, then refresh the review.")
		default:
			review.Status = localMergeStatus("error", "preparation_failed", "The merge review could not be prepared. Check that the project files are available, then refresh the review.")
		}
		return review
	}
	draft := &localMergeDraft{
		review: review, repoPath: repoPath, repoKey: normalizeRepositoryKey(repoPath),
		sourceRef: sourceRef, targetRef: targetRef, generation: generation, prepared: prepared,
	}
	draft.review.Files = prepared.Files
	id, err := newIntegrationSessionID()
	if err != nil {
		review.Status = localMergeStatus("error", "preparation_failed", "The merge review could not be opened. Refresh the review to try again.")
		return review
	}
	draft.review.ID = id
	draft.review.Status = s.checkLocalMerge(draft, draft.prepared.Tree)
	if draft.review.Status.State == "stale" {
		review.Status = draft.review.Status
		return review
	}
	if !s.saveLocalMergeReview(draft) {
		review.Status = localMergeStatus("stale", "expired", "A newer review has replaced this one.")
		return review
	}
	return draft.review
}

func (s *IntegrationSessionService) GetLocalMergeReviewStatus(repoPath, reviewID string) LocalMergeReviewStatus {
	release := sharedRepositoryCoordinator.lockRepo(repoPath)
	defer release()
	draft, completed := s.localMergeDraft(repoPath, reviewID)
	if draft == nil {
		return localMergeStatus("stale", "expired", "This review has expired. Refresh the review to prepare it again.")
	}
	if completed != nil {
		return *completed
	}
	return s.checkLocalMerge(draft, draft.prepared.Tree)
}

// PlanLocalMergeRebuild lists the projects that need a new ACD after these
// choices. It saves nothing.
func (s *IntegrationSessionService) PlanLocalMergeRebuild(repoPath, reviewID string, choices []LocalMergeChoice) ACDRebuildPlan {
	release := sharedRepositoryCoordinator.lockRepo(repoPath)
	defer release()
	draft, completed := s.localMergeDraft(repoPath, reviewID)
	if draft == nil || completed != nil {
		return ACDRebuildPlan{OperationResult: failedOp("This review has expired. Refresh the review to prepare it again.")}
	}
	runner := s.git.forMergeRead()
	tree, failure := draft.prepared.resolveTree(runner, draft.repoPath, choices, nil)
	if failure != "" {
		return ACDRebuildPlan{OperationResult: failedOp(failure)}
	}
	return draft.prepared.plan(runner, draft.repoPath, tree, draft.branches())
}

func (d *localMergeDraft) branches() [2]string {
	return [2]string{d.review.TargetBranch, d.review.SourceBranch}
}

// ApplyLocalMergeReview saves the prepared result as one commit on the reviewed
// target. Only that local branch changes, and only if both branch tips still match.
// The commit includes the built ACDs of the projects in verified.
func (s *IntegrationSessionService) ApplyLocalMergeReview(repoPath, reviewID string, choices []LocalMergeChoice, verified ...string) LocalMergeReviewStatus {
	if mergeRepositoryOverridden() {
		return localMergeStatus("blocked", "repository_override", reviewEnvironmentError)
	}
	release := sharedRepositoryCoordinator.lockRepo(repoPath)
	defer release()
	draft, completed := s.localMergeDraft(repoPath, reviewID)
	if draft == nil {
		return localMergeStatus("stale", "expired", "This review has expired. Refresh the review to prepare it again.")
	}
	if completed != nil {
		return *completed
	}
	// A Sync draft also reserves sibling working copies between user actions.
	unlock, err := s.beginProjectWrite(repoPath)
	if err != nil {
		return localMergeStatus("blocked", "operation_in_progress", err.Error())
	}
	defer unlock()
	runner := s.git.forMergeRead()
	if status := s.checkLocalMerge(draft, draft.prepared.Tree); status.State != "ready" {
		return status
	}
	tree, failure := draft.prepared.resolveTree(runner, draft.repoPath, choices, nil)
	if failure != "" {
		return localMergeStatus("blocked", "choices_invalid", failure)
	}
	tree, outside, failure := draft.prepared.addVerified(runner, draft.repoPath, tree, verified, draft.branches())
	if failure != "" {
		return localMergeStatus("blocked", "acd_unavailable", failure)
	}
	var status LocalMergeReviewStatus
	if tree == draft.prepared.TargetTree {
		if status = s.checkLocalMerge(draft, tree); status.State != "ready" {
			return status
		}
		status = localMergeStatus("noop", "", "The reviewed result has no changes to save.")
	} else {
		message := fmt.Sprintf("Squashed changes from %s into %s", draft.review.SourceBranch, draft.review.TargetBranch)
		commit := runner.RunGit(draft.repoPath, "commit-tree", tree, "-p", draft.review.TargetRevision, "-m", message)
		if !commit.Success || strings.TrimSpace(commit.Stdout) == "" {
			return localMergeStatus("error", "commit_failed", "The result could not be saved. Check your Git author settings and try again.")
		}
		if status = s.checkLocalMerge(draft, tree); status.State != "ready" {
			return status
		}
		result := strings.TrimSpace(commit.Stdout)
		saved, undo, failure := saveOutsideGit(draft.repoPath, outside)
		if failure != "" {
			return localMergeStatus("blocked", "acd_unavailable", failure)
		}
		if !draft.advanceTarget(runner, message, result) {
			undo()
			if status = s.checkLocalMerge(draft, tree); status.State != "ready" {
				return status
			}
			return localMergeStatus("blocked", "ref_locked", "The target branch is busy. Wait for the other operation to finish, then try again.")
		}
		status = localMergeStatus("applied", "", fmt.Sprintf("Merge saved on %s.", draft.review.TargetBranch)+saved)
		status.ResultRevision = result
		s.publishMutation(draft.repoPath)
	}
	s.mu.Lock()
	s.localMergeReviews[reviewID] = &localMergeDraft{repoKey: draft.repoKey, completed: &status}
	s.mu.Unlock()
	return status
}

// Git locks HEAD and its referent when preparing a verification of HEAD.
// Check the symbolic name while those locks and the target lock are held.
// Checking the OID alone would allow a switch to another branch at the same tip.
func (d *localMergeDraft) advanceTarget(runner *CommandRunner, message, result string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), runner.Timeout)
	defer cancel()
	input, commands, err := os.Pipe()
	if err != nil {
		return false
	}
	replies, output := io.Pipe()
	done := make(chan bool, 1)
	go func() {
		update := runner.runWithInput(ctx, d.repoPath, input, output, io.Discard, GitPath(),
			"update-ref", "-m", message, "--stdin", "-z")
		_ = input.Close()
		_ = output.Close()
		done <- update.Success
	}()

	// An explicit start makes Git abort on EOF, including a lost reply.
	_, err = fmt.Fprintf(commands, "start\x00verify HEAD\x00%s\x00option no-deref\x00update %s\x00%s\x00%s\x00prepare\x00",
		d.review.SourceRevision, d.targetRef, result, d.review.TargetRevision)
	scanner := bufio.NewScanner(replies)
	ready := err == nil && scanner.Scan() && scanner.Text() == "start: ok" &&
		scanner.Scan() && scanner.Text() == "prepare: ok"
	commit := ready && reviewWorktreeID(runner, d.repoPath) == d.review.WorktreeID &&
		localMergeHead(runner, d.repoPath) == d.sourceRef &&
		localMergeBranchRevision(runner, d.repoPath, d.sourceRef) == d.review.SourceRevision &&
		localMergeBranchRevision(runner, d.repoPath, d.targetRef) == d.review.TargetRevision
	if commit {
		// A sibling checkout can take the target without moving either tip.
		occupied, checkErr := d.targetInUse(runner)
		commit = checkErr == nil && !occupied
	}
	if commit {
		_, err = io.WriteString(commands, "commit\x00")
	} else if ready {
		_, _ = io.WriteString(commands, "abort\x00")
	}
	_ = commands.Close()
	_, _ = io.Copy(io.Discard, replies)
	_ = replies.Close()
	success := <-done
	if !commit {
		return false
	}
	// Git can lose its reply after updating the ref. Only accept the exact
	// commit we asked it to save, so retrying returns the same result.
	return success && err == nil || reviewWorktreeID(runner, d.repoPath) == d.review.WorktreeID &&
		localMergeBranchRevision(runner, d.repoPath, d.targetRef) == result
}

func (s *IntegrationSessionService) localMergeDraft(repoPath, reviewID string) (*localMergeDraft, *LocalMergeReviewStatus) {
	key := normalizeRepositoryKey(repoPath)
	s.mu.Lock()
	defer s.mu.Unlock()
	draft := s.localMergeReviews[reviewID]
	if draft == nil || draft.repoKey != key {
		return nil, nil
	}
	return draft, draft.completed
}

func (s *IntegrationSessionService) saveLocalMergeReview(draft *localMergeDraft) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, existing := range s.localMergeReviews {
		if existing.repoKey != draft.repoKey || existing.sourceRef != draft.sourceRef || existing.targetRef != draft.targetRef {
			continue
		}
		if existing.generation > draft.generation {
			return false
		}
		delete(s.localMergeReviews, id)
	}
	if s.localMergeReviews == nil {
		s.localMergeReviews = make(map[string]*localMergeDraft)
	}
	s.localMergeReviews[draft.review.ID] = draft
	return true
}

func localMergeHead(runner *CommandRunner, repoPath string) string {
	result := runner.RunGit(repoPath, "symbolic-ref", "--quiet", "--no-recurse", "HEAD")
	if !result.Success {
		return ""
	}
	return strings.TrimSuffix(strings.TrimSuffix(result.Stdout, "\n"), "\r")
}

func localMergeBranchRevision(runner *CommandRunner, repoPath, ref string) string {
	// A symbolic branch can refer to an entirely different branch or even a
	// remote-tracking ref. Only accept direct, named branch refs.
	symbolic := runner.RunGit(repoPath, "symbolic-ref", "--quiet", "--no-recurse", ref)
	if symbolic.ExitCode != 1 {
		return ""
	}
	return localMergeRevision(runner, repoPath, ref, "commit")
}

func (s *IntegrationSessionService) checkLocalMerge(d *localMergeDraft, resultTree string) LocalMergeReviewStatus {
	if mergeRepositoryOverridden() {
		return localMergeStatus("blocked", "repository_override", reviewEnvironmentError)
	}
	runner := s.git.forMergeRead()
	if reviewWorktreeID(runner, d.repoPath) != d.review.WorktreeID {
		return localMergeStatus("stale", "checkout_changed", "This working copy has changed. Reopen Merge to review the current project.")
	}
	checkoutChanged := func() LocalMergeReviewStatus {
		return localMergeStatus("stale", "checkout_changed", "The open project is on a different branch. Switch back to the source branch to review this merge.")
	}
	if localMergeHead(runner, d.repoPath) != d.sourceRef {
		return checkoutChanged()
	}
	if localMergeBranchRevision(runner, d.repoPath, d.sourceRef) != d.review.SourceRevision ||
		localMergeBranchRevision(runner, d.repoPath, d.targetRef) != d.review.TargetRevision {
		return localMergeStatus("stale", "refs_changed", "One of the reviewed branches has changed. Refresh the review before merging.")
	}
	// Newly merged blobs and subtrees can be pruned while the review is open.
	// Walk only this tree, including the final resolved choices, without history.
	if !runner.RunGit(d.repoPath, "rev-list", "--objects", "--count", "--missing=error", resultTree, "--").Success {
		return localMergeStatus("stale", "result_unavailable", "The prepared result is unavailable. Refresh the review before merging.")
	}
	dirty := func() LocalMergeReviewStatus {
		status := localMergeStatus("stale", "dirty", "Your files changed. Save your changes, then refresh the merge review.")
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.localMergeReviews[d.review.ID] == d {
			s.localMergeReviews[d.review.ID] = &localMergeDraft{repoKey: d.repoKey, completed: &status}
		} else {
			// A review opened on dirty files is still useful for inspection.
			status.State = "blocked"
		}
		return status
	}
	inProgress := func() LocalMergeReviewStatus {
		return localMergeStatus("blocked", "operation_in_progress", "Another operation is in progress. Finish or cancel it before merging.")
	}
	unavailable := func() LocalMergeReviewStatus {
		return localMergeStatus("blocked", "status_unavailable", "The open project's files could not be checked. Refresh the project before merging.")
	}
	ctx := context.Background()
	git := GitService{runner: runner}
	read, err := git.forLocalRead(ctx, d.repoPath)
	if err != nil {
		return unavailable()
	}
	defer read.closeLocalRead()
	// Status and Apply must agree on the active Sync, including one in
	// a sibling working copy. Apply also holds the writer reservation.
	identity, err := repositoryIdentity(runner, d.repoPath)
	if err != nil {
		return unavailable()
	}
	active, err := s.store.active(identity)
	if err != nil {
		return unavailable()
	}
	if active.SessionID != "" {
		return inProgress()
	}
	if state := read.GetMergeState(d.repoPath); state.StuckType != "" {
		return inProgress()
	}
	status := read.runner.RunGit(d.repoPath, "status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignore-submodules=none")
	if !status.Success || read.comparisonFilterScope(ctx, d.repoPath, d.review.SourceRevision) != nil {
		return unavailable()
	}
	if status.Stdout != "" && !localMergeHasOnlyUnchangedLFSPayloads(ctx, read, d.repoPath, status.Stdout) {
		return dirty()
	}
	if err := checkHiddenReviewFiles(read, d.repoPath, d.review.SourceRevision); err != nil {
		if err == errReviewEdited {
			return dirty()
		}
		return unavailable()
	}
	occupied, err := d.targetInUse(runner)
	// A checkout can move to another branch at the same commit while we
	// verify the result and working files. Read HEAD last, just before apply.
	if localMergeHead(runner, d.repoPath) != d.sourceRef {
		return checkoutChanged()
	}
	if err != nil {
		return localMergeStatus("blocked", "target_unavailable", "The target branch could not be checked. Refresh the project before merging.")
	}
	if occupied {
		return localMergeStatus("blocked", "target_open_elsewhere", "Another copy of this project is using the target branch. Finish any operation there and switch that copy to another branch before merging.")
	}
	if d.prepared.Tree == d.prepared.TargetTree && len(d.prepared.Conflicts) == 0 {
		return localMergeStatus("noop", "", "The reviewed result has no changes to save.")
	}
	return localMergeStatus("ready", "", "")
}

func (d *localMergeDraft) targetInUse(runner *CommandRunner) (bool, error) {
	owner, detached, err := destinationWorktrees(runner, d.repoPath, d.targetRef)
	if err != nil || owner != "" || !detached {
		return owner != "", err
	}
	// A linked copy can be offline. Git keeps its operation state in the
	// shared repository, even when its working directory is unavailable.
	common, err := gitCommonDirPath(runner, d.repoPath)
	if err != nil {
		return false, err
	}
	dirs := []string{common}
	worktrees := filepath.Join(common, "worktrees")
	entries, err := os.ReadDir(worktrees)
	if err != nil && !os.IsNotExist(err) {
		return false, err
	}
	for _, entry := range entries {
		if entry.IsDir() {
			dirs = append(dirs, filepath.Join(worktrees, entry.Name()))
		}
	}
	for _, dir := range dirs {
		// Git detaches HEAD during these operations but still owns the
		// original branch, and may update additional branches on completion.
		for _, name := range []string{"BISECT_START", "rebase-merge/head-name", "rebase-apply/head-name", "rebase-merge/update-refs"} {
			data, present, err := readComparisonMetadata(context.Background(), filepath.Join(dir, name))
			if err != nil {
				return false, err
			}
			if !present {
				continue
			}
			for line := range strings.Lines(string(data)) {
				ref := strings.TrimRight(line, "\r\n")
				if ref == d.targetRef || name == "BISECT_START" && ref == d.review.TargetBranch {
					return true, nil
				}
			}
		}
	}
	return false, nil
}

func checkHiddenReviewFiles(git *GitService, repo, revision string) error {
	status := reviewHiddenStatus(git, repo, revision)
	if !status.Success {
		return fmt.Errorf(reviewUnreadable)
	}
	if status.Stdout != "" {
		return errReviewEdited
	}
	return nil
}

// Git status trusts assume-unchanged and skip-worktree. When either is set,
// recheck against the saved tree with a fresh index in this private read view.
// Intentionally absent sparse paths need no working copy.
func reviewHiddenStatus(git *GitService, repo, revision string) CommandResult {
	list := git.runner.RunGit(repo, "ls-files", "-v", "-z")
	if !list.Success {
		return list
	}
	hidden := false
	skipped := map[string]bool{}
	for record := range strings.SplitSeq(list.Stdout, "\x00") {
		if len(record) < 3 {
			continue
		}
		switch record[0] {
		case 'S', 's':
			skipped[record[2:]] = true
		case 'h':
			hidden = true
		}
	}
	if !hidden && len(skipped) == 0 {
		return CommandResult{Success: true}
	}
	ctx := context.Background()
	read, err := git.forLocalRead(ctx, repo)
	if err != nil {
		return CommandResult{Error: err.Error()}
	}
	if read != git {
		defer read.closeLocalRead()
	}
	view := read.runner.readView
	view.index = filepath.Join(view.directory, "check-index")
	if result := read.runner.RunGit(repo, "read-tree", "--no-sparse-checkout", revision); !result.Success {
		return result
	}
	result := read.runner.RunGit(repo, "status", "--porcelain=v1", "-z", "--untracked-files=no", "--ignore-submodules=none")
	if result.Success && len(skipped) != 0 {
		var changes strings.Builder
		for record := range strings.SplitSeq(result.Stdout, "\x00") {
			if path, deleted := strings.CutPrefix(record, " D "); record != "" && !(deleted && skipped[path]) {
				changes.WriteString(record + "\x00")
			}
		}
		result.Stdout = changes.String()
	}
	if result.Success && result.Stdout != "" && localMergeHasOnlyUnchangedLFSPayloads(ctx, read, repo, result.Stdout) {
		result.Stdout = ""
	}
	return result
}

// In the filter-free status view an untouched LFS payload can appear modified
// when Git has to recheck its stats. Prove byte identity against the indexed
// pointer before ignoring that specific unstaged change.
func localMergeHasOnlyUnchangedLFSPayloads(ctx context.Context, read *GitService, repo, status string) bool {
	paths := map[string]string{}
	for _, record := range strings.Split(strings.TrimSuffix(status, "\x00"), "\x00") {
		path, ok := strings.CutPrefix(record, " M ")
		if !ok || path == "" {
			return false
		}
		paths[path] = ""
	}
	raw := read.comparisonGit(ctx, repo, "diff", "--raw", "--diff-filter=M", "--no-abbrev", "--no-renames", "--no-ext-diff",
		"--no-textconv", "--ignore-submodules=none", "-z", "--")
	if !raw.Success {
		return false
	}
	objects := map[string]bool{}
	records := strings.Split(strings.TrimSuffix(raw.Stdout, "\x00"), "\x00")
	if len(records) != 2*len(paths) {
		return false
	}
	for i := 0; i < len(records); i += 2 {
		path := records[i+1]
		previous, found := paths[path]
		fields := strings.Fields(records[i])
		if !found || previous != "" || len(fields) != 5 || fields[0] != ":"+fields[1] ||
			(fields[1] != "100644" && fields[1] != "100755") || fields[4] != "M" {
			return false
		}
		paths[path] = fields[2]
		objects[fields[2]] = true
	}
	pointers, err := read.comparisonLFSPointers(ctx, repo, objects)
	if err != nil {
		return false
	}
	for path, oid := range paths {
		pointer, found := pointers[oid]
		if !found {
			return false
		}
		attr := read.comparisonGit(ctx, repo, "check-attr", "-z", "filter", "--", path)
		if !attr.Success || attr.Stdout != path+"\x00filter\x00lfs\x00" {
			return false
		}
		digest, err := comparisonWorkingDigest(ctx, repo, path)
		if err != nil || digest != pointer.digest {
			return false
		}
	}
	return true
}

// resolveTree applies whole-file choices to Git's automatic result. Sync and
// Restore pin a single output for verified rename/edit conflicts. A local
// branch merge can also choose between two original file locations.
func (p *preparedMerge) resolveTree(runner *CommandRunner, repo string, choices []LocalMergeChoice, renames map[string][3]string) (string, string) {
	const invalid = "Choose a verified version for each conflict before merging."
	if len(choices) != len(p.Conflicts) {
		return "", invalid
	}
	if len(choices) == 0 {
		return p.pairACDs(runner, repo, p.Tree)
	}
	seen := make(map[string]bool, len(choices))
	expected := make(map[string]localMergeEntry)
	for _, choice := range choices {
		conflict, found := p.Conflicts[choice.Path]
		if !found || seen[choice.Path] {
			return "", invalid
		}
		seen[choice.Path] = true
		version, entry := conflict.file.Current, conflict.current
		switch choice.Side {
		case "incoming":
			version, entry = conflict.file.Incoming, conflict.incoming
		case "current":
		default:
			return "", invalid
		}
		switch version.State {
		case "absent":
		case "present":
			if entry.mode != "160000" && !runner.RunGit(repo, "--no-replace-objects", "cat-file", "-e", entry.oid+"^{blob}").Success {
				return "", invalid
			}
		default:
			return "", invalid
		}
		for _, path := range conflict.paths {
			expected[path] = localMergeEntry{}
		}
		if version.State == "present" {
			destination := version.Path
			if _, renamed := renames[choice.Path]; renamed {
				destination = choice.Path
			}
			expected[destination] = entry
		}
	}
	tree, failure := writeReviewedTree(runner, repo, p.Tree, expected)
	if failure != "" {
		return "", failure
	}
	return p.pairACDs(runner, repo, tree)
}

func writeReviewedTree(runner *CommandRunner, repo, original string, expected map[string]localMergeEntry) (string, string) {
	var removed, added strings.Builder
	zeroOID := strings.Repeat("0", len(original))
	for name, entry := range expected {
		fmt.Fprintf(&removed, "0 %s\t%s\x00", zeroOID, name)
		if entry.oid != "" {
			fmt.Fprintf(&added, "%s %s\t%s\x00", entry.mode, entry.oid, name)
		}
	}
	const failure = "The selected versions could not be combined. Refresh the review and check your choices."
	dir, err := os.MkdirTemp("", "iofabrik-merge-index-")
	if err != nil {
		return "", failure
	}
	defer os.RemoveAll(dir)
	index := runner.forReviewIndex(dir)
	if !index.RunGit(repo, "-c", "core.sparseCheckout=false", "read-tree", original).Success ||
		!index.RunGitWithStdin(repo, removed.String()+added.String(), "-c", "core.ignoreCase=false", "update-index", "-z", "--index-info").Success {
		return "", failure
	}
	result := index.RunGit(repo, "write-tree")
	tree := strings.TrimSpace(result.Stdout)
	if !result.Success || tree == "" {
		return "", failure
	}
	entries, ok := readLocalMergeTree(runner, repo, tree)
	if !ok || hasCheckoutAliases(entries, nil) {
		return "", failure
	}
	for path, entry := range expected {
		if entries[path] != entry {
			return "", failure
		}
	}
	// Refuse any structural interaction beyond the reviewed conflict paths.
	changes := runner.RunGit(repo, "--no-replace-objects", "diff", "--ignore-submodules=none", "--name-only", "--no-renames", "-z", original, tree, "--")
	if !changes.Success {
		return "", failure
	}
	for _, path := range strings.Split(strings.TrimSuffix(changes.Stdout, "\x00"), "\x00") {
		if _, ok := expected[path]; path != "" && !ok {
			return "", failure
		}
	}
	return tree, ""
}
