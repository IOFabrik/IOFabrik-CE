package services

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"iofabrik/internal/acdpair"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"syscall"
)

// FileComparisonRequest describes a comparison surface, before mutable refs are resolved.
// A working comparison always uses the last snapshot and the current file, never the index.
type FileComparisonRequest struct {
	WatchLeaseID string `json:"watchLeaseId,omitempty"`
	Kind         string `json:"kind"` // working, commit, refs, local-merge
	Path         string `json:"path"`
	OldPath      string `json:"oldPath"`
	Status       string `json:"status"`
	OldRef       string `json:"oldRef"`
	NewRef       string `json:"newRef"`
	// MergedFrom is the commit that a Local Merge or Sync review merges into
	// OldRef. NewRef is then the merge result, which is not saved yet.
	MergedFrom string `json:"mergedFrom,omitempty"`
}

// ComparisonRevision distinguishes readable empty files, proven absence, and failed reads.
type ComparisonRevision struct {
	gitMode    string               // Preserve the saved mode when diffing private copies of the bytes.
	SourceKind ComparisonSourceKind `json:"sourceKind"`
	State      string               `json:"state"` // present, absent, unavailable
	Path       string               `json:"path"`
	Revision   string               `json:"revision"`
	Content    string               `json:"content"`
	Binary     *FileBase64Result    `json:"binary,omitempty"`
	Error      string               `json:"error"`
}

// FileComparisonCapture owns every byte used by a file review, including its Raw patch.
type FileComparisonCapture struct {
	WatchBaseline *ComparisonWatchBaseline `json:"watchBaseline,omitempty"`
	Identity      string                   `json:"identity"`
	OldRevision   ComparisonRevision       `json:"oldRevision"`
	NewRevision   ComparisonRevision       `json:"newRevision"`
	Files         []FileStatus             `json:"files"`
	FileDiff      RawDiffResult            `json:"fileDiff"`
	HasError      bool                     `json:"hasError"`
	Error         string                   `json:"error"`
}

// CaptureFileComparison resolves one pair and verifies it before publishing any content.
// Opening a new review captures again; no symbolic-ref or working-path cache survives it.
func (g *GitService) CaptureFileComparison(ctx context.Context, repoPath string, request FileComparisonRequest) FileComparisonCapture {
	return g.captureFileComparison(ctx, repoPath, request, nil)
}

const comparisonChangedNotice = "The project changed while the comparison loaded. Reload to compare the current files."

var errComparisonChanged = errors.New("comparison inputs changed")

func failedFileCapture(message string) FileComparisonCapture {
	return FileComparisonCapture{
		HasError: true, Error: message, Files: []FileStatus{},
		OldRevision: ComparisonRevision{SourceKind: ComparisonSourceUnavailable, State: "unavailable", Error: message},
		NewRevision: ComparisonRevision{SourceKind: ComparisonSourceUnavailable, State: "unavailable", Error: message},
		FileDiff:    RawDiffResult{HasError: true, Error: message},
	}
}

// A non-directory ancestor proves that its former child does not exist.
// Permission, I/O, and integrity failures never establish absence.
func comparisonPathAbsent(err error) bool {
	return errors.Is(err, os.ErrNotExist) || errors.Is(err, syscall.ENOTDIR)
}

func comparisonPath(repoPath, name string) (string, error) {
	rel, err := toRepoRelativePath(repoPath, name)
	if err != nil || rel == "" || strings.ContainsRune(rel, 0) || strings.HasPrefix(rel, ":") {
		return "", fmt.Errorf("invalid comparison path")
	}
	for _, part := range strings.Split(rel, "/") {
		if strings.EqualFold(part, ".git") {
			return "", fmt.Errorf("invalid comparison path")
		}
	}
	return rel, nil
}

