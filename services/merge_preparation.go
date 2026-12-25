package services

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"unicode/utf8"
)

var (
	errMergeUnrelated   = errors.New("no common ancestor")
	errMergeLocations   = errors.New("unrepresented merge conflict")
	errMergePreparation = errors.New("merge evidence unavailable")
)

// preparedMerge describes two captured commit IDs. Current is Target (stage 2),
// Incoming is Source (stage 3). Bases contains every best common ancestor.
// A virtual base has no single verified Base version.
//
// Tree includes unchanged paths and automatic merges. At conflicted paths it
// may contain markers. Files lists conflicts and the target-to-result delta.
// Only clean rows have Merged. Conflicts is keyed by the displayed path.
// Each conflict's paths include all related names, including rename aliases.
// Stages preserves Git's unmerged records in order for exact replay checks.
// Kept lists preview folders whose manifest and ACD conflicts were settled
// without a choice. Their records are not in Files, Conflicts or Stages.
// A consumer limited to single-path choices must reject HasPathConflicts.
type preparedMerge struct {
	Target, Source   string
	Bases            []string
	TargetTree, Tree string
	Files            []LocalMergeFile
	Conflicts        map[string]localMergeConflict
	Stages           []string
	HasPathConflicts bool
	Kept             []string
	Undo             bool // Restore reverses a save, so it has no second branch.
	projects         *projectSides
	checking         sync.Mutex
}

// forMergeRead pins local objects without borrowing a caller's private index.
func (r *CommandRunner) forMergeRead() *CommandRunner {
	runner := *r
	runner.localRead, runner.exactObjects = true, true
	runner.readView = nil
	return &runner
}

func localMergeRevision(runner *CommandRunner, repoPath, ref, objectType string) string {
	result := runner.RunGit(repoPath, "--no-replace-objects", "rev-parse", "--verify", "--end-of-options", ref+"^{"+objectType+"}")
	if !result.Success {
		return ""
	}
	return strings.TrimSpace(result.Stdout)
}

const reviewEnvironmentError = "Git settings from the launch environment override the project folder or index. Restart IOFabrik without those settings and reopen the project."

// Git honors these paths even when a command runs in the selected checkout.
// Reject ambient overrides before any discovery, locks or object writes. The
// private read view and resolution index set their paths only on child commands.
func mergeRepositoryOverridden() bool {
	for _, key := range []string{
		"GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE",
		"GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_SHALLOW_FILE",
	} {
		if _, set := os.LookupEnv(key); set {
			return true
		}
	}
	return false
}

// prepareMergeTree accepts full commit IDs only. It writes objects but never
// moves refs, checks out project files or fetches missing data. Callers own
// pinning, freshness checks, decisions and any subsequent save.
func prepareMergeTree(runner *CommandRunner, repo, target, source string) (*preparedMerge, error) {
	// Read-only Change Requests can inspect paths we cannot safely check out.
	return prepareGitTree(runner, repo, target, source, "", false)
}

// Restore reverses one save by using it as the explicit base and its parent
// as the incoming version. The first save has an empty tree as its parent.
func prepareTree(runner *CommandRunner, repo, target, source, explicitBase string) (*preparedMerge, error) {
	p, err := prepareGitTree(runner, repo, target, source, explicitBase, true)
	if err != nil {
		return nil, err
	}
	if p.Undo = explicitBase != ""; p.Undo {
		return p, nil
	}
	if err := p.keepTargetProjects(runner.forMergeRead(), repo); err != nil {
		return nil, err
	}
	return p, nil
}

func prepareGitTree(runner *CommandRunner, repo, target, source, explicitBase string, forCheckout bool) (*preparedMerge, error) {
	if mergeRepositoryOverridden() {
		return nil, errMergePreparation
	}
	runner = runner.forMergeRead()
	commits := []string{target, source}
	if explicitBase != "" {
		commits[1] = explicitBase
		if !historyObjectID(source) || localMergeRevision(runner, repo, source, "tree") == "" {
			return nil, errMergePreparation
		}
	}
	for _, oid := range commits {
		if !historyObjectID(oid) || localMergeRevision(runner, repo, oid, "commit") != oid {
			return nil, errMergePreparation
		}
	}
	git := GitService{runner: runner}
	read, err := git.forLocalRead(context.Background(), repo)
	if err != nil {
		return nil, errMergePreparation
	}
	defer read.closeLocalRead()
	view := read.runner.readView
	view.repo = filepath.Join(view.directory, "worktree")
	view.index = filepath.Join(view.directory, "index")
	// Shallow roots belong to the common repository. Both history walks
	// must stop there, even if an older parent happens to exist locally.
	shallow, present, err := readComparisonMetadata(context.Background(), filepath.Join(view.commonDir, "shallow"))
	if err != nil || present && os.WriteFile(filepath.Join(view.directory, "shallow"), shallow, 0600) != nil {
		return nil, errMergePreparation
	}
	// The comparison view snapshots local overrides for working files.
	// Only the target's committed attributes may select a merge driver here.
	for _, name := range []string{"global-attributes", "info/attributes"} {
		if os.WriteFile(filepath.Join(view.directory, name), nil, 0600) != nil {
			return nil, errMergePreparation
		}
	}
	if os.Mkdir(view.repo, 0700) != nil {
		return nil, errMergePreparation
	}
	p := &preparedMerge{Target: target, Source: source, Files: []LocalMergeFile{}}
	args := []string{"merge-tree", "--write-tree", "--messages", "-z"}
	if explicitBase != "" {
		p.Bases = []string{explicitBase}
		args = append(args, "--merge-base="+explicitBase)
	} else {
		base := read.runner.RunGit(view.repo, "merge-base", "--all", target, source)
		if base.ExitCode == 1 {
			return nil, errMergeUnrelated
		}
		p.Bases = strings.Fields(base.Stdout)
		if !base.Success || len(p.Bases) == 0 {
			return nil, errMergePreparation
		}
	}
	if !read.runner.RunGit(view.repo, "read-tree", target).Success {
		return nil, errMergePreparation
	}
	targetEntries, ok := readLocalMergeTree(runner, repo, target)
	if !ok {
		return nil, errMergePreparation
	}
	// Some Git versions consult only files on disk for merge attributes.
	var attributePaths strings.Builder
	for path, entry := range targetEntries {
		if filepath.Base(path) == ".gitattributes" && (entry.mode == "100644" || entry.mode == "100755") {
			attributePaths.WriteString(path + "\x00")
		}
	}
	if attributePaths.Len() != 0 && !read.runner.RunGitWithStdin(view.repo, attributePaths.String(), "checkout-index", "-z", "--stdin").Success {
		return nil, errMergePreparation
	}
	merge := read.runner.RunGit(view.repo, append(args, target, source)...)
	tree, records, ok := strings.Cut(merge.Stdout, "\x00")
	if !ok || !historyObjectID(tree) || !merge.Success && merge.ExitCode != mergeTreeConflictExitCode {
		return nil, errMergePreparation
	}
	p.Tree, p.TargetTree = tree, localMergeRevision(runner, repo, target, "tree")
	if p.TargetTree == "" || localMergeRevision(runner, repo, tree, "tree") != tree {
		return nil, errMergePreparation
	}
	p.Stages = mergeTreeConflictRecords(merge.Stdout)
	if !utf8.ValidString(records) || merge.Success != (len(p.Stages) == 0) {
		return nil, errMergeLocations
	}
	if err := p.captureFiles(runner, repo, targetEntries, records, forCheckout); err != nil {
		return nil, err
	}
	return p, nil
}
