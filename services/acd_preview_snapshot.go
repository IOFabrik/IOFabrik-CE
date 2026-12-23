package services

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"unicode"

	"iofabrik/internal/acdpair"
)

const (
	maxWorkingPreviewFiles = 2048
	// Keep a full-size selected XML file plus its companion files in one
	// bounded snapshot. Each revision owns a separate snapshot.
	maxPreviewGroupBytes = 2 * maxViewerBytes
)

type ACDPreviewStatus string

const (
	ACDPreviewVerified   ACDPreviewStatus = "verified"
	ACDPreviewMissing    ACDPreviewStatus = "missing"
	ACDPreviewStale      ACDPreviewStatus = "stale"
	ACDPreviewUntrusted  ACDPreviewStatus = "untrusted"
	ACDPreviewInvalid    ACDPreviewStatus = "invalid"
	ACDPreviewOversized  ACDPreviewStatus = "oversized"
	ACDPreviewUnsafe     ACDPreviewStatus = "unsafe"
	ACDPreviewChanged    ACDPreviewStatus = "changed"
	ACDPreviewUnreadable ACDPreviewStatus = "unreadable"
	ACDPreviewBusy       ACDPreviewStatus = "busy"
	// Merged files of two verified projects. No ACD contains them yet.
	ACDPreviewMerged ACDPreviewStatus = "merged"
)

type ACDPreviewFile struct {
	Path string `json:"path"`
	Size int64  `json:"size"`
}

type ACDPreviewSnapshot struct {
	Status     ACDPreviewStatus `json:"status"`
	Revision   string           `json:"revision"`
	SnapshotID string           `json:"snapshotId"`
	Files      []ACDPreviewFile `json:"files"`
}

// ReadWorkingCopyACDPreview verifies a sibling preview and returns its inventory.
// The captured bytes stay in Go until requested for this snapshot.
func (f *FileSystemService) ReadWorkingCopyACDPreview(ctx context.Context, projectPath, acdPath string) ACDPreviewSnapshot {
	root, status := openWorkingPreviewProject(projectPath, acdPath)
	if root == nil {
		return ACDPreviewSnapshot{Status: status, Revision: string(status), Files: []ACDPreviewFile{}}
	}
	defer root.Close()
	capture := captureWorkingPreview(ctx, root, acdPath, scanWorkingPreview(ctx, root, acdPath))
	result := capture.ACDPreviewSnapshot
	if len(capture.files) == 0 {
		return result
	}
	if ctx.Err() != nil {
		return ACDPreviewSnapshot{Status: ACDPreviewChanged, Files: []ACDPreviewFile{}}
	}
	scope := acdPreviewScope{filepath.Clean(projectPath), acdPath}
	result.SnapshotID = f.acdPreviews.store(scope, capture.files)
	if result.SnapshotID == "" {
		return ACDPreviewSnapshot{Status: ACDPreviewBusy, Revision: result.Revision, Files: []ACDPreviewFile{}}
	}
	return result
}

// GetWorkingCopyACDPreviewRevision checks metadata without opening or hashing file contents.
func (f *FileSystemService) GetWorkingCopyACDPreviewRevision(ctx context.Context, projectPath, acdPath string) string {
	root, status := openWorkingPreviewProject(projectPath, acdPath)
	if root == nil {
		return string(status)
	}
	defer root.Close()
	return scanWorkingPreview(ctx, root, acdPath).revision()
}

type previewInventory struct {
	paths    map[string]fs.FileInfo
	files    []string
	status   ACDPreviewStatus
	siblings ACDPreviewStatus
}

func (i previewInventory) revision() string {
	names := make([]string, 0, len(i.paths))
	for name := range i.paths {
		names = append(names, name)
	}
	slices.Sort(names)
	hash := sha256.New()
	fmt.Fprintln(hash, i.status)
	for _, name := range names {
		info := i.paths[name]
		fmt.Fprintf(hash, "%q:%d:%d:%d:%s\n", name, info.Mode(), info.Size(), info.ModTime().UnixNano(), previewSnapshotIdentity(info))
	}
	return fmt.Sprintf("%x", hash.Sum(nil))
}

func (i previewInventory) same(other previewInventory) bool {
	if i.status != other.status || len(i.paths) != len(other.paths) {
		return false
	}
	for name, info := range i.paths {
		if !samePreviewEntry(info, other.paths[name]) {
			return false
		}
	}
	return true
}

func samePreviewEntry(before, after fs.FileInfo) bool {
	return before != nil && after != nil && os.SameFile(before, after) &&
		before.Mode() == after.Mode() && before.Size() == after.Size() &&
		before.ModTime().Equal(after.ModTime()) && previewSnapshotIdentity(before) == previewSnapshotIdentity(after)
}

