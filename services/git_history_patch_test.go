package services

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const historyPreviewPath = "Plant.preview/notes.xml"

func TestDiffCommitFileRawUsesActualShallowParent(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	writeActionFile(t, repo, historyPreviewPath, []byte("unchanged\nold\n"))
	parent := commitHistoryFixture(t, repo, "Base")
	writeActionFile(t, repo, historyPreviewPath, []byte("unchanged\nselected\n"))
	head := commitHistoryFixture(t, repo, "Selected")
	if err := os.WriteFile(filepath.Join(repo, ".git", "shallow"), []byte(head+"\n"), 0644); err != nil {
		t.Fatal(err)
	}
	service := NewGitService()
	detail := service.ShowCommit(repo, head)
	if detail.HasError || len(detail.ParentHashes) != 1 || detail.ParentHashes[0] != parent || len(detail.Files) != 1 || detail.Files[0].Status != "modified" || detail.Files[0].Additions != 1 || detail.Files[0].Deletions != 1 {
		t.Fatalf("incorrect inventory: %+v", detail)
	}
	patch := service.DiffCommitFileRaw(repo, head, historyPreviewPath)
	t.Logf("Inventory modified +1/-1; raw patch:\n%s", patch.RawDiff)
	if patch.HasError || !strings.Contains(patch.RawDiff, "-old\n") || !strings.Contains(patch.RawDiff, "+selected\n") {
		t.Fatalf("raw patch does not use the actual available first parent: %+v", patch)
	}
}

func TestDiffCommitFileRawMatchesHistoryReplacementPolicy(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	writeActionFile(t, repo, historyPreviewPath, []byte("unchanged\nold\n"))
	parent := commitHistoryFixture(t, repo, "Base")
	writeActionFile(t, repo, historyPreviewPath, []byte("unchanged\nselected\n"))
	head := commitHistoryFixture(t, repo, "Selected")
	actionGit(t, repo, "checkout", "-b", "replacement-branch", parent)
	writeActionFile(t, repo, historyPreviewPath, []byte("unchanged\nreplacement\n"))
	replacement := commitHistoryFixture(t, repo, "Replacement")
	actionGit(t, repo, "replace", head, replacement)
	service := NewGitService()
	detail := service.ShowCommit(repo, head)
	if detail.HasError || detail.Hash != head || detail.Message != "Selected" || len(detail.Files) != 1 || detail.Files[0].Status != "modified" {
		t.Fatalf("incorrect original inventory: %+v", detail)
	}
	patch := service.DiffCommitFileRaw(repo, head, historyPreviewPath)
	t.Logf("Inventory selected original commit; raw patch:\n%s", patch.RawDiff)
	if patch.HasError || !strings.Contains(patch.RawDiff, "+selected\n") || strings.Contains(patch.RawDiff, "+replacement\n") {
		t.Fatalf("raw patch substitutes the replacement commit: %+v", patch)
	}
}

func TestDiffCommitFileRawDistinguishesRootAndUnavailableParent(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	writeActionFile(t, repo, historyPreviewPath, []byte("unchanged\nold\n"))
	parent := commitHistoryFixture(t, repo, "Root")
	service := NewGitService()
	root := service.DiffCommitFileRaw(repo, parent, historyPreviewPath)
	if root.HasError || !strings.Contains(root.RawDiff, "--- /dev/null") || !strings.Contains(root.RawDiff, "+old\n") {
		t.Fatalf("genuine root patch is unavailable: %+v", root)
	}
	writeActionFile(t, repo, historyPreviewPath, []byte("unchanged\nselected\n"))
	head := commitHistoryFixture(t, repo, "Child")
	if err := os.WriteFile(filepath.Join(repo, ".git", "shallow"), []byte(head+"\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(repo, ".git", "objects", parent[:2], parent[2:])); err != nil {
		t.Fatal(err)
	}
	missing := service.DiffCommitFileRaw(repo, head, historyPreviewPath)
	if !missing.HasError || missing.RawDiff != "" {
		t.Fatalf("unavailable parent became a root patch: %+v", missing)
	}
}

func TestDiffCommitFileRawUsesLiteralPreviewPath(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	selected, other := "Plant.preview/[A].xml", "Plant.preview/A.xml"
	writeActionFile(t, repo, selected, []byte("old selected\n"))
	writeActionFile(t, repo, other, []byte("old unrelated\n"))
	commitHistoryFixture(t, repo, "Root")
	writeActionFile(t, repo, selected, []byte("selected literal\n"))
	writeActionFile(t, repo, other, []byte("unrelated glob match\n"))
	head := commitHistoryFixture(t, repo, "Child")
	patch := NewGitService().DiffCommitFileRaw(repo, head, selected)
	if patch.HasError || !strings.Contains(patch.RawDiff, "+selected literal\n") || strings.Contains(patch.RawDiff, "unrelated glob match") {
		t.Fatalf("literal preview path selected another file: %+v", patch)
	}
}
