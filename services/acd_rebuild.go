package services

import (
	"bytes"
	"cmp"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"maps"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"

	"iofabrik/internal/acdpair"
)

// ACDRebuild describes a project that both sides of a merge changed, so no
// existing ACD contains the merged project.
type ACDRebuild struct {
	Project string `json:"project"`
	// InGit is false when the project saves only its preview files.
	InGit bool `json:"inGit"`
	// Blocked explains why this project cannot be rebuilt. The merge itself
	// stays available.
	Blocked string `json:"blocked,omitempty"`
	// Mentions lists deleted items whose names still occur in the merged files.
	// A name can match by coincidence, so this never blocks a rebuild.
	Mentions []DeletedItem `json:"mentions"`
	// Unchecked names what IOFabrik cannot prove about the merged files before
	// it builds the ACD.
	Unchecked []string `json:"unchecked"`
}

// ACDRebuildPlan lists the projects in one merge result that need a new ACD.
// Tree identifies the exact files to build from. After a failed check it is set
// only if the merged files are known, so they can be saved without a new ACD.
type ACDRebuildPlan struct {
	OperationResult
	Tree     string       `json:"tree"`
	Projects []ACDRebuild `json:"projects"`
}

type DeletedItem struct {
	Name  string   `json:"name"`
	Files []string `json:"files"`
}

const unreadableACD = "The merged projects could not be checked. Refresh the review and try again."

func projectContent(entries map[string]localMergeEntry, root string) map[string]localMergeEntry {
	content := make(map[string]localMergeEntry)
	for name, entry := range entries {
		if strings.HasPrefix(name, root+"/"+acdpair.ContentRoot+"/") {
			content[name] = entry
		}
	}
	return content
}

// projectACDs maps each preview folder to the ACD beside it.
func projectACDs(entries map[string]localMergeEntry) map[string]string {
	acds := make(map[string]string)
	for name := range entries {
		if acdpair.Eligible(path.Base(name)) {
			acds[acdpair.Preview(name)] = name
		}
	}
	return acds
}

// previewSource returns the path of the ACD that belongs to a preview folder. A
// manifest keeps the path where the preview was generated, so after a move the
// folder decides. The saved ACD decides the letter case of its extension.
func previewSource[V any](saved map[string]V, root, recorded string) string {
	source := strings.TrimSuffix(root, ".preview") + path.Ext(recorded)
	if !acdpair.SafeSourcePath(recorded) || !acdpair.SafeSourcePath(source) {
		return ""
	}
	if _, found := saved[source]; found {
		return source
	}
	for name := range saved {
		if acdpair.Eligible(path.Base(name)) && acdpair.Preview(name) == root {
			return name
		}
	}
	return source
}

// sameProject reports whether a merge result holds exactly one side's project:
// its files and its ACD. An ACD that is not in the result cannot belong to the
// wrong side.
func sameProject(result, side map[string]localMergeEntry, root, acd string) bool {
	return maps.Equal(projectContent(result, root), projectContent(side, root)) && (acd == "" || result[acd] == side[acd])
}

