package services

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// Each decoded file, revision and generated patch has its own decimal byte
// budget. Transport encoding and unrelated Git metadata are separate concerns.
const maxViewerBytes = 150_000_000
const maxComparisonMetadataBytes = 10 << 20

var errViewerTooLarge = fmt.Errorf("This file exceeds the %d MB viewer limit. Open it in its default app.", maxViewerBytes/1_000_000)

const unsupportedTextEncoding = "This source uses an unsupported text encoding. Inspect the original file in its default app."

// damagedL5X reports L5X text that is not UTF-8. JSON replaces such bytes, so
// the viewer cannot see that the text is not the original.
func damagedL5X(name string, content []byte) bool {
	return strings.EqualFold(filepath.Ext(name), ".l5x") && !utf8.Valid(content)
}

func readViewerFile(path string) ([]byte, error) {
	before, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if !before.Mode().IsRegular() {
		return nil, errors.New("Select a regular file to view.")
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || !os.SameFile(before, info) {
		return nil, errors.New("Select a regular file to view.")
	}
	return readViewerBytes(file, info.Size())
}

func viewerSizeAllowed(size int64) bool {
	return size >= 0 && size <= maxViewerBytes
}

// Allocate once and reject files that grew or shrank between stat and read.
func readViewerBytes(r io.Reader, size int64) ([]byte, error) {
	if !viewerSizeAllowed(size) {
		return nil, errViewerTooLarge
	}
	data := make([]byte, size)
	if _, err := io.ReadFull(r, data); err != nil {
		return nil, err
	}
	var extra [1]byte
	if _, err := io.ReadFull(r, extra[:]); err != io.EOF {
		return nil, errors.New("The file changed while loading. Reload to try again.")
	}
	return data, nil
}

// Check the stored size before invoking checkout filters. A small LFS pointer
// can resolve to a larger object, so bound the actual output independently.
func (r *CommandRunner) viewerRevision(repo, ref string, timeout time.Duration) ([]byte, error) {
	if timeout <= 0 {
		timeout = r.Timeout
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	stored := r.RunWithContext(ctx, repo, GitPath(), "cat-file", "-s", ref)
	if size, err := strconv.ParseInt(strings.TrimSpace(stored.Stdout), 10, 64); stored.Success && err == nil {
		if size > maxViewerBytes {
			return nil, errViewerTooLarge
		}
		if size > 0 && size <= 1024 {
			pointer := r.RunWithContext(ctx, repo, GitPath(), "cat-file", "blob", ref)
			if pointer.Success && oversizedViewerPointer([]byte(pointer.Stdout)) {
				return nil, errViewerTooLarge
			}
		}
	}
	var err error
	for _, args := range [][]string{{"cat-file", "--filters", ref}, {"show", ref}} {
		var data []byte
		data, err = r.viewerGitBytes(ctx, repo, args...)
		if err == nil || err == errViewerTooLarge {
			return data, err
		}
	}
	return nil, err
}

// Bound the resolved bytes too. A filter may produce more than the stored
// object size, and a pointer can be resolved after the metadata check.
func (r *CommandRunner) viewerGitBytes(ctx context.Context, repo string, args ...string) ([]byte, error) {
	out := previewLimitedWriter{limit: maxViewerBytes + 1}
	diagnostic := previewLimitedWriter{limit: maxComparisonMetadataBytes}
	result := r.runWithWriters(ctx, repo, &out, &diagnostic, GitPath(), args...)
	if out.buffer.Len() > maxViewerBytes {
		return nil, errViewerTooLarge
	}
	if result.Success {
		return out.buffer.Bytes(), nil
	}
	if result.Stderr == "" {
		result.Stderr = diagnostic.String()
	}
	return nil, errors.New(getErrorMessage(result))
}

// Keep checkout conversion on the comparison's isolated, locally readable
// repository view. In particular, never run project-defined filters here.
func (g *GitService) comparisonViewerBytes(ctx context.Context, repo string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, g.runner.Timeout)
	defer cancel()
	read := *g.runner
	read.localRead = true
	return read.viewerGitBytes(ctx, repo, args...)
}

func oversizedViewerPointer(data []byte) bool {
	if !isLFSPointer(data) {
		return false
	}
	size, ok := parseLFSPointerSize(data)
	return ok && !viewerSizeAllowed(size)
}

var errViewerInputUnavailable = errors.New("A file version could not be checked. Reload the comparison and try again.")

// Inspect the unfiltered input before text conversion or LFS recovery.
// Use Git's entry kinds for both saved and working paths. An empty kind
// means the path is missing. A tree has no content for the selected file row.
func (g *GitService) rawViewerSide(ctx context.Context, repo, ref, name string) (string, error) {
	var pointer []byte
	if ref == "" {
		root, err := os.OpenRoot(repo)
		if err != nil {
			return "", errViewerInputUnavailable
		}
		defer root.Close()
		info, err := root.Lstat(filepath.FromSlash(name))
		if comparisonPathAbsent(err) {
			return "", nil
		}
		if err == nil && info.IsDir() {
			return "tree", nil
		}
		if err != nil || !info.Mode().IsRegular() {
			return "", errViewerInputUnavailable
		}
		if !viewerSizeAllowed(info.Size()) {
			return "", errViewerTooLarge
		}
		if info.Size() <= 1024 {
			file, err := openObservedPreviewFile(root, name, info)
			if err != nil {
				return "", errViewerInputUnavailable
			}
			defer file.Close()
			pointer, err = readViewerBytes(file, info.Size())
			if err != nil {
				return "", errViewerInputUnavailable
			}
		}
	} else {
		entry := g.historyGit(ctx, repo, "ls-tree", "-l", "-z", ref, "--", ":(literal)"+name)
		if entry.Success && entry.Stdout == "" {
			return "", nil
		}
		header, path, ok := strings.Cut(strings.TrimSuffix(entry.Stdout, "\x00"), "\t")
		fields := strings.Fields(header)
		if !entry.Success || !ok || path != name || len(fields) != 4 {
			return "", errViewerInputUnavailable
		}
		if fields[1] == "tree" {
			return "tree", nil
		}
		if fields[1] != "blob" {
			return "", errViewerInputUnavailable
		}
		size, err := strconv.ParseInt(fields[3], 10, 64)
		if err != nil {
			return "", errViewerInputUnavailable
		}
		if !viewerSizeAllowed(size) {
			return "", errViewerTooLarge
		}
		if size <= 1024 {
			blob := g.historyGitLimited(ctx, repo, 1024, "cat-file", "blob", fields[2])
			if !blob.Success || int64(len(blob.Stdout)) != size {
				return "", errViewerInputUnavailable
			}
			pointer = []byte(blob.Stdout)
		}
	}
	if oversizedViewerPointer(pointer) {
		return "", errViewerTooLarge
	}
	return "blob", nil
}

// Git treats a literal directory path as a recursive prefix. Force an
// exact glob match by quoting the first byte of the filename as well as
// special characters. A file can be renamed into its former directory.
func exactViewerFile(name string) string {
	var pattern strings.Builder
	pattern.WriteString(":(glob)")
	leaf := strings.LastIndexByte(name, '/') + 1
	for i := 0; i < len(name); i++ {
		if i == leaf || strings.IndexByte(`*?[\`, name[i]) >= 0 {
			pattern.WriteByte('\\')
		}
		pattern.WriteByte(name[i])
	}
	return pattern.String()
}

// A one-path diff hides a rename's other side. Look up correspondence only
// when this path is missing on one side, then pass both literal names to Git.
func (g *GitService) rawViewerPaths(repo, old, current string, result *RawDiffResult) ([]string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), g.runner.Timeout)
	defer cancel()
	name, err := comparisonPath(repo, result.Path)
	if err != nil {
		return nil, errViewerInputUnavailable
	}
	result.Path = name
	paths := []string{":(literal)" + name}
	newKind, err := g.rawViewerSide(ctx, repo, current, name)
	if err != nil {
		return nil, err
	}
	var oldKind string
	if old != "" {
		oldKind, err = g.rawViewerSide(ctx, repo, old, name)
		if err != nil {
			return nil, err
		}
	}
	hasOld, hasNew := oldKind == "blob", newKind == "blob"
	if hasOld != hasNew {
		result.Status = "deleted"
		if hasNew {
			result.Status = "added"
		}
	}
	if newKind == "tree" || oldKind == "tree" {
		paths[0] = exactViewerFile(name)
	}
	if old == "" || hasOld == hasNew {
		return paths, nil
	}
	args := []string{"diff", "--no-ext-diff", "--no-textconv", "--name-status", "-z", "-M", old}
	if current != "" {
		args = append(args, current)
	}
	names := g.historyGit(ctx, repo, append(args, "--")...)
	files, err := parseComparisonFileList(names.Stdout)
	if !names.Success || err != nil {
		return nil, errViewerInputUnavailable
	}
	for _, file := range files {
		if file.Status != "renamed" || file.Path != name && file.OldPath != name {
			continue
		}
		otherRef, otherPath := old, file.OldPath
		if hasOld {
			otherRef, otherPath = current, file.Path
		}
		otherKind, err := g.rawViewerSide(ctx, repo, otherRef, otherPath)
		if err != nil {
			return nil, err
		}
		if otherKind != "blob" {
			return nil, errViewerInputUnavailable
		}
		result.Status, result.OldPath, result.Path = file.Status, file.OldPath, file.Path
		paths = append(paths, exactViewerFile(otherPath))
		break
	}
	return paths, nil
}

// A successful LFS fetch can match no objects. Pair each renamed path with
// the commit that actually owns it, even when the other side is cached.
func (g *GitService) recoverRawViewerLFS(repo, old, current string, result RawDiffResult) bool {
	if result.OldPath == "" {
		if current == "" {
			return g.tryPullLFSForFile(repo, result.Path)
		}
		return g.tryFetchLFSForFile(repo, result.Path, current, old)
	}
	previous := g.tryFetchLFSForFile(repo, result.OldPath, old)
	if current == "" {
		// The working destination has no saved revision to fetch.
		return previous
	}
	incoming := g.tryFetchLFSForFile(repo, result.Path, current)
	return previous || incoming
}
