package services

import (
	"context"
	"crypto/sha256"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"iofabrik/internal/acdpair"
)

// LocalRecoveryReview describes an operation already in Git's live index.
// Staging a choice does not finish a merge or publish a branch.
type LocalRecoveryReview struct {
	Token          string              `json:"token"`
	Revision       string              `json:"revision"`
	CurrentBranch  string              `json:"currentBranch"`
	IncomingBranch string              `json:"incomingBranch"`
	Restore        bool                `json:"restore"`
	Files          []SessionReviewFile `json:"files"`
	Error          string              `json:"error,omitempty"`
	Ended          bool                `json:"ended,omitempty"`
}

func (g *GitService) GetLocalRecovery(repo string) LocalRecoveryReview {
	if mergeRepositoryOverridden() {
		return LocalRecoveryReview{Error: reviewEnvironmentError, Files: []SessionReviewFile{}}
	}
	release := sharedRepositoryCoordinator.lockRepo(repo)
	defer release()
	state := g.GetMergeState(repo)
	invalid := LocalRecoveryReview{Files: []SessionReviewFile{}, Error: reviewChanged}
	if state.HasLockFile {
		invalid.Error = state.UserMessage
		return invalid
	}
	if !state.AppOperation {
		invalid.Ended = state.StuckType == "" && g.runner.RunGit(repo, "rev-parse", "--verify", "HEAD").Success
		return invalid
	}
	op, ok := g.currentLocalOperation(repo, state.operationFile())
	if !ok {
		return invalid
	}
	revision, err := reviewRevision(g.runner, repo)
	if err != nil {
		return invalid
	}
	review := LocalRecoveryReview{Token: op.Token, Revision: revision, CurrentBranch: op.CurrentBranch,
		IncomingBranch: op.IncomingBranch, Restore: state.InRevert, Files: []SessionReviewFile{}}
	if review.Restore {
		review.IncomingBranch = "before " + op.IncomingOID[:8]
	}
	original, err := parseUnmergedEntries(op.Stages)
	if err != nil {
		return invalid
	}
	choices, err := op.recoveryIndex(g.runner, repo, false)
	if err != nil {
		return invalid
	}
	if len(original) > 0 {
		review.Files = g.localRecoveryFiles(repo, op, original, review.Restore, choices)
	}
	if stamp, err := reviewRevision(g.runner, repo); err != nil || stamp != revision {
		return invalid
	}
	return review
}

// A restore reverses the selected snapshot, so the common comparison is
// the snapshot itself and Incoming is its parent. A merge uses the original
// branch tips, even if the source moved while the project was closed.
func (g *GitService) localRecoveryFiles(repo string, op localOperation, original []unmergedPath, restore bool, choices map[string]string) []SessionReviewFile {
	runner := g.runner.forMergeRead()
	refs := [3]string{"", op.CurrentOID, op.IncomingOID}
	var conflicts map[string]localMergeConflict
	related := make(map[string][]string)
	if restore {
		refs[0] = op.IncomingOID
		refs[2] = localMergeRevision(runner, repo, op.IncomingOID+"^", "commit")
		// Git can put every stage at a later name. Use rename detection
		// only to find candidates, then match the original mode and blob.
		for _, tip := range refs[1:] {
			if tip == "" {
				continue
			}
			changes, err := localMergeFileChanges(runner, repo, refs[0], tip)
			if err != nil {
				continue
			}
			for _, change := range changes {
				if change.Status == "renamed" {
					linkLocalMergePaths(related, []string{change.OldPath, change.Path})
				}
			}
		}
	} else if merge, err := prepareMergeTree(runner, repo, op.CurrentOID, op.IncomingOID); err == nil {
		conflicts = merge.Conflicts
		if len(merge.Bases) == 1 {
			refs[0] = merge.Bases[0]
		}
	}
	in := reviewInputs{refs: refs, stages: make(map[string]map[int]unmergedStage), renames: make(map[string][3]string)}
	for i, ref := range refs {
		if ref != "" {
			in.trees[i], _ = readACDTree(context.Background(), runner, repo, ref)
		}
	}
	files := make([]SessionReviewFile, 0, len(original))
	for _, entry := range original {
		name := entry.path
		file := SessionReviewFile{Path: name, Conflicted: true}
		paths := [3]string{name, name, name}
		if c, ok := conflicts[name]; ok {
			paths = [3]string{c.file.Base.Path, c.file.Current.Path, c.file.Incoming.Path}
			file.PreviousPath, file.Status = c.file.PreviousPath, c.file.Status
		}
		if restore && len(related[name]) > 0 {
			aliases := collectLocalMergePaths(related, make(map[string]bool), name)
			for i, tree := range in.trees {
				stage, ok := entry.stages[i+1]
				if !ok || tree == nil {
					continue
				}
				for _, candidate := range aliases {
					if tree.objects[candidate] == stage.oid && tree.files[candidate].Mode == stage.mode {
						paths[i] = candidate
						break
					}
				}
			}
			if paths[0] != name {
				file.PreviousPath, file.Status = paths[0], "renamed"
			}
		}
		in.stages[name] = entry.stages
		in.renames[name] = paths
		for i, version := range []*SessionReviewVersion{&file.Base, &file.Current, &file.Incoming} {
			*version = SessionReviewVersion{Path: paths[i], Ref: refs[i], State: "unavailable"}
			if _, present := entry.stages[i+1]; !present {
				version.State, version.Fingerprint = "absent", "absent"
			} else if in.trees[i] != nil {
				*version = in.version(name, i, i != 0)
			}
		}
		file.Choice = choices[name]
		files = append(files, file)
	}
	return files
}