func (g *GitService) comparisonCommit(ctx context.Context, repoPath, ref string) (string, error) {
	if ref == "" {
		return "", fmt.Errorf("missing revision")
	}
	if commit, err := readCommitDirectly(repoPath, ref); err == nil {
		return commit.name, nil
	}
	result := g.comparisonGit(ctx, repoPath, "rev-parse", "--verify", "--end-of-options", ref+"^{commit}")
	if !result.Success {
		return "", fmt.Errorf("unavailable revision")
	}
	return strings.TrimSpace(result.Stdout), nil
}

// History traversal hides parents at shallow boundaries. Read the actual commit
// header, so that only a real first version has no parent.
func (g *GitService) comparisonParent(ctx context.Context, repoPath, name string) (string, error) {
	if commit, err := readCommitDirectly(repoPath, name); err == nil {
		return commit.Parent, nil
	}
	commit := g.comparisonGit(ctx, repoPath, "cat-file", "-p", name)
	if !commit.Success {
		return "", fmt.Errorf("unavailable parent")
	}
	header, _, _ := strings.Cut(commit.Stdout, "\n\n")
	for _, line := range strings.Split(header, "\n") {
		if parent, ok := strings.CutPrefix(line, "parent "); ok {
			return parent, nil
		}
	}
	return "", nil
}

func (g *GitService) comparisonPair(ctx context.Context, repoPath string, request FileComparisonRequest) (old, current string, err error) {
	switch request.Kind {
	case "local-merge":
		for _, ref := range []string{request.OldRef, request.NewRef} {
			_, err := hex.DecodeString(ref)
			if (len(ref) != 40 && len(ref) != 64) || err != nil ||
				!g.comparisonGit(ctx, repoPath, "rev-parse", "--verify", "--end-of-options", ref+"^{tree}").Success {
				return "", "", fmt.Errorf("unavailable merge version")
			}
		}
		return request.OldRef, request.NewRef, nil
	case "working":
		old, err = g.comparisonCommit(ctx, repoPath, "HEAD")
		if err != nil {
			// Only a valid symbolic HEAD with a missing branch proves an unborn repository.
			branch := g.comparisonGit(ctx, repoPath, "symbolic-ref", "-q", "HEAD")
			if branch.Success {
				exists := g.comparisonGit(ctx, repoPath, "show-ref", "--verify", "--quiet", strings.TrimSpace(branch.Stdout))
				if exists.ExitCode == 1 {
					err = nil
				}
			}
		}
		return old, "", err
	case "commit", "refs":
		current, err = g.comparisonCommit(ctx, repoPath, request.NewRef)
		if err != nil {
			return
		}
		if request.Kind == "commit" && request.OldRef == "" {
			parent, parentErr := g.comparisonParent(ctx, repoPath, current)
			if parentErr != nil {
				return "", "", parentErr
			}
			if parent != "" {
				old, err = g.comparisonCommit(ctx, repoPath, parent)
			}
			return
		}
		old, err = g.comparisonCommit(ctx, repoPath, request.OldRef)
		return
	default:
		return "", "", fmt.Errorf("unsupported comparison")
	}
}

func parseComparisonFileList(output string) ([]FileStatus, error) {
	files := []FileStatus{}
	records := strings.Split(output, "\x00")
	for i := 0; i < len(records) && records[i] != ""; {
		code := records[i]
		i++
		if i >= len(records) || records[i] == "" {
			return nil, fmt.Errorf("invalid file list")
		}
		name := records[i]
		i++
		file := FileStatus{Path: name, Status: "modified"}
		switch code[0] {
		case 'A':
			file.Status = "added"
		case 'D':
			file.Status = "deleted"
		case 'R', 'C':
			if i >= len(records) || records[i] == "" {
				return nil, fmt.Errorf("invalid file list")
			}
			file.OldPath, file.Path = name, records[i]
			i++
			if code[0] == 'R' {
				file.Status = "renamed"
			} else {
				file.Status = "copied"
			}
		}
		file.Name = filepath.Base(file.Path)
		files = append(files, file)
	}
	return files, nil
}

