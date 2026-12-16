package services

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestPrepareMergeTreeCapturesTipsWithoutTouchingCheckout(t *testing.T) {
	repo := newFeatureBranchRepo(t)
	text := "first\n2\n3\n4\n5\nlast\n"
	commitFileAt(t, repo, "clean.txt", text, "common text")
	base := commitFileAt(t, repo, "unchanged.txt", "same\n", "unchanged file")
	runGitCmd(t, repo, "branch", "-f", "main", base)
	runGitCmd(t, repo, "switch", "main")
	commitFileAt(t, repo, "clean.txt", strings.Replace(text, "first", "target", 1), "target edit")
	target := commitFileAt(t, repo, "shared.txt", "target\n", "target conflict")
	runGitCmd(t, repo, "switch", "feature")
	commitFileAt(t, repo, "clean.txt", strings.Replace(text, "last", "source", 1), "source edit")
	source := commitFileAt(t, repo, "shared.txt", "source\n", "source conflict")

	// Neither the current branch tips nor the local attribute overrides
	// represent the pair a caller already captured.
	commitFileAt(t, repo, "later.txt", "newer\n", "advance source")
	runGitCmd(t, repo, "branch", "-f", "main", base)
	runGitCmd(t, repo, "replace", source, base)
	writeWorkingFile(t, repo, ".git/info/attributes", "shared.txt merge=union\n")
	writeWorkingFile(t, repo, ".gitattributes", "shared.txt merge=union\n")
	writeWorkingFile(t, repo, "shared.txt", "staged\n")
	runGitCmd(t, repo, "add", "shared.txt")
	writeWorkingFile(t, repo, "shared.txt", "unsaved\n")
	snapshot := func() string {
		t.Helper()
		var result strings.Builder
		for _, name := range []string{".git/HEAD", ".git/index", ".git/info/attributes", ".gitattributes", "clean.txt", "shared.txt", "unchanged.txt", "later.txt"} {
			data, err := os.ReadFile(filepath.Join(repo, name))
			if err != nil {
				t.Fatal(err)
			}
			fmt.Fprintf(&result, "%d:%s", len(data), data)
		}
		return result.String() + runGitOutput(t, repo, "for-each-ref")
	}
	git := NewGitService()
	caller, err := git.forLocalRead(t.Context(), repo)
	if err != nil {
		t.Fatal(err)
	}
	defer caller.closeLocalRead()
	before := snapshot()
	plan, err := prepareMergeTree(caller.runner, repo, target, source)
	if err != nil {
		t.Fatal(err)
	}
	if plan.Target != target || plan.Source != source || !slices.Equal(plan.Bases, []string{base}) ||
		plan.TargetTree != revParse(t, repo, target+"^{tree}") || len(plan.Files) != 2 || len(plan.Conflicts) != 1 || plan.HasPathConflicts {
		t.Fatalf("wrong captured revisions or file inventory: %+v", plan)
	}
	clean, conflict := plan.Files[0], plan.Files[1]
	if clean.Path != "clean.txt" || clean.Merged == nil || clean.Merged.Ref != plan.Tree || clean.Merged.State != "present" ||
		runGitOutput(t, repo, "show", plan.Tree+":clean.txt") != "target\n2\n3\n4\n5\nsource\n" ||
		revParse(t, repo, plan.Tree+":unchanged.txt") != revParse(t, repo, base+":unchanged.txt") {
		t.Fatalf("incorrect clean result: %+v", clean)
	}
	if !conflict.Conflicted || conflict.Path != "shared.txt" || conflict.Merged != nil || conflict.Base.Ref != base ||
		conflict.Current.Ref != target || conflict.Incoming.Ref != source || plan.Conflicts[conflict.Path].file != conflict {
		t.Fatalf("incorrect conflict evidence: %+v", conflict)
	}
	var stages []string
	for i, ref := range []string{base, target, source} {
		oid := strings.TrimSpace(runGitOutput(t, repo, "--no-replace-objects", "rev-parse", ref+":shared.txt"))
		stages = append(stages, fmt.Sprintf("100644 %s %d\tshared.txt", oid, i+1))
	}
	if !slices.Equal(plan.Stages, stages) {
		t.Fatalf("stages = %q, want %q", plan.Stages, stages)
	}
	replay, err := prepareMergeTree(git.runner, repo, target, source)
	if err != nil || replay.Tree != plan.Tree || !slices.Equal(replay.Stages, plan.Stages) {
		t.Fatalf("replay changed the result: %+v, %v", replay, err)
	}
	if snapshot() != before || caller.runner.readView.repo != repo || !caller.runner.RunGit(repo, "ls-files").Success {
		t.Fatal("preparation changed the checkout, refs, index or caller's private read")
	}
}

