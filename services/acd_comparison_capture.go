package services

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"reflect"
	"slices"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"iofabrik/internal/acdpair"
)

// ACDComparisonFile transfers original bytes once, including non-UTF-8 sources.
type ACDComparisonFile struct {
	Path          string `json:"path"`
	Size          int64  `json:"size"`
	ContentBase64 string `json:"contentBase64"`
	XMLHeaderEnd  int64  `json:"xmlHeaderEnd,omitempty"`
}
type ACDComparisonRevision struct {
	SourceKind      ComparisonSourceKind `json:"sourceKind"`
	State           string               `json:"state"`
	Revision        string               `json:"revision"`
	SourcePath      string               `json:"sourcePath"`
	PreviewPath     string               `json:"previewPath"`
	Status          ACDPreviewStatus     `json:"status"`
	Files           []ACDComparisonFile  `json:"files"`
	SourceSHA256    string               `json:"sourceSha256"`
	SourceSizeBytes int64                `json:"sourceSizeBytes"`
	ManifestSHA256  string               `json:"manifestSha256"`
	Error           string               `json:"error"`
}
type ACDComparisonFileDiff struct {
	File             FileStatus         `json:"file"`
	OldRevision      ComparisonRevision `json:"oldRevision"`
	NewRevision      ComparisonRevision `json:"newRevision"`
	FileDiff         RawDiffResult      `json:"fileDiff"`
	OldContentBase64 string             `json:"oldContentBase64"`
	NewContentBase64 string             `json:"newContentBase64"`
}
type ACDComparisonCapture struct {
	WatchBaseline  *ComparisonWatchBaseline `json:"watchBaseline,omitempty"`
	TransferID     string                   `json:"transferId,omitempty"`
	TransferFields []int                    `json:"transferFields,omitempty"`
	Identity       string                   `json:"identity"`
	OldRevision    ACDComparisonRevision    `json:"oldRevision"`
	NewRevision    ACDComparisonRevision    `json:"newRevision"`
	Files          []FileStatus             `json:"files"`
	FileDiffs      []ACDComparisonFileDiff  `json:"fileDiffs"`
	HasError       bool                     `json:"hasError"`
	Error          string                   `json:"error"`
}

// CaptureACDComparison owns the complete selected project pair. No browsing cache,
// SDK work or network download participates in this query. Large responses
// transfer their sealed fields separately before the viewer publishes the pair.
func (g *GitService) CaptureACDComparison(ctx context.Context, repoPath string, request FileComparisonRequest) ACDComparisonCapture {
	capture := g.captureACDComparison(ctx, repoPath, request, nil)
	if !capture.HasError {
		g.prepareCapturedACDHeaders(ctx, &capture)
		if ctx.Err() != nil {
			return failedACDComparison(acdComparisonRetry)
		}
		if !g.comparisonTransfers.prepare(&capture) {
			return failedACDComparison("Other comparisons are still loading. Reload to try again.")
		}
	}
	return capture
}

const acdComparisonRetry = "The project changed while the comparison loaded. Reload to compare the current files."

func failedACDComparison(message string) ACDComparisonCapture {
	side := ACDComparisonRevision{SourceKind: ComparisonSourceUnavailable, State: "unavailable", Status: ACDPreviewChanged, Files: []ACDComparisonFile{}, Error: message}
	return ACDComparisonCapture{HasError: true, Error: message, OldRevision: side, NewRevision: side, Files: []FileStatus{}, FileDiffs: []ACDComparisonFileDiff{}}
}

type acdComparisonSide struct {
	revision ACDComparisonRevision
	bytes    map[string][]byte // Full repository paths, never relative-path counterpart guesses.
	entries  map[string]acdpair.Entry
	working  bool
	repo     string
	complete bool
	siblings ACDPreviewStatus
}

func acdComparisonNotice(status ACDPreviewStatus) string {
	switch status {
	case ACDPreviewVerified:
		return ""
	case ACDPreviewMissing:
		return "This version has no saved preview. Generate a preview for the current project, then reload."
	case ACDPreviewStale:
		return "This preview belongs to an earlier project version. Generate an updated preview, then reload."
	case ACDPreviewOversized:
		return "This preview exceeds the comparison size limit. Open the project in its default app to inspect it."
	case ACDPreviewUnsafe:
		return "This preview contains unsupported file paths. Check the project folder, then reload."
	case ACDPreviewChanged:
		return acdComparisonRetry
	case ACDPreviewMerged:
		return "These merged files are not checked against an ACD yet."
	default:
		return "This preview could not be read completely. Generate a new preview, then reload."
	}
}

func newACDComparisonSide(source, revision string) acdComparisonSide {
	return acdComparisonSide{revision: ACDComparisonRevision{SourceKind: ComparisonSourceUnavailable, State: "unavailable", Revision: revision, SourcePath: source,
		PreviewPath: acdpair.Preview(source), Status: ACDPreviewMissing, Files: []ACDComparisonFile{}}, bytes: map[string][]byte{}, entries: map[string]acdpair.Entry{}}
}
func (s *acdComparisonSide) finish(status ACDPreviewStatus, digest acdpair.Digest) {
	readable := status == ACDPreviewVerified || status == ACDPreviewMerged
	s.revision.Status = status
	s.revision.Error = acdComparisonNotice(status)
	if s.revision.Revision != "working" && !readable {
		s.revision.Error = "This saved preview is unavailable. Use Raw to inspect the captured source files."
	}
	if s.revision.State == "absent" {
		s.revision.Error = ""
	}
	if readable {
		s.revision.State = "present"
	}
	s.revision.SourceSHA256 = digest.SHA256
	s.revision.SourceSizeBytes = digest.SizeBytes
	names := make([]string, 0, len(s.bytes))
	for name := range s.bytes {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		data := s.bytes[name]
		relative := strings.TrimPrefix(name, s.revision.PreviewPath+"/")
		s.revision.Files = append(s.revision.Files, ACDComparisonFile{Path: relative, Size: int64(len(data)), ContentBase64: base64.StdEncoding.EncodeToString(data)})
		if relative == acdpair.ManifestName {
			s.revision.ManifestSHA256 = acdpair.HashBytes(data).SHA256
		}
	}
}

