package services

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"iofabrik/internal/acdpair"
)

const conflictFilterChanged = "Git would change this file when saving it. Check the file settings for this project or choose another version."

type conflictStageEntry struct {
	stage int
	mode  string
	oid   string
}

// conflictOperationActive reports whether repoPath is mid-operation in a way
// that can leave conflict stages in the index. It is the gate the exported
// entry points apply; callers that already know the answer pass it instead.
func (g *GitService) conflictOperationActive(repoPath string, includeRebase bool) bool {
	if guard := g.runner.projectWrite; guard != nil && guard.check(repoPath) != nil {
		return false
	}
	state := g.GetMergeState(repoPath)
	return state.InMerge || state.InSquashMerge || state.InCherryPick || state.InRevert ||
		(includeRebase && state.InRebase)
}

func (g *GitService) resolveConflictWithStage(repoPath string, filePath string, stage int, sideName string, unchanged func() bool) OperationResult {
	normalizedPath := filepath.ToSlash(filePath)
	destination, err := safeConflictDestination(repoPath, normalizedPath)
	if err != nil {
		return failedOp("Invalid conflict path")
	}
	if unchanged == nil && !g.conflictOperationActive(repoPath, true) {
		return failedOp("No merge in progress - cannot resolve conflict")
	}
	entries, err := g.loadConflictStageEntries(repoPath, normalizedPath)
	if err != nil || len(entries) == 0 {
		return failedOp("The file is no longer conflicted")
	}
	if unsafeMode := firstUnsafeConflictMode(entries); unsafeMode != "" {
		return failedOp(unsupportedConflictModeMessage(unsafeMode))
	}
	entry, present := entries[stage]
	if !present {
		if unchanged != nil && !unchanged() {
			return failedOp(reviewChanged)
		}
		if removeErr := os.Remove(destination); removeErr != nil && !os.IsNotExist(removeErr) {
			return failedOp("Failed to apply the selected deletion: " + removeErr.Error())
		}
		result := g.runner.RunGit(repoPath, "--literal-pathspecs", "rm", "--cached", "--ignore-unmatch", "--", normalizedPath)
		if !result.Success {
			return failedOp("Failed to stage the selected deletion: " + getErrorMessage(result))
		}
		return successOp(fmt.Sprintf("Resolved '%s' by keeping the %s file", normalizedPath, sideName))
	}

	content, err := g.runner.RunGitRaw(repoPath, "cat-file", "blob", entry.oid)
	if err != nil {
		return failedOp("Failed to read the selected file version")
	}
	mode := os.FileMode(0644)
	if entry.mode == "100755" {
		mode = 0755
	}
	// A crash must not leave an untracked candidate that blocks recovery.
	// Linked worktrees can be on a different volume from their Git directory.
	dir, err := gitDirPath(g.runner, repoPath)
	if err != nil {
		return failedOp(reviewUnreadable)
	}
	gitID, gitErr := previewFileIdentity(dir)
	workID, workErr := previewFileIdentity(filepath.Dir(destination))
	if gitErr != nil || workErr != nil {
		return failedOp(reviewUnreadable)
	}
	gitVolume, _, _ := strings.Cut(gitID, ":")
	workVolume, _, _ := strings.Cut(workID, ":")
	if gitVolume != workVolume {
		dir, err = os.MkdirTemp(filepath.Dir(filepath.Clean(repoPath)), ".iofabrik-recovery-*")
		if err != nil {
			return failedOp(reviewUnreadable)
		}
		defer os.Remove(dir)
	}
	err = replaceConflictFile(dir, destination, mode, unchanged, func(out *os.File) error {
		var digest acdpair.Digest
		var pointer bool
		var err error
		if len(content) <= 1024 {
			digest, pointer, err = acdpair.LFSPointer(content)
			if err != nil {
				return err
			}
		}
		if pointer {
			_, err = g.readLocalLFSPayload(context.Background(), repoPath, digest, false, out)
		} else {
			_, err = out.Write(content)
		}
		if err != nil {
			return err
		}
		// Hash the candidate using the destination's current attributes.
		// In particular, a former LFS path may no longer clean to a pointer.
		clean := g.runner.RunGit(repoPath, "hash-object", "--path="+normalizedPath, "--", out.Name())
		if !clean.Success || strings.TrimSpace(clean.Stdout) != entry.oid {
			return fmt.Errorf(conflictFilterChanged)
		}
		return nil
	})
	if err != nil {
		if err.Error() == conflictFilterChanged || err.Error() == reviewChanged {
			return failedOp(err.Error())
		}
		return failedOp("Failed to write the selected file version: " + err.Error())
	}
	// Stage exactly the side we verified. Git add can lose the executable bit
	// with core.filemode=false or reprocess a payload through a clean filter.
	result := g.runner.RunGit(repoPath, "update-index", "--add", "--cacheinfo", entry.mode+","+entry.oid+","+normalizedPath)
	if !result.Success {
		return failedOp("Failed to stage resolved file: " + getErrorMessage(result))
	}
	return successOp(fmt.Sprintf("Resolved '%s' by keeping the %s file", normalizedPath, sideName))
}

