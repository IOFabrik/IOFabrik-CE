package services

import (
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
)

const previewRecoveryMessage = "Preview recovery needs attention. Check the project folder before generating another preview."

// Match the helper's Windows Known Folder, including when a launcher overrides
// LOCALAPPDATA for UI settings. SDK coordination must remain per Windows user.
var previewStateDirectory = platformPreviewStateDirectory

func previewPathKey(path string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(normalizeRepositoryKey(path))))
}

func acquirePreviewLock(path string, exclusive bool) (func(), error) {
	return acquirePreviewFileLock(path, exclusive, false)
}

func acquirePreviewFileLock(path string, exclusive, wait bool) (func(), error) {
	if !filepath.IsAbs(path) {
		return nil, fmt.Errorf("cannot resolve preview storage")
	}
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return nil, err
	}
	// Cache roots may be symlinks. Resolve the directory so aliases acquire
	// the same lock, while still rejecting a linked lock file itself.
	dir, err := filepath.EvalSymlinks(filepath.Dir(path))
	if err != nil {
		return nil, err
	}
	path = filepath.Join(dir, filepath.Base(path))
	file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err = previewPhysicalPath(path); err == nil {
		err = lockPreviewFile(file, exclusive, wait)
	}
	if err != nil {
		file.Close()
		return nil, err
	}
	return func() { _ = file.Close() }, nil
}

func previewPhysicalPath(path string) error {
	for part := filepath.Clean(path); ; part = filepath.Dir(part) {
		if _, err := previewFileIdentity(part); err != nil {
			return err
		}
		if filepath.Dir(part) == part {
			return nil
		}
	}
}

func previewRoot(runner gitAdminPathRunner, repo string) (string, error) {
	result := runner.RunGit(repo, "rev-parse", "--path-format=absolute", "--show-toplevel")
	if !result.Success {
		return "", fmt.Errorf("cannot resolve project")
	}
	return filepath.Clean(strings.TrimSpace(result.Stdout)), nil
}

// User operations invalidate pending output and share only the short directory
// publication lease. SDK work never owns this lease. Preview storage and recovery
// failures cannot make ordinary repository operations unavailable.
var previewMutationErrors sync.Map

func previewMutationStampPath(common string) string {
	return filepath.Join(previewStateDirectory(), "repo-locks", previewPathKey(common)+".mutation.json")
}

func previewMutationLease(repo string) (func(), error) {
	noop := func() {}
	if repo == "" {
		return noop, nil
	}
	if info, err := os.Stat(repo); err == nil && !info.IsDir() {
		repo = filepath.Dir(repo)
	}
	runner := NewCommandRunner()
	runner.previewOwner = true
	common, err := gitCommonDirPath(runner, repo)
	if err != nil {
		return noop, nil
	}
	key := normalizeRepositoryKey(common)
	release, err := acquirePreviewFileLock(filepath.Join(previewStateDirectory(), "repo-locks", previewPathKey(common)+".lock"), false, true)
	if err != nil {
		previewMutationErrors.Store(key, err)
		return noop, nil
	}
	if err := previewWriteJSON(previewMutationStampPath(common), newPreviewOperationID()); err != nil {
		previewMutationErrors.Store(key, err)
	} else {
		previewMutationErrors.Delete(key)
	}
	return release, nil
}

