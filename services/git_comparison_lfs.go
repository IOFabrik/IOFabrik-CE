package services

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"iofabrik/internal/acdpair"
)

func comparisonWorkingDigest(ctx context.Context, repo, name string) (acdpair.Digest, error) {
	root, err := os.OpenRoot(repo)
	if err != nil {
		return acdpair.Digest{}, err
	}
	defer root.Close()
	info, err := root.Lstat(filepath.FromSlash(name))
	if err != nil || !info.Mode().IsRegular() {
		return acdpair.Digest{}, fmt.Errorf("source is unavailable")
	}
	file, err := root.Open(filepath.FromSlash(name))
	if err != nil {
		return acdpair.Digest{}, err
	}
	defer file.Close()
	opened, err := file.Stat()
	if err != nil || !samePreviewEntry(info, opened) {
		return acdpair.Digest{}, fmt.Errorf("source changed")
	}
	var data []byte
	var digest acdpair.Digest
	if info.Size() <= 1024 {
		data, err = io.ReadAll(previewContextReader{ctx: ctx, r: file})
		digest = acdpair.HashBytes(data)
	} else {
		digest, err = acdpair.Hash(previewContextReader{ctx: ctx, r: file})
	}
	confirmed, e := root.Lstat(filepath.FromSlash(name))
	if err != nil || e != nil || !samePreviewEntry(info, confirmed) || digest.SizeBytes != info.Size() {
		return acdpair.Digest{}, fmt.Errorf("source changed")
	}
	if logical, pointer, err := acdpair.LFSPointer(data); pointer {
		return logical, err
	}
	return digest, nil
}