// Only the original conflict paths may change between restarts. A resolved
// path must match an entire side, including its mode or deletion. Never
// silently include unrelated staged edits in a save or discard them on cancel.
func (op *localOperation) recoveryIndex(runner *CommandRunner, repo string, capture bool) (map[string]string, error) {
	original, err := parseUnmergedEntries(op.Stages)
	if err != nil {
		return nil, err
	}
	paths := make(map[string]bool, len(original))
	for _, entry := range original {
		paths[entry.path] = true
	}
	index := runner.RunGit(repo, "ls-files", "--stage", "-z")
	if !index.Success {
		return nil, fmt.Errorf(reviewUnreadable)
	}
	hash := sha256.New()
	staged := make(map[string]localMergeEntry)
	var pending []string
	for _, row := range strings.Split(index.Stdout, "\x00") {
		if row == "" {
			continue
		}
		header, name, ok := strings.Cut(row, "\t")
		fields := strings.Fields(header)
		if !ok || len(fields) != 3 {
			return nil, fmt.Errorf(reviewUnreadable)
		}
		if !paths[name] {
			fmt.Fprintf(hash, "%s\x00", row)
		} else if fields[2] == "0" {
			staged[name] = localMergeEntry{mode: fields[0], oid: fields[1]}
		} else {
			pending = append(pending, row)
		}
	}
	other := fmt.Sprintf("%x", hash.Sum(nil))
	if capture {
		op.OtherEntries = other
	} else if other != op.OtherEntries {
		return nil, fmt.Errorf(reviewChanged)
	}
	active, err := parseUnmergedEntries(pending)
	if err != nil {
		return nil, err
	}
	unresolved := make(map[string]unmergedPath)
	for _, entry := range active {
		unresolved[entry.path] = entry
	}
	choices := make(map[string]string)
	for _, entry := range original {
		name := entry.path
		if live, ok := unresolved[name]; ok {
			if !maps.Equal(live.stages, entry.stages) {
				return nil, fmt.Errorf(reviewChanged)
			}
			hash.Reset()
			if err := hashReviewFile(hash, repo, name, false); err != nil {
				return nil, err
			}
			work := fmt.Sprintf("%x", hash.Sum(nil))
			if capture {
				op.Unresolved[name] = work
			} else if op.Unresolved[name] != work && !interruptedSideWrite(runner, repo, entry) {
				return nil, fmt.Errorf(reviewChanged)
			}
			continue
		}
		for i, side := range []string{"current", "incoming"} {
			stage := entry.stages[i+2]
			if stage.oid == staged[name].oid && stage.mode == staged[name].mode {
				choices[name] = side
				break
			}
		}
		if choices[name] == "" {
			return nil, fmt.Errorf(reviewChanged)
		}
	}
	return choices, nil
}

