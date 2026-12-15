package services

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

type LocalMergeVersion struct {
	State       string `json:"state"`
	Ref         string `json:"ref"`
	Path        string `json:"path"`
	Fingerprint string `json:"fingerprint"`
	Error       string `json:"error,omitempty"`
}

type LocalMergeFile struct {
	Path         string             `json:"path"`
	PreviousPath string             `json:"previousPath,omitempty"`
	Status       string             `json:"status"`
	Conflicted   bool               `json:"conflicted"`
	Base         LocalMergeVersion  `json:"base"`
	Current      LocalMergeVersion  `json:"current"`
	Incoming     LocalMergeVersion  `json:"incoming"`
	Merged       *LocalMergeVersion `json:"merged,omitempty"`
}

type LocalMergeReview struct {
	ID             string                 `json:"id"`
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
	review                 LocalMergeReview
	repoPath, repoKey      string
	generation             uint64
	sourceRef, targetRef   string
	targetTree, mergedTree string
	conflicts              map[string]localMergeConflict
	completed              *LocalMergeReviewStatus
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
	runner := s.localMergeRunner()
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
	mergeBases := runner.RunGit(repoPath, "--no-replace-objects", "merge-base", "--all", review.TargetRevision, review.SourceRevision)
	if mergeBases.ExitCode == 1 {
		review.Status = localMergeStatus("error", "unrelated", "These branches have no shared history. Choose a different branch.")
		return review
	}
	draft := &localMergeDraft{
		review: review, repoPath: repoPath, repoKey: normalizeRepositoryKey(repoPath),
		sourceRef: sourceRef, targetRef: targetRef, generation: generation,
	}
	if !mergeBases.Success || !draft.capture(runner, strings.Fields(mergeBases.Stdout)) {
		if draft.review.Status.Reason != "" {
			review.Status = draft.review.Status
			return review
		}
		review.Status = localMergeStatus("error", "preparation_failed", "The merge review could not be prepared. Check that the project files are available, then refresh the review.")
		return review
	}
	id, err := newIntegrationSessionID()
	if err != nil {
		review.Status = localMergeStatus("error", "preparation_failed", "The merge review could not be opened. Refresh the review to try again.")
		return review
	}
	draft.review.ID = id
	draft.review.Status = draft.status(runner, draft.mergedTree)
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
	draft, completed := s.localMergeDraft(repoPath, reviewID)
	if draft == nil {
		return localMergeStatus("stale", "expired", "This review has expired. Refresh the review to prepare it again.")
	}
	if completed != nil {
		return *completed
	}
	return draft.status(s.localMergeRunner(), draft.mergedTree)
}