// keepTargetProjects settles the files that conflict whenever both branches
// generate a preview. Neither version describes the merged project, so there is
// nothing to choose. Keeping one branch's ACD and manifest together leaves a
// saved record of which files that ACD contains. If the branches cannot be
// read, these files keep their whole-file choice.
func (p *preparedMerge) keepTargetProjects(runner *CommandRunner, repo string) error {
	bothPresent := func(name string) bool {
		conflict, found := p.Conflicts[name]
		return found && len(conflict.paths) == 1 && conflict.paths[0] == name &&
			conflict.file.Current.State == "present" && conflict.file.Incoming.State == "present"
	}
	kept := make(map[string]localMergeEntry)
	for name := range p.Conflicts {
		root, isManifest := strings.CutSuffix(name, "/"+acdpair.ManifestName)
		if !isManifest || !strings.HasSuffix(root, ".preview") || !bothPresent(name) {
			continue
		}
		sides, err := p.sides(runner, repo)
		if err != nil {
			return nil
		}
		source := sides.source(0, root)
		_, conflicted := p.Conflicts[source]
		// Only generated records can be settled. A deleted or renamed ACD
		// still needs the engineer's decision.
		if source == "" || source != sides.source(1, root) || conflicted && !bothPresent(source) {
			continue
		}
		p.Kept = append(p.Kept, root)
		kept[name] = p.Conflicts[name].current
		current, onCurrent := sides.entries[0][source]
		if _, onIncoming := sides.entries[1][source]; onCurrent && onIncoming {
			kept[source] = current
		}
		main := root + "/" + acdpair.ContentRoot + "/" + acdpair.ContentRoot + ".xml"
		if bothPresent(main) {
			if oid := p.mergeWithOneDate(runner, repo, main); oid != "" {
				kept[main] = localMergeEntry{mode: p.Conflicts[main].current.mode, oid: oid}
			}
		}
	}
	if len(kept) == 0 {
		return nil
	}
	slices.Sort(p.Kept)
	tree, failure := writeReviewedTree(runner, repo, p.Tree, kept)
	if failure != "" {
		return errMergePreparation
	}
	p.Tree = tree
	settled := func(name string) bool { _, ok := kept[name]; return ok }
	p.Files = slices.DeleteFunc(p.Files, func(file LocalMergeFile) bool {
		return settled(file.Path) && kept[file.Path] == p.projects.entries[0][file.Path]
	})
	p.Stages = slices.DeleteFunc(p.Stages, func(record string) bool {
		_, name, _ := strings.Cut(record, "\t")
		return settled(name)
	})
	for name := range kept {
		delete(p.Conflicts, name)
	}
	// Automatic results refer to the tree that contains them.
	for i := range p.Files {
		if file := &p.Files[i]; settled(file.Path) {
			merged, _ := captureLocalMergeVersion(tree, file.Path, []string{file.Path}, kept)
			file.Conflicted, file.Merged = false, &merged
		} else if file.Merged != nil {
			file.Merged.Ref = tree
		}
	}
	return nil
}

var creationDate = regexp.MustCompile(`<Controller [^>]*ProjectCreationDate="([^"]*)"`)

// mergeWithOneDate merges a project's main file again with the target's
// creation date in every version. The SDK gives each new ACD its own date, so
// two branches with rebuilt ACDs always conflict on that line. It returns no
// object when the versions also conflict elsewhere.
func (p *preparedMerge) mergeWithOneDate(runner *CommandRunner, repo, name string) string {
	unmerged, err := parseUnmergedEntries(p.Stages)
	i := slices.IndexFunc(unmerged, func(file unmergedPath) bool { return file.path == name })
	dir, dirErr := os.MkdirTemp("", "iofabrik-merge-file-")
	if err != nil || i < 0 || dirErr != nil {
		return ""
	}
	defer os.RemoveAll(dir)
	var date []byte
	args := []string{"merge-file", "-p"}
	for _, stage := range []int{conflictStageOurs, conflictStageBase, conflictStageTheirs} {
		version, found := unmerged[i].stages[stage]
		if !found {
			return ""
		}
		content, err := runner.RunGitRaw(repo, "cat-file", "blob", version.oid)
		at := creationDate.FindSubmatchIndex(content)
		if err != nil || at == nil {
			return ""
		}
		if stage == conflictStageOurs {
			date = content[at[2]:at[3]]
		}
		file := filepath.Join(dir, strconv.Itoa(stage))
		if os.WriteFile(file, slices.Concat(content[:at[2]], date, content[at[3]:]), 0600) != nil {
			return ""
		}
		args = append(args, file)
	}
	merged, err := runner.RunGitRaw(repo, args...)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(runner.RunGitWithStdin(repo, string(merged), "hash-object", "-w", "--no-filters", "--stdin").Stdout)
}

// projectSides reads both merged versions once. A replayed merge checks only
// the projects it has to compare.
type projectSides struct {
	entries [2]map[string]localMergeEntry
	trees   [2]*gitACDSnapshot
}

