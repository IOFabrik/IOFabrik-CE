package services

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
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

func TestShowCommitPreservesPipeMetadataAndMultilineBody(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	actionGit(t, repo, "config", "user.name", "Author | Pipe")
	actionGit(t, repo, "config", "user.email", "history@example.com")
	writeActionFile(t, repo, "logic.txt", []byte("saved\n"))
	actionGit(t, repo, "add", "--all")
	actionGit(t, repo, "commit", "-m", "Subject | with | separators", "-m", "First body | line\n\nSecond body line")
	head := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	detail := NewGitService().ShowCommit(repo, head)
	if detail.HasError || detail.Message != "Subject | with | separators" || detail.Body != "First body | line\n\nSecond body line" || detail.Author != "Author | Pipe" || detail.AuthorEmail != "history@example.com" || detail.Date == "" || detail.ParentHashes == nil || len(detail.ParentHashes) != 0 {
		t.Fatalf("saved metadata changed: %+v", detail)
	}
}

func TestShowCommitRetainsControlAndBracketRenamePaths(t *testing.T) {
	for _, pair := range [][2]string{{"old/Controller [A].txt", "new/Controller [B].txt"}, {"old/Line\tOne.txt", "new/Line\nTwo.txt"}} {
		t.Run(pair[0], func(t *testing.T) {
			if runtime.GOOS == "windows" && strings.ContainsAny(pair[0]+pair[1], "\t\n") {
				t.Skip("Windows filenames do not support tabs or newlines")
			}
			repo := createSaveTestRepo(t)
			defer cleanupTestRepo(t, repo)
			writeActionFile(t, repo, pair[0], []byte("exact original\n"))
			commitHistoryFixture(t, repo, "Original")
			if err := os.MkdirAll(filepath.Dir(filepath.Join(repo, pair[1])), 0755); err != nil {
				t.Fatal(err)
			}
			actionGit(t, repo, "mv", "--", pair[0], pair[1])
			head := commitHistoryFixture(t, repo, "Rename")
			got := NewGitService().ShowCommit(repo, head)
			if got.HasError || len(got.Files) != 1 || got.Files[0].OldPath != pair[0] || got.Files[0].Path != pair[1] || got.Files[0].Status != "renamed" {
				t.Fatalf("literal rename changed: %+v", got)
			}
		})
	}
}

func TestDiffCommitFileRawUsesLiteralPathspec(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	path := "logic[1].txt"
	writeActionFile(t, repo, path, []byte("literal before\n"))
	writeActionFile(t, repo, "logic1.txt", []byte("other before\n"))
	commitHistoryFixture(t, repo, "Base")
	writeActionFile(t, repo, path, []byte("literal after\n"))
	writeActionFile(t, repo, "logic1.txt", []byte("other after\n"))
	head := commitHistoryFixture(t, repo, "Both changed")
	got := NewGitService().DiffCommitFileRaw(repo, head, path)
	if got.HasError || !strings.Contains(got.RawDiff, "+literal after") || !strings.Contains(got.RawDiff, "-literal before") || strings.Contains(got.RawDiff, "other after") {
		t.Fatalf("file path was treated as a pattern: %+v", got)
	}
}

func TestHistoryPreservesEffectiveCommitReplacement(t *testing.T) {
	for _, control := range []string{"enabled", "config-disabled", "env-disabled", "custom-base"} {
		t.Run(control, func(t *testing.T) {
			unsetComparisonEnv(t, "GIT_NO_REPLACE_OBJECTS")
			unsetComparisonEnv(t, "GIT_REPLACE_REF_BASE")
			unsetComparisonEnv(t, "GIT_NAMESPACE")
			repo := createSaveTestRepo(t)
			defer cleanupTestRepo(t, repo)
			writeActionFile(t, repo, "logic.txt", []byte("base\n"))
			parent := commitHistoryFixture(t, repo, "Base")
			writeActionFile(t, repo, "logic.txt", []byte("original\n"))
			original := commitHistoryFixture(t, repo, "Original")
			writeActionFile(t, repo, "logic.txt", []byte("replacement\n"))
			actionGit(t, repo, "add", "--all")
			tree := strings.TrimSpace(actionGit(t, repo, "write-tree"))
			target := strings.TrimSpace(actionGit(t, repo, "commit-tree", tree, "-m", "Replacement"))
			prefix := "refs/replace/"
			if control == "custom-base" {
				prefix = "refs/history-replace/"
				t.Setenv("GIT_REPLACE_REF_BASE", prefix)
			}
			actionGit(t, repo, "update-ref", prefix+original, target)
			if control == "config-disabled" {
				actionGit(t, repo, "config", "core.useReplaceRefs", "false")
			}
			if control == "env-disabled" {
				t.Setenv("GIT_NO_REPLACE_OBJECTS", "1")
			}
			service := NewGitService()
			detail := service.ShowCommit(repo, original)
			patch := service.DiffCommitFileRaw(repo, original, "logic.txt")
			enabled := control == "enabled" || control == "custom-base"
			if detail.HasError || patch.HasError || detail.Hash != original {
				t.Fatalf("effective saved view unavailable: detail=%+v patch=%+v", detail, patch)
			}
			if enabled {
				if detail.Message != "Replacement" || len(detail.ParentHashes) != 0 || len(detail.Files) != 1 || detail.Files[0].Status != "added" || !strings.Contains(patch.RawDiff, "+replacement") || strings.Contains(patch.RawDiff, "-base") {
					t.Fatalf("replacement root was ignored: detail=%+v patch=%+v", detail, patch)
				}
			} else if detail.Message != "Original" || len(detail.ParentHashes) != 1 || detail.ParentHashes[0] != parent || detail.Files[0].Status != "modified" || !strings.Contains(patch.RawDiff, "+original") || !strings.Contains(patch.RawDiff, "-base") {
				t.Fatalf("replacement disable control was ignored: detail=%+v patch=%+v", detail, patch)
			}
		})
	}
}