// A physical preview path establishes its source root. Only actual sibling ACD
// entries can establish the source spelling; a sibling L5X is never substituted.
var errACDSourceMissing = errors.New("project source is unavailable")
var errACDSourceAmbiguous = errors.New("ambiguous project source")

func acdSourceForPath(selected string, entries map[string]acdpair.Entry) (string, error) {
	if acdpair.SafeSourcePath(selected) {
		return selected, nil
	}
	parts := strings.Split(selected, "/")
	for i, part := range parts {
		if !strings.HasSuffix(part, ".preview") {
			continue
		}
		root := strings.Join(parts[:i+1], "/")
		var found string
		for name := range entries {
			if acdpair.SafeSourcePath(name) && acdpair.Preview(name) == root {
				if found != "" {
					return "", errACDSourceAmbiguous
				}
				found = name
			}
		}
		if found != "" {
			return found, nil
		}
		return "", errACDSourceMissing
	}
	return "", fmt.Errorf("not an ACD comparison")
}

// Project correspondence comes only from explicit ACD source records. Physical
// preview additions/deletions retain their own paths independently of this pair.
func resolveACDComparisonSources(files []FileStatus, previous, current string, currentSourceExists func(string) bool) (string, string, bool, bool) {
	incoming := map[string]bool{}
	for _, file := range files {
		if (file.Status == "renamed" || file.Status == "copied") && acdpair.SafeSourcePath(file.OldPath) && acdpair.SafeSourcePath(file.Path) && file.Path == current {
			incoming[file.OldPath] = true
		}
	}
	if len(incoming) > 1 {
		return previous, current, true, false
	}
	for source := range incoming {
		return source, current, false, false
	}
	// A retained source is still its own current project. Selecting it must not
	// collapse a copy into one of its destinations or replace a known file owner.
	if previous != current || currentSourceExists(previous) {
		return previous, current, false, false
	}
	outgoing := map[string]bool{}
	for _, file := range files {
		if (file.Status == "renamed" || file.Status == "copied") && acdpair.SafeSourcePath(file.OldPath) && acdpair.SafeSourcePath(file.Path) && file.OldPath == previous {
			outgoing[file.Path] = true
		}
	}
	if len(outgoing) > 1 {
		return previous, current, false, true
	}
	for source := range outgoing {
		return previous, source, false, false
	}
	return previous, current, false, false
}

