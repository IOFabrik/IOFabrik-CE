package services

import (
	"bufio"
	"bytes"
	"context"
	"encoding/hex"
	"fmt"
	"io"
	"iofabrik/internal/acdpair"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

type gitACDSnapshot struct {
	runner     *CommandRunner
	ctx        context.Context
	repo, tree string
	files      map[string]acdpair.Entry
	objects    map[string]string
	digests    map[string]acdpair.Digest // Immutable blob OIDs, scoped to this snapshot.
}

func readACDTree(ctx context.Context, runner *CommandRunner, repo, revision string) (*gitACDSnapshot, error) {
	read := *runner
	read.previewOwner = true
	queryCtx, cancel := context.WithTimeout(ctx, runner.Timeout)
	defer cancel()
	resolved := read.RunWithContext(queryCtx, repo, GitPath(), "rev-parse", "--verify", "--end-of-options", revision+"^{tree}")
	if !resolved.Success {
		return nil, fmt.Errorf("snapshot is unavailable")
	}
	tree := strings.TrimSpace(resolved.Stdout)
	resolveObject, err := acdGitObjectResolver(queryCtx, &read, repo)
	if err != nil {
		return nil, err
	}
	rootObject, err := resolveObject(tree)
	if err != nil {
		return nil, err
	}
	trees := map[string]bool{rootObject: true}
	// A small shared-tree DAG can expand into many directory paths. Bound the
	// listing before buffering or allocating its flattened inventory.
	var listing, diagnostic comparisonPolicyBuffer
	listing.limit, diagnostic.limit = maxComparisonMetadataBytes, maxComparisonMetadataBytes
	// Expose Write only: bytes.Buffer.ReadFrom would bypass the byte limit.
	listed := read.runWithWriters(queryCtx, repo, struct{ io.Writer }{&listing}, struct{ io.Writer }{&diagnostic}, GitPath(), "ls-tree", "-r", "-t", "-l", "-z", tree)
	if !listed.Success {
		return nil, fmt.Errorf("snapshot files are unavailable")
	}
	snapshot := &gitACDSnapshot{runner: &read, ctx: ctx, repo: repo, tree: tree, files: map[string]acdpair.Entry{}, objects: map[string]string{}}
	for _, record := range strings.Split(listing.String(), "\x00") {
		if record == "" {
			continue
		}
		metadata, p, ok := strings.Cut(record, "\t")
		fields := strings.Fields(metadata)
		if !ok || len(fields) != 4 {
			return nil, fmt.Errorf("invalid tree entry")
		}
		object, err := resolveObject(fields[2])
		if err != nil {
			return nil, err
		}
		if fields[1] == "tree" {
			trees[object] = true
			continue
		}
		size, err := strconv.ParseInt(fields[3], 10, 64)
		if (fields[3] == "-" || fields[3] == "BAD") && fields[1] == "blob" && read.localRead {
			// Missing promised blobs retain their path/type metadata without
			// becoming proven absent or triggering an implicit transfer.
			size = -1
			err = nil
		}
		if fields[1] == "commit" {
			size = 0
			err = nil
		}
		if err != nil {
			return nil, err
		}
		snapshot.files[p] = acdpair.Entry{Mode: fields[0], Size: size}
		if fields[1] == "blob" {
			snapshot.objects[p] = object
		}
	}
	if err := snapshot.validateTrees(queryCtx, trees, int64(listing.Len())); err != nil {
		return nil, err
	}
	return snapshot, nil
}

func (s *gitACDSnapshot) Entries() map[string]acdpair.Entry { return s.files }

func (s *gitACDSnapshot) Read(p string) ([]byte, error) {
	entry, ok := s.files[p]
	if !ok || entry.Size > acdpair.MaxManifestBytes {
		return nil, fmt.Errorf("%s: file unavailable or too large", p)
	}
	ctx, cancel := context.WithTimeout(s.ctx, s.runner.Timeout)
	defer cancel()
	oid := s.objects[p]
	captured := map[string][]byte{oid: nil}
	_, err := s.hashBlobs(ctx, map[string]int64{oid: entry.Size}, captured)
	return captured[oid], err
}

func (s *gitACDSnapshot) Digest(p string) (acdpair.Digest, error) {
	oid, ok := s.objects[p]
	if !ok {
		return acdpair.Digest{}, fmt.Errorf("%s: stored blob is unavailable", p)
	}
	if digest, ok := s.digests[oid]; ok {
		return digest, nil
	}
	// Hash the paired files in one process, streaming their bytes rather than
	// buffering ACDs or launching a Git process for every generated routine.
	// Unrelated repository blobs are not read. Repeated OIDs are read only once.
	objects := map[string]int64{oid: s.files[p].Size}
	for name, object := range s.objects {
		if _, cached := s.digests[object]; cached {
			continue
		}
		paired := acdpair.Eligible(filepath.Base(name))
		parts := strings.Split(name, "/")
		for i, part := range parts[:len(parts)-1] {
			if strings.HasSuffix(part, ".preview") && acdpair.Owned(strings.Join(parts[i+1:], "/")) {
				paired = true
				break
			}
		}
		if paired {
			objects[object] = s.files[name].Size
		}
	}
	ctx, cancel := context.WithTimeout(s.ctx, s.runner.Timeout)
	defer cancel()
	digests, err := s.hashBlobs(ctx, objects, nil)
	if err != nil {
		return acdpair.Digest{}, err
	}
	if s.digests == nil {
		s.digests = make(map[string]acdpair.Digest, len(digests))
	}
	for object, digest := range digests {
		s.digests[object] = digest
	}
	return s.digests[oid], nil
}

func (s *gitACDSnapshot) hashBlobs(ctx context.Context, objects map[string]int64, captured map[string][]byte) (map[string]acdpair.Digest, error) {
	oids := make([]string, 0, len(objects))
	for oid := range objects {
		oids = append(oids, oid)
	}
	sort.Strings(oids)
	reader, writer := io.Pipe()
	parsed := make(chan error, 1)
	digests := make(map[string]acdpair.Digest, len(oids))
	go func() {
		err := readACDBlobBatch(reader, oids, objects, digests, captured)
		_ = reader.CloseWithError(err)
		parsed <- err
	}()
	var stderr bytes.Buffer
	result := s.runner.runWithInput(ctx, s.repo, strings.NewReader(strings.Join(oids, "\n")+"\n"), writer, &stderr, GitPath(), "cat-file", "--batch")
	_ = writer.Close()
	err := <-parsed
	if !result.Success {
		return digests, fmt.Errorf("cannot read stored paired blobs: %s", result.Error)
	}
	if err != nil {
		return digests, err
	}
	return digests, nil
}

func readACDBlobBatch(input io.Reader, oids []string, sizes map[string]int64, digests map[string]acdpair.Digest, captured map[string][]byte) error {
	reader := bufio.NewReader(input)
	var invalid error
	for _, oid := range oids {
		header, err := reader.ReadString('\n')
		if err != nil {
			return fmt.Errorf("cannot read stored blob header: %w", err)
		}
		fields := strings.Fields(header)
		if len(fields) == 2 && fields[0] == oid && fields[1] == "missing" {
			delete(captured, oid)
			invalid = fmt.Errorf("stored blob is unavailable")
			continue
		}
		if len(fields) != 3 || fields[0] != oid || fields[1] != "blob" {
			return fmt.Errorf("unexpected stored blob header")
		}
		size, err := strconv.ParseInt(fields[2], 10, 64)
		if err != nil || size < 0 || size != sizes[oid] {
			return fmt.Errorf("unexpected stored blob size")
		}
		var digest acdpair.Digest
		objectHash, err := acdGitObjectHash(oid, "blob", size)
		if err != nil {
			return err
		}
		payload := io.TeeReader(io.LimitReader(reader, size), objectHash)
		var data []byte
		if _, keep := captured[oid]; keep {
			data, err = io.ReadAll(payload)
			digest = acdpair.HashBytes(data)
		} else {
			digest, err = acdpair.Hash(payload)
		}
		if err != nil || digest.SizeBytes != size {
			return fmt.Errorf("incomplete stored blob")
		}
		if terminator, err := reader.ReadByte(); err != nil || terminator != '\n' {
			return fmt.Errorf("invalid stored blob terminator")
		}
		if hex.EncodeToString(objectHash.Sum(nil)) != oid {
			delete(captured, oid)
			invalid = errACDGitObjectIdentity
			continue
		}
		if _, keep := captured[oid]; keep {
			captured[oid] = data
		}
		digests[oid] = digest
	}
	if _, err := reader.ReadByte(); err != io.EOF {
		return fmt.Errorf("unexpected stored blob output")
	}
	return invalid
}

func verifyACDRevision(runner *CommandRunner, repo, revision string, parents ...string) error {
	snapshot, err := readACDTree(context.Background(), runner, repo, revision)
	if err != nil {
		return err
	}
	// Include every actual commit parent, even when checking an explicit commit
	// independently, including externally created merges.
	ancestry := snapshot.runner.RunGit(repo, "rev-list", "--parents", "-n", "1", revision, "--")
	if ancestry.Success {
		fields := strings.Fields(ancestry.Stdout)
		if len(fields) > 1 {
			parents = append(parents, fields[1:]...)
		}
	}
	var previous []acdpair.Manifest
	seenParents := map[string]bool{}
	for _, parent := range parents {
		if seenParents[parent] {
			continue
		}
		seenParents[parent] = true
		old, err := readACDTree(context.Background(), runner, repo, parent)
		if err != nil {
			return err
		}
		roots := map[string]bool{}
		for p := range old.files {
			parts := strings.Split(p, "/")
			for i, part := range parts {
				if strings.HasSuffix(strings.ToLower(part), ".preview") && i+1 < len(parts) && (strings.EqualFold(parts[i+1], acdpair.ManifestName) || strings.EqualFold(parts[i+1], acdpair.ContentRoot)) {
					roots[strings.Join(parts[:i+1], "/")] = true
				}
			}
		}
		for root := range roots {
			// Parent trees establish actual ownership even if a manifest was
			// externally damaged. This allows a complete repair/deletion while
			// still rejecting leftover owned files.
			m := acdpair.Manifest{Source: acdpair.File{Path: root[:len(root)-len(".preview")] + ".ACD"}}
			for p := range old.files {
				if strings.HasPrefix(p, root+"/") {
					rel := strings.TrimPrefix(p, root+"/")
					if acdpair.Owned(rel) {
						m.Files = append(m.Files, acdpair.File{Path: rel})
					}
				}
			}
			previous = append(previous, m)
		}
	}
	return acdpair.ValidateTransition(snapshot, previous)
}