func (r *CommandRunner) previewCommandLease(workDir, name string, args []string) (func(), error) {
	if r.previewOwner || workDir == "" || (name != GitPath() && name != "git") {
		return func() {}, nil
	}
	command := ""
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "-c" || arg == "-C" || arg == "--git-dir" || arg == "--work-tree" {
			i++
			continue
		}
		if strings.HasPrefix(arg, "-") {
			continue
		}
		command = arg
		args = args[i:]
		break
	}
	// Review pins and cache downloads cannot change the inputs of a local
	// ACD generation. Ordinary fetches and ref updates still invalidate it.
	if r.reviewStorage && (command == "fetch" || command == "update-ref" ||
		command == "lfs" && len(args) == 2 && (args[1] == "version" || args[1] == "smudge")) {
		return func() {}, nil
	}
	// A merge review combines versions in a private index and in new objects.
	// The project files, index and branches stay as they are.
	if r.localRead && (command == "hash-object" || command == "grep" || command == "merge-file" && slices.Contains(args, "-p") ||
		r.reviewIndex && (command == "read-tree" && len(args) == 2 || command == "update-index" || command == "write-tree")) {
		return func() {}, nil
	}
	switch command {
	case "rev-parse", "status", "diff", "log", "show", "show-ref", "ls-files", "ls-tree", "cat-file", "check-attr", "check-ignore", "merge-base", "rev-list", "for-each-ref", "version", "ls-remote", "check-ref-format":
		return func() {}, nil
	case "branch":
		if len(args) == 2 && (args[1] == "--show-current" || args[1] == "-vv" || args[1] == "-r") {
			return func() {}, nil
		}
		if len(args) == 3 && args[1] == "-a" && strings.HasPrefix(args[2], "--format=") {
			return func() {}, nil
		}
	case "remote":
		if len(args) == 1 || (len(args) == 2 && args[1] == "-v") || (len(args) == 3 && args[1] == "get-url") {
			return func() {}, nil
		}
	case "stash":
		if len(args) == 3 && args[1] == "list" && strings.HasPrefix(args[2], "--pretty=") {
			return func() {}, nil
		}
	case "reflog":
		if len(args) == 4 && strings.HasPrefix(args[1], "--format=") && args[2] == "-n" {
			return func() {}, nil
		}
	case "clean":
		if len(args) == 2 && args[1] == "-fdn" {
			return func() {}, nil
		}
	case "lfs":
		// Cache-only downloads can restore an unavailable review side.
		// Keep checkout, pull and cache pruning behind the write guard.
		if len(args) >= 2 && args[1] == "fetch" && !slices.Contains(args, "--prune") && !slices.Contains(args, "-p") {
			return previewMutationLease(workDir)
		}
		if len(args) == 2 && (args[1] == "env" || args[1] == "version") {
			return func() {}, nil
		}
		if slices.Equal(args, []string{"lfs", "locks", "--json"}) || slices.Equal(args, []string{"lfs", "locks", "--verify", "--json"}) {
			return func() {}, nil
		}
		if len(args) == 3 && ((args[1] == "status" && args[2] == "--porcelain") ||
			(args[1] == "pointer" && strings.HasPrefix(args[2], "--file=")) ||
			(args[1] == "prune" && args[2] == "--dry-run")) {
			return func() {}, nil
		}
	case "hash-object":
		if len(args) == 3 && strings.HasPrefix(args[1], "--path=") && args[2] == "--stdin" {
			return func() {}, nil
		}
	case "config":
		if len(args) == 5 && args[1] == "--null" && args[2] == "--show-origin" && args[3] == "--name-only" && args[4] == "--list" {
			return func() {}, nil
		}
		if len(args) == 4 && args[1] == "--type=bool" && args[2] == "--get" && args[3] == "core.useReplaceRefs" {
			return func() {}, nil
		}
		if len(args) == 4 && args[1] == "--null" && args[2] == "--get-regexp" {
			return func() {}, nil
		}
		if len(args) == 5 && args[1] == "--null" && args[2] == "--name-only" && args[3] == "--get-regexp" {
			return func() {}, nil
		}
		if len(args) > 1 && args[1] == "--local" {
			args = args[1:]
		}
		if len(args) == 2 && (args[1] == "--list" || !strings.HasPrefix(args[1], "-")) {
			return func() {}, nil
		}
		if len(args) == 3 && (args[1] == "--get" || args[1] == "--get-all") {
			return func() {}, nil
		}
	case "symbolic-ref":
		// Only the existing query forms are read-only; setting/deleting a
		// symbolic reference must hold a mutation lease too.
		if len(args) == 3 && (args[1] == "-q" || args[1] == "--quiet" || args[1] == "--short") && args[2] == "HEAD" {
			return func() {}, nil
		}
		if len(args) == 4 && args[1] == "--quiet" && args[2] == "--no-recurse" &&
			(args[3] == "HEAD" || strings.HasPrefix(args[3], "refs/heads/")) {
			return func() {}, nil
		}
	case "worktree":
		if len(args) == 4 && args[1] == "list" && args[2] == "--porcelain" && args[3] == "-z" {
			return func() {}, nil
		}
	}
	if r.projectWrite != nil && !r.localRead {
		switch command {
		case "lfs", "add", "am", "bisect", "branch", "checkout", "cherry-pick", "clean", "commit", "merge", "mv", "pull", "push",
			"read-tree", "rebase", "reset", "restore", "revert", "rm", "stash", "switch", "update-index", "update-ref":
			return r.projectWrite.mutationLease(workDir)
		}
	}
	return previewMutationLease(workDir)
}