// A crash between replacing a file and staging it can leave an intact side
// in the worktree and the original three stages in the index.
func interruptedSideWrite(runner *CommandRunner, repo string, entry unmergedPath) bool {
	info, err := os.Lstat(filepath.Join(repo, filepath.FromSlash(entry.path)))
	if os.IsNotExist(err) {
		return entry.stages[2].oid == "" || entry.stages[3].oid == ""
	}
	if err != nil || !info.Mode().IsRegular() {
		return false
	}
	raw := runner.RunGit(repo, "hash-object", "--no-filters", "--", entry.path)
	oid := strings.TrimSpace(raw.Stdout)
	if raw.Success && oid != "" && (oid == entry.stages[2].oid || oid == entry.stages[3].oid) {
		return true
	}
	// The staged blob of a tracked LFS file is a pointer. Its worktree
	// counterpart must match the complete verified payload.
	for _, stage := range []int{2, 3} {
		object := entry.stages[stage].oid
		if object == "" {
			continue
		}
		size := runner.RunGit(repo, "cat-file", "-s", object)
		length, err := strconv.ParseInt(strings.TrimSpace(size.Stdout), 10, 64)
		if !size.Success || err != nil || length > 1024 {
			continue
		}
		data, err := runner.RunGitRaw(repo, "cat-file", "blob", object)
		if err != nil {
			continue
		}
		d, pointer, err := acdpair.LFSPointer(data)
		if err != nil || !pointer || d.SizeBytes != info.Size() {
			continue
		}
		f, err := os.Open(filepath.Join(repo, filepath.FromSlash(entry.path)))
		if err != nil {
			return false
		}
		got, err := acdpair.Hash(f)
		f.Close()
		if err == nil && got == d {
			return true
		}
	}
	return false
}

func (g *GitService) withLocalRecovery(repo, token, revision string, apply func(*GitService, MergeState, localOperation) OperationResult) OperationResult {
	g, release, err := g.reserveWrite(repo, g.recoveryWrite)
	if err != nil {
		return failedOp(err.Error())
	}
	defer release()
	state := g.GetMergeState(repo)
	if state.HasLockFile || !state.AppOperation {
		return failedOp(reviewChanged)
	}
	op, ok := g.currentLocalOperation(repo, state.operationFile())
	stamp, err := reviewRevision(g.runner, repo)
	if !ok || token != op.Token || err != nil || revision != stamp {
		return failedOp(reviewChanged)
	}
	g.runner = g.runner.forMergeRead()
	if _, err := op.recoveryIndex(g.runner, repo, false); err != nil {
		return failedOp(reviewChanged)
	}
	return apply(g, state, op)
}

func (g *GitService) ResolveRecoveryFile(repo, token, revision, path, side string) OperationResult {
	return g.withLocalRecovery(repo, token, revision, func(g *GitService, state MergeState, op localOperation) OperationResult {
		files, err := parseUnmergedEntries(op.Stages)
		if err != nil {
			return failedOp(reviewUnreadable)
		}
		for _, file := range files {
			if file.path != path {
				continue
			}
			display := g.localRecoveryFiles(repo, op, []unmergedPath{file}, state.InRevert, nil)[0]
			if side == "current" && display.Current.State == "unavailable" || side == "incoming" && display.Incoming.State == "unavailable" {
				return failedOp("This version is unavailable. Check your local files and reopen the review.")
			}
			current, err := g.loadConflictStageEntries(repo, path)
			if err != nil || len(current) != len(file.stages) {
				return failedOp(reviewChanged)
			}
			for i, stage := range file.stages {
				if current[i].oid != stage.oid || current[i].mode != stage.mode {
					return failedOp(reviewChanged)
				}
			}
			stage := conflictStageOurs
			if side == "incoming" {
				stage = conflictStageTheirs
			} else if side != "current" {
				return failedOp(reviewChanged)
			}
			// Materializing an LFS payload and running the clean filter can
			// take time. Recheck the operation, stages and working bytes at
			// the last point before replacing or deleting the file.
			unchanged := func() bool {
				current, ok := g.currentLocalOperation(repo, state.operationFile())
				if !ok || current.Token != token {
					return false
				}
				stamp, err := reviewRevision(g.runner, repo)
				_, pathErr := safeConflictDestination(repo, path)
				return err == nil && stamp == revision && pathErr == nil
			}
			defer g.publishRepoMutation(repo, RepoMutationMerge)
			if result := g.resolveConflictWithStage(repo, path, stage, side, unchanged); !result.Success {
				if result.Error == conflictFilterChanged || result.Error == reviewChanged {
					return result
				}
				return failedOp("Could not save this file choice. Check the file and reopen the review.")
			}
			return successOp("File choice saved.")
		}
		return failedOp(reviewChanged)
	})
}