func (g *GitService) comparisonFiles(ctx context.Context, repoPath, old, current string) ([]FileStatus, error) {
	return g.comparisonFilesForRequest(ctx, repoPath, old, current, FileComparisonRequest{})
}

func (g *GitService) comparisonFilesForRequest(ctx context.Context, repoPath, old, current string, request FileComparisonRequest) ([]FileStatus, error) {
	return g.comparisonFileCandidates(ctx, repoPath, old, current, request, nil)
}

// Only the ACD capture may defer checking ordinary modifications. Discovery
// still resolves deletions, untracked files and rename pairs immediately.
func (g *GitService) comparisonFileCandidates(ctx context.Context, repoPath, old, current string, request FileComparisonRequest, pending *acdBlobChecks) ([]FileStatus, error) {
	if !g.runner.localRead {
		read, err := g.forLocalRead(ctx, repoPath)
		if err != nil {
			return nil, err
		}
		defer read.closeLocalRead()
		if err := read.captureReadPolicy(ctx, repoPath, current == ""); err != nil {
			return nil, err
		}
		files, err := read.comparisonFileCandidates(ctx, repoPath, old, current, request, pending)
		if err == nil && !read.comparisonPolicyUnchanged(ctx, repoPath) {
			return nil, fmt.Errorf("comparison policy changed")
		}
		return files, err
	}
	if current == "" {
		if err := g.comparisonFilterScope(ctx, repoPath, old); err != nil {
			return nil, err
		}
	}
	files := []FileStatus{}
	if old != "" {
		renames := "-M"
		if request.Kind == "local-merge" && (request.Status == "added" || request.Status == "deleted") {
			// A reviewed addition or deletion can share bytes with a separate
			// conflict. Never let similarity turn that absent side into a rename.
			renames = "--no-renames"
		}
		args := []string{"diff", "--no-ext-diff", "--name-status", "-z", renames, old}
		if current != "" {
			// Both explicit trees are immutable metadata; reporting a gitlink
			// OID change does not inspect its working directory.
			args = append(args, "--ignore-submodules=none", current)
		}
		result := g.comparisonGit(ctx, repoPath, append(args, "--")...)
		if !result.Success {
			return nil, fmt.Errorf("unavailable file list")
		}
		var err error
		files, err = parseComparisonFileList(result.Stdout)
		if err != nil {
			return nil, err
		}
	} else if current != "" {
		result := g.comparisonGit(ctx, repoPath, "ls-tree", "-r", "--name-only", "-z", current)
		if !result.Success {
			return nil, fmt.Errorf("unavailable file list")
		}
		for _, name := range strings.Split(result.Stdout, "\x00") {
			if name != "" {
				files = append(files, FileStatus{Path: name, Name: filepath.Base(name), Status: "added"})
			}
		}
	}
	if current == "" {
		oldBlobs := map[string]string{}
		if old != "" {
			tree := g.comparisonGit(ctx, repoPath, "ls-tree", "-r", "-z", old)
			if !tree.Success {
				return nil, fmt.Errorf("unavailable saved file list")
			}
			for _, entry := range strings.Split(tree.Stdout, "\x00") {
				header, name, ok := strings.Cut(entry, "\t")
				fields := strings.Fields(header)
				if ok && len(fields) == 3 && fields[1] == "blob" && fields[0] != "120000" {
					oldBlobs[name] = fields[2]
				}
			}
		}
		args := []string{"ls-files", "--others", "--exclude-standard", "-z"}
		if old == "" {
			args = append(args, "--cached")
		}
		result := g.comparisonGit(ctx, repoPath, args...)
		if !result.Success {
			return nil, fmt.Errorf("unavailable working file list")
		}
		objects := map[string]bool{}
		for _, file := range files {
			if oid := oldBlobs[file.Path]; oid != "" {
				objects[oid] = true
			}
		}
		for _, name := range strings.Split(result.Stdout, "\x00") {
			if oid := oldBlobs[name]; oid != "" {
				objects[oid] = true
			}
		}
		pointers, err := g.comparisonLFSPointers(ctx, repoPath, objects)
		if err != nil {
			return nil, err
		}
		if pending != nil {
			pending.pointers = pointers
		}
		// Git can report a staged deletion while the same path still exists as
		// an untracked file. Establish its current source before calling it removed.
		net := files[:0]
		for _, file := range files {
			if file.Status == "deleted" {
				if _, err := os.Lstat(filepath.Join(repoPath, filepath.FromSlash(file.Path))); err == nil {
					if g.matchesComparisonBlob(ctx, repoPath, file.Path, oldBlobs[file.Path], pointers) {
						continue
					}
					file.Status = "modified"
				}
			}
			if file.Status == "renamed" {
				recreated, err := g.recreatedRenameSource(repoPath, file.OldPath, file.Path)
				if err != nil {
					return nil, fmt.Errorf("unavailable rename source")
				}
				if recreated {
					file.Status = "copied"
				}
			}
			net = append(net, file)
		}
		files = net
		net = files[:0]
		for _, file := range files {
			if oid := oldBlobs[file.Path]; file.Status == "modified" && oid != "" {
				if pending != nil && pending.eligible[file.Path] && (file.Path == pending.source || pointers[oid].data == nil) {
					pending.blobs[file.Path] = oid
				} else if g.matchesComparisonBlob(ctx, repoPath, file.Path, oid, pointers) {
					continue
				}
			}
			net = append(net, file)
		}
		files = net
		seen := map[string]bool{}
		for _, file := range files {
			seen[file.Path] = true
		}
		for _, name := range strings.Split(result.Stdout, "\x00") {
			if name == "" || seen[name] {
				continue
			}
			if _, err := os.Lstat(filepath.Join(repoPath, filepath.FromSlash(name))); comparisonPathAbsent(err) {
				continue
			}
			seen[name] = true
			status := "added"
			if blob := oldBlobs[name]; blob != "" {
				if g.matchesComparisonBlob(ctx, repoPath, name, blob, pointers) {
					continue
				}
				status = "modified"
			}
			files = append(files, FileStatus{Path: name, Name: filepath.Base(name), Status: status})
		}
		var renameErr error
		files, renameErr = g.comparisonLFSRenames(ctx, repoPath, files, oldBlobs, pointers)
		if renameErr != nil {
			return nil, renameErr
		}
	}
	sort.Slice(files, func(i, j int) bool { return files[i].Path < files[j].Path })
	return files, nil
}

