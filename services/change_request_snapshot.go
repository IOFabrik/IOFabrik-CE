// Package services provides backend functionality for the IOFabrik application.
// This file owns the local snapshot lifecycle for GitHub Change Requests: the
// private refs a request is compared against, and the per-file availability
// checks that run before a viewer materializes any content.
package services

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"io"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"iofabrik/internal/acdpair"
)

const (
	// Snapshot fetches routinely exceed the 30-second CommandRunner default on
	// the large binary repositories this product targets.
	changeRequestFetchTimeout = 10 * time.Minute
	changeRequestLFSTimeout   = 10 * time.Minute

	// changeRequestPointerProbeBytes matches isLFSPointer's own ceiling. Blobs
	// larger than this are never LFS pointers, so we avoid reading them.
	changeRequestPointerProbeBytes int64 = 1024
)

// ============================================================================
// Types
// ============================================================================

// ChangeRequestSnapshot records the local refs that retain a Change Request's
// commits and the object IDs that identify the exact comparison.
type ChangeRequestSnapshot struct {
	Handle string `json:"handle"`
	Number int    `json:"number"`

	// HeadRef mirrors GitHub's refs/pull/<n>/head.
	HeadRef string `json:"headRef"`

	// BaseRef resolves to the merge base of the head and the base branch tip.
	// It is the merge base rather than the branch tip so that a two-dot
	// BaseRef..HeadRef diff equals GitHub's own three-dot file list.
	BaseRef string `json:"baseRef"`

	HeadOID    string `json:"headOid"`
	BaseOID    string `json:"baseOid"`
	BaseTipOID string `json:"baseTipOid"`
}

// ChangeRequestSnapshotResult reports the outcome of preparing local snapshots.
type ChangeRequestSnapshotResult struct {
	Success  bool                  `json:"success"`
	Snapshot ChangeRequestSnapshot `json:"snapshot,omitempty"`

	// ObservedHeadOID is set only on snapshot_stale so the frontend can reload
	// request detail before retrying.
	ObservedHeadOID string `json:"observedHeadOid,omitempty"`

	Message   string                       `json:"message,omitempty"`
	Error     string                       `json:"error,omitempty"`
	ErrorCode GitHubChangeRequestErrorCode `json:"errorCode"`
}

// ChangeRequestFileSide describes one side of a Change Request file comparison.
type ChangeRequestFileSide struct {
	Ref  string `json:"ref"`
	Path string `json:"path"`

	// Exists is false for the absent side of an addition or a deletion, which
	// is a normal state rather than an error.
	Exists bool `json:"exists"`

	// Size is the real file size. For an LFS-tracked file this is the size
	// recorded in the pointer, not the pointer's own byte length.
	Size int64 `json:"size"`

	IsLFS       bool `json:"isLfs"`
	LFSHydrated bool `json:"lfsHydrated"`
	TooLarge    bool `json:"tooLarge"`
}

// ChangeRequestFileContentResult reports whether a file can be compared in-app
// before any viewer attempts to load it.
type ChangeRequestFileContentResult struct {
	Success bool                  `json:"success"`
	OldSide ChangeRequestFileSide `json:"oldSide"`
	NewSide ChangeRequestFileSide `json:"newSide"`

	// Comparable gates viewer mount. Success reports whether the inspection
	// itself ran; Comparable reports whether the content can be shown.
	Comparable   bool  `json:"comparable"`
	MaxSizeBytes int64 `json:"maxSizeBytes"`

	Message   string                       `json:"message,omitempty"`
	Error     string                       `json:"error,omitempty"`
	ErrorCode GitHubChangeRequestErrorCode `json:"errorCode"`
}

// ============================================================================
// Per-repository serialization
// ============================================================================

// Serialize short publication and cleanup steps with other repository
// operations, including maintenance in linked worktrees.
func lockChangeRequestRepo(repoPath string) func() {
	return sharedRepositoryCoordinator.lockRepo(repoPath)
}

// ============================================================================
// Phase 3a-1: Snapshot refs
// ============================================================================

