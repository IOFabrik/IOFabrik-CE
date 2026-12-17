package services

import (
	"fmt"
	"slices"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"
)

type LocalMergeVersion struct {
	Mode        string `json:"mode,omitempty"`
	State       string `json:"state"`
	Ref         string `json:"ref"`
	Path        string `json:"path"`
	Fingerprint string `json:"fingerprint"`
	Error       string `json:"error,omitempty"`
}

type LocalMergeFile struct {
	Path         string             `json:"path"`
	PreviousPath string             `json:"previousPath,omitempty"`
	Status       string             `json:"status"`
	Conflicted   bool               `json:"conflicted"`
	Base         LocalMergeVersion  `json:"base"`
	Current      LocalMergeVersion  `json:"current"`
	Incoming     LocalMergeVersion  `json:"incoming"`
	Merged       *LocalMergeVersion `json:"merged,omitempty"`
}

type localMergeEntry struct {
	mode string
	oid  string
}

type localMergeConflict struct {
	file              LocalMergeFile
	paths             []string
	current, incoming localMergeEntry
	preview           map[string][2]localMergeEntry
}

func (p *preparedMerge) captureFiles(runner *CommandRunner, repo string, targetEntries map[string]localMergeEntry, records string, managePreviews bool) error {
	target, source, bases := p.Target, p.Source, p.Bases
	unmerged, err := parseUnmergedEntries(p.Stages)
	if err != nil {
		return errMergePreparation
	}
	stages := make(map[string]unmergedPath, len(unmerged))
	for _, conflict := range unmerged {
		stages[conflict.path] = conflict
	}
	related := make(map[string][]string)
	sourceEntries, sourceOK := readLocalMergeTree(runner, repo, source)
	mergedEntries, mergedOK := readLocalMergeTree(runner, repo, p.Tree)
	if !sourceOK || !mergedOK {
		return errMergePreparation
	}
	var base string
	var baseEntries map[string]localMergeEntry
	if len(bases) == 1 {
		base = bases[0]
		var baseOK bool
		baseEntries, baseOK = readLocalMergeTree(runner, repo, base)
		if !baseOK {
			return errMergePreparation
		}
		for _, branch := range []string{target, source} {
			files, err := localMergeFileChanges(runner, repo, base, branch)
			if err != nil {
				return errMergePreparation
			}
			for _, file := range files {
				if file.Status == "renamed" {
					linkLocalMergePaths(related, []string{file.OldPath, file.Path})
				}
			}
		}
	} else if len(unmerged) > 0 {
		// With multiple bases Git builds a virtual ancestor. Compare the
		// tips for rename candidates and require the exact conflict stage.
		files, err := localMergeFileChanges(runner, repo, target, source)
		if err != nil {
			return errMergePreparation
		}
		for _, file := range files {
			if file.Status != "renamed" {
				continue
			}
			if stage, ok := stages[file.OldPath].stages[conflictStageTheirs]; ok && stage.oid == sourceEntries[file.Path].oid && mergedEntries[file.Path].oid == "" {
				linkLocalMergePaths(related, []string{file.OldPath, file.Path})
			}
			if stage, ok := stages[file.Path].stages[conflictStageOurs]; ok && stage.oid == targetEntries[file.OldPath].oid && mergedEntries[file.OldPath].oid == "" {
				linkLocalMergePaths(related, []string{file.OldPath, file.Path})
			}
		}
	}
	// Git can report location conflicts outside the unmerged index entries.
	// An absent stage alone cannot establish that the branch deleted a file.
	relocated := make(map[string]string)
	if len(p.Stages) > 0 && !p.linkConflictRecords(related, relocated, stages, records) {
		return errMergeLocations
	}
	if managePreviews {
		fixes, err := controllerPreviewChanges(baseEntries, targetEntries, sourceEntries, mergedEntries, stages, related)
		if err != nil {
			return err
		}
		if len(fixes) != 0 {
			tree, failure := writeReviewedTree(runner, repo, p.Tree, fixes)
			if failure != "" {
				return errMergePreparation
			}
			p.Tree = tree
			for name, entry := range fixes {
				if entry.oid == "" {
					delete(mergedEntries, name)
				} else {
					mergedEntries[name] = entry
				}
				delete(stages, name)
			}
			unmerged = slices.DeleteFunc(unmerged, func(file unmergedPath) bool { _, ok := fixes[file.path]; return ok })
			p.Stages = slices.DeleteFunc(p.Stages, func(record string) bool {
				_, name, _ := strings.Cut(record, "\t")
				_, ok := fixes[name]
				return ok
			})
		}
	}
	// A move already present on the target is absent from the result delta.
	// Keep both branches' rename evidence until controller choices are grouped.
	if len(unmerged) > 0 {
		p.related = related
	}
	groups := make(map[string]bool)
	p.Conflicts = make(map[string]localMergeConflict)
	for _, conflict := range unmerged {
		if groups[conflict.path] {
			continue
		}
		paths := collectLocalMergePaths(related, groups, conflict.path)
		baseVersion, _ := captureLocalMergeVersion(base, conflict.path, paths, baseEntries)
		current, currentEntry := captureLocalMergeSide(target, paths, targetEntries, stages, conflictStageOurs)
		incoming, incomingEntry := captureLocalMergeSide(source, paths, sourceEntries, stages, conflictStageTheirs)
		file := LocalMergeFile{
			Path: conflict.path, Status: "modified", Conflicted: true,
			Base: baseVersion, Current: current, Incoming: incoming,
		}
		if original, ok := relocated[conflict.path]; ok {
			// Git moved the file aside to keep a directory at its original path.
			// Restoring the file would silently discard the directory's contents.
			file.Path = original
			for _, side := range []*LocalMergeVersion{&file.Current, &file.Incoming} {
				if side.State == "present" && side.Path == original {
					side.State, side.Mode, side.Fingerprint = "unavailable", "", ""
					side.Error = "Keeping this file would remove files in the merged folder. To keep both, rename the file on its branch and refresh the review."
				}
			}
		}
		switch {
		case baseVersion.State == "absent":
			file.Status = "added"
		case baseVersion.State == "present" &&
			((current.State == "present" && current.Path != baseVersion.Path) ||
				(incoming.State == "present" && incoming.Path != baseVersion.Path)):
			file.Status, file.PreviousPath = "renamed", baseVersion.Path
		case incoming.State == "absent":
			file.Status = "deleted"
		}
		p.Conflicts[file.Path] = localMergeConflict{file: file, paths: paths, current: currentEntry, incoming: incomingEntry}
		p.Files = append(p.Files, file)
	}
	changed, err := localMergeFileChanges(runner, repo, target, p.Tree)
	if err != nil {
		return errMergePreparation
	}
	for _, change := range changed {
		// Rename detection can pair a conflict path with an unrelated clean
		// path of similar content. Only the conflict half is already listed.
		switch {
		case change.OldPath != "" && groups[change.OldPath] && !groups[change.Path]:
			change.Status, change.OldPath = "added", ""
		case change.OldPath != "" && !groups[change.OldPath] && groups[change.Path]:
			change.Status, change.Path, change.OldPath = "deleted", change.OldPath, ""
		case groups[change.Path]:
			continue
		}
		targetPath := change.Path
		if change.OldPath != "" {
			targetPath = change.OldPath
		}
		paths := collectLocalMergePaths(related, make(map[string]bool), change.Path)
		if targetPath != change.Path {
			paths = append(paths, targetPath)
		}
		baseVersion, _ := captureLocalMergeVersion(base, targetPath, paths, baseEntries)
		current, _ := captureLocalMergeVersion(target, targetPath, []string{targetPath}, targetEntries)
		incoming, _ := captureLocalMergeVersion(source, change.Path, paths, sourceEntries)
		merged, _ := captureLocalMergeVersion(p.Tree, change.Path, []string{change.Path}, mergedEntries)
		p.Files = append(p.Files, LocalMergeFile{
			Path: change.Path, PreviousPath: change.OldPath, Status: change.Status,
			Base: baseVersion, Current: current, Incoming: incoming, Merged: &merged,
		})
	}
	sort.Slice(p.Files, func(i, j int) bool { return p.Files[i].Path < p.Files[j].Path })
	if !p.verifySides(runner, repo) {
		return errMergePreparation
	}
	return nil
}

