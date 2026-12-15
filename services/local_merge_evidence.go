package services

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

type localMergeEntry struct {
	mode string
	oid  string
}

type localMergeConflict struct {
	file              LocalMergeFile
	paths             []string
	current, incoming localMergeEntry
}

func (d *localMergeDraft) capture(runner *CommandRunner, bases []string) bool {
	repo, target, source := d.repoPath, d.review.TargetRevision, d.review.SourceRevision
	// Use the built-in strategy in a Git configuration with no executable
	// merge drivers or filters. The private view shares the object directory,
	// so viewers can inspect the resulting tree using its immutable ID.
	git := GitService{runner: runner}
	read, err := git.forLocalRead(context.Background(), repo)
	if err != nil {
		return false
	}
	defer read.closeLocalRead()
	view := read.runner.readView
	view.repo = filepath.Join(view.directory, "worktree")
	view.index = filepath.Join(view.directory, "index")
	// Materialize just the target's attributes in the private worktree.
	// merge-tree does not reliably load an existing index across Git versions.
	if os.Mkdir(view.repo, 0700) != nil || !read.runner.RunGit(view.repo, "read-tree", target).Success {
		return false
	}
	targetEntries, targetOK := readLocalMergeTree(runner, repo, target)
	if !targetOK {
		return false
	}
	var attributePaths strings.Builder
	for path, entry := range targetEntries {
		if filepath.Base(path) == ".gitattributes" && (entry.mode == "100644" || entry.mode == "100755") {
			attributePaths.WriteString(path + "\x00")
		}
	}
	if attributePaths.Len() != 0 && !read.runner.RunGitWithStdin(view.repo, attributePaths.String(), "checkout-index", "-z", "--stdin").Success {
		return false
	}
	merge := read.runner.RunGit(view.repo, "merge-tree", "--write-tree", "--messages", "-z", target, source)
	if !merge.Success && merge.ExitCode != mergeTreeConflictExitCode {
		return false
	}
	tree, records, ok := strings.Cut(merge.Stdout, "\x00")
	d.mergedTree = strings.TrimSpace(tree)
	d.targetTree = localMergeRevision(runner, repo, target, "tree")
	if !ok || d.targetTree == "" || d.mergedTree == "" || localMergeRevision(runner, repo, d.mergedTree, "tree") != d.mergedTree {
		return false
	}
	unmerged, err := parseUnmergedEntries(mergeTreeConflictRecords(merge.Stdout))
	if err != nil || (!merge.Success && len(unmerged) == 0) {
		return false
	}
	sourceEntries, sourceOK := readLocalMergeTree(runner, repo, source)
	mergedEntries, mergedOK := readLocalMergeTree(runner, repo, d.mergedTree)
	if !sourceOK || !mergedOK {
		return false
	}
	var base string
	var baseEntries map[string]localMergeEntry
	related := make(map[string][]string)
	if len(bases) == 1 {
		base = bases[0]
		var baseOK bool
		baseEntries, baseOK = readLocalMergeTree(runner, repo, base)
		if !baseOK {
			return false
		}
		for _, branch := range []string{target, source} {
			files, err := localMergeFileChanges(runner, repo, base, branch)
			if err != nil {
				return false
			}
			for _, file := range files {
				if file.Status == "renamed" {
					linkLocalMergePaths(related, []string{file.OldPath, file.Path})
				}
			}
		}
	}
	// Some structural conflicts report extra paths outside the unmerged index
	// entries. Link them before interpreting stage absence as a deletion.
	relocated := make(map[string]string)
	if !merge.Success && !linkLocalMergeConflictRecords(related, relocated, records) {
		return false
	}
	groups := make(map[string]bool)
	d.conflicts = make(map[string]localMergeConflict)
	for _, conflict := range unmerged {
		if groups[conflict.path] {
			continue
		}
		paths := collectLocalMergePaths(related, groups, conflict.path)
		baseVersion, _ := captureLocalMergeVersion(base, conflict.path, paths, baseEntries)
		current, currentEntry := captureLocalMergeVersion(target, conflict.path, paths, targetEntries)
		incoming, incomingEntry := captureLocalMergeVersion(source, conflict.path, paths, sourceEntries)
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
					side.State, side.Fingerprint = "unavailable", ""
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
		d.conflicts[file.Path] = localMergeConflict{file: file, paths: paths, current: currentEntry, incoming: incomingEntry}
		d.review.Files = append(d.review.Files, file)
	}
	changed, err := localMergeFileChanges(runner, repo, target, d.mergedTree)
	if err != nil {
		return false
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
		merged, _ := captureLocalMergeVersion(d.mergedTree, change.Path, []string{change.Path}, mergedEntries)
		d.review.Files = append(d.review.Files, LocalMergeFile{
			Path: change.Path, PreviousPath: change.OldPath, Status: change.Status,
			Base: baseVersion, Current: current, Incoming: incoming, Merged: &merged,
		})
	}
	sort.Slice(d.review.Files, func(i, j int) bool { return d.review.Files[i].Path < d.review.Files[j].Path })
	return verifyLocalMergeSides(runner, d)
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
	if !result.Success {
		return nil, fmt.Errorf("unavailable merge file list")
	}
	return parseComparisonFileList(result.Stdout)
}

