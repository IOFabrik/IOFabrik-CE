package services

import (
	"context"
	"fmt"
	"io"
	"io/fs"
	"path/filepath"
	"strings"

	"iofabrik/internal/acdpair"
)

// comparisonLocalLFSPayload reads the content-addressed local cache directly.
// Git LFS storage is relative to Git's common directory, including worktrees;
// configured absolute storage is supported without guessing another cache.
func (g *GitService) comparisonLocalLFSPayload(ctx context.Context, repo string, pointer acdpair.Digest) ([]byte, error) {
	return g.readLocalLFSObject(ctx, repo, pointer, true)
}

func lfsObjectsPath(commonDir, storage string) (string, error) {
	if !filepath.IsAbs(commonDir) || strings.ContainsAny(commonDir+storage, "\r\n\x00") {
		return "", fmt.Errorf("LFS storage is unavailable")
	}
	if storage == "" {
		storage = "lfs"
	}
	if !filepath.IsAbs(storage) {
		if filepath.VolumeName(storage) != "" {
			return "", fmt.Errorf("LFS storage is unavailable")
		}
		storage = filepath.Join(commonDir, storage)
	}
	return filepath.Join(storage, "objects"), nil
}

// Availability checks verify the same object without allocating a second viewer payload.
func (g *GitService) readLocalLFSObject(ctx context.Context, repo string, pointer acdpair.Digest, capture bool) ([]byte, error) {
	return g.readLocalLFSPayload(ctx, repo, pointer, capture, nil)
}

// Recovery streams large payloads to a temporary file. The caller only
// replaces the working file after the digest and cache identity both match.
func (g *GitService) readLocalLFSPayload(ctx context.Context, repo string, pointer acdpair.Digest, capture bool, out io.Writer) ([]byte, error) {
	unavailable := func() ([]byte, error) { return nil, fmt.Errorf("LFS payload is unavailable") }
	if ctx.Err() != nil || !pointer.Valid() {
		return unavailable()
	}
	if capture && pointer.SizeBytes > maxViewerBytes {
		return nil, errViewerTooLarge
	}
	objects := g.localLFSObjects
	if objects == "" {
		common := g.comparisonGit(ctx, repo, "rev-parse", "--path-format=absolute", "--git-common-dir")
		configured := g.comparisonGit(ctx, repo, "config", "--get", "lfs.storage")
		if !common.Success || !configured.Success && configured.ExitCode != 1 {
			return unavailable()
		}
		var err error
		objects, err = lfsObjectsPath(strings.TrimSuffix(common.Stdout, "\n"), strings.TrimSuffix(configured.Stdout, "\n"))
		if err != nil {
			return unavailable()
		}
	}
	// Cache availability is an input to this captured original. Arm the exact
	// content-addressed path before opening it, including missing ancestors.
	// The callback belongs only to this eager capture, never to a shared cache.
	if g.localLFSDependency != nil {
		name := filepath.Join(objects, pointer.SHA256[:2], pointer.SHA256[2:4], pointer.SHA256)
		if err := g.localLFSDependency(ctx, name, ""); err != nil {
			return unavailable()
		}
	}

	root, status := openPreviewProjectRoot(objects)
	if root == nil || status != ACDPreviewVerified {
		return unavailable()
	}
	defer root.Close()
	observed := map[string]fs.FileInfo{}
	first, second := pointer.SHA256[:2], pointer.SHA256[2:4]
	for _, name := range []string{first, first + "/" + second} {
		if ctx.Err() != nil {
			return unavailable()
		}
		if _, status := observePreviewEntry(root, name, true, observed); status != ACDPreviewVerified {
			return unavailable()
		}
	}
	name := first + "/" + second + "/" + pointer.SHA256
	before, status := observePreviewEntry(root, name, false, observed)
	if status != ACDPreviewVerified || before.Size() != pointer.SizeBytes {
		return unavailable()
	}
	file, err := openObservedPreviewFile(root, name, before)
	if err != nil {
		return unavailable()
	}
	defer file.Close()
	var data []byte
	var digest acdpair.Digest
	reader := io.LimitReader(previewContextReader{ctx: ctx, r: file}, pointer.SizeBytes+1)
	if out != nil {
		reader = io.TeeReader(reader, out)
	}
	if capture {
		data, err = readViewerBytes(reader, pointer.SizeBytes)
		digest = acdpair.HashBytes(data)
	} else {
		digest, err = acdpair.Hash(reader)
	}
	if err != nil || ctx.Err() != nil || digest != pointer {
		return unavailable()
	}
	after, err := file.Stat()
	if err != nil || !samePreviewEntry(before, after) {
		return unavailable()
	}
	for path, before := range observed {
		after, err := root.Lstat(filepath.FromSlash(path))
		if err != nil || !samePreviewEntry(before, after) {
			return unavailable()
		}
	}
	confirmed, status := openPreviewProjectRoot(objects)
	if confirmed == nil || status != ACDPreviewVerified {
		return unavailable()
	}
	defer confirmed.Close()
	if !sameWorkingPreviewRoot(root, confirmed) || ctx.Err() != nil {
		return unavailable()
	}
	if g.localLFSDependency != nil {
		name := filepath.Join(objects, pointer.SHA256[:2], pointer.SHA256[2:4], pointer.SHA256)
		if err := g.localLFSDependency(ctx, name, pointer.SHA256); err != nil {
			return unavailable()
		}
	}
	return data, nil
}