func openWorkingPreviewProject(projectPath, acdPath string) (*os.Root, ACDPreviewStatus) {
	if !acdpair.SafeSourcePath(acdPath) {
		return nil, ACDPreviewUnsafe
	}
	return openPreviewProjectRoot(projectPath)
}

func openPreviewProjectRoot(projectPath string) (*os.Root, ACDPreviewStatus) {
	if !filepath.IsAbs(projectPath) {
		return nil, ACDPreviewUnsafe
	}
	projectPath = filepath.Clean(projectPath)
	// Start at the volume so each step is constrained to the open parent.
	volume := filepath.VolumeName(projectPath) + string(os.PathSeparator)
	root, err := os.OpenRoot(volume)
	if err != nil {
		return nil, previewReadStatus(err)
	}
	relative, err := filepath.Rel(volume, projectPath)
	if err != nil {
		root.Close()
		return nil, ACDPreviewUnsafe
	}
	if relative != "." {
		for _, part := range strings.Split(relative, string(os.PathSeparator)) {
			child, status := openWorkingPreviewDirectory(root, part)
			root.Close()
			if child == nil {
				return nil, status
			}
			root = child
		}
	}
	return root, ACDPreviewVerified
}

func openWorkingPreviewDirectory(parent *os.Root, name string) (*os.Root, ACDPreviewStatus) {
	before, err := parent.Lstat(name)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, ACDPreviewMissing
		}
		return nil, ACDPreviewUnreadable
	}
	if !before.IsDir() || previewSnapshotReparse(before) {
		return nil, ACDPreviewUnsafe
	}
	dir, err := parent.OpenRoot(name)
	if err != nil {
		return nil, previewReadStatus(err)
	}
	opened, err := dir.Lstat(".")
	if err != nil || !os.SameFile(before, opened) || previewSnapshotReparse(opened) {
		dir.Close()
		return nil, ACDPreviewChanged
	}
	return dir, ACDPreviewVerified
}

func previewSizeFits(size, alreadyCaptured int64) bool {
	return size >= 0 && size <= maxViewerBytes && size <= maxPreviewGroupBytes-alreadyCaptured
}

func scanWorkingPreview(ctx context.Context, root *os.Root, source string) previewInventory {
	inventory := previewInventory{paths: make(map[string]fs.FileInfo), status: ACDPreviewVerified}
	preview := acdpair.Preview(source)
	inventory.siblings = scanPreviewSiblings(ctx, root, source, inventory.paths)
	if inventory.siblings != ACDPreviewVerified {
		inventory.status = inventory.siblings
		return inventory
	}
	if _, status := observePreviewEntry(root, source, false, inventory.paths); status != ACDPreviewVerified {
		inventory.status = status
		// Missing ownership prevents verification, but independently readable
		// generated sources still belong in Raw. Continue the constrained scan.
		if status != ACDPreviewMissing {
			return inventory
		}
	}
	if _, status := observePreviewEntry(root, preview, true, inventory.paths); status != ACDPreviewVerified {
		inventory.status = status
		return inventory
	}

	var rawBytes int64
	dirs := []string{preview}
	for visited := 0; visited < len(dirs); visited++ {
		dir := dirs[visited]
		seen := make(map[string]string)
		err := visitPreviewDirectory(ctx, root, dir, inventory.paths[dir], func(entry fs.DirEntry) error {
			name := entry.Name()
			folded := previewCaseKey(name)
			if dir == preview {
				switch folded {
				case "MANIFEST.JSON", ".GITATTRIBUTES", "RSLOGIX5000CONTENT":
				default:
					return nil
				}
			}
			full := path.Join(dir, name)
			if previous, collision := seen[folded]; collision {
				// Neither spelling is unambiguous in Raw.
				delete(inventory.paths, previous)
				inventory.files = slices.DeleteFunc(inventory.files, func(file string) bool { return file == previous })
				return previewScanFailure(ACDPreviewUnsafe)
			}
			if !acdpair.SafePath(full) || dir == preview && name != acdpair.ManifestName && name != ".gitattributes" && name != acdpair.ContentRoot {
				return previewScanFailure(ACDPreviewUnsafe)
			}
			seen[folded] = full
			isDir := entry.IsDir()
			if dir == preview && isDir != (name == acdpair.ContentRoot) {
				return previewScanFailure(ACDPreviewUnsafe)
			}
			info, status := observePreviewEntry(root, full, isDir, inventory.paths)
			if status != ACDPreviewVerified {
				if status == ACDPreviewMissing {
					status = ACDPreviewChanged
				}
				return previewScanFailure(status)
			}
			if isDir {
				if len(dirs) >= maxWorkingPreviewFiles {
					return previewScanFailure(ACDPreviewOversized)
				}
				dirs = append(dirs, full)
				return nil
			}
			if len(inventory.files) >= maxWorkingPreviewFiles || !previewSizeFits(info.Size(), rawBytes) {
				return previewScanFailure(ACDPreviewOversized)
			}
			rawBytes += info.Size()
			inventory.files = append(inventory.files, full)
			return nil
		})
		if err != nil {
			inventory.status = previewReadStatus(err)
			break
		}
	}
	slices.Sort(inventory.files)
	return inventory
}