func (p *preparedMerge) sides(runner *CommandRunner, repo string) (*projectSides, error) {
	if p.projects != nil {
		return p.projects, nil
	}
	sides := &projectSides{}
	for i, revision := range []string{p.Target, p.Source} {
		entries, ok := readLocalMergeTree(runner, repo, revision)
		if !ok {
			return nil, errMergePreparation
		}
		tree, err := readACDTree(context.Background(), runner, repo, revision)
		if err != nil {
			return nil, err
		}
		sides.entries[i], sides.trees[i] = entries, tree
	}
	p.projects = sides
	return sides, nil
}

// verified reports whether a side's preview matches its ACD and its own
// record. An ACD outside Git leaves only the record to check. filesNewer means
// that the project files have changes that the ACD does not contain, so a new
// preview would replace them.
func (s *projectSides) verified(side int, source string) (ok, filesNewer bool) {
	manifest, err := acdpair.ValidateGroup(s.trees[side], source)
	_, tracked := s.entries[1-side][source]
	missing := errors.Is(err, acdpair.ErrSourceMissing)
	if err == nil || missing && !tracked {
		return true, false
	}
	return false, !missing && !errors.Is(err, acdpair.ErrSourceMismatch) && acdpair.VerifyManifest(manifest) == nil
}

// verified reports whether both merged versions of a project match their ACDs.
// The files of a review share one merge, so the checks take turns.
func (p *preparedMerge) verified(source string) bool {
	p.checking.Lock()
	defer p.checking.Unlock()
	currentOK, _ := p.projects.verified(0, source)
	incomingOK, _ := p.projects.verified(1, source)
	return currentOK && incomingOK
}

func (p *preparedMerge) conflictsIn(root string) bool {
	for _, conflict := range p.Conflicts {
		if slices.ContainsFunc(conflict.paths, func(name string) bool { return strings.HasPrefix(name, root+"/") }) {
			return true
		}
	}
	return false
}

// reviewedMerge keeps the last merge that a review showed. A review opens its
// files one at a time, and all of them need the same merge of the same commits.
type reviewedMerge struct {
	mu        sync.Mutex
	key, tree string
	merge     *preparedMerge
}

// repeat repeats the merge that a review shows, so that only its exact
// result can appear without a matching ACD. It returns the tree to show. Files
// with a conflict keep the target's version there, because the merge result
// holds conflict markers. Without that proof, the result stays as requested.
func (r *reviewedMerge) repeat(runner *CommandRunner, repo, target, source, result string) (*preparedMerge, string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	key := strings.Join([]string{normalizeRepositoryKey(repo), target, source, result}, "\x00")
	// No commit contains the tree to show, so Git can remove it.
	if r.key == key && localMergeRevision(runner, repo, r.tree, "tree") != "" {
		return r.merge, r.tree
	}
	p, err := prepareTree(runner, repo, target, source, "")
	if err != nil || p.Tree != result {
		return nil, result
	}
	if _, err := p.sides(runner, repo); err != nil {
		return nil, result
	}
	choices := make([]LocalMergeChoice, 0, len(p.Conflicts))
	for name := range p.Conflicts {
		choices = append(choices, LocalMergeChoice{Path: name, Side: "current"})
	}
	tree, failure := p.resolveTree(runner, repo, choices, nil)
	if failure != "" {
		return nil, result
	}
	r.key, r.tree, r.merge = key, tree, p
	return p, tree
}

// source returns the ACD path of a side's generated preview. A project that only
// this side moved has no version on the other side to compare it with.
func (s *projectSides) source(side int, root string) string {
	var manifest acdpair.Manifest
	data, err := s.trees[side].Read(root + "/" + acdpair.ManifestName)
	if err != nil || acdpair.Decode(data, &manifest) != nil {
		return ""
	}
	_, onOther := s.entries[1-side][root+"/"+acdpair.ManifestName]
	if !onOther && acdpair.Preview(manifest.Source.Path) != root {
		return ""
	}
	return previewSource(s.entries[side], root, manifest.Source.Path)
}

