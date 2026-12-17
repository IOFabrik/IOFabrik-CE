package services

import (
	"slices"
	"strings"

	"iofabrik/internal/acdpair"
)

// Only paths that coexist in one tree can collide on checkout. A different
// spelling in an older save is common after a case-only rename.
func validateControllerPaths(current, result map[string]localMergeEntry) error {
	spellings := map[string]string{}
	unique := func(name string) bool {
		key := previewCaseKey(name)
		if other, ok := spellings[key]; ok {
			return other == name
		}
		spellings[key] = name
		return true
	}
	for name, entry := range result {
		if acdpair.SafeSourcePath(name) {
			if !unique(name) || !unique(acdpair.Preview(name)) {
				return errMergeLocations
			}
			continue
		}
		root, relative := acdPreviewParts(name)
		if root == "" {
			continue
		}
		if acdpair.Owned(relative) {
			if !unique(root) || !unique(name) {
				return errMergeLocations
			}
		} else if entry != current[name] && reservedPreviewAlias(relative) {
			return errMergeLocations
		}
	}
	return nil
}

func reservedPreviewAlias(relative string) bool {
	dir, _, nested := strings.Cut(relative, "/")
	return nested && strings.EqualFold(dir, acdpair.ContentRoot) ||
		strings.EqualFold(relative, acdpair.ManifestName) || strings.EqualFold(relative, ".gitattributes")
}

// A clean controller result determines the entire generated set, even when
// Git independently merged the XML. Only controller conflicts need a choice.
func controllerPreviewChanges(base, current, incoming, merged map[string]localMergeEntry, stages map[string]unmergedPath, related map[string][]string) (map[string]localMergeEntry, error) {
	if err := validateControllerPaths(current, merged); err != nil {
		return nil, err
	}
	owners := map[string]string{}
	files := map[string]map[string]bool{}
	// Both tips may have deleted the controller after one generated a preview.
	// Prefer the spelling in the result over any historical name.
	for _, tree := range []map[string]localMergeEntry{base, incoming, current, merged} {
		for name := range tree {
			if acdpair.SafeSourcePath(name) {
				owners[previewCaseKey(acdpair.Preview(name))] = name
				continue
			}
			root := acdPhysicalPreviewRoot(name)
			if root == "" {
				continue
			}
			if files[root] == nil {
				files[root] = map[string]bool{}
			}
			files[root][name] = true
		}
	}
	fixes := map[string]localMergeEntry{}
	for root, paths := range files {
		owner, known := owners[previewCaseKey(root)]
		if known && acdpair.Preview(owner) != root {
			for name := range paths {
				if _, conflict := stages[name]; conflict || merged[name].oid != "" {
					return nil, errMergeLocations
				}
			}
			continue
		}
		if _, conflict := stages[owner]; conflict {
			continue
		}
		matchesCurrent, matchesIncoming := true, true
		for name := range paths {
			_, conflict := stages[name]
			matchesCurrent = matchesCurrent && !conflict && merged[name] == current[name]
			matchesIncoming = matchesIncoming && !conflict && merged[name] == incoming[name]
			// A lone .gitattributes file can belong to an ordinary folder.
			if conflict && owner == "" && (len(paths) > 1 || name != root+"/.gitattributes") {
				return nil, errMergeLocations
			}
		}
		if !known {
			continue
		}
		result := merged[owner].oid
		var selected map[string]localMergeEntry
		switch {
		case result == "":
			// No controller means no generated files.
		case result == current[owner].oid && matchesCurrent, result == incoming[owner].oid && matchesIncoming:
			continue
		case result == current[owner].oid:
			// Identical controllers with competing generations keep the local set.
			selected = current
		case result == incoming[owner].oid:
			selected = incoming
		default:
			return nil, errMergeLocations
		}
		for name := range paths {
			entry := selected[name]
			if _, conflict := stages[name]; !conflict && merged[name] == entry {
				continue
			}
			if len(related[name]) != 0 || len(related[owner]) != 0 ||
				entry.oid != "" && entry.mode != "100644" && entry.mode != "100755" {
				return nil, errMergeLocations
			}
			fixes[name] = entry
		}
	}
	return fixes, nil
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