// A case-insensitive lookup can resolve the old spelling to the destination.
// Only an independent current entry establishes a recreated copy source.
func (g *GitService) recreatedRenameSource(repoPath, oldPath, newPath string) (bool, error) {
	oldInfo, err := os.Lstat(filepath.Join(repoPath, filepath.FromSlash(oldPath)))
	if comparisonPathAbsent(err) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if !oldInfo.Mode().IsRegular() {
		return false, nil
	}
	newInfo, err := os.Lstat(filepath.Join(repoPath, filepath.FromSlash(newPath)))
	if comparisonPathAbsent(err) {
		return true, nil
	}
	if err != nil {
		return false, err
	}
	if !os.SameFile(oldInfo, newInfo) {
		return true, nil
	}
	// Git configuration cannot establish filesystem identity. Two exact
	// hardlink entries remain copies; one case-folded directory entry is an alias.
	for _, name := range []string{oldPath, newPath} {
		directory := repoPath
		for _, part := range strings.Split(name, "/") {
			entries, err := os.ReadDir(directory)
			if err != nil {
				return false, err
			}
			found := false
			for _, entry := range entries {
				if entry.Name() == part {
					found = true
					break
				}
			}
			if !found {
				return false, nil
			}
			directory = filepath.Join(directory, part)
		}
	}
	return true, nil
}