// pairACDs takes the ACD and manifest of each merged project from one branch.
// The incoming pair is right when the merged files are exactly that branch's
// project. A project that matches neither branch keeps the target's pair, even
// if only the incoming branch saved a new ACD. If the branches cannot be read,
// the merge keeps Git's result, because it must work without this check.
func (p *preparedMerge) pairACDs(runner *CommandRunner, repo, tree string) (string, string) {
	if p.Undo {
		return tree, ""
	}
	entries, ok := readLocalMergeTree(runner, repo, tree)
	if !ok {
		return "", unreadableACD
	}
	acds, expected := projectACDs(entries), make(map[string]localMergeEntry)
	for manifest := range entries {
		root, isManifest := strings.CutSuffix(manifest, "/"+acdpair.ManifestName)
		if _, chosen := p.Conflicts[manifest]; chosen || !isManifest || !strings.HasSuffix(root, ".preview") {
			continue
		}
		sides, err := p.sides(runner, repo)
		if err != nil {
			return tree, ""
		}
		if !slices.Contains(p.Kept, root) && (sameProject(entries, sides.entries[0], root, acds[root]) || sameProject(entries, sides.entries[1], root, acds[root])) {
			continue // Only one branch changed the project.
		}
		source := sides.source(0, root)
		if source == "" || source != sides.source(1, root) {
			continue // Its ACD moved.
		}
		content := projectContent(entries, root)
		current, incoming := maps.Equal(content, projectContent(sides.entries[0], root)), maps.Equal(content, projectContent(sides.entries[1], root))
		acd, inGit := entries[source]
		_, onCurrent := sides.entries[0][source]
		theirs, onIncoming := sides.entries[1][source]
		side := 0
		if _, chosen := p.Conflicts[source]; chosen || onCurrent != onIncoming {
			if inGit && acd == theirs {
				side = 1 // The record follows the only ACD, or the one that the engineer chose.
			}
		} else if incoming && !current {
			// An unverified side can hold changes that its preview does not show.
			currentOK, _ := sides.verified(0, source)
			if incomingOK, _ := sides.verified(1, source); currentOK && incomingOK {
				side = 1
			}
		}
		expected[manifest] = sides.entries[side][manifest]
		if inGit {
			expected[source] = sides.entries[side][source]
		}
	}
	if len(expected) == 0 {
		return tree, ""
	}
	return writeReviewedTree(runner, repo, tree, expected)
}

// rebuilds lists the projects in a resolved tree that need a new ACD. The names
// identify the target and source branches in messages. Only plan searches for
// deleted names, because that can take long and decides nothing.
func (p *preparedMerge) rebuilds(runner *CommandRunner, repo, tree string, names [2]string) ([]ACDRebuild, error) {
	entries, ok := readLocalMergeTree(runner, repo, tree)
	prepared, preparedOK := readLocalMergeTree(runner, repo, p.Tree)
	if !ok || !preparedOK {
		return nil, errMergePreparation
	}
	acds, projects := projectACDs(entries), []ACDRebuild{}
	for name := range entries {
		root, isManifest := strings.CutSuffix(name, "/"+acdpair.ManifestName)
		if !isManifest || !strings.HasSuffix(root, ".preview") {
			continue
		}
		sides, err := p.sides(runner, repo)
		if err != nil {
			return nil, err
		}
		content := projectContent(entries, root)
		current, incoming := projectContent(sides.entries[0], root), projectContent(sides.entries[1], root)
		oneSided := sameProject(entries, sides.entries[0], root, acds[root]) || sameProject(entries, sides.entries[1], root, acds[root])
		// pairACDs replaced this ACD, so the other branch changed the project too.
		_, chosen := p.Conflicts[acds[root]]
		replaced := !chosen && prepared[acds[root]] != entries[acds[root]]
		if oneSided && !replaced && !slices.Contains(p.Kept, root) {
			continue
		}
		source := cmp.Or(sides.source(0, root), sides.source(1, root))
		if source == "" {
			continue
		}
		_, inGit := entries[source]
		_, onCurrent := sides.entries[0][source]
		_, onIncoming := sides.entries[1][source]
		if !inGit && (onCurrent || onIncoming) {
			continue // The merge deletes this ACD.
		}
		project := ACDRebuild{Project: source, InGit: inGit, Mentions: []DeletedItem{}, Unchecked: []string{}}
		for side, name := range names {
			verified, filesNewer := sides.verified(side, source)
			if verified || filesNewer && project.Blocked != "" {
				continue // A new preview comes first, or a rebuild loses what only that ACD contains.
			}
			// Only the merged branch is sure to be on this computer.
			advice := fmt.Sprintf("Merge without a new ACD, then select Rebuild ACD on %s.", names[0])
			if !filesNewer {
				advice = fmt.Sprintf("Select Generate preview on %s, save the result, then start the merge again.", name)
			}
			project.Blocked = fmt.Sprintf("%s on %s does not match its project files. %s", path.Base(source), name, advice)
		}
		if project.Blocked == "" {
			missing, err := p.missingFile(runner, repo, root, content, current, incoming)
			if err != nil {
				return nil, err
			}
			if missing != "" {
				project.Blocked = fmt.Sprintf("%s is missing from the merged project, and neither branch deleted it. Refresh the review and try again.", missing)
			}
		}
		if oneSided && project.Blocked == "" {
			continue
		}
		projects = append(projects, project)
	}
	slices.SortFunc(projects, func(a, b ACDRebuild) int { return strings.Compare(a.Project, b.Project) })
	return projects, nil
}