// Git still owns rename correspondence. Only unmatched standard LFS pointer
// subjects need these private canonical inputs after external filters are off.
// No project bytes, index, object store, or user attributes are written here.
func (g *GitService) comparisonLFSRenames(ctx context.Context, repo string, files []FileStatus, oldBlobs map[string]string, pointers map[string]comparisonStoredPointer) ([]FileStatus, error) {
	previous, current := map[string][]byte{}, map[string][]byte{}
	for _, file := range files {
		if file.Status == "deleted" {
			if oid := oldBlobs[file.Path]; oid != "" {
				if pointer, ok := pointers[oid]; ok {
					previous[file.Path] = pointer.data
				}
			}
		}
	}
	added := []string{}
	for _, file := range files {
		if file.Status == "added" {
			added = append(added, file.Path)
		}
	}
	if len(previous) == 0 || len(added) == 0 {
		return files, nil
	}
	queryCtx, cancel := context.WithTimeout(ctx, g.runner.Timeout)
	defer cancel()
	attrs := g.runner.RunWithContextAndStdin(queryCtx, repo, strings.Join(added, "\x00")+"\x00", GitPath(), "check-attr", "-z", "--stdin", "filter")
	fields := strings.Split(strings.TrimSuffix(attrs.Stdout, "\x00"), "\x00")
	if !attrs.Success || len(fields) != 3*len(added) {
		return nil, fmt.Errorf("source attributes are unavailable")
	}
	for i, name := range added {
		if fields[3*i] != name || fields[3*i+1] != "filter" {
			return nil, fmt.Errorf("source attributes are unavailable")
		}
		if fields[3*i+2] != "lfs" {
			continue
		}
		digest, err := comparisonWorkingDigest(ctx, repo, name)
		if err != nil {
			return nil, err
		}
		current[name] = []byte(fmt.Sprintf("version https://git-lfs.github.com/spec/v1\noid sha256:%s\nsize %d\n", digest.SHA256, digest.SizeBytes))
	}
	if len(current) == 0 {
		return files, nil
	}
	directory, err := os.MkdirTemp("", "iofabrik-lfs-comparison-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(directory)
	oldRoot, newRoot := "previous", "current"
	names := map[string]bool{}
	for name := range previous {
		names[name] = true
	}
	for name := range current {
		names[name] = true
	}
	ordered := make([]string, 0, len(names))
	for name := range names {
		ordered = append(ordered, name)
	}
	sort.Strings(ordered)
	idFor, pathFor := map[string]string{}, map[string]string{}
	for i, name := range ordered {
		id := fmt.Sprintf("%016x", i)
		if _, exists := pathFor[id]; exists {
			return nil, fmt.Errorf("ambiguous LFS source identity")
		}
		idFor[name] = id
		pathFor[id] = name
	}
	for root, contents := range map[string]map[string][]byte{oldRoot: previous, newRoot: current} {
		if err := os.Mkdir(filepath.Join(directory, root), 0700); err != nil {
			return nil, err
		}
		for name, data := range contents {
			if err := os.WriteFile(filepath.Join(directory, root, idFor[name]), data, 0600); err != nil {
				return nil, err
			}
		}
	}
	compared := g.comparisonGit(ctx, directory, "diff", "--no-index", "--no-ext-diff", "--no-textconv", "--name-status", "-z", "-M", "--", oldRoot, newRoot)
	if !compared.Success && compared.ExitCode != 1 {
		return nil, fmt.Errorf("LFS correspondence is unavailable")
	}
	records := strings.Split(compared.Stdout, "\x00")
	paired := map[string]FileStatus{}
	removed := map[string]bool{}
	for i := 0; i < len(records) && records[i] != ""; {
		code := records[i]
		i++
		if i >= len(records) || records[i] == "" {
			return nil, fmt.Errorf("invalid LFS correspondence")
		}
		first := records[i]
		i++
		if code[0] != 'R' {
			continue
		}
		if i >= len(records) || records[i] == "" {
			return nil, fmt.Errorf("invalid LFS correspondence")
		}
		second := records[i]
		i++
		// Relative inputs avoid drive-prefix differences in Windows Git output.
		first, second = filepath.ToSlash(first), filepath.ToSlash(second)
		oldID, newID := strings.TrimPrefix(first, oldRoot+"/"), strings.TrimPrefix(second, newRoot+"/")
		oldPath, newPath := pathFor[oldID], pathFor[newID]
		if first != oldRoot+"/"+oldID || second != newRoot+"/"+newID || oldPath == "" || newPath == "" || previous[oldPath] == nil || current[newPath] == nil {
			return nil, fmt.Errorf("invalid LFS correspondence")
		}
		paired[newPath] = FileStatus{Path: newPath, OldPath: oldPath, Name: filepath.Base(newPath), Status: "renamed"}
		removed[oldPath] = true
	}
	result := make([]FileStatus, 0, len(files))
	for _, file := range files {
		if file.Status == "deleted" && removed[file.Path] {
			continue
		}
		if pair, ok := paired[file.Path]; ok && file.Status == "added" {
			file = pair
		}
		result = append(result, file)
	}
	return result, nil
}

// comparisonCheckoutContent uses checkout conversions unless the review pins
// stored bytes. The local read disables configured external drivers in either case.
func (g *GitService) comparisonCheckoutContent(ctx context.Context, repo, revision, name, oid string) ([]byte, ComparisonSourceKind, error) {
	size := g.comparisonGit(ctx, repo, "cat-file", "-s", oid)
	n, err := strconv.ParseInt(strings.TrimSpace(size.Stdout), 10, 64)
	if !size.Success || err != nil || n < 0 {
		return nil, ComparisonSourceUnavailable, fmt.Errorf("source is unavailable")
	}
	if n > maxViewerBytes {
		return nil, ComparisonSourceUnavailable, errViewerTooLarge
	}
	args := []string{"cat-file", "--filters", revision + ":" + name}
	if g.runner.exactObjects {
		// Unsaved checkout attributes must not reinterpret a reviewed blob.
		args = []string{"cat-file", "blob", oid}
	}
	data, err := g.comparisonViewerBytes(ctx, repo, args...)
	if err != nil {
		return nil, ComparisonSourceUnavailable, err
	}
	return g.comparisonPayload(ctx, repo, data)
}

// comparisonPayload replaces a Git LFS pointer with the file that it stands for.
func (g *GitService) comparisonPayload(ctx context.Context, repo string, data []byte) ([]byte, ComparisonSourceKind, error) {
	if pointer, ok, err := acdpair.LFSPointer(data); ok {
		if err != nil {
			return nil, ComparisonSourceUnavailable, fmt.Errorf("LFS payload is unavailable")
		}
		payload, err := g.comparisonLocalLFSPayload(ctx, repo, pointer)
		return payload, ComparisonSourceLFSPointer, err
	}
	if isLFSPointer(data) {
		return nil, ComparisonSourceUnavailable, fmt.Errorf("LFS payload is unavailable")
	}
	return data, ComparisonSourceFile, nil
}
