package services

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func commitHistoryFixture(t *testing.T, repo, message string) string {
	t.Helper()
	actionGit(t, repo, "add", "--all")
	actionGit(t, repo, "commit", "-m", message)
	return strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
}

func TestShowCommitUsesFirstParentForMergeFilesAndPatch(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	writeActionFile(t, repo, "Controller.ACD", []byte("old\x00ACD"))
	writeActionFile(t, repo, "logic.txt", []byte("old\n"))
	commitHistoryFixture(t, repo, "Base")
	actionGit(t, repo, "checkout", "-b", "incoming")
	writeActionFile(t, repo, "Controller.ACD", []byte("new\x00ACD"))
	writeActionFile(t, repo, "logic.txt", []byte("incoming\n"))
	incoming := commitHistoryFixture(t, repo, "Incoming")
	actionGit(t, repo, "checkout", "main")
	writeActionFile(t, repo, "main-only.txt", []byte("main\n"))
	parent := commitHistoryFixture(t, repo, "Main")
	actionGit(t, repo, "merge", "--no-ff", "incoming", "-m", "Merge incoming")
	head := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	service := NewGitService()
	detail := service.ShowCommit(repo, head)
	if detail.HasError || len(detail.ParentHashes) != 2 || detail.ParentHashes[0] != parent || detail.ParentHashes[1] != incoming {
		t.Fatalf("wrong merge identity: %+v", detail)
	}
	files := map[string]CommitFileInfo{}
	for _, file := range detail.Files {
		files[file.Path] = file
	}
	if len(files) != 2 || files["Controller.ACD"].Status != "modified" || files["logic.txt"].Additions != 1 || files["logic.txt"].Deletions != 1 {
		t.Fatalf("merge files differ from first parent: %+v", detail.Files)
	}
	patch := service.DiffCommitFileRaw(repo, head, "logic.txt")
	if patch.HasError || !strings.Contains(patch.RawDiff, "+incoming") || !strings.Contains(patch.RawDiff, "-old") {
		t.Fatalf("displayed patch differs from first parent: %+v", patch)
	}
}

func TestShowCommitRetainsLiteralACDRenamePaths(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	oldPath, newPath := "Old folder/Old Controller.ACD", "Line.1/New Controller.ACD"
	writeActionFile(t, repo, oldPath, []byte("same\x00ACD bytes"))
	commitHistoryFixture(t, repo, "Base")
	if err := os.MkdirAll(filepath.Dir(filepath.Join(repo, newPath)), 0755); err != nil {
		t.Fatal(err)
	}
	actionGit(t, repo, "mv", "--", oldPath, newPath)
	head := commitHistoryFixture(t, repo, "Move controller")
	detail := NewGitService().ShowCommit(repo, head)
	if detail.HasError || len(detail.Files) != 1 || detail.Files[0].Path != newPath || detail.Files[0].OldPath != oldPath || detail.Files[0].Status != "renamed" {
		t.Fatalf("lost literal rename sides: %+v", detail)
	}
}

func TestShowCommitDistinguishesRootShallowAndUnavailableParent(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	writeActionFile(t, repo, "Controller.ACD", []byte("old\x00ACD"))
	parent := commitHistoryFixture(t, repo, "Root with | separator")
	service := NewGitService()
	root := service.ShowCommit(repo, parent)
	if root.HasError || root.ParentHashes == nil || len(root.ParentHashes) != 0 || len(root.Files) != 1 || root.Files[0].Status != "added" || root.Message != "Root with | separator" {
		t.Fatalf("wrong genuine root: %+v", root)
	}
	writeActionFile(t, repo, "Controller.ACD", []byte("new\x00ACD"))
	head := commitHistoryFixture(t, repo, "Child")
	if err := os.WriteFile(filepath.Join(repo, ".git", "shallow"), []byte(head+"\n"), 0644); err != nil {
		t.Fatal(err)
	}
	detail := service.ShowCommit(repo, head)
	if detail.HasError || len(detail.ParentHashes) != 1 || detail.ParentHashes[0] != parent || len(detail.Files) != 1 || detail.Files[0].Status != "modified" {
		t.Fatalf("shallow boundary became a fabricated root: %+v", detail)
	}
	if err := os.Remove(filepath.Join(repo, ".git", "objects", parent[:2], parent[2:])); err != nil {
		t.Fatal(err)
	}
	missing := service.ShowCommit(repo, head)
	if !missing.HasError || len(missing.ParentHashes) != 1 || missing.ParentHashes[0] != parent || len(missing.Files) != 0 {
		t.Fatalf("unavailable parent became empty evidence: %+v", missing)
	}
}