// captureHistoricalACD reads one saved project. merge is set only for a merge
// result that is not saved yet.
func (g *GitService) captureHistoricalACD(ctx context.Context, tree *gitACDSnapshot, source, revision string, merge *preparedMerge) acdComparisonSide {
	result := newACDComparisonSide(source, revision)
	if tree == nil {
		result.revision.State = "absent"
		result.revision.SourceKind = ComparisonSourceAbsent
		return result
	}
	result.entries = tree.files
	result.complete = true
	sourceEntry, exists := tree.files[source]
	status := ACDPreviewVerified
	if !exists {
		result.revision.State = "absent"
		result.revision.SourceKind = ComparisonSourceAbsent
		status = ACDPreviewMissing
	}
	// A source and its directory components must have one portable spelling.
	for _, selected := range []string{source, result.revision.PreviewPath} {
		wanted := strings.Split(selected, "/")
		for name := range tree.files {
			parts := strings.Split(name, "/")
			for i := 0; i < len(wanted) && i < len(parts); i++ {
				if previewCaseKey(parts[i]) != previewCaseKey(wanted[i]) {
					break
				}
				if parts[i] != wanted[i] {
					status = ACDPreviewUnsafe
					break
				}
			}
		}
	}
	objects := map[string]int64{}
	captured := map[string][]byte{}
	selectedNames := []string{}
	sourceOID := tree.objects[source]
	if exists && (sourceOID == "" || (sourceEntry.Mode != "100644" && sourceEntry.Mode != "100755")) {
		result.finish(ACDPreviewUnsafe, acdpair.Digest{})
		return result
	}
	if exists {
		objects[sourceOID] = sourceEntry.Size
	}
	if exists && sourceEntry.Size <= 1024 {
		captured[sourceOID] = nil
	}
	var total int64
	count := 0
	names := make([]string, 0, len(tree.files))
	for name := range tree.files {
		names = append(names, name)
	}
	sort.Strings(names)
	portablePaths := map[string]string{}
	for _, name := range names {
		entry := tree.files[name]
		if !strings.HasPrefix(previewCaseKey(name), previewCaseKey(result.revision.PreviewPath)+"/") {
			continue
		}
		parts := strings.Split(name, "/")
		for i := range parts {
			prefix := strings.Join(parts[:i+1], "/")
			key := previewCaseKey(prefix)
			if previous, exists := portablePaths[key]; exists && previous != prefix {
				status = ACDPreviewUnsafe
			}
			portablePaths[key] = prefix
		}
		relative := strings.TrimPrefix(name, result.revision.PreviewPath+"/")
		if !acdpair.Owned(relative) { // Recognized alternate casing is unsafe, unrelated siblings remain outside PLC context.
			folded := previewCaseKey(relative)
			if strings.HasPrefix(folded, previewCaseKey(acdpair.ContentRoot)+"/") || folded == previewCaseKey(acdpair.ManifestName) || folded == previewCaseKey(".gitattributes") {
				status = ACDPreviewUnsafe
			}
			continue
		}
		if !acdpair.SafePath(name) || entry.Mode != "100644" {
			status = ACDPreviewUnsafe
			continue
		}
		count++
		if entry.Size < 0 {
			status = ACDPreviewUnreadable
			continue
		}
		if count > maxWorkingPreviewFiles || !previewSizeFits(entry.Size, total) {
			status = ACDPreviewOversized
			continue
		}
		total += entry.Size
		objects[tree.objects[name]] = entry.Size
		captured[tree.objects[name]] = nil
		selectedNames = append(selectedNames, name)
	}
	digests := map[string]acdpair.Digest{}
	var err error
	if len(objects) > 0 {
		digests, err = tree.hashBlobs(ctx, objects, captured)
	}
	if err != nil {
		if errors.Is(err, errACDGitObjectIdentity) {
			status = ACDPreviewInvalid
		} else {
			status = ACDPreviewUnreadable
		}
	}
	digest := digests[sourceOID]
	if exists && digest.SHA256 != "" {
		result.revision.SourceKind = ComparisonSourceFile
	}
	if data, ok := captured[sourceOID]; ok && digest.SHA256 != "" && sourceEntry.Size <= 1024 {
		if identity, pointer, e := acdpair.LFSPointer(data); pointer {
			if e != nil {
				result.revision.SourceKind = ComparisonSourceUnavailable
				status = ACDPreviewInvalid
			} else {
				digest = identity
				result.revision.SourceKind = ComparisonSourceLFSPointer
			}
		}
	}
	for _, name := range selectedNames {
		if _, verified := digests[tree.objects[name]]; verified {
			result.bytes[name] = captured[tree.objects[name]]
		}
	}
	if status == ACDPreviewVerified {
		if _, ok := result.bytes[result.revision.PreviewPath+"/"+acdpair.ManifestName]; !ok {
			status = ACDPreviewMissing
		} else {
			snapshot := capturedPreview{source: source, sourceDigest: digest, entries: tree.files, files: result.bytes}
			_, err = acdpair.ValidateGroup(snapshot, source)
			status = acdVerificationStatus(err)
			if status != ACDPreviewVerified && merge != nil && merge.verified(source) {
				status = ACDPreviewMerged
			}
		}
	}
	result.finish(status, digest)
	if status == ACDPreviewMerged && merge.conflictsIn(result.revision.PreviewPath) {
		result.revision.Error += " Files with a conflict are shown without the incoming changes."
	}
	return result
}

func acdVerificationStatus(err error) ACDPreviewStatus {
	switch {
	case err == nil:
		return ACDPreviewVerified
	case errors.Is(err, acdpair.ErrSourceMismatch):
		return ACDPreviewStale
	default:
		return ACDPreviewInvalid
	}
}

func (g *GitService) captureCurrentACD(ctx context.Context, repo, source string) acdComparisonSide {
	result := newACDComparisonSide(source, "working")
	result.working = true
	result.repo = repo
	root, status := openWorkingPreviewProject(repo, source)
	if root == nil {
		result.finish(status, acdpair.Digest{})
		return result
	}
	defer root.Close()
	inventory := scanWorkingPreview(ctx, root, source)
	result.siblings = inventory.siblings
	if _, err := root.Lstat(filepath.FromSlash(source)); comparisonPathAbsent(err) {
		result.revision.State = "absent"
		result.revision.SourceKind = ComparisonSourceAbsent
	}
	captured := captureWorkingPreview(ctx, root, source, inventory)
	for name, info := range inventory.paths {
		result.entries[name] = acdpair.Entry{Mode: fmt.Sprintf("%o", info.Mode()), Size: info.Size()}
	}
	for name, data := range captured.files {
		result.bytes[result.revision.PreviewPath+"/"+name] = data
	}
	digest := captured.sourceDigest
	// Missing/invalid previews still expose the actual current source identity.
	if digest.SHA256 == "" {
		if expected := inventory.paths[source]; expected != nil {
			file, err := openStablePreviewSource(root, source, expected)
			if err == nil {
				digest, err = acdpair.Hash(io.LimitReader(previewContextReader{ctx, file}, expected.Size()+1))
				file.Close()
				if err != nil || digest.SizeBytes != expected.Size() {
					digest = acdpair.Digest{}
					captured.Status = ACDPreviewChanged
				}
			}
		}
	}
	if digest.SHA256 != "" {
		result.revision.SourceKind = ComparisonSourceFile
	}
	result.complete = inventory.status == ACDPreviewVerified
	result.finish(captured.Status, digest)
	if digest.SizeBytes <= 1024 && digest.SHA256 != "" {
		if expected := inventory.paths[source]; expected != nil {
			file, err := openStablePreviewSource(root, source, expected)
			if err == nil {
				data, readErr := io.ReadAll(io.LimitReader(previewContextReader{ctx, file}, 1025))
				file.Close()
				if readErr == nil && acdpair.HashBytes(data) == digest {
					if _, pointer, pointerErr := acdpair.LFSPointer(data); pointer {
						result.revision.SourceKind = ComparisonSourceUnavailable
						if pointerErr == nil {
							result.revision.SourceKind = ComparisonSourceLFSPointer
						}
						result.revision.Error = "This project's content is unavailable. Download the project files, then reload."
					}
				}
			}
		}
	}
	return result
}

