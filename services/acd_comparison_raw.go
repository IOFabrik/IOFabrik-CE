package services

import (
	"context"
	"encoding/base64"
	"io"
	"io/fs"
	"path/filepath"
	"strings"

	"iofabrik/internal/acdpair"
)

// The additional physical originals have one query-wide bound, independent of
// context ownership. They are never retained in a browsing or symbolic-ref cache.
type acdPhysicalBudget struct {
	files int
	bytes int64
}
type acdPhysicalSource struct {
	revision    ComparisonRevision
	encoded     string
	observation string
	limited     bool
	changed     bool
}

func acdPhysicalPreviewRoot(name string) string {
	root, relative := acdPreviewParts(name)
	if acdpair.Owned(relative) {
		return root
	}
	return ""
}

func acdPreviewParts(name string) (string, string) {
	parts := strings.Split(name, "/")
	for i, part := range parts {
		if strings.HasSuffix(strings.ToLower(part), ".preview") {
			root := strings.Join(parts[:i+1], "/")
			if acdpair.SafePath(root) {
				return root, strings.TrimPrefix(name, root+"/")
			}
			break
		}
	}
	return "", ""
}

func unavailableACDPhysicalContext(repo, revision, selected string, tree *gitACDSnapshot, working bool) acdComparisonSide {
	side := newACDComparisonSide("", revision)
	side.revision.PreviewPath = acdPhysicalPreviewRoot(selected)
	side.revision.Error = "The owning ACD is unavailable. Use Raw to inspect the captured physical source files."
	side.working = working
	side.repo = repo
	if tree != nil {
		side.entries = tree.files
		side.complete = true
	}
	return side
}

func physicalSourceRevision(side acdComparisonSide, name string, data []byte) acdPhysicalSource {
	physical := side
	physical.bytes = map[string][]byte{name: data}
	return acdPhysicalSource{revision: physical.rawRevision(name), encoded: base64.StdEncoding.EncodeToString(data)}
}

func (g *GitService) captureACDPhysicalSource(ctx context.Context, repo string, tree *gitACDSnapshot, side acdComparisonSide, name string, budget *acdPhysicalBudget) acdPhysicalSource {
	if data, ok := side.bytes[name]; ok {
		return physicalSourceRevision(side, name, data)
	}
	result := acdPhysicalSource{revision: ComparisonRevision{SourceKind: ComparisonSourceUnavailable, State: "unavailable", Path: name, Revision: side.revision.Revision, Error: "This source version could not be read. Reload to try again."}}
	if !acdpair.SafePath(name) || ctx.Err() != nil {
		return result
	}
	if budget.files >= maxWorkingPreviewFiles {
		result.limited = true
		result.revision.Error = acdComparisonNotice(ACDPreviewOversized)
		return result
	}
	budget.files++
	reserve := func(size int64) bool {
		if size < 0 || size > maxWorkingPreviewBytes-budget.bytes {
			result.limited = true
			result.revision.Error = acdComparisonNotice(ACDPreviewOversized)
			return false
		}
		return true
	}
	if !side.working {
		if tree == nil {
			result.revision.State = "absent"
			result.revision.SourceKind = ComparisonSourceAbsent
			result.revision.Error = ""
			return result
		}
		entry, exists := tree.files[name]
		if !exists {
			result.revision.State = "absent"
			result.revision.SourceKind = ComparisonSourceAbsent
			result.revision.Error = ""
			return result
		}
		oid := tree.objects[name]
		if oid == "" || entry.Size < 0 || (entry.Mode != "100644" && entry.Mode != "100755") || !reserve(entry.Size) {
			return result
		}
		captured := map[string][]byte{oid: nil}
		if _, err := tree.hashBlobs(ctx, map[string]int64{oid: entry.Size}, captured); err != nil {
			return result
		}
		budget.bytes += entry.Size
		return physicalSourceRevision(side, name, captured[oid])
	}
	root, status := openPreviewProjectRoot(repo)
	if root == nil {
		return result
	}
	defer root.Close()
	observed := map[string]fs.FileInfo{}
	if _, status = observePreviewEntry(root, ".", true, observed); status != ACDPreviewVerified {
		return result
	}
	parts := strings.Split(name, "/")
	for i := range parts {
		prefix := strings.Join(parts[:i+1], "/")
		info, err := root.Lstat(filepath.FromSlash(prefix))
		if comparisonPathAbsent(err) {
			result.revision.State = "absent"
			result.revision.SourceKind = ComparisonSourceAbsent
			result.revision.Error = ""
			result.observation = (previewInventory{paths: observed, status: ACDPreviewMissing}).revision()
			return result
		}
		if err != nil {
			return result
		}
		if previewSnapshotReparse(info) || info.Mode()&fs.ModeSymlink != 0 {
			return result
		}
		if i != len(parts)-1 && !info.IsDir() {
			if info.Mode().IsRegular() {
				result.revision.State = "absent"
				result.revision.SourceKind = ComparisonSourceAbsent
				result.revision.Error = ""
			}
			return result
		}
		if _, status = observePreviewEntry(root, prefix, i != len(parts)-1, observed); status != ACDPreviewVerified {
			return result
		}
	}
	expected := observed[name]
	if !reserve(expected.Size()) {
		return result
	}
	file, err := openObservedPreviewFile(root, name, expected)
	if err != nil {
		return result
	}
	data, err := io.ReadAll(io.LimitReader(previewContextReader{ctx, file}, expected.Size()+1))
	file.Close()
	if err != nil || int64(len(data)) != expected.Size() {
		result.changed = true
		return result
	}
	// Revalidate the named components as well as the bytes. A detached handle
	// must not certify a replacement directory or file at the selected path.
	for prefix, before := range observed {
		after, err := root.Lstat(filepath.FromSlash(prefix))
		if err != nil || !samePreviewEntry(before, after) {
			result.changed = true
			return result
		}
	}
	budget.bytes += int64(len(data))
	captured := physicalSourceRevision(side, name, data)
	captured.observation = (previewInventory{paths: observed, status: ACDPreviewVerified}).revision()
	return captured
}
