package services

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"path"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"iofabrik/internal/acdpair"
)

const maxGitPreviewReadBatches = 16

type gitPreviewEntry struct {
	name, mode, kind, object string
	size                     int64
}

// ReadGitACDPreview captures a selected ACD and preview from one immutable Git
// tree. It reads raw objects offline and shares the bounded capture registry
// with working-copy previews; subsequent ranged reads never resolve the ref.
func (f *FileSystemService) ReadGitACDPreview(ctx context.Context, projectPath, acdPath, revision string) ACDPreviewSnapshot {
	result := ACDPreviewSnapshot{Status: ACDPreviewUnavailable, SourcePath: acdPath, Files: []ACDPreviewFile{}}
	if !filepath.IsAbs(projectPath) || !acdpair.SafeSourcePath(acdPath) {
		result.Status = ACDPreviewUnsafe
		return result
	}
	runner := NewCommandRunner()
	runner.previewOwner, runner.offlineGit = true, true
	ctx, cancel := context.WithTimeout(ctx, runner.Timeout)
	defer cancel()
	var resolved bytes.Buffer
	if revision == "" || strings.ContainsRune(revision, '\x00') || !runGitPreview(ctx, runner, projectPath, &gitPreviewLimitedWriter{writer: &resolved, remaining: 256}, "rev-parse", "--verify", "--end-of-options", revision+"^{tree}") {
		return result
	}
	tree := strings.TrimSpace(resolved.String())
	if !gitPreviewObjectID(tree) {
		return result
	}
	result.Revision = tree
	parent := tree
	parts := strings.Split(acdPath, "/")
	for _, component := range parts[:len(parts)-1] {
		entries, status := listGitPreviewTree(ctx, runner, projectPath, parent, func(name string) bool { return strings.EqualFold(name, component) })
		if status != ACDPreviewVerified {
			result.Status = status
			return result
		}
		entry, status := selectGitPreviewEntry(entries, component)
		if status != ACDPreviewVerified {
			if status == ACDPreviewMissing {
				status = ACDPreviewSourceMissing
			}
			result.Status = status
			return result
		}
		if entry.kind != "tree" || entry.mode != "040000" {
			result.Status = ACDPreviewUnsafe
			return result
		}
		parent = entry.object
	}
	previewPath := acdpair.Preview(acdPath)
	sourceName, previewName := path.Base(acdPath), path.Base(previewPath)
	entries, status := listGitPreviewTree(ctx, runner, projectPath, parent, func(name string) bool {
		return strings.EqualFold(name, sourceName) || strings.EqualFold(name, previewName)
	})
	if status != ACDPreviewVerified {
		result.Status = status
		return result
	}
	source, sourceStatus := selectGitPreviewEntry(entries, sourceName)
	preview, previewStatus := selectGitPreviewEntry(entries, previewName)
	if previewStatus == ACDPreviewUnsafe {
		result.Status = ACDPreviewUnsafe
		return result
	}
	result.Status = ACDPreviewVerified
	if sourceStatus == ACDPreviewUnsafe {
		result.Status = ACDPreviewUnsafe
		source = gitPreviewEntry{}
	} else if sourceStatus == ACDPreviewMissing {
		result.Status = ACDPreviewSourceMissing
	} else if source.kind != "blob" || source.mode != "100644" && source.mode != "100755" {
		result.Status = ACDPreviewUnsafe
		// An unsafe ACD cannot supply source bytes or an identity. Ordinary
		// preview blobs remain independently inspectable as unverified Raw.
		source = gitPreviewEntry{}
	}
	if previewStatus == ACDPreviewMissing {
		if result.Status == ACDPreviewVerified {
			result.Status = ACDPreviewMissing
		}
		return result
	}
	if preview.kind != "tree" || preview.mode != "040000" {
		result.Status = ACDPreviewUnsafe
		return result
	}
	files, scanStatus := scanGitPreview(ctx, runner, projectPath, previewPath, preview.object)
	result.Status = mergeACDPreviewStatus(result.Status, scanStatus)
	sizeStatus := sizeGitPreviewBlobs(ctx, runner, projectPath, &source, files)
	result.Status = mergeACDPreviewStatus(result.Status, sizeStatus)
	captured := capturedPreview{source: acdPath, entries: make(map[string]acdpair.Entry, len(files)+1), files: make(map[string][]byte, len(files))}
	if source.object != "" {
		captured.entries[acdPath] = acdpair.Entry{Mode: source.mode, Size: source.size}
	}
	for name, entry := range files {
		// The disk reader accepts regular executable files and normalizes
		// their mode. The signed preview inventory authenticates bytes only.
		captured.entries[name] = acdpair.Entry{Mode: "100644", Size: entry.size}
	}
	readStatus := captureGitPreviewBlobs(ctx, runner, projectPath, acdPath, source, files, &captured)
	result.Status = mergeACDPreviewStatus(result.Status, readStatus)
	if captured.sourceDigest.Valid() {
		result.SourceSHA256, result.SourceSizeBytes = captured.sourceDigest.SHA256, captured.sourceDigest.SizeBytes
	}
	if result.Status == ACDPreviewVerified {
		if _, ok := captured.files[previewPath+"/"+acdpair.ManifestName]; !ok {
			result.Status = ACDPreviewMissing
		} else {
			_, err := acdpair.ValidateGroup(captured, acdPath)
			switch {
			case err == nil:
			case errors.Is(err, acdpair.ErrSourceMismatch):
				result.Status = ACDPreviewStale
			case errors.Is(err, acdpair.ErrUntrustedManifest):
				result.Status = ACDPreviewUntrusted
			default:
				result.Status = ACDPreviewInvalid
			}
		}
	}
	if ctx.Err() != nil {
		result.Status, result.Files = mergeACDPreviewStatus(result.Status, ACDPreviewUnavailable), []ACDPreviewFile{}
		return result
	}
	cacheFiles := make(map[string][]byte, len(captured.files))
	for name, data := range captured.files {
		relative := strings.TrimPrefix(name, previewPath+"/")
		result.Files = append(result.Files, ACDPreviewFile{Path: relative, Size: int64(len(data)), SHA256: acdpair.HashBytes(data).SHA256})
		cacheFiles[relative] = data
	}
	slices.SortFunc(result.Files, func(a, b ACDPreviewFile) int { return strings.Compare(a.Path, b.Path) })
	if len(cacheFiles) != 0 {
		result.SnapshotID = f.acdPreviews.store(acdPreviewScope{filepath.Clean(projectPath), acdPath}, cacheFiles)
		if result.SnapshotID == "" {
			result.Status, result.Files = mergeACDPreviewStatus(result.Status, ACDPreviewBusy), []ACDPreviewFile{}
		}
	}
	return result
}