// Use the same Unicode equivalence classes as strings.EqualFold.
func previewCaseKey(name string) string {
	return strings.Map(func(r rune) rune {
		key := r
		for other := unicode.SimpleFold(r); other != r; other = unicode.SimpleFold(other) {
			key = min(key, other)
		}
		return key
	}, name)
}

func observePreviewEntry(root *os.Root, name string, directory bool, paths map[string]fs.FileInfo) (fs.FileInfo, ACDPreviewStatus) {
	info, err := root.Lstat(filepath.FromSlash(name))
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil, ACDPreviewMissing
		}
		return nil, previewReadStatus(err)
	}
	if previewSnapshotReparse(info) || directory && !info.IsDir() || !directory && !info.Mode().IsRegular() {
		return nil, ACDPreviewUnsafe
	}
	paths[name] = info
	return info, ACDPreviewVerified
}

func checkPreviewSiblings(ctx context.Context, root *os.Root, parent, source, preview string, expected fs.FileInfo) ACDPreviewStatus {
	source, preview = path.Base(source), path.Base(preview)
	err := visitPreviewDirectory(ctx, root, parent, expected, func(entry fs.DirEntry) error {
		name := entry.Name()
		if (name != source && strings.EqualFold(name, source)) || (name != preview && strings.EqualFold(name, preview)) {
			return previewScanFailure(ACDPreviewUnsafe)
		}
		return nil
	})
	if err != nil {
		return previewReadStatus(err)
	}
	return ACDPreviewVerified
}

type previewScanFailure ACDPreviewStatus

func (s previewScanFailure) Error() string { return string(s) }

func previewReadStatus(err error) ACDPreviewStatus {
	var failure previewScanFailure
	if errors.As(err, &failure) {
		return ACDPreviewStatus(failure)
	}
	if errors.Is(err, fs.ErrNotExist) || errors.Is(err, context.Canceled) || previewLockBusy(err) {
		return ACDPreviewChanged
	}
	return ACDPreviewUnreadable
}

func visitPreviewDirectory(ctx context.Context, root *os.Root, name string, expected fs.FileInfo, visit func(fs.DirEntry) error) error {
	dir, err := openObservedPreviewFile(root, name, expected)
	if err != nil {
		return err
	}
	defer dir.Close()
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		entries, err := dir.ReadDir(64)
		for _, entry := range entries {
			if err := visit(entry); err != nil {
				return err
			}
		}
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
	}
}

type workingPreviewCapture struct {
	ACDPreviewSnapshot
	files        map[string][]byte
	sourceDigest acdpair.Digest
}

func captureWorkingPreview(ctx context.Context, root *os.Root, source string, inventory previewInventory) workingPreviewCapture {
	result := workingPreviewCapture{ACDPreviewSnapshot: ACDPreviewSnapshot{
		Status: inventory.status, Revision: inventory.revision(), Files: []ACDPreviewFile{},
	}}
	captured := capturedPreview{
		source:  source,
		entries: make(map[string]acdpair.Entry, len(inventory.files)+1),
		files:   make(map[string][]byte, len(inventory.files)),
	}
	for _, name := range inventory.files {
		if ctx.Err() != nil {
			result.Status = ACDPreviewChanged
			break
		}
		expected := inventory.paths[name]
		file, err := openObservedPreviewFile(root, name, expected)
		if err != nil {
			result.Status = previewReadStatus(err)
			break
		}
		data, err := readViewerBytes(previewContextReader{ctx, file}, expected.Size())
		file.Close()
		if err != nil || int64(len(data)) != expected.Size() {
			result.Status = ACDPreviewChanged
			break
		}
		captured.entries[name] = acdpair.Entry{Mode: "100644", Size: expected.Size()}
		captured.files[name] = data
	}
	if result.Status == ACDPreviewVerified {
		if _, found := captured.files[acdpair.Preview(source)+"/"+acdpair.ManifestName]; found {
			expected := inventory.paths[source]
			file, err := openStablePreviewSource(root, source, expected)
			if err != nil {
				result.Status = previewReadStatus(err)
			} else {
				defer file.Close()
				result.Status = captured.verify(ctx, file, expected.Size())
			}
		} else {
			result.Status = ACDPreviewMissing
		}
	}

	// Recheck the named tree after reading the source and the generated files.
	// An open directory handle alone would keep reading a detached old preview.
	namedRoot, namedStatus := openWorkingPreviewProject(root.Name(), source)
	if namedRoot != nil {
		defer namedRoot.Close()
	}
	if result.Status == ACDPreviewChanged || namedStatus != ACDPreviewVerified ||
		!sameWorkingPreviewRoot(root, namedRoot) || !inventory.same(scanWorkingPreview(ctx, namedRoot, source)) {
		result.Status, result.Revision = ACDPreviewChanged, ""
		return result
	}
	result.sourceDigest = captured.sourceDigest
	prefix := acdpair.Preview(source) + "/"
	result.files = make(map[string][]byte, len(captured.files))
	for _, name := range inventory.files {
		if data, ok := captured.files[name]; ok {
			relative := strings.TrimPrefix(name, prefix)
			result.Files = append(result.Files, ACDPreviewFile{Path: relative, Size: int64(len(data))})
			result.files[relative] = data
		}
	}
	return result
}

