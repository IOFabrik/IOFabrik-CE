package services

import "testing"

func TestCommitGraphPreservesRefNamespaces(t *testing.T) {
	repo := defaultBranchTestRepo(t, "origin/trunk")
	runGitCmd(t, repo, "tag", "Release/2026")
	runGitCmd(t, repo, "update-ref", "refs/remotes/upstream/Release/2026", "HEAD")
	graph := NewGitService().GetCommitGraph(repo, 10)
	if graph.HasError || len(graph.Commits) != 1 {
		t.Fatalf("unexpected graph: %+v", graph)
	}
	refs := make(map[string]bool)
	for _, ref := range graph.Commits[0].Refs {
		refs[ref] = true
	}
	for _, ref := range []string{"refs/heads/main", "refs/heads/origin/trunk", "refs/tags/Release/2026", "refs/remotes/upstream/Release/2026"} {
		if !refs[ref] {
			t.Fatalf("lost namespace %q: %+v", ref, graph.Commits[0].Refs)
		}
	}
	if refs["Release/2026"] {
		t.Fatal("tag or other remote fabricated a local branch")
	}
}