func runGitPreview(ctx context.Context, runner *CommandRunner, repo string, output io.Writer, args ...string) bool {
	args = append([]string{"--no-replace-objects"}, args...)
	return runner.runWithWriters(ctx, repo, output, io.Discard, GitPath(), args...).Success
}

func gitPreviewObjectID(value string) bool {
	if len(value) != 40 && len(value) != 64 {
		return false
	}
	for _, r := range value {
		if r < '0' || r > '9' && r < 'a' || r > 'f' {
			return false
		}
	}
	return true
}

type gitPreviewLimitedWriter struct {
	writer    io.Writer
	remaining int64
}

func (w *gitPreviewLimitedWriter) Write(data []byte) (int, error) {
	if int64(len(data)) > w.remaining {
		return 0, previewScanFailure(ACDPreviewOversized)
	}
	w.remaining -= int64(len(data))
	return w.writer.Write(data)
}

// Tree output is streamed. Only matching siblings are retained, so unrelated
// projects and their generated inventories cannot expand the selected capture.
type gitPreviewTreeWriter struct {
	pending []byte
	visit   func(gitPreviewEntry) error
	err     error
}

func (w *gitPreviewTreeWriter) Write(data []byte) (int, error) {
	written := len(data)
	for len(data) != 0 {
		end := bytes.IndexByte(data, 0)
		count := len(data)
		if end >= 0 {
			count = end
		}
		if len(w.pending)+count > 64<<10 {
			w.err = previewScanFailure(ACDPreviewOversized)
			return 0, w.err
		}
		w.pending = append(w.pending, data[:count]...)
		if end < 0 {
			break
		}
		metadata, name, ok := strings.Cut(string(w.pending), "\t")
		fields := strings.Fields(metadata)
		if !ok || len(fields) != 3 || !gitPreviewObjectID(fields[2]) {
			w.err = previewScanFailure(ACDPreviewUnavailable)
			return 0, w.err
		}
		entry := gitPreviewEntry{name: name, mode: fields[0], kind: fields[1], object: fields[2]}
		if err := w.visit(entry); err != nil {
			w.err = err
			return 0, err
		}
		w.pending = w.pending[:0]
		data = data[count+1:]
	}
	return written, nil
}