func (s acdComparisonSide) rawRevision(name string) ComparisonRevision {
	result := ComparisonRevision{SourceKind: ComparisonSourceUnavailable, State: "unavailable", Path: name, Revision: s.revision.Revision, Error: "This source version could not be read. Reload to try again."}
	if data, ok := s.bytes[name]; ok {
		result.SourceKind = ComparisonSourceFile
		if !utf8.Valid(data) {
			result.Error = unsupportedTextEncoding
			return result
		}
		result.State = "present"
		result.Content = string(data)
		result.Error = ""
		return result
	}
	if _, exists := s.entries[name]; exists {
		return result
	}
	if s.working {
		// Only a missing physical path proves absence outside the captured root.
		root, err := os.OpenRoot(s.repo)
		if err != nil {
			return result
		}
		defer root.Close()
		parts := strings.Split(name, "/")
		for i := range parts {
			info, readErr := root.Lstat(filepath.FromSlash(strings.Join(parts[:i+1], "/")))
			if comparisonPathAbsent(readErr) {
				result.State = "absent"
				result.SourceKind = ComparisonSourceAbsent
				result.Error = ""
				return result
			}
			if readErr != nil || previewSnapshotReparse(info) || info.Mode()&os.ModeSymlink != 0 {
				return result
			}
		}
		return result
	} else if !s.complete && s.revision.State != "absent" {
		return result
	}
	result.State = "absent"
	result.SourceKind = ComparisonSourceAbsent
	result.Error = ""
	return result
}

func belongsACDComparison(name string, old, current acdComparisonSide) bool {
	if name == "" {
		return false
	}
	for _, side := range []acdComparisonSide{old, current} {
		if side.revision.SourcePath != "" && name == side.revision.SourcePath || side.revision.PreviewPath != "" && strings.HasPrefix(name, side.revision.PreviewPath+"/") && acdpair.Owned(strings.TrimPrefix(name, side.revision.PreviewPath+"/")) {
			return true
		}
	}
	return false
}

// Hold the original Git identities until both signed snapshots are available.
// A verified byte change only proves a Git change when conversion is disabled.
type acdBlobChecks struct {
	source   string
	eligible map[string]bool
	blobs    map[string]string
	pointers map[string]comparisonStoredPointer
}

func (g *GitService) acdBlobChecks(request FileComparisonRequest) *acdBlobChecks {
	if request.Kind != "working" || request.Status != "modified" || request.OldPath != "" || request.WatchLeaseID == "" ||
		!acdpair.SafeSourcePath(request.Path) || g.runner.readView.replacements.refs != "" {
		return nil
	}
	// Reuse the effective check-attr -a response, including local overrides.
	_, attrs, ok := strings.Cut(g.runner.readPolicy.attributes, "\x00\x00")
	if !ok {
		return nil
	}
	root := acdpair.Preview(request.Path) + "/"
	eligible := map[string]bool{}
	for attrs != "" {
		name, rest, _ := strings.Cut(attrs, "\x00")
		key, rest, _ := strings.Cut(rest, "\x00")
		var value string
		value, attrs, ok = strings.Cut(rest, "\x00")
		if !ok {
			return nil
		}
		if name != request.Path && !(strings.HasPrefix(name, root) && acdpair.Owned(strings.TrimPrefix(name, root))) {
			continue
		}
		switch key {
		case "text":
			if _, seen := eligible[name]; !seen {
				eligible[name] = value == "unset"
			}
		case "filter", "eol", "crlf", "ident", "working-tree-encoding":
			if value != "unset" && !(key == "filter" && value == "lfs" && name == request.Path) {
				eligible[name] = false
			}
		}
	}
	return &acdBlobChecks{source: request.Path, eligible: eligible, blobs: map[string]string{}}
}

// Only skip rediscovery when verified originals independently account for
// every change in the selected project. Each verified manifest lists every file
// of its side, so it also proves additions and removals. Copies, renames across
// the preview folder, partial inventories, mode-only changes and Git conversion
// differences keep the general capture path.
func verifiedACDChanges(source string, old, current acdComparisonSide, files []FileStatus) bool {
	if old.revision.Status != ACDPreviewVerified || current.revision.Status != ACDPreviewVerified ||
		old.revision.SourcePath != source || current.revision.SourcePath != source ||
		old.revision.SourceSHA256 == current.revision.SourceSHA256 {
		return false
	}
	changed := map[string]string{source: "modified"}
	for name, previous := range old.bytes {
		if data, ok := current.bytes[name]; !ok {
			changed[name] = "deleted"
		} else if !bytes.Equal(previous, data) {
			changed[name] = "modified"
		}
	}
	for name := range current.bytes {
		if _, ok := old.bytes[name]; !ok {
			changed[name] = "added"
		}
	}
	for _, file := range files {
		if !belongsACDComparison(file.Path, old, current) && !belongsACDComparison(file.OldPath, old, current) {
			continue
		}
		status := file.Status
		if status == "renamed" && changed[file.OldPath] == "deleted" {
			delete(changed, file.OldPath)
			status = "added"
		} else if file.OldPath != "" {
			return false
		}
		if changed[file.Path] != status {
			return false
		}
		delete(changed, file.Path)
	}
	return len(changed) == 0
}

