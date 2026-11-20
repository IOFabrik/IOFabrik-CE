package services

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"iofabrik/internal/acdpair"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"syscall"
)

// FileComparisonRequest describes a comparison surface, before mutable refs are resolved.
// A working comparison always uses the last snapshot and the current file, never the index.
type FileComparisonRequest struct {
	WatchLeaseID string `json:"watchLeaseId,omitempty"`
	Kind         string `json:"kind"` // working, commit, refs
	Path         string `json:"path"`
	OldPath      string `json:"oldPath"`
	Status       string `json:"status"`
	OldRef       string `json:"oldRef"`
	NewRef       string `json:"newRef"`
}

// ComparisonRevision distinguishes readable empty files, proven absence, and failed reads.
type ComparisonRevision struct {
	SourceKind ComparisonSourceKind `json:"sourceKind"`
	State      string               `json:"state"` // present, absent, unavailable
	Path       string               `json:"path"`
	Revision   string               `json:"revision"`
	Content    string               `json:"content"`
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
	result := g.comparisonGit(ctx, repoPath, "rev-parse", "--verify", "--end-of-options", ref+"^{commit}")
	if !result.Success {
		return "", fmt.Errorf("unavailable revision")
	}
	return strings.TrimSpace(result.Stdout), nil
}

func (g *GitService) comparisonPair(ctx context.Context, repoPath string, request FileComparisonRequest) (old, current string, err error) {
	switch request.Kind {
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
			// History traversal hides parents at shallow boundaries. Read the actual
			// commit header so only a real root can establish previous-side absence.
			commit := g.comparisonGit(ctx, repoPath, "cat-file", "-p", current)
			if !commit.Success {
				return "", "", fmt.Errorf("unavailable parent")
			}
			header, _, _ := strings.Cut(commit.Stdout, "\n\n")
			for _, line := range strings.Split(header, "\n") {
				if parent, ok := strings.CutPrefix(line, "parent "); ok {
					old, err = g.comparisonCommit(ctx, repoPath, parent)
					return
				}
			}
			return "", current, nil
		}
		old, err = g.comparisonCommit(ctx, repoPath, request.OldRef)
		return
	default:
		return "", "", fmt.Errorf("unsupported comparison")
	}
}

