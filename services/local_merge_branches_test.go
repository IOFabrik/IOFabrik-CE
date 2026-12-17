package services

import (
	"path/filepath"
	"slices"
	"testing"
)

func TestLocalMergeBranchesUseTheOpenCheckout(t *testing.T) {
	service := newTestIntegrationService(t)
	repo := newFeatureBranchRepo(t)
	runGitCmd(t, repo, "branch", "release/line-1")
	runGitCmd(t, repo, "symbolic-ref", "refs/heads/alias", "refs/heads/main")
	other := filepath.Join(t.TempDir(), "target worktree")
	runGitCmd(t, repo, "worktree", "add", other, "main")
	for _, test := range []struct {
		repo, source string
		targets      []string
	}{
		{repo, "feature", []string{"main", "release/line-1"}},
		{other, "main", []string{"feature", "release/line-1"}},
	} {
		branches := service.GetLocalMergeBranches(test.repo)
		if branches.Error != "" || branches.SourceBranch != test.source || !slices.Equal(branches.Targets, test.targets) {
			t.Errorf("unexpected branches for %s: %+v", test.source, branches)
		}
	}
	runGitCmd(t, repo, "switch", "--detach")
	if branches := service.GetLocalMergeBranches(repo); branches.Error != "" || branches.SourceBranch != "" {
		t.Errorf("detached checkout returned a source: %+v", branches)
	}
}
