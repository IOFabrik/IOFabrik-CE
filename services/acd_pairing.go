package services

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"io"
	"iofabrik/internal/acdpair"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

const acdPairMessage = "The ACD and its generated files could not be verified. Select the complete project and save again on Windows with the preview tools installed."

type gitACDSnapshot struct {
	runner     *CommandRunner
	repo, tree string
	files      map[string]acdpair.Entry
	objects    map[string]string
	digests    map[string]acdpair.Digest // Immutable blob OIDs, scoped to this snapshot.
}

func readACDTree(runner *CommandRunner, repo, revision string) (*gitACDSnapshot, error) {
	read := *runner
	disabled := false
	read.ldsdkEnabled = &disabled
	read.previewOwner = true
	resolved := read.RunGit(repo, "rev-parse", "--verify", "--end-of-options", revision+"^{tree}")
	if !resolved.Success {
		return nil, fmt.Errorf("snapshot is unavailable")
	}
	tree := strings.TrimSpace(resolved.Stdout)
	listed := read.RunGit(repo, "ls-tree", "-r", "-l", "-z", tree)
	if !listed.Success {
		return nil, fmt.Errorf("snapshot files are unavailable")
	}
	snapshot := &gitACDSnapshot{runner: &read, repo: repo, tree: tree, files: map[string]acdpair.Entry{}, objects: map[string]string{}}
	for _, record := range strings.Split(listed.Stdout, "\x00") {
		if record == "" {
			continue
		}
		metadata, p, ok := strings.Cut(record, "\t")
		fields := strings.Fields(metadata)
		if !ok || len(fields) != 4 {
			return nil, fmt.Errorf("invalid tree entry")
		}
		size, err := strconv.ParseInt(fields[3], 10, 64)
		if fields[1] == "commit" {
			size = 0
			err = nil
		}
		if err != nil {
			return nil, err
		}
		snapshot.files[p] = acdpair.Entry{Mode: fields[0], Size: size}
		if fields[1] == "blob" {
			snapshot.objects[p] = fields[2]
		}
	}
	return snapshot, nil
}

func (s *gitACDSnapshot) Entries() map[string]acdpair.Entry { return s.files }

