package services

import (
	"context"
	"os"
	"path/filepath"
	"strings"
)

// Only an actual unique Git rename can move a retained working subject. Copies
// keep their retained source; a deletion has no replacement inferred from names.
func comparisonOutgoingWorkingRename(name string, files []FileStatus) (string, bool) {
	targets := map[string]bool{}
	for _, file := range files {
		if file.Status == "renamed" && file.OldPath == name && file.Path != name {
			targets[file.Path] = true
		}
	}
	if len(targets) > 1 {
		return "", true
	}
	for target := range targets {
		return target, false
	}
	return name, false
}
func comparisonWorkingPathAbsent(ctx context.Context, repo, name string) bool {
	root, status := openPreviewProjectRoot(repo)
	if root == nil || status != ACDPreviewVerified {
		return false
	}
	defer root.Close()
	parts := strings.Split(name, "/")
	for i := range parts {
		if ctx.Err() != nil {
			return false
		}
		info, err := root.Lstat(filepath.FromSlash(strings.Join(parts[:i+1], "/")))
		if comparisonPathAbsent(err) {
			return true
		}
		if err != nil || previewSnapshotReparse(info) || info.Mode()&os.ModeSymlink != 0 {
			return false
		}
		if i != len(parts)-1 && !info.IsDir() {
			return info.Mode().IsRegular()
		}
	}
	return false
}