// Check built-in Git content conversion with external filters disabled. A
// canonical LFS pointer can establish hydrated payload identity without git-lfs.
func (g *GitService) matchesComparisonBlob(ctx context.Context, repoPath, name, oid string, pointers map[string]comparisonStoredPointer) bool {
	if oid == "" {
		return false
	}
	root, err := os.OpenRoot(repoPath)
	if err != nil {
		return false
	}
	defer root.Close()
	info, err := root.Lstat(filepath.FromSlash(name))
	if err != nil || !info.Mode().IsRegular() {
		return false
	}
	file, err := root.Open(filepath.FromSlash(name))
	if err != nil {
		return false
	}
	defer file.Close()
	opened, err := file.Stat()
	if err != nil || !samePreviewEntry(info, opened) {
		return false
	}
	ctx, cancel := context.WithTimeout(ctx, g.runner.Timeout)
	defer cancel()
	// A hydrated payload can match without Git conversion. On a mismatch,
	// rewind the same checked descriptor for path-specific conversion.
	if stored, ok := pointers[oid]; ok && stored.digest.SizeBytes == opened.Size() {
		actual, err := acdpair.Hash(previewContextReader{ctx: ctx, r: file})
		if err != nil || ctx.Err() != nil {
			return false
		}
		if actual == stored.digest {
			return true
		}
		if _, err := file.Seek(0, io.SeekStart); err != nil {
			return false
		}
	}
	var stdout, stderr bytes.Buffer
	result := g.runner.runWithInput(ctx, repoPath, file, &stdout, &stderr, GitPath(), "hash-object", "--path="+name, "--stdin")
	return result.Success && ctx.Err() == nil && strings.TrimSpace(stdout.String()) == oid
}

func (g *GitService) comparisonRevision(ctx context.Context, repoPath, name, revision string, working, directoryIsAbsent bool) ComparisonRevision {
	ctx, cancel := context.WithTimeout(ctx, g.runner.Timeout)
	defer cancel()
	result := ComparisonRevision{SourceKind: ComparisonSourceUnavailable, State: "unavailable", Path: name, Revision: revision,
		Error: "This version could not be read. Check that the file is available, then reload."}
	if working {
		result.Revision = "working"
		root, err := os.OpenRoot(repoPath)
		if err != nil {
			return result
		}
		defer root.Close()
		info, err := root.Lstat(filepath.FromSlash(name))
		if comparisonPathAbsent(err) {
			result.State, result.Error, result.SourceKind = "absent", "", ComparisonSourceAbsent
			return result
		}
		if err != nil || !info.Mode().IsRegular() {
			return result
		}
		file, err := root.Open(filepath.FromSlash(name))
		if err != nil {
			return result
		}
		defer file.Close()
		data, err := readViewerBytes(previewContextReader{ctx: ctx, r: file}, info.Size())
		if err != nil {
			if err == errViewerTooLarge {
				result.Error = err.Error()
			}
			return result
		}
		if _, pointer, pointerErr := acdpair.LFSPointer(data); pointer && pointerErr == nil {
			result.SourceKind = ComparisonSourceLFSPointer
		}
		if isLFSPointer(data) {
			result.Error = "This file's content is unavailable. Download the project files, then reload."
			return result
		}
		if damagedL5X(name, data) {
			result.Error, result.SourceKind = unsupportedTextEncoding, ComparisonSourceFile
			return result
		}
		result.State, result.Content, result.Error, result.SourceKind = "present", string(data), "", ComparisonSourceFile
		return result
	}
	if revision == "" {
		result.State, result.Error, result.SourceKind = "absent", "", ComparisonSourceAbsent
		return result
	}
	entry := g.comparisonGit(ctx, repoPath, "ls-tree", "-z", revision, "--", ":(literal)"+name)
	if !entry.Success {
		return result
	}
	if entry.Stdout == "" {
		result.State, result.Error, result.SourceKind = "absent", "", ComparisonSourceAbsent
		return result
	}
	header, path, ok := strings.Cut(strings.TrimSuffix(entry.Stdout, "\x00"), "\t")
	fields := strings.Fields(header)
	if !ok || path != name || len(fields) != 3 {
		return result
	}
	// The file list proves this side lacks the selected file. A directory
	// at the same path belongs to its own rows, never to the file patch.
	if directoryIsAbsent && fields[1] == "tree" && fields[0] == "040000" {
		result.State, result.Error, result.SourceKind = "absent", "", ComparisonSourceAbsent
		return result
	}
	if fields[1] != "blob" || fields[0] == "120000" {
		return result
	}
	content, sourceKind, readErr := g.comparisonCheckoutContent(ctx, repoPath, revision, name, fields[2])
	result.SourceKind = sourceKind
	if readErr != nil {
		if readErr == errViewerTooLarge {
			result.Error = errViewerTooLarge.Error()
		}
		if readErr.Error() == "LFS payload is unavailable" {
			result.Error = "This file's content is unavailable. Download the project files, then reload."
		}
		return result
	}
	if damagedL5X(name, content) {
		result.Error, result.SourceKind = unsupportedTextEncoding, ComparisonSourceFile
		return result
	}
	result.gitMode = fields[0]
	result.State, result.Content, result.Error = "present", string(content), ""
	return result
}