func sameWorkingPreviewRoot(before, after *os.Root) bool {
	old, oldErr := before.Lstat(".")
	current, currentErr := after.Lstat(".")
	return oldErr == nil && currentErr == nil && os.SameFile(old, current)
}

func openObservedPreviewFile(root *os.Root, name string, expected fs.FileInfo) (*os.File, error) {
	file, err := root.OpenFile(filepath.FromSlash(name), previewSnapshotReadFlags, 0)
	if err != nil {
		return nil, err
	}
	opened, err := file.Stat()
	if err != nil || previewSnapshotReparse(opened) || expected != nil && !samePreviewEntry(expected, opened) {
		file.Close()
		return nil, previewScanFailure(ACDPreviewChanged)
	}
	if opened.Mode().IsRegular() {
		linked, err := previewSnapshotHardlink(file, opened)
		if err != nil || linked {
			file.Close()
			if err != nil {
				return nil, err
			}
			return nil, previewScanFailure(ACDPreviewUnsafe)
		}
	}
	return file, nil
}

type capturedPreview struct {
	source       string
	sourceDigest acdpair.Digest
	entries      map[string]acdpair.Entry
	files        map[string][]byte
}

func (c capturedPreview) Entries() map[string]acdpair.Entry { return c.entries }

func (c capturedPreview) Read(name string) ([]byte, error) {
	data, ok := c.files[name]
	if !ok {
		return nil, fs.ErrNotExist
	}
	return data, nil
}

func (c capturedPreview) Digest(name string) (acdpair.Digest, error) {
	data, err := c.Read(name)
	if err != nil {
		return acdpair.Digest{}, err
	}
	return acdpair.HashBytes(data), nil
}

// The working ACD must match by actual bytes, including if it is an
// unhydrated LFS pointer. The Git snapshot verifier can use pointer identity.
func (c capturedPreview) SourceDigest(string) (acdpair.Digest, error) {
	return c.sourceDigest, nil
}

func (c *capturedPreview) verify(ctx context.Context, file *os.File, size int64) ACDPreviewStatus {
	digest, err := acdpair.Hash(io.LimitReader(previewContextReader{ctx, file}, size+1))
	if err != nil {
		return previewReadStatus(err)
	}
	if digest.SizeBytes != size {
		return ACDPreviewChanged
	}
	// A writer can keep LastWriteTime unchanged until its handle closes. Check
	// the complete content again to detect observed writes during verification.
	// Matching reads remain a best-effort check, not a completed-save guarantee.
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return previewReadStatus(err)
	}
	confirmed, err := acdpair.Hash(io.LimitReader(previewContextReader{ctx, file}, size+1))
	if err != nil {
		return previewReadStatus(err)
	}
	if confirmed != digest {
		return ACDPreviewChanged
	}
	c.sourceDigest = digest
	c.entries[c.source] = acdpair.Entry{Mode: "100644", Size: size}
	_, err = acdpair.ValidateGroup(c, c.source)
	switch {
	case err == nil:
		return ACDPreviewVerified
	case errors.Is(err, acdpair.ErrSourceMismatch):
		return ACDPreviewStale
	case errors.Is(err, acdpair.ErrUntrustedManifest):
		return ACDPreviewUntrusted
	default:
		return ACDPreviewInvalid
	}
}

type previewContextReader struct {
	ctx context.Context
	r   io.Reader
}

func (r previewContextReader) Read(data []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.r.Read(data)
}

func scanPreviewSiblings(ctx context.Context, root *os.Root, source string, paths map[string]fs.FileInfo) ACDPreviewStatus {
	parent, preview := path.Dir(source), acdpair.Preview(source)
	// Check each component rather than following a linked parent inside the project.
	dir := ""
	if parent != "." {
		for _, part := range strings.Split(parent, "/") {
			dir = path.Join(dir, part)
			if _, status := observePreviewEntry(root, dir, true, paths); status != ACDPreviewVerified {
				return status
			}
		}
	}
	return checkPreviewSiblings(ctx, root, parent, source, preview, paths[parent])
}