func readLocalMergeTree(runner *CommandRunner, repo, revision string) (map[string]localMergeEntry, bool) {
	result := runner.RunGit(repo, "--no-replace-objects", "ls-tree", "-r", "-z", revision)
	if !result.Success {
		return nil, false
	}
	entries := make(map[string]localMergeEntry)
	for _, record := range strings.Split(strings.TrimSuffix(result.Stdout, "\x00"), "\x00") {
		if record == "" {
			continue
		}
		header, path, found := strings.Cut(record, "\t")
		fields := strings.Fields(header)
		if !found || path == "" || len(fields) != 3 {
			return nil, false
		}
		entries[path] = localMergeEntry{mode: fields[0], oid: fields[2]}
	}
	return entries, true
}

func localMergeFileChanges(runner *CommandRunner, repo, old, current string) ([]FileStatus, error) {
	result := runner.RunGit(repo, "--no-replace-objects", "diff", "--no-ext-diff", "--no-textconv",
		"--ignore-submodules=none", "--name-status", "-z", "-M", old, current, "--")
	// JSON must preserve every path and rename alias as a distinct row ID.
	if !result.Success || !utf8.ValidString(result.Stdout) {
		return nil, fmt.Errorf("unavailable merge file list")
	}
	return parseComparisonFileList(result.Stdout)
}