func TestHistorySupportsSHA256ObjectIDs(t *testing.T) {
	repo := t.TempDir()
	runner := NewCommandRunner()
	initialized := runner.RunGit(repo, "init", "--object-format=sha256", "-b", "main")
	if !initialized.Success {
		t.Skip("installed Git does not support SHA-256 repositories")
	}
	actionGit(t, repo, "config", "user.name", "History Test")
	actionGit(t, repo, "config", "user.email", "history@example.com")
	writeActionFile(t, repo, "logic.txt", []byte("before\n"))
	parent := commitHistoryFixture(t, repo, "First")
	writeActionFile(t, repo, "logic.txt", []byte("after\n"))
	head := commitHistoryFixture(t, repo, "Second")
	service := NewGitService()
	detail := service.ShowCommit(repo, head)
	patch := service.DiffCommitFileRaw(repo, head, "logic.txt")
	if len(head) != 64 || detail.HasError || detail.Hash != head || len(detail.ParentHashes) != 1 || detail.ParentHashes[0] != parent || len(detail.Files) != 1 || detail.Files[0].Status != "modified" || patch.HasError || !strings.Contains(patch.RawDiff, "-before") || !strings.Contains(patch.RawDiff, "+after") {
		t.Fatalf("SHA-256 history was not preserved: detail=%+v patch=%+v", detail, patch)
	}
}

func TestHistoryQueriesDoNotFetchPromisedBlobs(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	writeActionFile(t, repo, "logic.txt", []byte("before\n"))
	commitHistoryFixture(t, repo, "Base")
	writeActionFile(t, repo, "logic.txt", []byte("after\n"))
	head := commitHistoryFixture(t, repo, "Changed")
	clone := comparisonPartialClone(t, repo)
	trace := filepath.Join(t.TempDir(), "trace")
	t.Setenv("GIT_TRACE", trace)
	t.Setenv("GIT_ALLOW_PROTOCOL", "file:https:ssh")
	service := NewGitService()
	detail := service.ShowCommit(clone, head)
	if !detail.HasError || len(detail.Files) != 0 {
		t.Fatalf("missing promised objects became a changed-file inventory: %+v", detail)
	}
	patch := service.DiffCommitFileRaw(clone, head, "logic.txt")
	if !patch.HasError || patch.RawDiff != "" {
		t.Fatalf("missing promised objects became a readable patch: %+v", patch)
	}
	assertComparisonNoTransfer(t, trace)
	t.Setenv("GIT_TRACE", "")
	if !strings.Contains(actionGit(t, clone, "rev-list", "--objects", "--all", "--missing=print"), "\n?") {
		t.Fatal("History query hydrated the partial clone")
	}
}

func TestHistoryQueriesDoNotRunCleanFilters(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix clean-filter fixture; runner environment policy has separate portable tests")
	}
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	marker := filepath.Join(t.TempDir(), "ran")
	filter := filepath.Join(t.TempDir(), "clean")
	t.Setenv("IOFABRIK_HISTORY_FILTER_MARKER", marker)
	if err := os.WriteFile(filter, []byte("#!/bin/sh\nprintf clean >> \"$IOFABRIK_HISTORY_FILTER_MARKER\"\ncat\n"), 0700); err != nil {
		t.Fatal(err)
	}
	actionGit(t, repo, "config", "filter.history.clean", filter)
	writeActionFile(t, repo, ".gitattributes", []byte("logic.txt filter=history\n"))
	writeActionFile(t, repo, "logic.txt", []byte("before\n"))
	commitHistoryFixture(t, repo, "Base")
	writeActionFile(t, repo, "logic.txt", []byte("after\n"))
	head := commitHistoryFixture(t, repo, "Changed")
	if err := os.Remove(marker); err != nil {
		t.Fatal(err)
	}
	service := NewGitService()
	detail := service.ShowCommit(repo, head)
	patch := service.DiffCommitFileRaw(repo, head, "logic.txt")
	if detail.HasError || patch.HasError || !strings.Contains(patch.RawDiff, "+after") {
		t.Fatalf("saved text should remain readable: detail=%+v patch=%+v", detail, patch)
	}
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatalf("History executed a clean filter: %v", err)
	}
}

func TestHistoryGitBoundsSubprocessStreams(t *testing.T) {
	const limit = 32
	for _, stream := range []string{"stdout", "stderr"} {
		for _, size := range []int{limit, limit + 1} {
			name := stream + "/at-limit"
			if size > limit {
				name = stream + "/overflow"
			}
			t.Run(name, func(t *testing.T) {
				payload := strings.Repeat("x", size)
				command := "!printf '%s' '" + payload + "'"
				if stream == "stderr" {
					command += " >&2"
				}
				service := NewGitService()
				ctx, cancel := context.WithTimeout(context.Background(), service.runner.Timeout)
				defer cancel()
				// Git's shell is available on Windows too. This exercises the
				// os/exec stream-copy path with a real command and tiny output.
				result := service.historyGitLimited(ctx, t.TempDir(), limit, "-c", "alias.history-bound="+command, "history-bound")
				output := result.Stdout
				if stream == "stderr" {
					output = result.Stderr
				}
				if size > limit {
					if result.Success || result.Error == "" || len(output) > limit {
						t.Fatalf("subprocess exceeded its output bound: success=%v bytes=%d error=%q", result.Success, len(output), result.Error)
					}
				} else if !result.Success || output != payload {
					t.Fatalf("bounded subprocess output changed: %+v", result)
				}
			})
		}
	}
}