func (s *gitACDSnapshot) Read(p string) ([]byte, error) {
	entry, ok := s.files[p]
	if !ok || entry.Size > acdpair.MaxManifestBytes {
		return nil, fmt.Errorf("%s: file unavailable or too large", p)
	}
	return s.runner.RunGitRaw(s.repo, "cat-file", "blob", s.tree+":"+p)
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
	ctx, cancel := context.WithTimeout(context.Background(), s.runner.Timeout)
	defer cancel()
	digests, err := s.hashBlobs(ctx, objects)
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

func (s *gitACDSnapshot) hashBlobs(ctx context.Context, objects map[string]int64) (map[string]acdpair.Digest, error) {
	oids := make([]string, 0, len(objects))
	for oid := range objects {
		oids = append(oids, oid)
	}
	sort.Strings(oids)
	reader, writer := io.Pipe()
	parsed := make(chan error, 1)
	digests := make(map[string]acdpair.Digest, len(oids))
	go func() {
		err := readACDBlobBatch(reader, oids, objects, digests)
		_ = reader.CloseWithError(err)
		parsed <- err
	}()
	var stderr bytes.Buffer
	result := s.runner.runWithInput(ctx, s.repo, strings.NewReader(strings.Join(oids, "\n")+"\n"), writer, &stderr, GitPath(), "cat-file", "--batch")
	_ = writer.Close()
	err := <-parsed
	if !result.Success {
		return nil, fmt.Errorf("cannot read stored paired blobs: %s", result.Error)
	}
	if err != nil {
		return nil, err
	}
	return digests, nil
}

func readACDBlobBatch(input io.Reader, oids []string, sizes map[string]int64, digests map[string]acdpair.Digest) error {
	reader := bufio.NewReader(input)
	for _, oid := range oids {
		header, err := reader.ReadString('\n')
		if err != nil {
			return fmt.Errorf("cannot read stored blob header: %w", err)
		}
		fields := strings.Fields(header)
		if len(fields) != 3 || fields[0] != oid || fields[1] != "blob" {
			return fmt.Errorf("unexpected stored blob header")
		}
		size, err := strconv.ParseInt(fields[2], 10, 64)
		if err != nil || size < 0 || size != sizes[oid] {
			return fmt.Errorf("unexpected stored blob size")
		}
		digest, err := acdpair.Hash(io.LimitReader(reader, size))
		if err != nil || digest.SizeBytes != size {
			return fmt.Errorf("incomplete stored blob")
		}
		if terminator, err := reader.ReadByte(); err != nil || terminator != '\n' {
			return fmt.Errorf("invalid stored blob terminator")
		}
		digests[oid] = digest
	}
	if _, err := reader.ReadByte(); err != io.EOF {
		return fmt.Errorf("unexpected stored blob output")
	}
	return nil
}

func verifyACDRevision(runner *CommandRunner, repo, revision string, parents ...string) error {
	snapshot, err := readACDTree(runner, repo, revision)
	if err != nil {
		return err
	}
	// Include every actual commit parent, even when checking an explicit commit
	// independently or adopting an externally created merge.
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
		old, err := readACDTree(runner, repo, parent)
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

type workingACDSnapshot struct {
	root  string
	files map[string]acdpair.Entry
}

func (s *workingACDSnapshot) Entries() map[string]acdpair.Entry { return s.files }
func (s *workingACDSnapshot) Read(p string) ([]byte, error) {
	entry, ok := s.files[p]
	if !ok || entry.Size > acdpair.MaxManifestBytes {
		return nil, fmt.Errorf("file unavailable or too large")
	}
	return os.ReadFile(filepath.Join(s.root, filepath.FromSlash(p)))
}
func (s *workingACDSnapshot) Digest(p string) (acdpair.Digest, error) {
	file, err := os.Open(filepath.Join(s.root, filepath.FromSlash(p)))
	if err != nil {
		return acdpair.Digest{}, err
	}
	defer file.Close()
	return acdpair.Hash(file)
}

func workingACDGroup(root, source string) (*workingACDSnapshot, error) {
	s := &workingACDSnapshot{root: root, files: map[string]acdpair.Entry{}}
	add := func(p string, info os.FileInfo) error {
		if !info.Mode().IsRegular() || previewPhysicalPath(p) != nil {
			return fmt.Errorf("unsupported project file")
		}
		rel, err := filepath.Rel(root, p)
		if err != nil {
			return err
		}
		s.files[filepath.ToSlash(rel)] = acdpair.Entry{Mode: "100644", Size: info.Size()}
		return nil
	}
	sourcePath := filepath.Join(root, filepath.FromSlash(source))
	info, err := os.Lstat(sourcePath)
	if err != nil {
		return nil, err
	}
	if err := add(sourcePath, info); err != nil {
		return nil, err
	}
	preview := filepath.Join(root, filepath.FromSlash(acdpair.Preview(source)))
	err = filepath.Walk(preview, func(p string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		if info.IsDir() {
			return previewPhysicalPath(p)
		}
		return add(p, info)
	})
	return s, err
}

// A pointer proves identity, not possession. Saving requires the local LFS
// object too; SDK-free history/destination checks deliberately skip this step.
func verifyACDLocalPayloads(runner *CommandRunner, repo, revision string) error {
	snapshot, err := readACDTree(runner, repo, revision)
	if err != nil {
		return err
	}
	mediaDir := ""
	for p, entry := range snapshot.files {
		if !acdpair.Eligible(filepath.Base(p)) || entry.Size > 1024 {
			continue
		}
		data, err := snapshot.Read(p)
		if err != nil {
			return err
		}
		digest, pointer, err := acdpair.LFSPointer(data)
		if err != nil {
			return err
		}
		if !pointer {
			continue
		}
		if mediaDir == "" {
			environment := runner.RunGit(repo, "lfs", "env")
			if environment.Success {
				for _, line := range strings.Split(environment.Stdout, "\n") {
					if value, ok := strings.CutPrefix(strings.TrimSuffix(line, "\r"), "LocalMediaDir="); ok {
						mediaDir = value
					}
				}
			}
			if !filepath.IsAbs(mediaDir) {
				return fmt.Errorf("%s: cannot locate the local Git LFS payload", p)
			}
		}
		location := filepath.Join(mediaDir, digest.SHA256[:2], digest.SHA256[2:4], digest.SHA256)
		if err := previewPhysicalPath(location); err != nil {
			return err
		}
		file, err := os.Open(location)
		if err != nil {
			return err
		}
		actual, err := acdpair.Hash(file)
		file.Close()
		if err != nil || actual != digest {
			return fmt.Errorf("%s: local Git LFS payload is missing or changed", p)
		}
	}
	return nil
}