// Reading both versions and checking the watched files again can take longer than
// one Git command. Each command keeps its own limit.
const comparisonTimeout = 90 * time.Second

func (g *GitService) captureACDComparison(ctx context.Context, repo string, request FileComparisonRequest, afterRead func()) ACDComparisonCapture {
	ctx, cancel := context.WithTimeout(ctx, comparisonTimeout)
	defer cancel()
	fail := func() ACDComparisonCapture { return failedACDComparison(acdComparisonRetry) }
	var merge *preparedMerge
	if request.Kind == "local-merge" && request.MergedFrom != "" {
		merge, request.NewRef = g.reviewed.repeat(g.runner.forMergeRead(), repo, request.OldRef, request.MergedFrom, request.NewRef)
	}
	read, readErr := g.forLocalRead(ctx, repo)
	if readErr != nil {
		return fail()
	}
	g = read
	g.runner.exactObjects = request.Kind == "local-merge"
	defer g.closeLocalRead()
	if ctx.Err() != nil {
		return fail()
	}
	name, err := comparisonPath(repo, request.Path)
	if err != nil || !acdpair.SafePath(name) {
		return failedACDComparison("This file cannot be compared. Select a project file and try again.")
	}
	request.Path = name
	if request.OldPath != "" {
		request.OldPath, err = comparisonPath(repo, request.OldPath)
		if err != nil || !acdpair.SafePath(request.OldPath) {
			return fail()
		}
	}
	if err := g.captureReadPolicy(ctx, repo, request.Kind == "working", request.Path, request.OldPath); err != nil {
		if errors.Is(err, errComparisonGitlinkScope) {
			return failedACDComparison(comparisonGitlinkScopeNotice)
		}
		return fail()
	}
	old, current, err := g.comparisonPair(ctx, repo, request)
	if err != nil {
		return fail()
	}
	pending := g.acdBlobChecks(request)
	files, err := g.comparisonFileCandidates(ctx, repo, old, current, request, pending)
	if err != nil {
		if errors.Is(err, errComparisonFilterScope) {
			return failedACDComparison(comparisonFilterScopeNotice)
		}
		return fail()
	}
	var oldTree, currentTree *gitACDSnapshot
	if old != "" {
		oldTree, err = readACDTree(ctx, g.runner, repo, old)
		if err != nil {
			return fail()
		}
	}
	if current != "" {
		currentTree, err = readACDTree(ctx, g.runner, repo, current)
		if err != nil {
			return fail()
		}
	}
	selection, files, err := g.acdComparisonDiscovery(ctx, repo, request, files, oldTree, currentTree)
	if err != nil {
		return fail()
	}
	previous, oldSource, newSource := selection.previous, selection.oldSource, selection.newSource
	explicitSource, oldUnknown, newUnknown := selection.explicitSource, selection.oldUnknown, selection.newUnknown
	oldAmbiguous, newAmbiguous, newSourceError := selection.oldAmbiguous, selection.newAmbiguous, selection.newSourceError
	var watchScopes []comparisonWatchScope
	if request.Kind == "working" {
		readPaths := []string{request.Path, request.OldPath, newSource}
		for _, file := range files {
			readPaths = append(readPaths, file.Path, file.OldPath)
		}
		if !g.runner.readPolicy.covers(readPaths) {
			// Only extend the initial policy if discovery found an extra path.
			// All captures compare the original policy again before publication.
			if !g.comparisonPolicyUnchanged(ctx, repo) || g.captureReadPolicy(ctx, repo, true, readPaths...) != nil {
				return fail()
			}
		}
		if !newUnknown {
			watchScopes = comparisonRequestedScopes(repo, FileComparisonRequest{Kind: "working", Path: newSource})
		}
	}
	watchFence, watchErr := g.comparisonCaptureWatch(ctx, repo, request, true, watchScopes...)
	if watchErr != nil {
		return fail()
	}
	var previousSide acdComparisonSide
	if oldUnknown {
		previousSide = unavailableACDPhysicalContext(repo, old, previous, oldTree, false)
	} else {
		previousSide = g.captureHistoricalACD(ctx, oldTree, oldSource, old, nil)
	}
	var currentSide acdComparisonSide
	if newUnknown {
		revision := current
		if request.Kind == "working" {
			revision = "working"
		}
		currentSide = unavailableACDPhysicalContext(repo, revision, name, currentTree, request.Kind == "working")
		if errors.Is(newSourceError, errACDSourceAmbiguous) {
			currentSide.revision.Status = ACDPreviewUnreadable
		}
	} else if request.Kind == "working" {
		currentSide = g.captureCurrentACD(ctx, repo, newSource)
	} else {
		currentSide = g.captureHistoricalACD(ctx, currentTree, newSource, current, merge)
	}
	if previousSide.revision.Status == ACDPreviewChanged || currentSide.revision.Status == ACDPreviewChanged {
		return fail()
	}
	verified := request.Kind == "working" && watchFence != nil && watchFence.snapshot && verifiedACDChanges(name, previousSide, currentSide, files)
	if pending != nil && len(pending.blobs) != 0 && (!verified || currentSide.revision.SourceKind != ComparisonSourceFile) {
		// A mode-only edit or stale preview can leave a Git candidate whose
		// content is unchanged. Apply the original comparison before publishing.
		net := files[:0]
		for _, file := range files {
			if oid := pending.blobs[file.Path]; oid != "" && file.Status == "modified" && g.matchesComparisonBlob(ctx, repo, file.Path, oid, pending.pointers) {
				continue
			}
			net = append(net, file)
		}
		files = net
		verified = false
	}
	if request.Kind == "working" && watchFence != nil && watchFence.snapshot && !verified {
		watchFence.snapshot = false
		watchFence.inputs = nil
		if err := watchFence.captureInputs(ctx); err != nil {
			return fail()
		}
	}
	watchFence.capturedPair(old, current)
	if request.Kind == "working" {
		watchFence.capturedInput("discovery", selection.identity(request.Path, files))
	}
	if request.Kind == "working" && watchFence != nil {
		if !newUnknown {
			watchFence.capturedInput("siblings:"+newSource, string(currentSide.siblings))
		}
		if currentSide.revision.SourceSHA256 != "" {
			watchFence.capturedInput(filepath.Join(repo, filepath.FromSlash(newSource)), currentSide.revision.SourceSHA256)
		}
		if currentSide.revision.State == "absent" {
			watchFence.capturedInput(filepath.Join(repo, filepath.FromSlash(newSource)), "absent")
		}
		for name, data := range currentSide.bytes {
			watchFence.capturedBytes(filepath.Join(repo, filepath.FromSlash(name)), data)
		}
	}
	if explicitSource {
		if previousSide.rawRevision(previous).State == "absent" || currentSide.rawRevision(name).State == "absent" {
			return fail()
		}
	}
	if previousSide.revision.Status == ACDPreviewUnreadable || (request.Kind != "working" && currentSide.revision.Status == ACDPreviewUnreadable) {
		watchFence.immutableInputUnavailable()
	}
	currentCapturedRevision := currentSide.revision
	if oldAmbiguous {
		previousSide.revision.State = "unavailable"
		previousSide.revision.Status = ACDPreviewUnreadable
		previousSide.revision.Error = "The previous project counterpart is ambiguous. Select its ACD source file to compare it."
	}
	if newAmbiguous {
		currentSide.revision.State = "unavailable"
		currentSide.revision.Status = ACDPreviewUnreadable
		currentSide.revision.Error = "The current project counterpart is ambiguous. Select its ACD source file to compare it."
	}
	result := ACDComparisonCapture{OldRevision: previousSide.revision, NewRevision: currentSide.revision, Files: append([]FileStatus{}, files...), FileDiffs: []ACDComparisonFileDiff{}}
	var oldBudget, newBudget acdPhysicalBudget
	patches := []capturedPatchInput{}
	patchIndices := []int{}
	workingPhysical := map[string]acdPhysicalSource{}
	projectFiles := slices.DeleteFunc(slices.Clone(files), func(file FileStatus) bool {
		return !belongsACDComparison(file.Path, previousSide, currentSide) && !belongsACDComparison(file.OldPath, previousSide, currentSide)
	})
	if request.Kind == "working" && !verified {
		// Physical renames can leave both project contexts. Arm the exact current
		// originals and their attributes together before reading any bytes. The
		// watch of a verified preview already covers its removed files.
		var scopes []comparisonWatchScope
		armed := map[comparisonWatchScope]bool{}
		for _, file := range projectFiles {
			if _, inContext := currentSide.bytes[file.Path]; inContext || !acdpair.SafePath(file.Path) ||
				acdpair.SafeSourcePath(file.Path) || acdpair.SafeSourcePath(file.OldPath) {
				continue
			}
			for _, scope := range comparisonRequestedScopes(repo, FileComparisonRequest{Kind: "working", Path: file.Path}) {
				if !scope.recursive && !armed[scope] {
					armed[scope] = true
					scopes = append(scopes, scope)
				}
			}
		}
		if err := watchFence.bindInputScopes(ctx, scopes...); err != nil {
			return fail()
		}
	}
	for _, file := range projectFiles {
		oldPath := file.Path
		if file.OldPath != "" {
			oldPath = file.OldPath
		}
		previousRevision, nextRevision := previousSide.rawRevision(oldPath), currentSide.rawRevision(file.Path)
		var previousPhysical, currentPhysical acdPhysicalSource
		raw := RawDiffResult{Path: file.Path, OldPath: file.OldPath, Status: file.Status, TargetRef: old, SourceRef: current}
		if acdpair.SafeSourcePath(file.Path) || acdpair.SafeSourcePath(oldPath) {
			raw.Binary = true
		} else {
			previousPhysical = g.captureACDPhysicalSource(ctx, repo, oldTree, previousSide, oldPath, &oldBudget)
			currentPhysical = g.captureACDPhysicalSource(ctx, repo, currentTree, currentSide, file.Path, &newBudget)
			if request.Kind == "working" && watchFence != nil && !currentPhysical.limited {
				if currentPhysical.revision.SourceKind == ComparisonSourceFile {
					data, err := base64.StdEncoding.DecodeString(currentPhysical.encoded)
					if err != nil {
						return fail()
					}
					watchFence.capturedBytes(filepath.Join(repo, filepath.FromSlash(file.Path)), data)
				} else if currentPhysical.revision.State == "absent" && !verified {
					watchFence.capturedInput(filepath.Join(repo, filepath.FromSlash(file.Path)), "absent")
				}
			}
			if previousPhysical.changed || currentPhysical.changed {
				return fail()
			}
			previousRevision, nextRevision = previousPhysical.revision, currentPhysical.revision
			if previousRevision.State == "unavailable" && previousRevision.SourceKind == ComparisonSourceUnavailable {
				watchFence.immutableInputUnavailable()
			}
			if request.Kind != "working" && nextRevision.State == "unavailable" && nextRevision.SourceKind == ComparisonSourceUnavailable {
				watchFence.immutableInputUnavailable()
			}

			if request.Kind == "working" {
				if _, inContext := currentSide.bytes[file.Path]; !inContext {
					workingPhysical[file.Path] = currentPhysical
				}
			}
			patchIndices = append(patchIndices, len(result.FileDiffs))
			patches = append(patches, capturedPatchInput{old: previousRevision, current: nextRevision, status: file.Status})
		}
		result.FileDiffs = append(result.FileDiffs, ACDComparisonFileDiff{File: file, OldRevision: previousRevision, NewRevision: nextRevision, FileDiff: raw,
			OldContentBase64: previousPhysical.encoded, NewContentBase64: currentPhysical.encoded})
	}
	for i, patch := range g.capturedTextPatches(ctx, patches) {
		result.FileDiffs[patchIndices[i]].FileDiff = patch
	}
	if err := watchFence.sample(ctx); err != nil {
		return fail()
	}
	if afterRead != nil {
		afterRead()
	}
	checkOld, checkCurrent, err := g.comparisonPair(ctx, repo, request)
	if err != nil || checkOld != old || checkCurrent != current {
		return fail()
	}
	if !verified {
		checkFiles, err := g.comparisonFilesForRequest(ctx, repo, old, current, request)
		if err != nil {
			return fail()
		}
		// Surface copy metadata is explicit evidence, applied identically at both barriers.
		if explicitSource {
			for i := range checkFiles {
				if checkFiles[i].Path == name {
					checkFiles[i].OldPath = request.OldPath
					checkFiles[i].Status = request.Status
				}
			}
		}
		if !reflect.DeepEqual(files, checkFiles) {
			return fail()
		}
		if request.Kind == "working" && !newUnknown {
			confirmed := g.captureCurrentACD(ctx, repo, newSource)
			if !reflect.DeepEqual(currentCapturedRevision, confirmed.revision) {
				return fail()
			}
		}
	}
	if request.Kind == "working" {
		checkBudget := acdPhysicalBudget{}
		for name, previous := range workingPhysical {
			if previous.limited {
				continue
			} // No bytes or absence were published for this entry.
			confirmed := g.captureACDPhysicalSource(ctx, repo, nil, currentSide, name, &checkBudget)
			if previous != confirmed {
				return fail()
			}
		}
	}
	if ctx.Err() != nil {
		return fail()
	}
	if !g.comparisonPolicyUnchanged(ctx, repo) {
		return fail()
	}
	identity, _ := json.Marshal(acdCaptureIdentity(result))
	result.Identity = fmt.Sprintf("%x", sha256.Sum256(identity))
	result.WatchBaseline, err = watchFence.finish(ctx)
	// A verified pair skipped the second discovery, so it needs the baseline.
	if err != nil || ctx.Err() != nil || verified && result.WatchBaseline == nil {
		return fail()
	}
	// Raw reads verified originals from the revision first. Once patches and
	// identity are sealed, send a fallback only for a distinct physical source.
	before, after := verifiedACDOriginals(result.OldRevision), verifiedACDOriginals(result.NewRevision)
	for i := range result.FileDiffs {
		diff := &result.FileDiffs[i]
		if diff.OldContentBase64 != "" && before[diff.OldRevision.Path] == diff.OldContentBase64 {
			diff.OldRevision.Content, diff.OldContentBase64 = "", ""
		}
		if diff.NewContentBase64 != "" && after[diff.NewRevision.Path] == diff.NewContentBase64 {
			diff.NewRevision.Content, diff.NewContentBase64 = "", ""
		}
	}
	return result
}