// ApplyLocalMergeReview saves the prepared result as one commit on the reviewed
// target. Only that local branch changes, and only if both branch tips still match.
func (s *IntegrationSessionService) ApplyLocalMergeReview(repoPath, reviewID string, choices []LocalMergeChoice) LocalMergeReviewStatus {
	release := sharedRepositoryCoordinator.lockRepo(repoPath)
	defer release()
	draft, completed := s.localMergeDraft(repoPath, reviewID)
	if draft == nil {
		return localMergeStatus("stale", "expired", "This review has expired. Refresh the review to prepare it again.")
	}
	if completed != nil {
		return *completed
	}
	runner := s.localMergeRunner()
	if status := draft.status(runner, draft.mergedTree); status.State != "ready" {
		return status
	}
	tree, failure := draft.resolveTree(runner, choices)
	if failure != "" {
		return localMergeStatus("blocked", "choices_invalid", failure)
	}
	var status LocalMergeReviewStatus
	if tree == draft.targetTree {
		if status = draft.status(runner, tree); status.State != "ready" {
			return status
		}
		status = localMergeStatus("noop", "", "The reviewed result has no changes to save.")
	} else {
		message := integrationResultMessage(integrationSession{SourceRef: draft.sourceRef, DestinationRef: draft.targetRef, MergeMode: integrationModeSquash})
		commit := runner.RunGit(draft.repoPath, "commit-tree", tree, "-p", draft.review.TargetRevision, "-m", message)
		if !commit.Success || strings.TrimSpace(commit.Stdout) == "" {
			return localMergeStatus("error", "commit_failed", "The result could not be saved. Check your Git author settings and try again.")
		}
		if status = draft.status(runner, tree); status.State != "ready" {
			return status
		}
		result := strings.TrimSpace(commit.Stdout)
		// The transaction rechecks the two refs together, including changes made
		// by a different Git process that does not share the app's repository lock.
		commands := fmt.Sprintf("option no-deref\x00verify %s\x00%s\x00option no-deref\x00update %s\x00%s\x00%s\x00",
			draft.sourceRef, draft.review.SourceRevision, draft.targetRef, result, draft.review.TargetRevision)
		if !runner.RunGitWithStdin(draft.repoPath, commands, "update-ref", "-m", message, "--stdin", "-z").Success {
			if status = draft.status(runner, tree); status.State != "ready" {
				return status
			}
			return localMergeStatus("blocked", "ref_locked", "The target branch is busy. Wait for the other operation to finish, then try again.")
		}
		status = localMergeStatus("applied", "", fmt.Sprintf("Merge saved on %s.", draft.review.TargetBranch))
		status.ResultRevision = result
		s.publishMutation(draft.repoPath)
	}
	s.mu.Lock()
	s.localMergeReviews[reviewID] = &localMergeDraft{repoKey: draft.repoKey, completed: &status}
	s.mu.Unlock()
	return status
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

func (s *IntegrationSessionService) localMergeRunner() *CommandRunner {
	runner := *s.git
	runner.localRead = true    // Disable implicit object downloads in partial clones.
	runner.exactObjects = true // The review pins the actual objects in the selected branches.
	return &runner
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

func localMergeRevision(runner *CommandRunner, repoPath, ref, objectType string) string {
	result := runner.RunGit(repoPath, "--no-replace-objects", "rev-parse", "--verify", "--end-of-options", ref+"^{"+objectType+"}")
	if !result.Success {
		return ""
	}
	return strings.TrimSpace(result.Stdout)
}

func (d *localMergeDraft) status(runner *CommandRunner, resultTree string) LocalMergeReviewStatus {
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
	ctx := context.Background()
	git := GitService{runner: runner}
	read, err := git.forLocalRead(ctx, d.repoPath)
	if err != nil {
		return localMergeStatus("blocked", "status_unavailable", "The open project's files could not be checked. Refresh the project before merging.")
	}
	defer read.closeLocalRead()
	if state := read.GetMergeState(d.repoPath); state.StuckType != "" {
		return localMergeStatus("blocked", "operation_in_progress", "Another operation is in progress. Finish or cancel it before merging.")
	}
	status := read.runner.RunGit(d.repoPath, "status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignore-submodules=none")
	if !status.Success || read.comparisonFilterScope(ctx, d.repoPath, d.review.SourceRevision) != nil {
		return localMergeStatus("blocked", "status_unavailable", "The open project's files could not be checked. Refresh the project before merging.")
	}
	if status.Stdout != "" && !localMergeHasOnlyUnchangedLFSPayloads(ctx, read, d.repoPath, status.Stdout) {
		return localMergeStatus("blocked", "dirty", "Save or set aside the changes in the open project before merging.")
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
	if d.mergedTree == d.targetTree && len(d.conflicts) == 0 {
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
	raw := read.comparisonGit(ctx, repo, "diff", "--raw", "--no-abbrev", "--no-renames", "--no-ext-diff",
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

func (d *localMergeDraft) resolveTree(runner *CommandRunner, choices []LocalMergeChoice) (string, string) {
	const invalid = "Choose a verified version for each conflict before merging."
	if len(choices) != len(d.conflicts) {
		return "", invalid
	}
	if len(choices) == 0 {
		return d.mergedTree, ""
	}
	var removed, added strings.Builder
	seen := make(map[string]bool, len(choices))
	expected := make(map[string]localMergeEntry)
	zeroOID := strings.Repeat("0", len(d.mergedTree))
	for _, choice := range choices {
		conflict, found := d.conflicts[choice.Path]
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
			if entry.mode != "160000" && !runner.RunGit(d.repoPath, "--no-replace-objects", "cat-file", "-e", entry.oid+"^{blob}").Success {
				return "", invalid
			}
			fmt.Fprintf(&added, "%s %s\t%s\x00", entry.mode, entry.oid, version.Path)
		default:
			return "", invalid
		}
		for _, path := range conflict.paths {
			fmt.Fprintf(&removed, "0 %s\t%s\x00", zeroOID, path)
			expected[path] = localMergeEntry{}
		}
		if version.State == "present" {
			expected[version.Path] = entry
		}
	}
	const failure = "The selected versions could not be combined. Refresh the review and check your choices."
	dir, err := os.MkdirTemp("", "iofabrik-merge-index-")
	if err != nil {
		return "", failure
	}
	defer os.RemoveAll(dir)
	index := *runner
	index.indexFile = filepath.Join(dir, "index")
	// Git still runs the project's post-index-change hook for an alternate index.
	hooks := "core.hooksPath=" + filepath.ToSlash(dir)
	if !index.RunGit(d.repoPath, "-c", hooks, "-c", "core.sparseCheckout=false", "read-tree", d.mergedTree).Success ||
		!index.RunGitWithStdin(d.repoPath, removed.String()+added.String(), "-c", hooks, "-c", "core.ignoreCase=false", "update-index", "-z", "--index-info").Success {
		return "", failure
	}
	result := index.RunGit(d.repoPath, "-c", hooks, "write-tree")
	tree := strings.TrimSpace(result.Stdout)
	if !result.Success || tree == "" {
		return "", failure
	}
	entries, ok := readLocalMergeTree(runner, d.repoPath, tree)
	if !ok {
		return "", failure
	}
	for path, entry := range expected {
		if entries[path] != entry {
			return "", failure
		}
	}
	// Refuse any structural interaction beyond the reviewed conflict paths.
	changes := runner.RunGit(d.repoPath, "--no-replace-objects", "diff", "--ignore-submodules=none", "--name-only", "--no-renames", "-z", d.mergedTree, tree, "--")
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
