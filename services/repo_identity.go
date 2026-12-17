package services

import (
	"path/filepath"
	"runtime"
	"strings"
)

// A repository is identified by the directory all of its worktrees share, not
// by the path the caller happened to open. Two linked worktrees of one project
// must resolve to one identity, otherwise "one active review per repository"
// and per-repository serialization both silently stop working.

// A worktree may move or be replaced while the app stays open. Resolve its
// current registration before choosing the repository lock.
func repositoryIdentity(runner gitAdminPathRunner, repoPath string) (string, error) {
	commonDir, err := gitCommonDirPath(runner, repoPath)
	if err != nil {
		return "", err
	}
	return normalizeRepositoryKey(commonDir), nil
}

// normalizeRepositoryKey folds a filesystem path into a comparable key.
// Symlinks are resolved so two routes to one repository agree, and Windows
// paths are compared case-insensitively because the filesystem is.
func normalizeRepositoryKey(path string) string {
	cleaned := filepath.Clean(strings.TrimSpace(path))
	if resolved, err := filepath.EvalSymlinks(cleaned); err == nil {
		cleaned = resolved
	}
	if runtime.GOOS == "windows" {
		return strings.ToLower(cleaned)
	}
	return cleaned
}