func (p *preparedMerge) plan(runner *CommandRunner, repo, tree string, names [2]string) ACDRebuildPlan {
	projects, err := p.rebuilds(runner, repo, tree, names)
	entries, ok := readLocalMergeTree(runner, repo, tree)
	if err != nil || !ok {
		return ACDRebuildPlan{OperationResult: failedOp(unreadableACD), Tree: tree}
	}
	for i := range projects {
		projects[i].searchDeletedNames(runner, repo, tree, p.projects, entries)
	}
	return ACDRebuildPlan{OperationResult: successOp(""), Tree: tree, Projects: projects}
}

// addVerified adds the ACDs that the engineer confirmed. Projects that must not
// be rebuilt are refused here too, because the SDK cannot detect missing files.
func (p *preparedMerge) addVerified(runner *CommandRunner, repo, tree string, verified []string, names [2]string) (string, map[string]string, string) {
	if len(verified) == 0 {
		return tree, nil, ""
	}
	projects, err := p.rebuilds(runner, repo, tree, names)
	if err != nil {
		return "", nil, unreadableACD
	}
	for _, project := range verified {
		if !slices.ContainsFunc(projects, func(planned ACDRebuild) bool { return planned.Project == project && planned.Blocked == "" }) {
			return "", nil, "The merged project changed. Go back to the review and select Rebuild ACD again."
		}
	}
	return addBuiltACDs(runner, repo, tree, verified)
}

// missingFile names a file that disappeared without a deletion on one branch or
// a choice. The SDK builds an incomplete project without reporting an error.
func (p *preparedMerge) missingFile(runner *CommandRunner, repo, root string, content, current, incoming map[string]localMergeEntry) (string, error) {
	for _, required := range []string{acdpair.RootPath, acdpair.OptionsPath} {
		if _, found := content[root+"/"+required]; !found {
			return required, nil
		}
	}
	explained := make(map[string]bool)
	for _, conflict := range p.Conflicts {
		for _, name := range conflict.paths {
			explained[name] = true
		}
	}
	for _, base := range p.Bases {
		entries, ok := readLocalMergeTree(runner, repo, base)
		if !ok {
			return "", errMergePreparation
		}
		for name := range projectContent(entries, root) {
			_, onCurrent := current[name]
			_, onIncoming := incoming[name]
			if !onCurrent || !onIncoming {
				explained[name] = true
			}
		}
	}
	for _, name := range deletedFiles(content, current, incoming) {
		if !explained[name] {
			return strings.TrimPrefix(name, root+"/"+acdpair.ContentRoot+"/"), nil
		}
	}
	return "", nil
}

func deletedFiles(content, current, incoming map[string]localMergeEntry) []string {
	var deleted []string
	for _, side := range []map[string]localMergeEntry{current, incoming} {
		for name := range side {
			if _, kept := content[name]; !kept && !slices.Contains(deleted, name) {
				deleted = append(deleted, name)
			}
		}
	}
	slices.Sort(deleted)
	return deleted
}

