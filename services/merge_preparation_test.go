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