func (g *GitService) FinishLocalRecovery(repo, token, revision string) OperationResult {
	return g.withLocalRecovery(repo, token, revision, func(g *GitService, state MergeState, op localOperation) OperationResult {
		if files := g.runner.RunGit(repo, "ls-files", "-u", "-z"); !files.Success || files.Stdout != "" {
			return failedOp("Choose a version for every conflicted file before saving.")
		}
		// Keeping Current everywhere can leave a squash or a restore with
		// no changes. End just that operation without making an empty save.
		if state.InRevert || state.InSquashMerge {
			diff := g.runner.RunGit(repo, "diff", "--cached", "--quiet", "--no-ext-diff", op.CurrentOID, "--")
			if diff.Success {
				if state.InRevert {
					defer g.publishRepoMutation(repo, RepoMutationContinue)
					if !g.runner.RunGit(repo, "revert", "--quit").Success {
						return failedOp(reviewUnreadable)
					}
				} else if !g.AbortMerge(repo).Success {
					return failedOp(reviewUnreadable)
				}
				return successOp("No changes to save.")
			}
			if diff.ExitCode != 1 {
				return failedOp(reviewUnreadable)
			}
		}
		// A hook can stage a different version after the last review check.
		// Bind the branch update to the exact tree and parents chosen here.
		tree := g.runner.RunGit(repo, "write-tree")
		if !tree.Success || !historyObjectID(trimOutput(tree.Stdout)) {
			return failedOp(reviewUnreadable)
		}
		if stamp, err := reviewRevision(g.runner, repo); err != nil || stamp != revision {
			return failedOp(reviewChanged)
		}
		selection := &saveSelection{
			Ref: "refs/heads/" + op.CurrentBranch, Base: op.CurrentOID, MergeTree: trimOutput(tree.Stdout),
		}
		if state.InMerge {
			selection.MergeParent = op.IncomingOID
		}
		g.runner.saveSelection = selection
		var result OperationResult
		if state.InRevert {
			result = g.ContinueRevert(repo)
		} else {
			message := fmt.Sprintf("Merge %s into %s", op.IncomingBranch, op.CurrentBranch)
			result = g.CompleteMerge(repo, message)
		}
		if !result.Success || localMergeHead(g.runner, repo) != selection.Ref || !selection.matchesCommit(g.runner, repo, "HEAD") {
			return failedOp("Could not finish saving. Check your project requirements and reopen the review.")
		}
		return successOp("Saved locally.")
	})
}

func (g *GitService) CancelLocalRecovery(repo, token, revision string) OperationResult {
	return g.withLocalRecovery(repo, token, revision, func(g *GitService, state MergeState, op localOperation) OperationResult {
		if err := checkRestoreAdditions(g.runner, repo, op.CurrentOID, op.Unresolved); err != nil {
			return failedOp(err.Error())
		}
		// A staged cache entry has no worktree stat information until Git
		// refreshes it. Abort must distinguish this from an outside edit.
		if !g.runner.RunGit(repo, "update-index", "--unmerged", "--refresh").Success {
			return failedOp(reviewChanged)
		}
		var result OperationResult
		if state.InRevert {
			result = g.AbortRevert(repo)
		} else {
			result = g.AbortMerge(repo)
		}
		if !result.Success {
			return failedOp("Could not restore the project. Check your files and reopen the review.")
		}
		return successOp("Restored the original files on " + op.CurrentBranch + ".")
	})
}