func verifiedACDOriginals(revision ACDComparisonRevision) map[string]string {
	if revision.State != "present" {
		return nil
	}
	originals := make(map[string]string, len(revision.Files))
	for _, file := range revision.Files {
		originals[revision.PreviewPath+"/"+file.Path] = file.ContentBase64
	}
	return originals
}

type acdComparisonDiscovery struct {
	previous, oldSource, newSource                                     string
	explicitSource, oldUnknown, newUnknown, oldAmbiguous, newAmbiguous bool
	newSourceError                                                     error
	owners                                                             []string
}

func (d acdComparisonDiscovery) identity(selected string, files []FileStatus) string {
	old, current := newACDComparisonSide(d.oldSource, ""), newACDComparisonSide(d.newSource, "working")
	if d.oldUnknown {
		old.revision.SourcePath = ""
		old.revision.PreviewPath = acdPhysicalPreviewRoot(d.previous)
	}
	if d.newUnknown {
		current.revision.SourcePath = ""
		current.revision.PreviewPath = acdPhysicalPreviewRoot(selected)
	}
	edges := make([][3]string, 0)
	for _, file := range files {
		if belongsACDComparison(file.Path, old, current) || belongsACDComparison(file.OldPath, old, current) {
			edges = append(edges, [3]string{file.Path, file.OldPath, file.Status})
		}
	}
	data, _ := json.Marshal([]any{d.previous, d.oldSource, d.newSource, d.explicitSource, d.oldUnknown, d.newUnknown, d.oldAmbiguous, d.newAmbiguous, d.owners, edges})
	return string(data)
}
func acdOwnerCandidates(selected string, entries map[string]acdpair.Entry) []string {
	owners := []string{}
	if acdpair.SafeSourcePath(selected) {
		return owners
	}
	for name := range entries {
		if acdpair.SafeSourcePath(name) && acdpair.Preview(name) == acdPhysicalPreviewRoot(selected) {
			owners = append(owners, name)
		}
	}
	sort.Strings(owners)
	return owners
}
func (g *GitService) acdComparisonDiscovery(ctx context.Context, repo string, request FileComparisonRequest, files []FileStatus, oldTree, currentTree *gitACDSnapshot) (acdComparisonDiscovery, []FileStatus, error) {
	var err error
	explicitSource := comparisonUsesExplicitSource(request, files)
	previous := request.Path
	for _, file := range files {
		if file.Path == request.Path && file.OldPath != "" {
			previous = file.OldPath
		}
	}
	if explicitSource {
		if request.OldPath == "" {
			return acdComparisonDiscovery{}, files, fmt.Errorf("comparison discovery unavailable")
		}
		previous = request.OldPath
		for i := range files {
			if files[i].Path == request.Path {
				files[i].OldPath = previous
				files[i].Status = request.Status
			}
		}
	}
	entries := map[string]acdpair.Entry{}
	if currentTree != nil {
		entries = currentTree.files
	} else {
		entries, err = workingACDOwnerEntries(ctx, repo, request.Path)
		if err != nil {
			return acdComparisonDiscovery{}, files, err
		}
	}
	owners := acdOwnerCandidates(request.Path, entries)
	newSource, err := acdSourceForPath(request.Path, entries)
	if errors.Is(err, errACDSourceMissing) && oldTree != nil {
		newSource, err = acdSourceForPath(request.Path, oldTree.files)
	}
	newUnknown := err != nil
	newSourceError := err
	if newUnknown && acdPhysicalPreviewRoot(request.Path) == "" {
		return acdComparisonDiscovery{}, files, fmt.Errorf("comparison discovery unavailable")
	}
	oldEntries := entries
	if oldTree != nil {
		oldEntries = oldTree.files
	}
	oldSource, err := acdSourceForPath(previous, oldEntries)
	oldUnknown := errors.Is(err, errACDSourceAmbiguous) || (err != nil && newUnknown)
	if err != nil && !oldUnknown {
		oldSource = newSource
	}
	if oldUnknown && acdPhysicalPreviewRoot(previous) == "" {
		return acdComparisonDiscovery{}, files, fmt.Errorf("comparison discovery unavailable")
	}
	var oldAmbiguous, newAmbiguous bool
	if previous == request.Path && !oldUnknown && !newUnknown {
		oldSource, newSource, oldAmbiguous, newAmbiguous = resolveACDComparisonSources(files, oldSource, newSource, func(source string) bool {
			if currentTree != nil {
				_, exists := currentTree.files[source]
				return exists
			}
			root, status := openWorkingPreviewProject(repo, source)
			if root == nil {
				return status != ACDPreviewMissing
			}
			defer root.Close()
			_, err := root.Lstat(filepath.FromSlash(source))
			return !comparisonPathAbsent(err)
		})
	}

	return acdComparisonDiscovery{previous: previous, oldSource: oldSource, newSource: newSource, explicitSource: explicitSource, oldUnknown: oldUnknown, newUnknown: newUnknown, oldAmbiguous: oldAmbiguous, newAmbiguous: newAmbiguous, newSourceError: newSourceError, owners: owners}, files, nil
}