// EnsureChangeRequestSnapshotsLocal materializes the immutable local refs a
// Change Request is compared against.
//
// The base side is the merge base of the request head and the base branch tip,
// not the branch tip itself. GitHub's own file list is a three-dot diff, while
// the renderer this feature reuses is two-dot. Comparing against the branch tip
// would render every commit merged into the target branch after the work branch
// was cut as a reversal inside an unrelated Change Request.
//
// expectedHeadOID is GitHub's reported headRefOid and is verified strictly.
// The base is deliberately not verified against GitHub's baseRefOid: that value
// tracks the base branch tip, which moves on every merge into the default
// branch, so equality checking would report snapshot_stale on most opens.
func (g *GitService) EnsureChangeRequestSnapshotsLocal(
	repoPath string,
	number int,
	baseRefName string,
	expectedHeadOID string,
	isCrossRepository bool,
) (snapshotResult ChangeRequestSnapshotResult) {
	done := LogMethod("GitService.EnsureChangeRequestSnapshotsLocal", map[string]interface{}{
		"repoPath":          repoPath,
		"number":            number,
		"baseRefName":       baseRefName,
		"isCrossRepository": isCrossRepository,
	})
	defer func() { done(snapshotResult, nil) }()

	if mergeRepositoryOverridden() {
		return changeRequestSnapshotFailure(GitHubChangeRequestErrorSnapshotUnavailable, reviewEnvironmentError)
	}
	baseRefName = strings.TrimSpace(baseRefName)
	expectedHeadOID = strings.TrimSpace(expectedHeadOID)

	if strings.TrimSpace(repoPath) == "" {
		return changeRequestSnapshotFailure(GitHubChangeRequestErrorInternal, "Repository path is required")
	}
	if number <= 0 {
		return changeRequestSnapshotFailure(GitHubChangeRequestErrorInternal, "A Change Request number is required")
	}
	if baseRefName == "" {
		return changeRequestSnapshotFailure(GitHubChangeRequestErrorInternal, "The Change Request target branch is required")
	}
	if isCrossRepository {
		return changeRequestSnapshotFailure(
			GitHubChangeRequestErrorSnapshotUnsupported,
			"This Change Request comes from a separate copy of the project. Open it on GitHub to review the changes.",
		)
	}
	if _, err := g.OriginRemoteURL(repoPath); err != nil {
		return changeRequestSnapshotFailure(
			GitHubChangeRequestErrorOriginMissing,
			"This project needs its GitHub connection before Change Requests can be compared.",
		)
	}

	if !g.runner.RunGit(repoPath, "check-ref-format", "refs/heads/"+baseRefName).Success {
		return changeRequestSnapshotFailure(GitHubChangeRequestErrorSnapshotUnavailable, "Check the target branch and try again.")
	}
	review, err := g.newChangeRequestReview(repoPath)
	if err != nil {
		return changeRequestSnapshotFailure(GitHubChangeRequestErrorSnapshotUnavailable, "Could not start this review. Try again.")
	}
	defer func() {
		if !snapshotResult.Success {
			g.disposeChangeRequestReview(review)
		}
	}()

	prefix := changeRequestRefPrefix(review.snapshot.Handle)
	headRef, baseTipRef, baseRef := prefix+"/head", prefix+"/basetip", prefix+"/base"

	ctx, cancel := context.WithTimeout(context.Background(), changeRequestFetchTimeout)
	defer cancel()

	// Do not let the configured origin mapping or fetch.prune update Sync's
	// remote-tracking refs. Only this review's destinations may change.
	storage := g.runner.forGitOperation().forReviewStorage()
	fetchResult := storage.RunWithContext(
		ctx,
		repoPath,
		GitPath(),
		"fetch", "--no-tags", "--atomic", "--no-write-fetch-head", "--refmap=", "--no-prune",
		"--no-auto-maintenance", "--no-write-commit-graph", "--no-recurse-submodules", "origin",
		fmt.Sprintf("+refs/pull/%d/head:%s", number, headRef),
		"+refs/heads/"+baseRefName+":"+baseTipRef,
	)
	if !fetchResult.Success {
		return changeRequestSnapshotFailure(
			mapChangeRequestFetchError(fetchResult),
			changeRequestFetchErrorMessage(fetchResult),
		)
	}

	// A stalled download must not block a newer review or Sync. Fetch writes
	// only the new handle's refs. Coordinate publication after it finishes.
	unlock := lockChangeRequestRepo(repoPath)
	defer unlock()
	headOID, headResolved := g.resolveChangeRequestCommit(repoPath, headRef)
	if !headResolved {
		return changeRequestSnapshotFailure(
			GitHubChangeRequestErrorSnapshotUnavailable,
			"IOFabrik could not read this Change Request's latest changes from GitHub.",
		)
	}

	if expectedHeadOID != "" && !strings.EqualFold(expectedHeadOID, headOID) {
		return ChangeRequestSnapshotResult{
			ObservedHeadOID: headOID,
			ErrorCode:       GitHubChangeRequestErrorSnapshotStale,
			Error:           "This Change Request has been updated on GitHub. Refresh to load the latest changes.",
		}
	}

	baseTipOID, baseTipResolved := g.resolveChangeRequestCommit(repoPath, baseTipRef)
	if !baseTipResolved {
		return changeRequestSnapshotFailure(
			GitHubChangeRequestErrorSnapshotUnavailable,
			"IOFabrik could not read the '"+baseRefName+"' branch this Change Request targets.",
		)
	}

	mergeBaseResult := g.runner.RunGit(repoPath, "--no-replace-objects", "merge-base", headOID, baseTipOID)
	mergeBaseOID := trimOutput(mergeBaseResult.Stdout)
	if !mergeBaseResult.Success || mergeBaseOID == "" {
		return changeRequestSnapshotFailure(
			GitHubChangeRequestErrorSnapshotUnavailable,
			"IOFabrik could not find a common starting point between this Change Request and '"+baseRefName+"'.",
		)
	}

	if !storage.RunGit(repoPath, "update-ref", "--no-deref", baseRef, mergeBaseOID).Success {
		return changeRequestSnapshotFailure(
			GitHubChangeRequestErrorSnapshotUnavailable,
			"IOFabrik could not prepare this Change Request for comparison. Try again.",
		)
	}

	review.snapshot = ChangeRequestSnapshot{
		Handle: review.snapshot.Handle, Number: number, HeadRef: headRef, BaseRef: baseRef,
		HeadOID: headOID, BaseOID: mergeBaseOID, BaseTipOID: baseTipOID,
	}
	if !g.publishChangeRequestReview(review) {
		return changeRequestSnapshotFailure(GitHubChangeRequestErrorSnapshotUnavailable, "This project is closing.")
	}
	return ChangeRequestSnapshotResult{
		Success: true, Message: "Change Request is ready to review", Snapshot: review.snapshot,
	}
}

