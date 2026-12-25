package services

import (
	"context"
	"errors"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	"iofabrik/internal/acdpair"
)

// OutOfDateACD is a project whose saved files no longer match the ACD that they
// were generated from, for example after a merge without a rebuild.
type OutOfDateACD struct {
	Project string `json:"project"`
	// Files names the saved project files that the ACD does not contain.
	Files []string `json:"files"`
	// newer means that the ACD was also saved after its last preview, or that
	// this could not be checked.
	newer bool
}

// outOfDateCheck keeps the last result, because every status refresh asks for it.
type outOfDateCheck struct {
	mu       sync.Mutex
	key      string
	projects []OutOfDateACD
	digests  map[string]acdpair.Digest
}

// GetOutOfDateACDs compares the saved project files with their manifests.
// It reads only the current commit, so every computer shows the same result.
// Whether the ACD itself matches its record does not matter here: an ACD saved
// without a new preview is newer than the project files, not older. An error
// means that the answer is unknown, never that every ACD matches.
func (g *GitService) GetOutOfDateACDs(repoPath string) ([]OutOfDateACD, error) {
	runner := g.runner.forMergeRead()
	tree := localMergeRevision(runner, repoPath, "HEAD", "tree")
	if tree == "" {
		if runner.RunGit(repoPath, "rev-parse", "--verify", "--quiet", "HEAD").ExitCode == 1 {
			return []OutOfDateACD{}, nil // Nothing is saved yet.
		}
		return nil, errors.New("the last save cannot be read")
	}
	last := g.outOfDate
	last.mu.Lock()
	defer last.mu.Unlock()
	key := normalizeRepositoryKey(repoPath) + "\x00" + tree
	if last.key == key {
		return last.projects, nil
	}
	snapshot, err := readACDTree(context.Background(), runner, repoPath, tree)
	if err != nil {
		return nil, err
	}
	projects := []OutOfDateACD{}
	manifests := make(map[string]acdpair.Manifest)
	unread := make(map[string]int64)
	digests := make(map[string]acdpair.Digest)
	for name := range snapshot.files {
		root, isManifest := strings.CutSuffix(name, "/"+acdpair.ManifestName)
		if !isManifest || !strings.HasSuffix(root, ".preview") {
			continue
		}
		var manifest acdpair.Manifest
		data, err := snapshot.Read(name)
		if err != nil || acdpair.Decode(data, &manifest) != nil || acdpair.VerifyManifest(manifest) != nil {
			continue // Not a generated record, so it proves nothing about the ACD.
		}
		if manifest.Source.Path = previewSource(snapshot.files, root, manifest.Source.Path); manifest.Source.Path == "" {
			continue
		}
		manifests[root] = manifest
		for file, oid := range snapshot.objects {
			if !strings.HasPrefix(file, root+"/"+acdpair.ContentRoot+"/") {
				continue
			}
			// Object contents never change, so read only new files after a save.
			if digest, known := last.digests[oid]; known {
				digests[oid] = digest
			} else {
				unread[oid] = snapshot.files[file].Size
			}
		}
	}
	if len(unread) != 0 {
		ctx, cancel := context.WithTimeout(context.Background(), runner.Timeout)
		defer cancel()
		read, err := snapshot.hashBlobs(ctx, unread, nil)
		if err != nil {
			return nil, err
		}
		for oid, digest := range read {
			digests[oid] = digest
		}
	}
	for root, manifest := range manifests {
		recorded := make(map[string]acdpair.Digest)
		for _, file := range manifest.Files {
			if strings.HasPrefix(file.Path, acdpair.ContentRoot+"/") {
				recorded[file.Path] = file.Digest
			}
		}
		var files []string
		for file, oid := range snapshot.objects {
			relative, inside := strings.CutPrefix(file, root+"/")
			if !inside || !strings.HasPrefix(relative, acdpair.ContentRoot+"/") {
				continue
			}
			if digest, found := recorded[relative]; !found || digest != digests[oid] {
				files = append(files, relative)
			}
			delete(recorded, relative)
		}
		for relative := range recorded {
			files = append(files, relative)
		}
		if len(files) != 0 {
			slices.Sort(files)
			projects = append(projects, OutOfDateACD{Project: manifest.Source.Path, Files: files, newer: snapshot.newerACD(manifest.Source)})
		}
	}
	slices.SortFunc(projects, func(a, b OutOfDateACD) int { return strings.Compare(a.Project, b.Project) })
	last.key, last.projects, last.digests = key, projects, digests
	return projects, nil
}

// FindRebuiltACD names the new ACD that a rebuild saved beside an ACD that Git
// does not track. The project files were generated from the new ACD, so a preview
// of the original replaces them. It returns no name if the original matches the
// project files. It cannot tell an older original from one that the engineer
// replaced with the new ACD and then changed, so only the engineer can decide.
func (g *GitService) FindRebuiltACD(repoPath, project string) (string, error) {
	if !acdpair.SafeSourcePath(project) {
		return "", nil
	}
	file := filepath.Join(repoPath, filepath.FromSlash(project))
	beside, err := os.ReadDir(filepath.Dir(file))
	if err != nil {
		return "", err
	}
	beside = slices.DeleteFunc(beside, func(entry os.DirEntry) bool {
		return !entry.Type().IsRegular() || !strings.HasPrefix(entry.Name(), rebuiltStem(project)) || !strings.EqualFold(path.Ext(entry.Name()), ".acd")
	})
	if len(beside) == 0 {
		return "", nil
	}
	data, err := previewReadLimited(filepath.Join(repoPath, filepath.FromSlash(acdpair.Preview(project)), acdpair.ManifestName), acdpair.MaxManifestBytes)
	if comparisonPathAbsent(err) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	var manifest acdpair.Manifest
	if acdpair.Decode(data, &manifest) != nil || acdpair.VerifyManifest(manifest) != nil {
		return "", nil // Not a generated record, so it proves nothing about the ACD.
	}
	source := manifest.Source.Digest.SHA256
	if original, err := previewHashFile(file); err != nil || original == source {
		return "", err
	}
	for _, entry := range beside {
		rebuilt, err := previewHashFile(filepath.Join(filepath.Dir(file), entry.Name()))
		if err != nil {
			return "", err
		}
		if rebuilt == source {
			return entry.Name(), nil
		}
	}
	return "", nil
}

// newerACD reports whether the saved ACD is not the one that its preview was
// generated from. An ACD outside Git stays where it is, so nothing is lost.
func (s *gitACDSnapshot) newerACD(recorded acdpair.File) bool {
	oid, inGit := s.objects[recorded.Path]
	if !inGit {
		return false
	}
	// Hash only this file, not every ACD in the repository.
	ctx, cancel := context.WithTimeout(s.ctx, s.runner.Timeout)
	defer cancel()
	s.digests, _ = s.hashBlobs(ctx, map[string]int64{oid: s.files[recorded.Path].Size}, nil)
	saved, err := acdpair.SourceDigest(s, recorded.Path)
	return err != nil || saved != recorded.Digest
}