// binaryImageExtensions are the images that a comparison delivers as bytes.
// SVG is text and stays in the text comparison.
var binaryImageExtensions = map[string]bool{
	".png": true, ".jpg": true, ".jpeg": true, ".gif": true,
	".webp": true, ".bmp": true, ".tiff": true, ".tif": true,
}

func (g *GitService) captureFileComparison(ctx context.Context, repoPath string, request FileComparisonRequest, afterRead func()) FileComparisonCapture {
	ctx, cancel := context.WithTimeout(ctx, comparisonTimeout)
	defer cancel()
	const retry = comparisonChangedNotice
	name, err := comparisonPath(repoPath, request.Path)
	if err != nil {
		return failedFileCapture("This file cannot be compared. Select a file within the project and try again.")
	}
	request.Path = name
	if request.OldPath != "" {
		var pathErr error
		request.OldPath, pathErr = comparisonPath(repoPath, request.OldPath)
		if pathErr != nil {
			return failedFileCapture("This file cannot be compared. Select a file within the project and try again.")
		}
	}
	watchFence, watchErr := g.comparisonCaptureWatch(ctx, repoPath, request, false)
	if watchErr != nil {
		return failedFileCapture(retry)
	}
	if result, answered := g.captureFileDirectly(ctx, repoPath, request, watchFence, afterRead); answered {
		return result
	}
	read, readErr := g.forLocalRead(ctx, repoPath)
	if readErr != nil {
		return failedFileCapture("The project files could not be checked. Refresh the project and try again.")
	}
	g = read
	g.runner.exactObjects = request.Kind == "local-merge"
	defer g.closeLocalRead()
	if watchFence != nil {
		g.localLFSDependency = watchFence.captureLFSInput
	}
	if err := g.captureReadPolicy(ctx, repoPath, request.Kind == "working", request.Path, request.OldPath); err != nil {
		if errors.Is(err, errComparisonGitlinkScope) {
			return failedFileCapture(comparisonGitlinkScopeNotice)
		}
		return failedFileCapture("The comparison policy could not be checked. Refresh the project and try again.")
	}
	old, current, err := g.comparisonPair(ctx, repoPath, request)
	if err != nil {
		return failedFileCapture("The saved versions could not be read. Refresh the project and try again.")
	}
	watchFence.capturedPair(old, current)
	files, err := g.comparisonFilesForRequest(ctx, repoPath, old, current, request)
	if err != nil {
		if errors.Is(err, errComparisonFilterScope) {
			return failedFileCapture(comparisonFilterScopeNotice)
		}
		return failedFileCapture("The changed files could not be read. Refresh the project and try again.")
	}
	currentName := name
	if request.Kind == "working" {
		target, ambiguous := comparisonOutgoingWorkingRename(name, files)
		if ambiguous {
			return failedFileCapture(retry)
		}
		if target != name && comparisonWorkingPathAbsent(ctx, repoPath, name) {
			currentName, err = comparisonPath(repoPath, target)
			if err != nil || !g.comparisonPolicyUnchanged(ctx, repoPath) {
				return failedFileCapture(retry)
			}
			if err = g.captureReadPolicy(ctx, repoPath, true, request.Path, request.OldPath, currentName); err != nil {
				return failedFileCapture(retry)
			}
			if err = watchFence.bindWorkingPath(ctx, repoPath, currentName); err != nil {
				return failedFileCapture(retry)
			}
		}
	}
	previous := name
	status := "modified"
	capturedFiles := append([]FileStatus{}, files...)
	for _, file := range files {
		if file.Path == currentName {
			status = file.Status
			if file.OldPath != "" {
				previous = file.OldPath
			}
			break
		}
	}
	// Immutable surfaces retain their explicit Git source record. Working rows
	// can outlive a Save; fresh correspondence and existing destinations win.
	// An added destination can still use its explicit existing copy/rename source.
	// In particular, do not guess that an Added file is a copy of another project.
	if comparisonUsesExplicitSource(request, files) {
		if request.OldPath == "" {
			return failedFileCapture(retry)
		}
		previous, status = request.OldPath, request.Status
		for i := range capturedFiles {
			if capturedFiles[i].Path == name {
				capturedFiles[i].OldPath, capturedFiles[i].Status = previous, status
			}
		}
	}
	if request.Kind == "working" {
		watchFence.capturedInput("discovery", comparisonSubjectIdentity(previous, currentName, status, false))
	}
	result := FileComparisonCapture{Files: capturedFiles,
		OldRevision: g.comparisonRevision(ctx, repoPath, previous, old, false, request.Kind == "local-merge" && status == "added"),
		NewRevision: g.comparisonRevision(ctx, repoPath, currentName, current, request.Kind == "working", request.Kind == "local-merge" && status == "deleted")}
	if request.Kind == "working" {
		watchFence.capturedRevision(ctx, repoPath, result.NewRevision)
	}
	if result.OldRevision.State == "unavailable" && result.OldRevision.SourceKind == ComparisonSourceUnavailable {
		watchFence.immutableInputUnavailable()
	}
	if request.Kind != "working" && result.NewRevision.State == "unavailable" && result.NewRevision.SourceKind == ComparisonSourceUnavailable {
		watchFence.immutableInputUnavailable()
	}

	if comparisonUsesExplicitSource(request, files) && (result.OldRevision.State == "absent" || result.NewRevision.State == "absent") {
		return failedFileCapture(retry)
	}
	if err := watchFence.sample(ctx); err != nil {
		return failedFileCapture(retry)
	}
	if afterRead != nil {
		afterRead()
	}
	// Check the file scope, mutable refs, and current bytes again. Never publish a
	// patch from a later read alongside Pretty or originals from an earlier read.
	checkOld, checkCurrent, err := g.comparisonPair(ctx, repoPath, request)
	if err != nil || checkOld != old || checkCurrent != current {
		return failedFileCapture(retry)
	}
	checkFiles, err := g.comparisonFilesForRequest(ctx, repoPath, old, current, request)
	if err != nil || !reflect.DeepEqual(files, checkFiles) {
		return failedFileCapture(retry)
	}
	if request.Kind == "working" && result.NewRevision != g.comparisonRevision(ctx, repoPath, currentName, "", true, false) {
		return failedFileCapture(retry)
	}
	if result.OldRevision.State == "absent" && result.NewRevision.State == "present" {
		status = "added"
	}
	if result.OldRevision.State == "present" && result.NewRevision.State == "absent" {
		status = "deleted"
	}
	if result.OldRevision.State == "unavailable" || result.NewRevision.State == "unavailable" {
		status = "modified"
	}
	// Preserve binary bytes across JSON using the same verified local read.
	// A later revision read could fetch LFS content or run project filters.
	if ext := strings.ToLower(filepath.Ext(currentName)); request.Kind == "local-merge" && (binaryImageExtensions[ext] || ext == ".pdf") {
		for _, side := range []*ComparisonRevision{&result.OldRevision, &result.NewRevision} {
			if side.State == "present" {
				side.Binary = &FileBase64Result{
					Success: true, Data: base64.StdEncoding.EncodeToString([]byte(side.Content)),
					Size: int64(len(side.Content)), MimeType: mimeTypeFromExt(filepath.Ext(side.Path)),
				}
				side.Content = ""
			}
		}
	}
	result.FileDiff = g.capturedTextPatches(ctx, []capturedPatchInput{{old: result.OldRevision, current: result.NewRevision, status: status}})[0]
	// Every read above used this policy, so one check after the last read covers them.
	if !g.comparisonPolicyUnchanged(ctx, repoPath) {
		return failedFileCapture(retry)
	}
	return finishFileCapture(ctx, result, watchFence)
}