// ============================================================================
// Phase 3a-2: Content availability
// ============================================================================

// EnsureChangeRequestFileContent reports whether a Change Request file can be
// compared inside the app, and hydrates only the LFS objects that file needs.
//
// LFS hydration is per file and per side on purpose. A whole-ref `git lfs fetch`
// downloads every LFS object in the tree at that ref — for both sides — which on
// a CAD or media repository is a multi-gigabyte blocking download to review a
// two-file request.
//
// An empty ref or path marks an absent side, which is the normal state for the
// old side of an addition and the new side of a deletion.
func (g *GitService) EnsureChangeRequestFileContent(
	repoPath string,
	oldRef string,
	oldPath string,
	newRef string,
	newPath string,
) (contentResult ChangeRequestFileContentResult) {
	done := LogMethod("GitService.EnsureChangeRequestFileContent", map[string]interface{}{
		"repoPath": repoPath,
		"oldRef":   oldRef,
		"oldPath":  oldPath,
		"newRef":   newRef,
		"newPath":  newPath,
	})
	defer func() { done(contentResult, nil) }()

	if mergeRepositoryOverridden() {
		return ChangeRequestFileContentResult{ErrorCode: GitHubChangeRequestErrorSnapshotUnavailable, Error: reviewEnvironmentError, MaxSizeBytes: maxViewerBytes}
	}
	if strings.TrimSpace(repoPath) == "" {
		return ChangeRequestFileContentResult{
			Error:        "Repository path is required",
			ErrorCode:    GitHubChangeRequestErrorInternal,
			MaxSizeBytes: maxViewerBytes,
		}
	}

	// Pinned commits and the content-addressed LFS cache do not mutate the
	// index or any branch. Keep network waits out of the coordinator.
	g = g.forGitOperation()
	oldSide := g.inspectChangeRequestFileSide(repoPath, oldRef, oldPath)
	newSide := g.inspectChangeRequestFileSide(repoPath, newRef, newPath)

	result := ChangeRequestFileContentResult{
		Success:      true,
		OldSide:      oldSide,
		NewSide:      newSide,
		MaxSizeBytes: maxViewerBytes,
	}

	switch {
	case oldSide.TooLarge || newSide.TooLarge:
		result.ErrorCode = GitHubChangeRequestErrorContentTooLarge
		result.Error = "This file is too large to compare inside IOFabrik. Open the Change Request on GitHub to review it."

	case changeRequestNeedsLFS(oldSide) || changeRequestNeedsLFS(newSide):
		result.ErrorCode = GitHubChangeRequestErrorContentLFSUnavailable
		result.Error = "This file is stored in Git LFS and its contents could not be downloaded. Check that Git LFS is installed and that you have access to this project's LFS storage."

	case !oldSide.Exists && !newSide.Exists:
		result.ErrorCode = GitHubChangeRequestErrorSnapshotUnavailable
		result.Error = "This file is not present in either version of the Change Request."

	default:
		result.Comparable = true
		result.Message = "File is ready to compare"
	}

	return result
}