func TestPrepareMergeTreeRespectsShallowBoundary(t *testing.T) {
	repo := newFeatureBranchRepo(t)
	base := commitFileAt(t, repo, "file.txt", "first\n", "shallow root")
	source := commitFileAt(t, repo, "file.txt", "second\n", "new work")
	clone := filepath.Join(t.TempDir(), "shallow")
	runGitCmd(t, repo, "clone", "--no-local", "--depth=2", repo, clone)
	trace := filepath.Join(t.TempDir(), "git.trace")
	t.Setenv("GIT_TRACE", trace)
	plan, err := prepareMergeTree(NewCommandRunner(), clone, base, source)
	if err != nil || !slices.Equal(plan.Bases, []string{base}) || plan.Tree != revParse(t, clone, "HEAD^{tree}") {
		t.Fatalf("could not prepare from a local shallow root: %+v, %v", plan, err)
	}
	// Keep the parent object on disk but move it beyond the recorded boundary.
	if err := os.WriteFile(filepath.Join(clone, ".git", "shallow"), []byte(source+"\n"+base+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if plan, err = prepareMergeTree(NewCommandRunner(), clone, base, source); err != errMergeUnrelated || plan != nil {
		t.Fatalf("used a parent beyond the shallow boundary: %+v, %v", plan, err)
	}
	assertComparisonNoTransfer(t, trace)
}

func TestPrepareMergeTreeRejectsLossyPaths(t *testing.T) {
	repo := newFeatureBranchRepo(t)
	runner := NewCommandRunner()
	target := revParse(t, repo, "main")
	blob := revParse(t, repo, "main:shared.txt")
	// Construct raw Git names directly so the host filesystem cannot normalize
	// them. Both additions would have the same replacement character in JSON.
	var input strings.Builder
	for _, path := range []string{"shared.txt", "a\xfe", "a\xff"} {
		fmt.Fprintf(&input, "100644 blob %s\t%s\x00", blob, path)
	}
	tree := runner.RunGitWithStdin(repo, input.String(), "mktree", "-z")
	if !tree.Success {
		t.Fatal(tree.Stderr)
	}
	source := strings.TrimSpace(runGitOutput(t, repo, "commit-tree", strings.TrimSpace(tree.Stdout), "-p", target, "-m", "two distinct paths"))
	if plan, err := prepareMergeTree(runner, repo, target, source); err == nil || plan != nil {
		t.Fatal("returned ambiguous file identities for a clean merge")
	}
}

func TestPrepareMergeTreeRequiresCapturedCommits(t *testing.T) {
	repo := newFeatureBranchRepo(t)
	runner := NewCommandRunner()
	oid := revParse(t, repo, "main")
	for _, invalid := range []string{"main", "HEAD", oid[:10], revParse(t, repo, "HEAD^{tree}"), strings.Repeat("0", len(oid))} {
		if plan, err := prepareMergeTree(runner, repo, oid, invalid); err == nil || plan != nil {
			t.Fatalf("accepted uncaptured revision %q", invalid)
		}
	}
	unrelated := strings.TrimSpace(runGitOutput(t, repo, "commit-tree", "HEAD^{tree}", "-m", "unrelated"))
	if plan, err := prepareMergeTree(runner, repo, unrelated, oid); err != errMergeUnrelated || plan != nil {
		t.Fatalf("unrelated commits returned %+v, %v", plan, err)
	}
	plan, err := prepareMergeTree(runner, repo, oid, oid)
	if err != nil || plan.Tree != plan.TargetTree || len(plan.Files)+len(plan.Stages)+len(plan.Conflicts) != 0 {
		t.Fatalf("identical tips returned %+v, %v", plan, err)
	}
}

func TestPrepareMergeTreeDoesNotFetchPromisedBlobs(t *testing.T) {
	repo := newFeatureBranchRepo(t)
	source := commitFileAt(t, repo, "shared.txt", "source\n", "source edit")
	runGitCmd(t, repo, "switch", "main")
	target := commitFileAt(t, repo, "shared.txt", "target\n", "target edit")
	clone := comparisonPartialClone(t, repo)
	trace := filepath.Join(t.TempDir(), "git.trace")
	t.Setenv("GIT_TRACE", trace)
	t.Setenv("GIT_ALLOW_PROTOCOL", "file:https:ssh")
	if plan, err := prepareMergeTree(NewCommandRunner(), clone, target, source); err == nil || plan != nil {
		t.Fatal("prepared a content merge without the required blobs")
	}
	assertComparisonNoTransfer(t, trace)
}

func TestPrepareMergeTreeReportsLocationChoices(t *testing.T) {
	repo := newFeatureBranchRepo(t)
	source := commitFileAt(t, repo, "part/file", "child\n", "add directory")
	runGitCmd(t, repo, "switch", "main")
	target := commitFileAt(t, repo, "part", "file\n", "add file")
	plan, err := prepareMergeTree(NewCommandRunner(), repo, target, source)
	if err != nil || !plan.HasPathConflicts || len(plan.Stages) == 0 || !slices.Contains(plan.Conflicts["part"].paths, "part") {
		t.Fatalf("missing location conflict: %+v, %v", plan, err)
	}
}

func TestPrepareMergeTreeKeepsRenameEditAtOneLocation(t *testing.T) {
	repo := newFeatureBranchRepo(t)
	const oldName, newName = "notes/old.txt", "notes/new.txt"
	body := func(value string) string { return "timeout settings\nvalue = " + value + "\nretry limit = 3\n" }
	base := commitFileAt(t, repo, oldName, body("1000"), "add notes")
	runGitCmd(t, repo, "branch", "-f", "main", base)
	runGitCmd(t, repo, "mv", oldName, newName)
	renamed := commitFileAt(t, repo, newName, body("1500"), "rename and edit")
	runGitCmd(t, repo, "switch", "main")
	edited := commitFileAt(t, repo, oldName, body("2000"), "edit original")
	for _, pair := range [][2]string{{renamed, edited}, {edited, renamed}} {
		plan, err := prepareMergeTree(NewCommandRunner(), repo, pair[0], pair[1])
		if err != nil {
			t.Fatal(err)
		}
		conflict := plan.Conflicts[newName]
		if plan.HasPathConflicts || len(plan.Stages) != 3 || !slices.Contains(conflict.paths, oldName) ||
			conflict.file.Base.Path != oldName || conflict.file.Current.State != "present" || conflict.file.Incoming.State != "present" {
			t.Fatalf("rename alias became a location decision: %+v", plan)
		}
	}
}