func (g *GitService) comparisonFiles(ctx context.Context, repoPath, old, current string) ([]FileStatus, error) {
	if !g.runner.localRead {
		read, err := g.forLocalRead(ctx, repoPath)
		if err != nil {
			return nil, err
		}
		defer read.closeLocalRead()
		if err := read.captureReadPolicy(ctx, repoPath, current == ""); err != nil {
			return nil, err
		}
		files, err := read.comparisonFiles(ctx, repoPath, old, current)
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
		args := []string{"diff", "--no-ext-diff", "--name-status", "-z", "-M", old}
		if current != "" {
			// Both explicit trees are immutable metadata; reporting a gitlink
			// OID change does not inspect its working directory.
			args = append(args, "--ignore-submodules=none", current)
		}
		result := g.comparisonGit(ctx, repoPath, append(args, "--")...)
		if !result.Success {
			return nil, fmt.Errorf("unavailable file list")
		}
		records := strings.Split(result.Stdout, "\x00")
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
		// Git can report a staged deletion while the same path still exists as
		// an untracked file. Establish its current source before calling it removed.
		net := files[:0]
		for _, file := range files {
			if file.Status == "deleted" {
				if _, err := os.Lstat(filepath.Join(repoPath, filepath.FromSlash(file.Path))); err == nil {
					if g.matchesComparisonBlob(ctx, repoPath, file.Path, oldBlobs[file.Path]) {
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
			if file.Status == "modified" && oldBlobs[file.Path] != "" && g.matchesComparisonBlob(ctx, repoPath, file.Path, oldBlobs[file.Path]) {
				continue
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
				if g.matchesComparisonBlob(ctx, repoPath, name, blob) {
					continue
				}
				status = "modified"
			}
			files = append(files, FileStatus{Path: name, Name: filepath.Base(name), Status: status})
		}
		var renameErr error
		files, renameErr = g.comparisonLFSRenames(ctx, repoPath, files, oldBlobs)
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
func (g *GitService) matchesComparisonBlob(ctx context.Context, repoPath, name, oid string) bool {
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
	var stdout, stderr bytes.Buffer
	result := g.runner.runWithInput(ctx, repoPath, file, &stdout, &stderr, GitPath(), "hash-object", "--path="+name, "--stdin")
	if result.Success && strings.TrimSpace(stdout.String()) == oid {
		return true
	}
	_, pointer, ok := g.comparisonLFSPointer(ctx, repoPath, oid)
	if !ok || pointer.SizeBytes != info.Size() {
		return false
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return false
	}
	actual, err := acdpair.Hash(previewContextReader{ctx: ctx, r: file})
	return err == nil && actual == pointer
}

func (g *GitService) comparisonRevision(ctx context.Context, repoPath, name, revision string, working bool) ComparisonRevision {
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
		data, err := io.ReadAll(io.LimitReader(file, maxTextViewerSize+1))
		if err != nil {
			return result
		}
		if len(data) > maxTextViewerSize {
			result.Error = "This file exceeds the 10 MB text viewer limit. Open it in the default app to inspect it."
			return result
		}
		if _, pointer, pointerErr := acdpair.LFSPointer(data); pointer && pointerErr == nil {
			result.SourceKind = ComparisonSourceLFSPointer
		}
		if isLFSPointer(data) {
			result.Error = "This file's content is unavailable. Download the project files, then reload."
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
	if !ok || path != name || len(fields) != 3 || fields[1] != "blob" || fields[0] == "120000" {
		return result
	}
	content, sourceKind, readErr := g.comparisonCheckoutContent(ctx, repoPath, revision, name, fields[2])
	result.SourceKind = sourceKind
	if readErr != nil {
		if readErr.Error() == "text limit" {
			result.Error = "This file exceeds the 10 MB text viewer limit. Open it in the default app to inspect it."
		}
		if readErr.Error() == "LFS payload is unavailable" {
			result.Error = "This file's content is unavailable. Download the project files, then reload."
		}
		return result
	}
	result.State, result.Content, result.Error = "present", string(content), ""
	return result
}

func (g *GitService) captureFileComparison(ctx context.Context, repoPath string, request FileComparisonRequest, afterRead func()) FileComparisonCapture {
	ctx, cancel := context.WithTimeout(ctx, g.runner.Timeout)
	defer cancel()
	read, readErr := g.forLocalRead(ctx, repoPath)
	if readErr != nil {
		return failedFileCapture("The project files could not be checked. Refresh the project and try again.")
	}
	g = read
	defer g.closeLocalRead()
	const retry = "The project changed while the comparison loaded. Reload to compare the current files."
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
	files, err := g.comparisonFiles(ctx, repoPath, old, current)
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
		OldRevision: g.comparisonRevision(ctx, repoPath, previous, old, false),
		NewRevision: g.comparisonRevision(ctx, repoPath, currentName, current, request.Kind == "working")}
	if request.Kind == "working" {
		watchFence.capturedRevision(repoPath, result.NewRevision)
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
	if !g.comparisonReplacementPolicyUnchanged(ctx, repoPath) {
		return failedFileCapture(retry)
	}
	// Check the file scope, mutable refs, and current bytes again. Never publish a
	// patch from a later read alongside Pretty or originals from an earlier read.
	checkOld, checkCurrent, err := g.comparisonPair(ctx, repoPath, request)
	if err != nil || checkOld != old || checkCurrent != current {
		return failedFileCapture(retry)
	}
	checkFiles, err := g.comparisonFiles(ctx, repoPath, old, current)
	if err != nil || !reflect.DeepEqual(files, checkFiles) {
		return failedFileCapture(retry)
	}
	if request.Kind == "working" && result.NewRevision != g.comparisonRevision(ctx, repoPath, currentName, "", true) {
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
	if !g.comparisonPolicyUnchanged(ctx, repoPath) {
		return failedFileCapture(retry)
	}
	result.FileDiff = g.capturedTextPatch(ctx, result.OldRevision, result.NewRevision, status)
	if !g.comparisonPolicyUnchanged(ctx, repoPath) {
		return failedFileCapture(retry)
	}
	identity, _ := json.Marshal(struct {
		Old, New ComparisonRevision
		Files    []FileStatus
	}{result.OldRevision, result.NewRevision, capturedFiles})
	result.Identity = fmt.Sprintf("%x", sha256.Sum256(identity))
	result.WatchBaseline, err = watchFence.finish(ctx)
	if err != nil || ctx.Err() != nil {
		return failedFileCapture(retry)
	}
	return result
}

// capturedTextPatch compares only privately captured bytes. Git never rereads a
// working file, symbolic ref, filter, or user index while constructing this patch.
func (g *GitService) capturedTextPatch(ctx context.Context, old, current ComparisonRevision, status string) RawDiffResult {
	result := RawDiffResult{Path: current.Path, Status: status, TargetRef: old.Revision, SourceRef: current.Revision}
	if old.Path != current.Path {
		result.OldPath = old.Path
	}
	if old.State == "unavailable" || current.State == "unavailable" {
		result.HasError, result.Error = true, "The text comparison is unavailable because a version could not be read. Reload to try again."
		return result
	}
	if strings.IndexByte(old.Content, 0) >= 0 || strings.IndexByte(current.Content, 0) >= 0 {
		result.Binary = true
		return result
	}
	if old.Content == current.Content && old.State == current.State && old.Path == current.Path {
		return result
	}
	dir, err := os.MkdirTemp("", "iofabrik-comparison-")
	if err != nil {
		result.HasError, result.Error = true, "The text comparison could not be prepared. Check available disk space and reload."
		return result
	}
	defer os.RemoveAll(dir)
	previous, next := filepath.Join(dir, "previous"), filepath.Join(dir, "current")
	if err := os.WriteFile(previous, []byte(old.Content), 0600); err != nil {
		result.HasError = true
	}
	if err := os.WriteFile(next, []byte(current.Content), 0600); err != nil {
		result.HasError = true
	}
	if result.HasError {
		result.Error = "The text comparison could not be prepared. Check available disk space and reload."
		return result
	}
	patch := g.comparisonGit(ctx, dir, "diff", "--no-index", "--no-ext-diff", "--no-textconv", "--no-color", "--", previous, next)
	if !patch.Success && patch.ExitCode != 1 {
		result.HasError, result.Error = true, "The text comparison could not be prepared. Reload to try again."
		return result
	}
	quote := func(path string) string {
		if strings.ContainsAny(path, "\"\\\t\r\n") {
			return strconv.Quote(path)
		}
		return path
	}
	oldLabel, newLabel := quote("a/"+old.Path), quote("b/"+current.Path)
	var header strings.Builder
	fmt.Fprintf(&header, "diff --git %s %s\n", oldLabel, newLabel)
	if old.State == "absent" {
		header.WriteString("new file mode 100644\n")
		oldLabel = "/dev/null"
	}
	if current.State == "absent" {
		header.WriteString("deleted file mode 100644\n")
		newLabel = "/dev/null"
	}
	if old.Path != current.Path {
		prefix := "rename"
		if status == "copied" {
			prefix = "copy"
		}
		fmt.Fprintf(&header, "%s from %s\n%s to %s\n", prefix, quote(old.Path), prefix, quote(current.Path))
	}
	fmt.Fprintf(&header, "--- %s\n+++ %s\n", oldLabel, newLabel)
	if at := strings.Index(patch.Stdout, "\n@@ "); at >= 0 {
		header.WriteString(patch.Stdout[at+1:])
	}
	result.RawDiff = header.String()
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
