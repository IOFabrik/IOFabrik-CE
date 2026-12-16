package services

import (
	"strings"
	"testing"
)

func TestPrepareInverseKeepsLaterChangesOutsideTheCheckout(t *testing.T) {
	repo := newFeatureBranchRepo(t)
	parent := commitFileAt(t, repo, "part.txt", "before\n", "before")
	selected := commitFileAt(t, repo, "part.txt", "selected\n", "selected")
	current := commitFileAt(t, repo, "later.txt", "keep\n", "later")
	prepared, err := prepareTree(NewCommandRunner(), repo, current, parent, selected)
	if err != nil {
		t.Fatal(err)
	}
	if len(prepared.Files) != 1 || prepared.Files[0].Path != "part.txt" ||
		strings.TrimSpace(runGitOutput(t, repo, "show", prepared.Tree+":part.txt")) != "before" ||
		strings.TrimSpace(runGitOutput(t, repo, "show", prepared.Tree+":later.txt")) != "keep" ||
		revParse(t, repo, "HEAD") != current || runGitOutput(t, repo, "status", "--porcelain") != "" {
		t.Fatalf("unexpected inverse review: %+v", prepared)
	}
}