func captureLocalMergeVersion(revision, fallback string, paths []string, entries map[string]localMergeEntry) (LocalMergeVersion, localMergeEntry) {
	version := LocalMergeVersion{State: "absent", Ref: revision, Path: fallback, Fingerprint: "absent"}
	var entry localMergeEntry
	if revision == "" {
		version.State, version.Fingerprint, version.Error = "unavailable", "", "This file's shared base could not be verified."
		return version, entry
	}
	for _, path := range paths {
		candidate, exists := entries[path]
		if !exists || path == version.Path && entry == candidate {
			continue
		}
		if entry != (localMergeEntry{}) {
			version.State, version.Fingerprint, version.Error = "unavailable", "", "This side contains several files at the conflicting paths. A single whole-file choice cannot keep this version."
			return version, localMergeEntry{}
		}
		entry = candidate
		version.State, version.Path, version.Fingerprint = "present", path, candidate.mode+":"+candidate.oid
	}
	return version, entry
}

func verifyLocalMergeSides(runner *CommandRunner, d *localMergeDraft) bool {
	// Object IDs are already in the captured trees. Batch-check local
	// availability so a partial clone cannot offer an unreadable resolution.
	objects := map[string]bool{}
	for _, conflict := range d.conflicts {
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
	result := runner.RunGitWithStdin(d.repoPath, queries.String(), "--no-replace-objects", "cat-file", "--batch-check=%(objectname) %(objecttype)")
	if !result.Success {
		return false
	}
	for _, record := range strings.Split(result.Stdout, "\n") {
		if oid, kind, found := strings.Cut(strings.TrimSpace(record), " "); found && kind == "blob" {
			objects[oid] = true
		}
	}
	for i := range d.review.Files {
		file := &d.review.Files[i]
		conflict, found := d.conflicts[file.Path]
		if !found {
			continue
		}
		checkLocalMergeSide := func(version *LocalMergeVersion, entry localMergeEntry) {
			if version.State == "present" && entry.mode != "160000" && !objects[entry.oid] {
				version.State, version.Fingerprint, version.Error = "unavailable", "", "This file version is unavailable on this computer."
			}
		}
		checkLocalMergeSide(&file.Current, conflict.current)
		checkLocalMergeSide(&file.Incoming, conflict.incoming)
		conflict.file = *file
		d.conflicts[file.Path] = conflict
	}
	return true
}

func linkLocalMergePaths(related map[string][]string, paths []string) {
	for _, path := range paths[1:] {
		related[paths[0]] = append(related[paths[0]], path)
		related[path] = append(related[path], paths[0])
	}
}

func linkLocalMergeConflictRecords(related map[string][]string, relocated map[string]string, records string) bool {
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
		if strings.HasPrefix(fields[count+1], "CONFLICT (") {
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
