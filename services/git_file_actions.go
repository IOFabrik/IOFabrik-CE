package services

import (
	"path/filepath"
	"strings"
)

// parseFileChanges reads porcelain v1 -z, where rename destinations precede
// their source and paths are never quoted (including spaces and newlines).
func parseFileChanges(output string) []FileStatus {
	files := []FileStatus{}
	records := strings.Split(output, "\x00")
	for i := 0; i < len(records); i++ {
		record := records[i]
		if len(record) < 4 {
			continue
		}
		file := FileStatus{Path: record[3:], Name: filepath.Base(record[3:]), Status: parseGitStatus(record[:2])}
		if strings.ContainsAny(record[:2], "RC") && i+1 < len(records) {
			i++
			if strings.Contains(record[:2], "R") {
				file.OldPath = records[i]
			}
		}
		files = append(files, file)
	}
	return files
}

// CommitFiles saves only the selected files, preserving unrelated index and
// working-copy changes. Rename sources are included with their destinations.
func (g *GitService) CommitFiles(repoPath, message string, paths []string) OperationResult {
	release, err := previewMutationLease(repoPath)
	if err != nil {
		return failedOp(err.Error())
	}
	defer release()
	defer g.publishRepoMutation(repoPath, RepoMutationCommit)
	if strings.TrimSpace(message) == "" || len(paths) == 0 {
		return failedOp("Select at least one changed file and describe your changes before saving.")
	}
	if ready := g.requireSaveReady(repoPath); !ready.Success {
		return ready
	}
	state := g.GetMergeState(repoPath)
	if state.InMerge || state.InSquashMerge || state.InCherryPick || state.InRevert || state.InRebase || state.InAM || state.HasConflicts {
		return failedOp("Finish or cancel the pending operation before saving selected files.")
	}
	status := g.runner.RunGit(repoPath, "status", "--porcelain=v1", "-z", "--untracked-files=all")
	if !status.Success {
		return failedOp("The changed files could not be checked. Refresh the project and try again.")
	}
	changes := map[string]FileStatus{}
	for _, file := range parseFileChanges(status.Stdout) {
		changes[file.Path] = file
	}
	selected := []string{}
	newFiles := []string{}
	for _, path := range paths {
		file, ok := changes[path]
		if !ok {
			return failedOp("The selected files have changed. Refresh the project and select the files again.")
		}
		selected = append(selected, path)
		if file.Status == "untracked" {
			newFiles = append(newFiles, path)
		}
		if file.OldPath != "" {
			selected = append(selected, file.OldPath)
		}
	}
	// --only reads selected working-copy contents and preserves unrelated staged
	// changes. Only untracked files need adding first; staged deletions no
	// longer match `add`, but are still valid paths for `commit --only`.
	if len(newFiles) > 0 {
		args := append([]string{"--literal-pathspecs", "add", "--"}, newFiles...)
		if !g.runner.RunGit(repoPath, args...).Success {
			return failedOp("The selected files could not be prepared. Refresh the project and try saving again.")
		}
	}
	args := append([]string{"--literal-pathspecs", "commit", "--only", "-m", message, "--"}, selected...)
	if !g.runner.RunGit(repoPath, args...).Success {
		return failedOp("The selected files could not be saved. Your changes are still available; check the project and try again.")
	}
	return successOp("Selected changes saved successfully")
}

// RestoreFileAtCommit restores an existing file to the working copy only.
// Missing historical paths and tracking a file across renames are unsupported.
func (g *GitService) RestoreFileAtCommit(repoPath, commitHash, path string) OperationResult {
	release, err := previewMutationLease(repoPath)
	if err != nil {
		return failedOp(err.Error())
	}
	defer release()
	if _, err := safeRepoRelativePath(repoPath, path); err != nil {
		return failedOp("This file cannot be restored here. Refresh the project and select an existing file.")
	}
	state := g.GetMergeState(repoPath)
	if state.InMerge || state.InSquashMerge || state.InCherryPick || state.InRevert || state.InRebase || state.InAM || state.HasConflicts {
		return failedOp("Finish or cancel the pending operation before restoring a file.")
	}
	revision := g.runner.RunGit(repoPath, "rev-parse", "--verify", "--end-of-options", commitHash+"^{commit}")
	if !revision.Success {
		return failedOp("This snapshot is unavailable. Refresh History and select another snapshot.")
	}
	oid := strings.TrimSpace(revision.Stdout)
	for _, ref := range []string{oid, "HEAD"} {
		kind := g.runner.RunGit(repoPath, "cat-file", "-t", ref+":"+path)
		if !kind.Success || strings.TrimSpace(kind.Stdout) != "blob" {
			return failedOp("Restore requires the same file path in this snapshot and the current project. Choose another file or snapshot.")
		}
	}
	status := g.runner.RunGit(repoPath, "--literal-pathspecs", "status", "--porcelain=v1", "-z", "--untracked-files=all", "--", path)
	if !status.Success {
		return failedOp("This file could not be checked. Refresh the project and try again.")
	}
	if status.Stdout != "" {
		return failedOp("This file has unsaved changes. Save or discard its changes before restoring it.")
	}
	if _, err := safeConflictDestination(repoPath, path); err != nil {
		return failedOp("This file cannot be restored here. Refresh the project and select an existing file.")
	}
	g = g.forGitOperation()
	result := g.runner.RunGit(repoPath, "--literal-pathspecs", "restore", "--source="+oid, "--worktree", "--", path)
	if !result.Success {
		return failedOp("The file could not be restored. Check that it is available and try again.")
	}
	g.publishRepoMutation(repoPath, RepoMutationWorkingTree)
	return successOp("File restored. Review its changes before saving.")
}