func listGitPreviewTree(ctx context.Context, runner *CommandRunner, repo, tree string, wanted func(string) bool) ([]gitPreviewEntry, ACDPreviewStatus) {
	var entries []gitPreviewEntry
	status := ACDPreviewVerified
	writer := &gitPreviewTreeWriter{visit: func(entry gitPreviewEntry) error {
		// A raw Git tree name must be one component. Validating only the
		// joined path would let a slash-named blob alias a nested original.
		if !gitPreviewTreeComponent(entry.name) {
			status = ACDPreviewUnsafe
			return nil
		}
		if wanted(entry.name) {
			if len(entries) >= maxWorkingPreviewFiles {
				return previewScanFailure(ACDPreviewOversized)
			}
			entries = append(entries, entry)
		}
		return nil
	}}
	ok := runGitPreview(ctx, runner, repo, writer, "ls-tree", "-z", tree)
	if writer.err != nil {
		return entries, previewReadStatus(writer.err)
	}
	if !ok || len(writer.pending) != 0 {
		return entries, ACDPreviewUnavailable
	}
	return entries, status
}

func selectGitPreviewEntry(entries []gitPreviewEntry, name string) (gitPreviewEntry, ACDPreviewStatus) {
	var found gitPreviewEntry
	count := 0
	for _, entry := range entries {
		if strings.EqualFold(entry.name, name) {
			found = entry
			count++
		}
	}
	if count == 0 {
		return found, ACDPreviewMissing
	}
	if count != 1 || found.name != name {
		return gitPreviewEntry{}, ACDPreviewUnsafe
	}
	return found, ACDPreviewVerified
}