func safeConflictDestination(repoPath string, relativePath string) (string, error) {
	destination, err := safeRepoRelativePath(repoPath, relativePath)
	if err != nil {
		return "", err
	}
	realRepo, err := filepath.EvalSymlinks(repoPath)
	if err != nil {
		return "", err
	}
	realParent, err := filepath.EvalSymlinks(filepath.Dir(destination))
	if err != nil {
		return "", err
	}
	rel, err := filepath.Rel(realRepo, realParent)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("path escapes repository through a symbolic link")
	}
	return destination, nil
}

func writeResolvedConflictFile(destination string, content []byte, mode os.FileMode) error {
	return replaceConflictFile(filepath.Dir(destination), destination, mode, nil, func(out *os.File) error {
		_, err := out.Write(content)
		return err
	})
}

func replaceConflictFile(dir, destination string, mode os.FileMode, unchanged func() bool, write func(*os.File) error) error {
	if info, statErr := os.Lstat(destination); statErr == nil && info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("cannot replace a symbolic link while resolving a conflict")
	}
	temporary, err := os.CreateTemp(dir, ".iofabrik-conflict-*")
	if err != nil {
		return err
	}
	temporaryPath := temporary.Name()
	defer os.Remove(temporaryPath)
	if err = temporary.Chmod(mode); err == nil {
		err = write(temporary)
	}
	if err == nil {
		err = temporary.Sync()
	}
	if closeErr := temporary.Close(); err == nil {
		err = closeErr
	}
	if err == nil && unchanged != nil && !unchanged() {
		return fmt.Errorf(reviewChanged)
	}
	if err == nil {
		err = replaceFileAtomic(temporaryPath, destination)
	}
	return err
}

func (g *GitService) loadConflictStageEntries(repoPath string, filePath string) (map[int]conflictStageEntry, error) {
	result := g.runner.RunGit(repoPath, "--literal-pathspecs", "ls-files", "-u", "-z", "--", filePath)
	if !result.Success {
		return nil, fmt.Errorf("failed to read conflict stages: %s", getErrorMessage(result))
	}
	entries := make(map[int]conflictStageEntry)
	for _, record := range strings.Split(result.Stdout, "\x00") {
		if record == "" {
			continue
		}
		header, name, found := strings.Cut(record, "\t")
		fields := strings.Fields(header)
		if !found || name != filePath || len(fields) != 3 {
			return nil, fmt.Errorf("Git returned an invalid conflict stage entry")
		}
		stage, parseErr := strconv.Atoi(fields[2])
		if parseErr != nil || stage < 1 || stage > 3 || entries[stage].stage != 0 {
			return nil, fmt.Errorf("Git returned an invalid conflict stage number")
		}
		entries[stage] = conflictStageEntry{stage: stage, mode: fields[0], oid: fields[1]}
	}
	return entries, nil
}

func firstUnsafeConflictMode(entries map[int]conflictStageEntry) string {
	for stage := 1; stage <= 3; stage++ {
		entry, present := entries[stage]
		if present && entry.mode != "100644" && entry.mode != "100755" {
			return entry.mode
		}
	}
	return ""
}

func unsupportedConflictModeMessage(mode string) string {
	switch mode {
	case "120000":
		return "Symbolic link conflicts cannot be resolved as files. Use the repository recovery tools."
	case "160000":
		return "Submodule conflicts cannot be resolved as files. Use the repository recovery tools."
	default:
		return "This conflict uses an unsupported file type. Use the repository recovery tools."
	}
}
