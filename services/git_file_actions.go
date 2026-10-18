package services

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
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
	g = g.withLDSDKPolicy()
	if strings.TrimSpace(message) == "" || len(paths) == 0 {
		return failedOp("Select at least one changed file and describe your changes before saving.")
	}
	var pairing *acdSaveContext
	if g.runner.ldsdkActive() {
		release, err := previewMutationLease(repoPath)
		if err != nil {
			return failedOp(err.Error())
		}
		release()
		activeLDSDKOperations.Add(1)
		defer activeLDSDKOperations.Add(-1)
		unlock := sharedRepositoryCoordinator.lockKey(repositoryLockKey(g.runner, repoPath))
		defer unlock()
		branch := g.runner.RunGit(repoPath, "symbolic-ref", "-q", "HEAD")
		head := g.runner.RunGit(repoPath, "rev-parse", "--verify", "HEAD")
		if !branch.Success {
			return failedOp("Switch to a project branch before saving.")
		}
		pairing = &acdSaveContext{Ref: strings.TrimSpace(branch.Stdout)}
		if head.Success {
			pairing.Base = strings.TrimSpace(head.Stdout)
		}
		prepared, err := g.prepareACDSave(repoPath, paths)
		if err != nil {
			GetDebugLogger().Log(LogLevelError, LogCategoryError, "GitService.CommitFiles", acdPairMessage, LogDetails{Error: err.Error()}, 0)
			var failure acdSaveError
			if errors.As(err, &failure) {
				return failedOp(failure.message)
			}
			return failedOp(acdPairMessage)
		}
		paths = prepared
		if len(paths) == 0 {
			return successOp("Project files are current. There are no changes to save.")
		}
	}
	release, err := previewMutationLease(repoPath)
	if err != nil {
		return failedOp(err.Error())
	}
	defer release()
	defer g.publishRepoMutation(repoPath, RepoMutationCommit)
	if strings.TrimSpace(message) == "" || len(paths) == 0 {
		return failedOp("Select at least one changed file and describe your changes before saving.")
	}
	if ready := g.requireSaveBranch(repoPath); !ready.Success {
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
	selected := map[string]bool{}
	var additions, removals []string
	for _, path := range paths {
		file, ok := changes[path]
		if !ok {
			return failedOp("The selected files have changed. Refresh the project and select the files again.")
		}
		selected[path] = true
		_, err := os.Lstat(filepath.Join(repoPath, filepath.FromSlash(path)))
		if file.Status == "deleted" || os.IsNotExist(err) || errors.Is(err, syscall.ENOTDIR) {
			removals = append(removals, path)
		} else if err != nil {
			return failedOp("The selected files could not be read. Refresh the project and try again.")
		} else {
			additions = append(additions, path)
		}
		if file.OldPath != "" {
			selected[file.OldPath] = true
			removals = append(removals, file.OldPath)
		}
	}
	indexResult := g.runner.RunGit(repoPath, "rev-parse", "--path-format=absolute", "--git-path", "index")
	if !indexResult.Success {
		return failedOp("The project could not be prepared. Refresh it and try saving again.")
	}
	indexPath := strings.TrimSpace(indexResult.Stdout)
	lockPath := indexPath + ".lock"
	lock, err := os.OpenFile(lockPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return failedOp("Another operation is using this project. Wait for it to finish and try saving again.")
	}
	lock.Close()
	defer os.Remove(lockPath)
	dir, err := os.MkdirTemp(filepath.Dir(indexPath), "iofabrik-save-")
	if err != nil {
		return failedOp("The project could not be prepared. Check available disk space and try again.")
	}
	defer os.RemoveAll(dir)
	save := *g.runner
	save.indexFile = filepath.Join(dir, "index")
	if pairing != nil {
		pairing.Paths = selected
		save.acdSave = pairing
	}
	base := "HEAD"
	if !g.runner.RunGit(repoPath, "rev-parse", "--verify", "HEAD").Success {
		base = "--empty"
	}
	if !save.RunGit(repoPath, "read-tree", base).Success {
		return failedOp("The project could not be prepared. Refresh it and try saving again.")
	}
	before := save.RunGit(repoPath, "write-tree")
	if !before.Success {
		return failedOp("The project could not be prepared. Refresh it and try saving again.")
	}
	// Remove exact entries before adding replacements. Passing a deleted path
	// to add/commit would also consume a recreated file or a new directory.
	if len(removals) > 0 && !save.RunGitWithStdin(repoPath, strings.Join(removals, "\x00")+"\x00", "update-index", "--force-remove", "-z", "--stdin").Success {
		return failedOp("The selected files could not be prepared. Refresh the project and try again.")
	}
	if len(additions) > 0 && !save.RunGitWithStdin(repoPath, strings.Join(additions, "\x00")+"\x00", "--literal-pathspecs", "add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul").Success {
		return failedOp("The selected files could not be prepared. Refresh the project and try again.")
	}
	changed := save.RunGit(repoPath, "diff", "--cached", "--name-only", "--no-renames", "-z", strings.TrimSpace(before.Stdout))
	if !changed.Success {
		return failedOp("The selected files could not be checked. Refresh the project and try again.")
	}
	for _, path := range strings.Split(changed.Stdout, "\x00") {
		if path != "" && !selected[path] {
			return failedOp("These files replace other changed paths. Select both the removed files and their replacements before saving.")
		}
	}
	// Keep the real index locked, and prepare its replacement without touching
	// unrelated staged contents. Failed commits leave the original index intact.
	retained := *g.runner
	retained.indexFile = filepath.Join(dir, "retained")
	original, err := os.ReadFile(indexPath)
	if os.IsNotExist(err) {
		original, err = os.ReadFile(save.indexFile)
	}
	if err == nil {
		err = os.WriteFile(retained.indexFile, original, 0600)
	}
	if err != nil {
		return failedOp("The project could not be prepared. Check available disk space and try again.")
	}
	filterEntries := func(output string, included bool) string {
		var entries strings.Builder
		for _, entry := range strings.Split(output, "\x00") {
			_, path, ok := strings.Cut(entry, "\t")
			if ok && selected[path] == included {
				entries.WriteString(entry + "\x00")
			}
		}
		return entries.String()
	}
	originalEntries := retained.RunGit(repoPath, "ls-files", "--stage", "-z")
	if !originalEntries.Success {
		return failedOp("The pending changes could not be checked. Refresh the project and try again.")
	}
	unselected := filterEntries(originalEntries.Stdout, false)
	var names strings.Builder
	for path := range selected {
		names.WriteString(path + "\x00")
	}
	prepareIndex := func() bool {
		entries := save.RunGit(repoPath, "ls-files", "--stage", "-z")
		if !entries.Success || !retained.RunGitWithStdin(repoPath, names.String(), "update-index", "--force-remove", "-z", "--stdin").Success ||
			!retained.RunGitWithStdin(repoPath, filterEntries(entries.Stdout, true), "update-index", "-z", "--index-info").Success {
			return false
		}
		pending := retained.RunGit(repoPath, "ls-files", "--stage", "-z")
		return pending.Success && filterEntries(pending.Stdout, false) == unselected
	}
	// Adding a file can silently remove staged descendants (or an ancestor).
	// Validate the retained index before creating any commit.
	if !prepareIndex() {
		return failedOp("The selected files could not be prepared without changing other pending files. Select both the removed files and their replacements, then try again.")
	}
	if g.runner.ldsdkActive() {
		candidate := save.RunGit(repoPath, "write-tree")
		if !candidate.Success {
			return failedOp(acdPairMessage)
		}
		if err := verifyACDRevision(&save, repoPath, strings.TrimSpace(candidate.Stdout)); err != nil {
			return failedOp(acdPairMessage)
		}
		if err := verifyACDLocalPayloads(&save, repoPath, strings.TrimSpace(candidate.Stdout)); err != nil {
			return failedOp("A required Git LFS project is unavailable. Download its content and save again.")
		}
	}
	candidate := save.RunGit(repoPath, "write-tree")
	noChanges := candidate.Success && strings.TrimSpace(candidate.Stdout) == strings.TrimSpace(before.Stdout)
	if !noChanges && !save.RunGit(repoPath, "commit", "-m", message).Success {
		return failedOp("The selected files could not be saved. Your changes are still available; check the project and try again.")
	}
	// Hooks can edit the index after Git has captured its tree. Reconcile from
	// the accepted commit, leaving those later edits as working-copy changes.
	if !noChanges && !save.RunGit(repoPath, "read-tree", "HEAD").Success {
		return failedOp("The snapshot was saved, but pending files could not be refreshed. Reopen the project.")
	}
	if !prepareIndex() || replaceFileAtomic(retained.indexFile, indexPath) != nil {
		return failedOp("The snapshot was saved, but pending changes could not be refreshed. Reopen the project and check its files before saving again.")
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
	checkClean := func() OperationResult {
		status := g.runner.RunGit(repoPath, "--literal-pathspecs", "status", "--porcelain=v1", "-z", "--untracked-files=all", "--", path)
		if !status.Success {
			return failedOp("This file could not be checked. Refresh the project and try again.")
		}
		dirty := failedOp("This file has unsaved changes. Save or discard its changes before restoring it.")
		if status.Stdout != "" {
			return dirty
		}
		// Status can trust cached metadata or hide edits behind index flags.
		// Hash the actual contents, using Git's clean filters for regular files.
		info, err := os.Lstat(filepath.Join(repoPath, filepath.FromSlash(path)))
		if err != nil {
			return dirty
		}
		var working CommandResult
		if info.Mode()&os.ModeSymlink != 0 {
			target, err := os.Readlink(filepath.Join(repoPath, filepath.FromSlash(path)))
			if err != nil {
				return failedOp("This file could not be checked. Refresh the project and try again.")
			}
			working = g.runner.RunGitWithStdin(repoPath, target, "hash-object", "--stdin", "--no-filters")
		} else if info.Mode().IsRegular() {
			working = g.runner.RunGit(repoPath, "hash-object", "--path="+path, "--", path)
		} else {
			return dirty
		}
		saved := g.runner.RunGit(repoPath, "rev-parse", "--verify", "HEAD:"+path)
		if !working.Success || !saved.Success {
			return failedOp("This file could not be checked. Refresh the project and try again.")
		}
		if strings.TrimSpace(working.Stdout) != strings.TrimSpace(saved.Stdout) {
			return dirty
		}
		return successOp("")
	}
	if result := checkClean(); !result.Success {
		return result
	}
	destination, err := safeConflictDestination(repoPath, path)
	if err != nil {
		return failedOp("This file cannot be restored here. Refresh the project and select an existing file.")
	}
	g = g.forGitOperation()
	// Read small blobs to detect historical LFS pointers independently of today's
	// attributes. Resolve the binary before touching the user's working file.
	size := g.runner.RunGit(repoPath, "cat-file", "-s", oid+":"+path)
	blobSize, sizeErr := strconv.ParseInt(strings.TrimSpace(size.Stdout), 10, 64)
	if !size.Success || sizeErr != nil {
		return failedOp("This snapshot could not be read. Refresh History and try again.")
	}
	var lfsContent []byte
	if blobSize <= 1024 {
		blob, err := g.runner.RunGitRaw(repoPath, "cat-file", "blob", oid+":"+path)
		if err != nil {
			return failedOp("This snapshot could not be read. Refresh History and try again.")
		}
		if isLFSPointer(blob) {
			if !NewLFSService().IsLFSInstalled() {
				return failedOp("Large File Storage is required to restore this file. Install it in Settings and try again.")
			}
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
			defer cancel()
			resolved := g.runner.RunWithContextAndStdin(ctx, repoPath, string(blob), GitPath(), "lfs", "smudge", "--", path)
			if !resolved.Success || isLFSPointer([]byte(resolved.Stdout)) {
				return failedOp("The stored file could not be downloaded. Check Large File Storage and your connection, then try again.")
			}
			lfsContent = []byte(resolved.Stdout)
		}
	}
	// Downloads can take time. Refuse to overwrite edits made while waiting.
	if result := checkClean(); !result.Success {
		return result
	}
	if lfsContent != nil {
		entry := g.runner.RunGit(repoPath, "--literal-pathspecs", "ls-tree", "-z", oid, "--", path)
		mode := os.FileMode(0644)
		if strings.HasPrefix(entry.Stdout, "100755 ") {
			mode = 0755
		}
		if !entry.Success || writeResolvedConflictFile(destination, lfsContent, mode) != nil {
			return failedOp("The file could not be restored. Check that it is available and try again.")
		}
	} else {
		result := g.runner.RunGit(repoPath, "--literal-pathspecs", "restore", "--source="+oid, "--worktree", "--", path)
		if !result.Success {
			return failedOp("The file could not be restored. Check that it is available and try again.")
		}
	}
	// The restored change must appear in Save even if the imported project hid
	// this path. Only clear this file's flags; retain all staged contents.
	if !g.runner.RunGit(repoPath, "update-index", "--no-assume-unchanged", "--", path).Success ||
		!g.runner.RunGit(repoPath, "update-index", "--no-skip-worktree", "--", path).Success {
		return failedOp("The file was restored, but its changes could not be shown. Reopen the project before saving.")
	}
	g.publishRepoMutation(repoPath, RepoMutationWorkingTree)
	return successOp("File restored. Review its changes before saving.")
}