func captureLocalMergeVersion(revision, fallback string, paths []string, entries map[string]localMergeEntry) (LocalMergeVersion, localMergeEntry) {
	version := LocalMergeVersion{State: "absent", Ref: revision, Path: fallback, Fingerprint: "absent"}
	var entry localMergeEntry
	if revision == "" {
		version.State, version.Mode, version.Fingerprint, version.Error = "unavailable", "", "", "This file's shared base could not be verified."
		return version, entry
	}
	for _, path := range paths {
		candidate, exists := entries[path]
		if !exists || path == version.Path && entry == candidate {
			continue
		}
		if entry != (localMergeEntry{}) {
			version.State, version.Mode, version.Fingerprint, version.Error = "unavailable", "", "", "This side contains several files at the conflicting paths. A single whole-file choice cannot keep this version."
			return version, localMergeEntry{}
		}
		entry = candidate
		version.State, version.Path, version.Mode, version.Fingerprint = "present", path, candidate.mode, candidate.oid
	}
	return version, entry
}

func captureLocalMergeSide(revision string, paths []string, entries map[string]localMergeEntry, stages map[string]unmergedPath, side int) (LocalMergeVersion, localMergeEntry) {
	version, entry := captureLocalMergeVersion(revision, paths[0], paths, entries)
	// Rename detection in diff and merge-tree can pair identical files
	// differently. Never treat a recorded stage as a deletion or substitute
	// another branch file just because diff suggested its name.
	for _, path := range paths {
		stage, ok := stages[path].stages[side]
		if ok && (version.State == "absent" || version.Path != path && (stage.oid != entry.oid || stage.mode != entry.mode)) {
			version.State, version.Mode, version.Fingerprint, version.Error = "unavailable", "", "", "Could not verify the original file for this rename. Check the names on both branches and refresh the review."
			return version, localMergeEntry{}
		}
	}
	return version, entry
}

func (p *preparedMerge) verifySides(runner *CommandRunner, repo string) bool {
	// Object IDs are already in the captured trees. Batch-check local
	// availability so a partial clone cannot offer an unreadable resolution.
	objects := map[string]bool{}
	for _, conflict := range p.Conflicts {
		for _, entry := range []localMergeEntry{conflict.current, conflict.incoming} {
			if entry.oid != "" && entry.mode != "160000" {
				objects[entry.oid] = false
			}
		}
	}
	if len(objects) == 0 {
		return true
	}
	var queries strings.Builder
	for oid := range objects {
		queries.WriteString(oid + "\n")
	}
	result := runner.RunGitWithStdin(repo, queries.String(), "--no-replace-objects", "cat-file", "--batch-check=%(objectname) %(objecttype)")
	if !result.Success {
		return false
	}
	for _, record := range strings.Split(result.Stdout, "\n") {
		if oid, kind, found := strings.Cut(strings.TrimSpace(record), " "); found && kind == "blob" {
			objects[oid] = true
		}
	}
	for i := range p.Files {
		file := &p.Files[i]
		conflict, found := p.Conflicts[file.Path]
		if !found {
			continue
		}
		checkLocalMergeSide := func(version *LocalMergeVersion, entry localMergeEntry) {
			if version.State == "present" && entry.mode != "160000" && !objects[entry.oid] {
				version.State, version.Mode, version.Fingerprint, version.Error = "unavailable", "", "", "This file version is unavailable on this computer."
			}
		}
		checkLocalMergeSide(&file.Current, conflict.current)
		checkLocalMergeSide(&file.Incoming, conflict.incoming)
		conflict.file = *file
		p.Conflicts[file.Path] = conflict
	}
	return true
}

func linkLocalMergePaths(related map[string][]string, paths []string) {
	for _, path := range paths[1:] {
		related[paths[0]] = append(related[paths[0]], path)
		related[path] = append(related[path], paths[0])
	}
}

func (p *preparedMerge) linkConflictRecords(related map[string][]string, relocated map[string]string, stages map[string]unmergedPath, records string) bool {
	_, messages, ok := strings.Cut(records, "\x00\x00")
	if !ok {
		return false
	}
	fields := strings.Split(messages, "\x00")
	for len(fields) > 0 && fields[0] != "" {
		count, err := strconv.Atoi(fields[0])
		if err != nil || count < 1 || count > len(fields)-3 {
			return false
		}
		if strings.HasPrefix(fields[count+1], "CONFLICT") {
			// A directory split, for example, can have a message but no
			// unmerged file to represent the required location decision.
			represented := false
			for _, path := range fields[1 : count+1] {
				if _, ok := stages[path]; ok {
					represented = true
					break
				}
			}
			if !represented {
				return false
			}
			// A rename/edit can have two historical names but only one
			// conflicted location. Count the paths Git reports together.
			if count > 1 {
				p.HasPathConflicts = true
			}
			linkLocalMergePaths(related, fields[1:count+1])
		}
		if count == 2 && fields[count+1] == "CONFLICT (file/directory)" {
			relocated[fields[1]] = fields[2]
		}
		fields = fields[count+3:]
	}
	return true
}

func collectLocalMergePaths(related map[string][]string, visited map[string]bool, first string) []string {
	paths := []string{first}
	visited[first] = true
	for i := 0; i < len(paths); i++ {
		for _, path := range related[paths[i]] {
			if !visited[path] {
				visited[path] = true
				paths = append(paths, path)
			}
		}
	}
	return paths
}
