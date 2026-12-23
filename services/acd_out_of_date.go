package services

import (
	"context"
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
}

// outOfDateCheck keeps the last result, because every status refresh asks for it.
type outOfDateCheck struct {
	mu       sync.Mutex
	key      string
	projects []OutOfDateACD
	digests  map[string]acdpair.Digest
}

// GetOutOfDateACDs compares the saved project files with their signed records.
// It reads only the current commit, so every computer shows the same result.
// Whether the ACD itself matches its record does not matter here: an ACD saved
// without a new preview is newer than the project files, not older.
func (g *GitService) GetOutOfDateACDs(repoPath string) []OutOfDateACD {
	projects, err := g.outOfDateACDs(repoPath)
	if err != nil {
		GetDebugLogger().Log(LogLevelError, LogCategoryError, "GitService.GetOutOfDateACDs", "Could not compare ACD files with their previews.", LogDetails{Error: err.Error()}, 0)
	}
	return append([]OutOfDateACD{}, projects...)
}

func (g *GitService) outOfDateACDs(repoPath string) ([]OutOfDateACD, error) {
	runner := g.runner.forMergeRead()
	tree := localMergeRevision(runner, repoPath, "HEAD", "tree")
	if tree == "" {
		return nil, nil // Nothing is saved yet.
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
		if err != nil || acdpair.Decode(data, &manifest) != nil || acdpair.VerifyManifest(manifest) != nil ||
			!acdpair.SafeSourcePath(manifest.Source.Path) || acdpair.Preview(manifest.Source.Path) != root {
			continue // Not a generated record, so it proves nothing about the ACD.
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
			projects = append(projects, OutOfDateACD{Project: manifest.Source.Path, Files: files})
		}
	}
	slices.SortFunc(projects, func(a, b OutOfDateACD) int { return strings.Compare(a.Project, b.Project) })
	last.key, last.projects, last.digests = key, projects, digests
	return projects, nil
}