// changeRequestNeedsLFS reports a side whose LFS content could not be hydrated.
func changeRequestNeedsLFS(side ChangeRequestFileSide) bool {
	return side.Exists && side.IsLFS && !side.LFSHydrated
}

// inspectChangeRequestFileSide resolves one side's blob, real size, and LFS
// state, then hydrates that single path when it is within the size limit.
func (g *GitService) inspectChangeRequestFileSide(repoPath string, ref string, path string) ChangeRequestFileSide {
	ref = strings.TrimSpace(ref)

	side := ChangeRequestFileSide{Ref: ref, Path: path}
	if ref == "" || path == "" {
		return side
	}

	// GitHub returns tree paths. Whitespace is part of the selected name.
	blobResult := g.runner.RunGit(repoPath, "--no-replace-objects", "rev-parse", "--verify", "--quiet", "--end-of-options", ref+":"+path)
	blobOID := trimOutput(blobResult.Stdout)
	if !blobResult.Success || blobOID == "" {
		// Absent side: normal for additions and deletions.
		return side
	}
	side.Exists = true

	sizeResult := g.runner.RunGit(repoPath, "--no-replace-objects", "cat-file", "-s", blobOID)
	if sizeResult.Success {
		if parsed, err := strconv.ParseInt(trimOutput(sizeResult.Stdout), 10, 64); err == nil {
			side.Size = parsed
		}
	}

	// Only blobs small enough to be a pointer are read back.
	var pointer []byte
	if side.Size > 0 && side.Size <= changeRequestPointerProbeBytes {
		if data, err := g.runner.RunGitRaw(repoPath, "--no-replace-objects", "cat-file", "blob", blobOID); err == nil && isLFSPointer(data) {
			side.IsLFS = true
			pointer = data
			if realSize, ok := parseLFSPointerSize(data); ok {
				side.Size = realSize
			}
		}
	}

	if side.Size > maxViewerBytes {
		side.TooLarge = true
		return side
	}

	if side.IsLFS {
		side.LFSHydrated = g.hydrateChangeRequestLFSObject(repoPath, pointer)
	}

	return side
}

// ReadChangeRequestMedia reads a captured blob or its verified local LFS
// payload. The current checkout's attributes and smudge filters do not apply.
func (g *GitService) ReadChangeRequestMedia(ctx context.Context, repoPath, ref, path string) FileBase64Result {
	if mergeRepositoryOverridden() {
		return FileBase64Result{Error: reviewEnvironmentError}
	}
	failed := FileBase64Result{Error: "Could not verify this file. Try again or open the Change Request on GitHub."}
	name, err := comparisonPath(repoPath, path)
	if err != nil || name != path || (len(ref) != 40 && len(ref) != 64) {
		return failed
	}
	if _, err := hex.DecodeString(ref); err != nil {
		return failed
	}
	read := GitService{runner: g.runner.forMergeRead()}
	entry := read.comparisonGit(ctx, repoPath, "ls-tree", "-l", "-z", ref, "--", ":(literal)"+name)
	header, found, ok := strings.Cut(strings.TrimSuffix(entry.Stdout, "\x00"), "\t")
	fields := strings.Fields(header)
	if !entry.Success || !ok || found != name || len(fields) != 4 || fields[1] != "blob" || fields[0] == "120000" {
		return failed
	}
	size, err := strconv.ParseInt(fields[3], 10, 64)
	if err != nil || size < 0 || size > maxViewerBytes {
		return failed
	}
	data, err := read.comparisonViewerBytes(ctx, repoPath, "cat-file", "blob", fields[2])
	if err != nil || int64(len(data)) != size {
		return failed
	}
	if pointer, present, err := acdpair.LFSPointer(data); present {
		if err != nil {
			return failed
		}
		data, err = read.comparisonLocalLFSPayload(ctx, repoPath, pointer)
		if err != nil {
			return failed
		}
	} else if isLFSPointer(data) {
		return failed
	}
	return FileBase64Result{Success: true, Data: base64.StdEncoding.EncodeToString(data),
		Size: int64(len(data)), MimeType: mimeTypeFromExt(filepath.Ext(name))}
}