// searchDeletedNames fills Mentions. An unfinished search is listed in
// Unchecked, because it must not stop a merge or look like a finished one.
func (project *ACDRebuild) searchDeletedNames(runner *CommandRunner, repo, tree string, sides *projectSides, entries map[string]localMergeEntry) {
	root := acdpair.Preview(project.Project)
	current, incoming := projectContent(sides.entries[0], root), projectContent(sides.entries[1], root)
	mentions, complete := deletedMentions(runner, repo, tree, root, sides, projectContent(entries, root), current, incoming)
	project.Mentions = mentions
	if !complete {
		project.Unchecked = append(project.Unchecked, uncheckedDeletedNames)
	}
}

func deletedMentions(runner *CommandRunner, repo, tree, root string, sides *projectSides, content, current, incoming map[string]localMergeEntry) (items []DeletedItem, complete bool) {
	items, complete = []DeletedItem{}, true
	deleted := deletedFiles(content, current, incoming)
	objects := make(map[string]string)
	sizes, captured := make(map[string]int64), make(map[string][]byte)
	for _, name := range deleted {
		snapshot := sides.trees[0]
		if _, found := current[name]; !found {
			snapshot = sides.trees[1]
		}
		if !strings.HasSuffix(name, ".xml") {
			continue
		}
		size, oid := snapshot.files[name].Size, snapshot.objects[name]
		if size < 0 || size > acdpair.MaxManifestBytes {
			complete = false
			continue
		}
		objects[name], sizes[oid], captured[oid] = oid, size, nil
	}
	if len(objects) == 0 {
		return items, complete
	}
	// Read all files in one Git process, because a branch can delete thousands.
	ctx, cancel := context.WithTimeout(context.Background(), runner.Timeout)
	defer cancel()
	if _, err := sides.trees[0].hashBlobs(ctx, sizes, captured); err != nil {
		complete = false
	}
	index := make(map[string]int)
	var patterns strings.Builder
	for _, name := range deleted {
		item := componentName(captured[objects[name]])
		if key := strings.ToLower(item); item != "" && !strings.ContainsAny(item, "\r\n") {
			if _, found := index[key]; !found {
				index[key] = len(items)
				items = append(items, DeletedItem{Name: item})
				patterns.WriteString(item + "\n")
			}
		}
	}
	if len(items) == 0 {
		return items, complete
	}
	// Studio 5000 names ignore letter case.
	found := runner.RunGitWithStdin(repo, patterns.String(), "--no-replace-objects", "--literal-pathspecs", "grep", "--text", "--only-matching",
		"--ignore-case", "--word-regexp", "--fixed-strings", "--no-color", "--no-line-number", "--no-column", "--full-name", "-z", "-f", "-",
		tree, "--", root+"/"+acdpair.ContentRoot)
	// Git reports a file that it cannot read only as text, and goes on.
	if !found.Success && found.ExitCode != 1 || found.Stderr != "" {
		complete = false
	}
	for _, line := range strings.Split(found.Stdout, "\n") {
		file, match, ok := strings.Cut(line, "\x00")
		i, known := index[strings.ToLower(strings.TrimSuffix(match, "\r"))]
		file = strings.TrimPrefix(file, tree+":"+root+"/"+acdpair.ContentRoot+"/")
		if ok && known && !slices.Contains(items[i].Files, file) {
			items[i].Files = append(items[i].Files, file)
		}
	}
	return slices.DeleteFunc(items, func(item DeletedItem) bool { return len(item.Files) == 0 }), complete
}

// componentName reads the item name from a generated file. File names can be
// changed to suit the file system.
func componentName(data []byte) string {
	decoder := xml.NewDecoder(bytes.NewReader(bytes.TrimPrefix(data, []byte("\xef\xbb\xbf"))))
	for {
		token, err := decoder.Token()
		if err != nil {
			return ""
		}
		if element, ok := token.(xml.StartElement); ok {
			for _, attribute := range element.Attr {
				if attribute.Name.Local == "Name" {
					return attribute.Value
				}
			}
			return ""
		}
	}
}