func gitPreviewTreeComponent(name string) bool {
	return name != "" && name != "." && name != ".." && !strings.ContainsAny(name, `/\`)
}

func scanGitPreview(ctx context.Context, runner *CommandRunner, repo, root, tree string) (map[string]gitPreviewEntry, ACDPreviewStatus) {
	files := make(map[string]gitPreviewEntry)
	seenPaths := make(map[string]struct{})
	directories := []gitPreviewEntry{{name: root, object: tree}}
	status := ACDPreviewVerified
	for visited := 0; visited < len(directories); visited++ {
		directory := directories[visited]
		entries, readStatus := listGitPreviewTree(ctx, runner, repo, directory.object, func(name string) bool {
			return directory.name != root || strings.EqualFold(name, acdpair.ManifestName) || strings.EqualFold(name, ".gitattributes") || strings.EqualFold(name, acdpair.ContentRoot)
		})
		if readStatus != ACDPreviewVerified && readStatus != ACDPreviewUnsafe {
			return files, mergeACDPreviewStatus(status, readStatus)
		}
		status = mergeACDPreviewStatus(status, readStatus)
		counts := make(map[string]int, len(entries))
		for _, entry := range entries {
			counts[previewCaseKey(entry.name)]++
		}
		for _, entry := range entries {
			name := directory.name + "/" + entry.name
			canonical := directory.name != root || entry.name == acdpair.ManifestName || entry.name == ".gitattributes" || entry.name == acdpair.ContentRoot
			if counts[previewCaseKey(entry.name)] != 1 || !canonical || !acdpair.SafePath(name) || entry.kind != "tree" && entry.kind != "blob" || entry.kind == "blob" && entry.mode != "100644" && entry.mode != "100755" || entry.kind == "tree" && entry.mode != "040000" || directory.name == root && (entry.kind == "tree") != (entry.name == acdpair.ContentRoot) {
				status = ACDPreviewUnsafe
				continue
			}
			if _, duplicate := seenPaths[name]; duplicate {
				status = ACDPreviewUnsafe
				delete(files, name)
				continue
			}
			seenPaths[name] = struct{}{}
			entry.name = name
			if entry.kind == "tree" {
				if len(directories) >= maxWorkingPreviewFiles {
					return files, mergeACDPreviewStatus(status, ACDPreviewOversized)
				}
				directories = append(directories, entry)
				continue
			}
			if len(files) >= maxWorkingPreviewFiles {
				return files, mergeACDPreviewStatus(status, ACDPreviewOversized)
			}
			files[name] = entry
		}
	}
	return files, status
}

// Ask for sizes only after selecting the ACD and preview paths. ls-tree -l
// would inspect unrelated sibling blobs, including unavailable promisor data.
func sizeGitPreviewBlobs(ctx context.Context, runner *CommandRunner, repo string, source *gitPreviewEntry, files map[string]gitPreviewEntry) ACDPreviewStatus {
	names := make([]string, 0, len(files)+1)
	for name := range files {
		names = append(names, name)
	}
	slices.Sort(names)
	if source.object != "" {
		names = append([]string{""}, names...)
	}
	objects := make([]string, len(names))
	for index, name := range names {
		entry := files[name]
		if name == "" {
			entry = *source
		}
		objects[index] = entry.object
	}
	if len(names) == 0 {
		return ACDPreviewVerified
	}
	var output bytes.Buffer
	limited := &gitPreviewLimitedWriter{writer: &output, remaining: int64(len(names)) * 128}
	command := runner.runWithInput(ctx, repo, strings.NewReader(strings.Join(objects, "\n")+"\n"), limited, io.Discard, GitPath(), "--no-replace-objects", "cat-file", "--batch-check")
	if !command.Success {
		return ACDPreviewUnavailable
	}
	lines := strings.Split(strings.TrimSuffix(output.String(), "\n"), "\n")
	if len(lines) != len(names) {
		return ACDPreviewUnavailable
	}
	status := ACDPreviewVerified
	var total int64
	for index, name := range names {
		entry := files[name]
		if name == "" {
			entry = *source
		}
		fields := strings.Fields(lines[index])
		size := int64(-1)
		if len(fields) == 3 && fields[0] == entry.object && fields[1] == "blob" {
			size, _ = strconv.ParseInt(fields[2], 10, 64)
		}
		if size < 0 {
			status = ACDPreviewUnavailable
			if name == "" {
				source.object = ""
			} else {
				delete(files, name)
			}
			continue
		}
		entry.size = size
		if name == "" {
			*source = entry
		} else if size > maxWorkingPreviewBytes-total {
			if status == ACDPreviewVerified {
				status = ACDPreviewOversized
			}
			delete(files, name)
		} else {
			total += size
			files[name] = entry
		}
	}
	return status
}

func captureGitPreviewBlobs(ctx context.Context, runner *CommandRunner, repo, sourcePath string, source gitPreviewEntry, files map[string]gitPreviewEntry, captured *capturedPreview) ACDPreviewStatus {
	names := make([]string, 0, len(files)+1)
	for name := range files {
		names = append(names, name)
	}
	slices.Sort(names)
	if source.object != "" {
		names = append([]string{sourcePath}, names...)
	}
	status := ACDPreviewVerified
	pending := [][]string{names}
	failed := make(map[string]bool)
	// One corrupt object can terminate cat-file before later healthy blobs.
	// Recover disjoint remaining regions, skipping failed OIDs. Sixteen total
	// batches and the original capture deadline bound even widespread damage.
	for batches := 0; len(pending) != 0 && batches < maxGitPreviewReadBatches && ctx.Err() == nil; {
		batch := pending[len(pending)-1]
		pending = pending[:len(pending)-1]
		batch = slices.DeleteFunc(batch, func(name string) bool {
			entry := files[name]
			if name == sourcePath {
				entry = source
			}
			return failed[entry.object]
		})
		if len(batch) == 0 {
			continue
		}
		batches++
		read := captureGitPreviewBatch(ctx, runner, repo, batch, sourcePath, source, files, captured)
		status = mergeACDPreviewStatus(status, read.status)
		if read.completed < len(batch) {
			name := batch[read.completed]
			entry := files[name]
			if name == sourcePath {
				entry = source
			}
			failed[entry.object] = true
			remaining := batch[read.completed+1:]
			if len(remaining) > 1 {
				middle := len(remaining) / 2
				pending = append(pending, remaining[:middle], remaining[middle:])
			} else if len(remaining) != 0 {
				pending = append(pending, remaining)
			}
		}
	}
	if len(pending) != 0 || ctx.Err() != nil {
		return mergeACDPreviewStatus(status, ACDPreviewUnavailable)
	}
	return status
}

type gitPreviewBatchRead struct {
	status    ACDPreviewStatus
	completed int
}

func captureGitPreviewBatch(ctx context.Context, runner *CommandRunner, repo string, names []string, sourcePath string, source gitPreviewEntry, files map[string]gitPreviewEntry, captured *capturedPreview) gitPreviewBatchRead {
	objects := make([]string, len(names))
	for index, name := range names {
		entry := files[name]
		if name == sourcePath {
			entry = source
		}
		objects[index] = entry.object
	}
	reader, writer := io.Pipe()
	parsed := make(chan gitPreviewBatchRead, 1)
	go func() {
		status := readGitPreviewBlobs(reader, names, sourcePath, source, files, captured)
		_ = reader.Close()
		parsed <- status
	}()
	command := runner.runWithInput(ctx, repo, strings.NewReader(strings.Join(objects, "\n")+"\n"), writer, io.Discard, GitPath(), "--no-replace-objects", "cat-file", "--batch")
	_ = writer.Close()
	read := <-parsed
	if !command.Success {
		read.status = mergeACDPreviewStatus(read.status, ACDPreviewUnavailable)
	}
	return read
}

func readGitPreviewBlobs(input io.Reader, names []string, sourcePath string, source gitPreviewEntry, files map[string]gitPreviewEntry, captured *capturedPreview) gitPreviewBatchRead {
	reader := bufio.NewReader(input)
	status := ACDPreviewVerified
	for index, name := range names {
		entry := files[name]
		if name == sourcePath {
			entry = source
		}
		header, err := reader.ReadString('\n')
		fields := strings.Fields(header)
		if err != nil || len(fields) != 3 || fields[0] != entry.object || fields[1] != "blob" || fields[2] != strconv.FormatInt(entry.size, 10) {
			return gitPreviewBatchRead{mergeACDPreviewStatus(status, ACDPreviewUnavailable), index}
		}
		objectHash := sha1.New()
		if len(entry.object) == 64 {
			objectHash = sha256.New()
		}
		_, _ = io.WriteString(objectHash, "blob "+strconv.FormatInt(entry.size, 10)+"\x00")
		var data []byte
		var sourceDigest acdpair.Digest
		invalidPointer := false
		if name == sourcePath && entry.size > 1024 {
			sourceDigest, err = acdpair.Hash(io.TeeReader(io.LimitReader(reader, entry.size), objectHash))
			if err != nil || sourceDigest.SizeBytes != entry.size {
				return gitPreviewBatchRead{mergeACDPreviewStatus(status, ACDPreviewUnavailable), index}
			}
		} else {
			data = make([]byte, int(entry.size))
			if _, err := io.ReadFull(reader, data); err != nil {
				return gitPreviewBatchRead{mergeACDPreviewStatus(status, ACDPreviewUnavailable), index}
			}
			_, _ = objectHash.Write(data)
			if name == sourcePath {
				if digest, pointer, err := acdpair.LFSPointer(data); pointer {
					if err != nil {
						invalidPointer = true
					} else {
						sourceDigest = digest
					}
				} else {
					sourceDigest = acdpair.HashBytes(data)
				}
			}
		}
		if end, err := reader.ReadByte(); err != nil || end != '\n' {
			return gitPreviewBatchRead{mergeACDPreviewStatus(status, ACDPreviewUnavailable), index}
		}
		if hex.EncodeToString(objectHash.Sum(nil)) != entry.object {
			// Complete, framed bytes with the wrong object identity prove an
			// integrity failure, even when closing the stream aborts Git.
			return gitPreviewBatchRead{mergeACDPreviewStatus(status, ACDPreviewInvalid), index}
		}
		if invalidPointer {
			status = mergeACDPreviewStatus(status, ACDPreviewInvalid)
		}
		if name == sourcePath {
			captured.sourceDigest = sourceDigest
		} else {
			captured.files[name] = data
		}
	}
	if _, err := reader.ReadByte(); err != io.EOF {
		return gitPreviewBatchRead{mergeACDPreviewStatus(status, ACDPreviewUnavailable), len(names)}
	}
	return gitPreviewBatchRead{status, len(names)}
}
