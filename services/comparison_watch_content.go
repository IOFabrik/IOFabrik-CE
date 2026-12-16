package services

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"

	"iofabrik/internal/acdpair"
)

// comparisonContentIdentity reads no normalized models and retains only hashes.
// Metadata and notification generations remain independent capture race fences.
func (f *FileWatcherService) comparisonContentIdentity(ctx context.Context, w *comparisonWatch) (string, error) {
	inputs, err := f.comparisonContentInputs(ctx, w)
	if err != nil {
		return "", err
	}
	return comparisonContentDigest(inputs), nil
}

func (f *FileWatcherService) comparisonContentInputs(ctx context.Context, w *comparisonWatch) (map[string]string, error) {
	f.mu.Lock()
	if f.comparisonWatches[w.id] != w {
		f.mu.Unlock()
		return nil, fmt.Errorf("comparison monitoring released")
	}
	scopes := append([]comparisonWatchScope(nil), w.scopes...)
	git := f.comparisonGit
	acd := w.discoverACD
	for suspension := range f.suspensions {
		for _, scope := range scopes {
			if comparisonWatchRelevant(scope, suspension.path) {
				f.mu.Unlock()
				return nil, fmt.Errorf("comparison input publication is in progress")
			}
		}
	}
	f.mu.Unlock()
	if git == nil {
		return nil, fmt.Errorf("comparison inputs unavailable")
	}
	gitIdentity, _, err := git.comparisonWatchGitIdentity(ctx, w.repo, w.request)
	if err != nil {
		return nil, err
	}
	old, current, err := git.comparisonPair(ctx, w.repo, w.request)
	if err != nil {
		return nil, err
	}
	records := map[string]string{"git": gitIdentity, "pair": fmt.Sprintf("%q:%q", old, current)}
	if w.request.Kind == "working" {
		discovery, err := git.comparisonDiscoveryInputs(ctx, w.repo, w.request, old, acd)
		if err != nil {
			return nil, err
		}
		for name, value := range discovery {
			records[name] = value
		}
	}
	return comparisonContentPaths(ctx, w.repo, scopes, records, nil)
}

// Hash each working path once, including directory and absence markers.
func comparisonContentPaths(ctx context.Context, repo string, scopes []comparisonWatchScope, records, captured map[string]string) (map[string]string, error) {
	fileLimit := len(records) + maxComparisonWatchEntries
	add := func(name string, info fs.FileInfo, readErr error) error {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if _, exists := records[name]; exists {
			return nil
		}
		if len(records) >= fileLimit {
			return fmt.Errorf("comparison verification limit")
		}
		if comparisonPathAbsent(readErr) {
			records[name] = "absent"
			return nil
		}
		if readErr != nil {
			return readErr
		}
		if info.IsDir() && !previewSnapshotReparse(info) {
			records[name] = "directory"
			return nil
		}
		_, verified := captured[name]
		digest, err := comparisonContentFile(ctx, name, info, verified)
		if err != nil {
			return err
		}
		records[name] = digest
		return nil
	}
	for _, scope := range scopes {
		// Git control files are verified by the Git identity. Never hash arbitrary
		// refs, index bookkeeping, or lock-file churn as PLC content changes.
		if scope.admin || scope.path == filepath.Join(repo, ".git") {
			continue
		}
		if !scope.recursive {
			info, err := os.Lstat(scope.path)
			if err = add(scope.path, info, err); err != nil {
				return nil, err
			}
			continue
		}
		// A preview's manifest and attributes are capture dependencies. Other
		// parent-folder entries are not part of RSLogix5000Content monitoring.
		for _, name := range []string{acdpair.ContentRoot, acdpair.ManifestName, ".gitattributes"} {
			root := filepath.Join(scope.path, name)
			err := filepath.WalkDir(root, func(path string, entry fs.DirEntry, walkErr error) error {
				if walkErr != nil {
					return add(path, nil, walkErr)
				}
				info, err := entry.Info()
				return add(path, info, err)
			})
			if err != nil {
				return nil, err
			}
		}
	}
	return records, nil
}

func comparisonContentDigest(records map[string]string) string {
	keys := make([]string, 0, len(records))
	for name := range records {
		keys = append(keys, name)
	}
	sort.Strings(keys)
	hash := sha256.New()
	for _, name := range keys {
		fmt.Fprintf(hash, "%q:%s\n", name, records[name])
	}
	return hex.EncodeToString(hash.Sum(nil))
}

func comparisonContentFile(ctx context.Context, name string, before fs.FileInfo, rejectHardlinks bool) (string, error) {
	if before == nil || !before.Mode().IsRegular() || previewSnapshotReparse(before) {
		return "", fmt.Errorf("unsafe comparison input")
	}
	file, err := os.Open(name)
	if err != nil {
		return "", err
	}
	defer file.Close()
	opened, err := file.Stat()
	if err != nil || !samePreviewEntry(before, opened) {
		return "", fmt.Errorf("comparison input changed")
	}
	if rejectHardlinks {
		if linked, err := previewSnapshotHardlink(file, opened); err != nil || linked {
			return "", fmt.Errorf("unsafe comparison input")
		}
	}
	hash := sha256.New()
	n, err := io.Copy(hash, io.LimitReader(previewContextReader{ctx, file}, before.Size()+1))
	if err != nil {
		return "", err
	}
	after, err := file.Stat()
	if err != nil || n != before.Size() || !samePreviewEntry(before, after) {
		return "", fmt.Errorf("comparison input changed")
	}
	current, err := os.Lstat(name)
	if err != nil || !samePreviewEntry(before, current) {
		return "", fmt.Errorf("comparison input changed")
	}
	return hex.EncodeToString(hash.Sum(nil)), nil
}