// Only exact owner candidates enter discovery; stream sibling names so an
// unrelated large folder never becomes a content snapshot or an unbounded map.
func workingACDOwnerEntries(ctx context.Context, repo, selected string) (map[string]acdpair.Entry, error) {
	entries := map[string]acdpair.Entry{}
	parts := strings.Split(selected, "/")
	for i, part := range parts {
		if !strings.HasSuffix(part, ".preview") {
			continue
		}
		parent := strings.Join(parts[:i], "/")
		preview := strings.Join(parts[:i+1], "/")
		directory, err := os.Open(filepath.Join(repo, filepath.FromSlash(parent)))
		if comparisonPathAbsent(err) {
			return entries, nil
		}
		if err != nil {
			return nil, err
		}
		defer directory.Close()
		for {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			siblings, err := directory.ReadDir(64)
			for _, entry := range siblings {
				name := path.Join(parent, entry.Name())
				if acdpair.SafeSourcePath(name) && acdpair.Preview(name) == preview {
					entries[name] = acdpair.Entry{}
				}
			}
			if err == io.EOF || comparisonPathAbsent(err) {
				return entries, nil
			}
			if err != nil {
				return nil, err
			}
		}
	}
	return entries, nil
}

func acdCaptureIdentity(capture ACDComparisonCapture) ACDComparisonCapture {
	for _, side := range []*ACDComparisonRevision{&capture.OldRevision, &capture.NewRevision} {
		side.Files = append([]ACDComparisonFile(nil), side.Files...)
		for i, file := range side.Files {
			side.Files[i].ContentBase64 = viewerDigest(file.ContentBase64)
		}
	}
	capture.FileDiffs = append([]ACDComparisonFileDiff(nil), capture.FileDiffs...)
	for i := range capture.FileDiffs {
		diff := &capture.FileDiffs[i]
		diff.OldRevision = revisionIdentity(diff.OldRevision)
		diff.NewRevision = revisionIdentity(diff.NewRevision)
		diff.OldContentBase64 = viewerDigest(diff.OldContentBase64)
		diff.NewContentBase64 = viewerDigest(diff.NewContentBase64)
		diff.FileDiff.RawDiff = viewerDigest(diff.FileDiff.RawDiff)
	}
	return capture
}