func TestShowCommitShallowBoundaryRetainsActualParentEvidence(t *testing.T) {
	for _, missing := range []bool{false, true} {
		t.Run(map[bool]string{false: "parent available", true: "parent unavailable"}[missing], func(t *testing.T) {
			repo := createSaveTestRepo(t)
			defer cleanupTestRepo(t, repo)
			writeActionFile(t, repo, "Controller.ACD", []byte("old\x00ACD"))
			parent := commitHistoryFixture(t, repo, "Root")
			writeActionFile(t, repo, "Controller.ACD", []byte("new\x00ACD"))
			head := commitHistoryFixture(t, repo, "Child")
			if err := os.WriteFile(filepath.Join(repo, ".git", "shallow"), []byte(head+"\n"), 0644); err != nil {
				t.Fatal(err)
			}
			if missing {
				if err := os.Remove(filepath.Join(repo, ".git", "objects", parent[:2], parent[2:])); err != nil {
					t.Fatal(err)
				}
			}
			detail := NewGitService().ShowCommit(repo, head)
			if len(detail.ParentHashes) != 1 || detail.ParentHashes[0] != parent {
				t.Fatalf("shallow commit lost its actual parent: %+v", detail)
			}
			if missing {
				if !detail.HasError || len(detail.Files) != 0 {
					t.Fatalf("unavailable parent became fabricated root additions: %+v", detail)
				}
			} else if detail.HasError || len(detail.Files) != 1 || detail.Files[0].Status != "modified" {
				t.Fatalf("available shallow parent was ignored: %+v", detail)
			}
		})
	}
}

func TestShowCommitDoesNotRunTextconvForHistoryInventory(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	writeActionFile(t, repo, ".gitattributes", []byte("*.ACD diff=forbidden-history-filter\n"))
	writeActionFile(t, repo, "Controller.ACD", []byte("old\x00ACD"))
	commitHistoryFixture(t, repo, "Base")
	actionGit(t, repo, "config", "diff.forbidden-history-filter.textconv", "iofabrik-forbidden-history-textconv")
	writeActionFile(t, repo, "Controller.ACD", []byte("new\x00ACD"))
	head := commitHistoryFixture(t, repo, "Child")
	detail := NewGitService().ShowCommit(repo, head)
	if detail.HasError || len(detail.Files) != 1 || detail.Files[0].Path != "Controller.ACD" || detail.Files[0].Status != "modified" {
		t.Fatalf("history inventory depended on an external text conversion: %+v", detail)
	}
}

func TestShowCommitIgnoresReplacementObjects(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	writeActionFile(t, repo, "Controller.ACD", []byte("old\x00ACD"))
	parent := commitHistoryFixture(t, repo, "Base")
	writeActionFile(t, repo, "Controller.ACD", []byte("new\x00ACD"))
	head := commitHistoryFixture(t, repo, "Child")
	writeActionFile(t, repo, "replacement.txt", []byte("unrelated\n"))
	replacement := commitHistoryFixture(t, repo, "Replacement")
	actionGit(t, repo, "replace", head, replacement)
	detail := NewGitService().ShowCommit(repo, head)
	if detail.HasError || detail.Hash != head || detail.Message != "Child" || len(detail.ParentHashes) != 1 || detail.ParentHashes[0] != parent || len(detail.Files) != 1 || detail.Files[0].Path != "Controller.ACD" {
		t.Fatalf("replacement object changed the selected history evidence: %+v", detail)
	}
}

func TestShowCommitNeverFetchesMissingPromisorHistory(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	writeActionFile(t, repo, "Controller.ACD", []byte("old\x00ACD"))
	parent := commitHistoryFixture(t, repo, "Base")
	writeActionFile(t, repo, "Controller.ACD", []byte("new\x00ACD"))
	head := commitHistoryFixture(t, repo, "Child")
	actionGit(t, repo, "config", "extensions.partialClone", "origin")
	actionGit(t, repo, "config", "remote.origin.promisor", "true")
	actionGit(t, repo, "config", "remote.origin.partialCloneFilter", "blob:none")
	actionGit(t, repo, "config", "remote.origin.url", filepath.ToSlash(t.TempDir()))
	if err := os.Remove(filepath.Join(repo, ".git", "objects", parent[:2], parent[2:])); err != nil {
		t.Fatal(err)
	}
	trace := filepath.Join(t.TempDir(), "history-trace.jsonl")
	t.Setenv("GIT_TRACE2_EVENT", trace)
	t.Setenv("GIT_NO_LAZY_FETCH", "0")
	service := NewGitService()
	detail := service.ShowCommit(repo, head)
	if !detail.HasError || len(detail.ParentHashes) != 1 || detail.ParentHashes[0] != parent || len(detail.Files) != 0 {
		t.Fatalf("missing promisor parent became fabricated history evidence: %+v", detail)
	}
	patch := service.DiffCommitFileRaw(repo, head, "Controller.ACD")
	if !patch.HasError || patch.RawDiff != "" {
		t.Fatalf("missing promisor parent became a fabricated patch: %+v", patch)
	}
	data, err := os.ReadFile(trace)
	if err != nil {
		t.Fatal(err)
	}
	for _, line := range bytes.Split(data, []byte{'\n'}) {
		if len(line) == 0 {
			continue
		}
		var event struct {
			Argv []string `json:"argv"`
		}
		if err := json.Unmarshal(line, &event); err != nil {
			t.Fatal(err)
		}
		for _, arg := range event.Argv {
			if arg == "fetch" || arg == "fetch-pack" || arg == "upload-pack" {
				t.Fatalf("offline History query attempted a fetch: %s", line)
			}
		}
	}
}
