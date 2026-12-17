package services

import (
	"slices"
	"strings"

	"iofabrik/internal/acdpair"
)

// Generated conflicts need a controller on at least one selectable side.
// A .gitattributes file alone does not establish a generated preview folder.
func orphanPreviewConflict(conflicts []unmergedPath, tips ...map[string]localMergeEntry) bool {
	missing := map[string]bool{}
	for _, conflict := range conflicts {
		root := acdPhysicalPreviewRoot(conflict.path)
		if root == "" {
			continue
		}
		if conflict.path == root+"/.gitattributes" {
			for _, tip := range tips {
				if _, ok := tip[root+"/"+acdpair.ManifestName]; ok {
					missing[root] = true
				}
			}
		} else {
			missing[root] = true
		}
	}
	for _, tip := range tips {
		if len(missing) == 0 {
			return false
		}
		for name := range tip {
			if acdpair.SafeSourcePath(name) {
				delete(missing, acdpair.Preview(name))
			}
		}
	}
	return len(missing) > 0
}

// A controller decision takes the generated files from that same tip, even
// when Git merged an individual XML file cleanly. Leave notes and other
// unowned siblings in the ordinary merge. Other consumers need the raw stages.
func (p *preparedMerge) groupLocalControllers(git *CommandRunner, repo string) error {
	roots := map[string]string{}
	for name := range p.Conflicts {
		if acdpair.SafeSourcePath(name) {
			roots[acdpair.Preview(name)] = name
		} else if root := acdPhysicalPreviewRoot(name); root != "" {
			roots[root] = ""
		}
	}
	if len(roots) == 0 {
		return nil
	}
	var base string
	if len(p.Bases) == 1 {
		base = p.Bases[0]
	}
	var trees [4]map[string]localMergeEntry
	owned := map[string]map[string]bool{}
	for i, ref := range []string{p.Target, p.Source, p.Tree, base} {
		if ref == "" {
			continue
		}
		entries, ok := readLocalMergeTree(git, repo, ref)
		if !ok {
			return errMergePreparation
		}
		trees[i] = entries
		for name := range entries {
			if acdpair.SafeSourcePath(name) {
				root := acdpair.Preview(name)
				if owner, affected := roots[root]; affected {
					if owner != "" && owner != name {
						return errMergeLocations
					}
					roots[root] = name
				}
			} else if root := acdPhysicalPreviewRoot(name); root != "" {
				if _, affected := roots[root]; !affected {
					continue
				}
				if owned[root] == nil {
					owned[root] = map[string]bool{}
				}
				owned[root][name] = true
			}
		}
	}
	group := func(name string) string {
		if root := acdPhysicalPreviewRoot(name); root != "" {
			return roots[root]
		}
		if acdpair.SafeSourcePath(name) && len(owned[acdpair.Preview(name)]) > 0 {
			return name
		}
		return ""
	}
	if p.splitsControllerMove(group) {
		return errMergeLocations
	}
	p.Files = slices.DeleteFunc(p.Files, func(file LocalMergeFile) bool { return group(file.Path) != "" })
	for root, files := range owned {
		name := roots[root]
		if name == "" {
			continue
		}
		paths := []string{name}
		conflict := p.Conflicts[name]
		if conflict.file.Path == "" {
			// A generated file can conflict even when the ACD itself is identical.
			conflict.file = LocalMergeFile{Path: name, Status: "modified", Conflicted: true}
			conflict.file.Base, _ = captureLocalMergeVersion(base, name, paths, trees[3])
			conflict.file.Current, conflict.current = captureLocalMergeVersion(p.Target, name, paths, trees[0])
			conflict.file.Incoming, conflict.incoming = captureLocalMergeVersion(p.Source, name, paths, trees[1])
		}
		conflict.preview = make(map[string][2]localMergeEntry, len(files))
		for path := range files {
			delete(p.Conflicts, path)
			conflict.preview[path] = [2]localMergeEntry{trees[0][path], trees[1][path]}
			paths = append(paths, path)
		}
		conflict.paths = paths
		p.Conflicts[name] = conflict
		p.Files = append(p.Files, conflict.file)
	}
	slices.SortFunc(p.Files, func(a, b LocalMergeFile) int { return strings.Compare(a.Path, b.Path) })
	if !p.verifySides(git, repo) {
		return errMergePreparation
	}
	return nil
}

// A whole-controller choice must keep both ends of a move together.
// Paths outside any controller choice share the empty group.
func (p *preparedMerge) splitsControllerMove(group func(string) string) bool {
	for name, paths := range p.related {
		owner := group(name)
		for _, other := range paths {
			if group(other) != owner {
				return true
			}
		}
	}
	for _, file := range p.Files {
		if file.PreviousPath != "" && group(file.PreviousPath) != group(file.Path) {
			return true
		}
	}
	return false
}