// Feed only the captured pointer to Git LFS. A filename passed to fetch --include
// would be interpreted as a comma-separated list of wildcard patterns.
func (g *GitService) hydrateChangeRequestLFSObject(repoPath string, pointer []byte) bool {
	digest, present, err := acdpair.LFSPointer(pointer)
	if !present || err != nil || digest.SizeBytes > maxViewerBytes {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), changeRequestLFSTimeout)
	defer cancel()
	verified := func() bool {
		_, err := g.readLocalLFSObject(ctx, repoPath, digest, false)
		return err == nil
	}
	if verified() {
		return true
	}
	storage := g.runner.forReviewStorage()
	if !storage.RunGit(repoPath, "lfs", "version").Success {
		return false
	}
	args := []string{"-c", "remote.lfsdefault=origin", "-c", "lfs.remote.autodetect=false", "-c", "lfs.remote.searchall=false",
		"-c", "lfs.fetchinclude=", "-c", "lfs.fetchexclude="}
	// An upstream configured for the checked-out branch overrides remote.lfsdefault.
	branch := g.runner.RunGit(repoPath, "symbolic-ref", "-q", "HEAD")
	if branch.Success {
		name := strings.TrimPrefix(strings.TrimSuffix(branch.Stdout, "\n"), "refs/heads/")
		// --config-env splits at the last '=' so it preserves branch names like pump=2.
		args = append(args, "--config-env=branch."+name+".remote=IOFABRIK_REVIEW_REMOTE")
	} else if branch.ExitCode != 1 {
		return false
	}
	args = append(args, "lfs", "smudge")
	result := storage.runWithInput(ctx, repoPath, bytes.NewReader(pointer), io.Discard, io.Discard, GitPath(), args...)
	return result.Success && verified()
}

// parseLFSPointerSize reads the real file size recorded in an LFS pointer.
func parseLFSPointerSize(data []byte) (int64, bool) {
	for _, line := range strings.Split(string(data), "\n") {
		value, found := strings.CutPrefix(strings.TrimSpace(line), "size ")
		if !found {
			continue
		}
		size, err := strconv.ParseInt(strings.TrimSpace(value), 10, 64)
		if err != nil {
			return 0, false
		}
		return size, true
	}
	return 0, false
}

// ============================================================================
// Shared helpers
// ============================================================================

func (g *GitService) resolveChangeRequestCommit(repoPath string, ref string) (string, bool) {
	result := g.runner.RunGit(repoPath, "--no-replace-objects", "rev-parse", "--verify", "--quiet", ref+"^{commit}")
	oid := trimOutput(result.Stdout)
	if !result.Success || oid == "" {
		return "", false
	}
	return oid, true
}

func changeRequestSnapshotFailure(code GitHubChangeRequestErrorCode, message string) ChangeRequestSnapshotResult {
	return ChangeRequestSnapshotResult{ErrorCode: code, Error: message}
}

func mapChangeRequestFetchError(result CommandResult) GitHubChangeRequestErrorCode {
	message := strings.ToLower(strings.Join([]string{result.Stderr, result.Stdout, result.Error}, "\n"))
	switch {
	case strings.Contains(message, "could not resolve host"),
		strings.Contains(message, "network is unreachable"),
		strings.Contains(message, "connection refused"),
		strings.Contains(message, "connection timed out"),
		strings.Contains(message, "operation timed out"),
		strings.Contains(message, "failed to connect"):
		return GitHubChangeRequestErrorNetworkUnavailable
	case strings.Contains(message, "authentication failed"),
		strings.Contains(message, "could not read username"),
		strings.Contains(message, "terminal prompts disabled"),
		strings.Contains(message, "permission denied"),
		strings.Contains(message, "access denied"):
		return GitHubChangeRequestErrorPermissionDenied
	default:
		return GitHubChangeRequestErrorSnapshotUnavailable
	}
}

func changeRequestFetchErrorMessage(result CommandResult) string {
	switch mapChangeRequestFetchError(result) {
	case GitHubChangeRequestErrorNetworkUnavailable:
		return "IOFabrik could not reach GitHub to download this Change Request. Check your connection and try again."
	case GitHubChangeRequestErrorPermissionDenied:
		return "Your GitHub account does not have access to download this Change Request."
	default:
		return "IOFabrik could not download this Change Request from GitHub: " + getErrorMessage(result)
	}
}