// finishFileCapture confirms the monitored inputs before it publishes the contents.
func finishFileCapture(ctx context.Context, result FileComparisonCapture, fence *comparisonCaptureFence) FileComparisonCapture {
	identity, _ := json.Marshal(struct {
		Old, New ComparisonRevision
		Files    []FileStatus
	}{revisionIdentity(result.OldRevision), revisionIdentity(result.NewRevision), result.Files})
	result.Identity = fmt.Sprintf("%x", sha256.Sum256(identity))
	var err error
	result.WatchBaseline, err = fence.finish(ctx)
	if err != nil || ctx.Err() != nil {
		return failedFileCapture(comparisonChangedNotice)
	}
	return result
}

// comparisonGit keeps read queries cancellable while retaining the runner's default bound.
func (g *GitService) comparisonGit(ctx context.Context, repo string, args ...string) CommandResult {
	ctx, cancel := context.WithTimeout(ctx, g.runner.Timeout)
	defer cancel()
	read := *g.runner
	read.localRead = true
	return read.RunWithContext(ctx, repo, GitPath(), args...)
}

// A working row may survive a Save. Use its source hint only for a genuinely
// added destination without a fresh Git correspondence; existing destinations
// and actual fresh rename/copy edges always follow the current pair.
func comparisonUsesExplicitSource(request FileComparisonRequest, files []FileStatus) bool {
	if request.Status != "renamed" && request.Status != "copied" {
		return false
	}
	if request.Kind != "working" {
		return true
	}
	for _, file := range files {
		if file.Path == request.Path {
			return file.Status == "added" && file.OldPath == ""
		}
	}
	return false
}

// Hash large inputs before serializing the identity. Never build an extra
// JSON copy of both complete originals just to fingerprint a comparison.
func viewerDigest(value string) string {
	if value == "" {
		return ""
	}
	h := sha256.New()
	_, _ = io.CopyN(h, strings.NewReader(value), int64(len(value)))
	return fmt.Sprintf("%x", h.Sum(nil))
}

func revisionIdentity(rev ComparisonRevision) ComparisonRevision {
	rev.Content = viewerDigest(rev.Content)
	if rev.Binary != nil {
		binary := *rev.Binary
		binary.Data = viewerDigest(binary.Data)
		rev.Binary = &binary
	}
	return rev
}
