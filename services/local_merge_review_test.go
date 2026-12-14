package services

import (
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLocalMergeReviewSavesVerifiedWholeBranch(t *testing.T) {
	service := newTestIntegrationService(t)
	repo := newFeatureBranchRepo(t)
	baseText := "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\n"
	commitFileAt(t, repo, "changes.L5X", baseText, "common file")
	runGitCmd(t, repo, "branch", "-f", "main", "HEAD")
	runGitCmd(t, repo, "branch", "release", "HEAD")
	base := revParse(t, repo, "HEAD")
	runGitCmd(t, repo, "switch", "main")
	commitFileAt(t, repo, "changes.L5X", strings.Replace(baseText, "one", "target", 1), "target disjoint edit")
	commitFileAt(t, repo, "shared.txt", "target conflict\n", "target conflict")
	mainTip := revParse(t, repo, "main")
	runGitCmd(t, repo, "update-ref", "refs/remotes/origin/main", mainTip)
	runGitCmd(t, repo, "switch", "feature")
	commitFileAt(t, repo, "changes.L5X", strings.Replace(baseText, "nine", "source", 1), "source disjoint edit")
	commitFileAt(t, repo, "shared.txt", "source conflict\n", "source conflict")
	featureTip := revParse(t, repo, "HEAD")

	review := service.PrepareLocalMergeReview(repo, "feature", "main")
	if review.Status.State != "ready" || len(review.Files) != 2 || review.TargetRevision != mainTip || review.SourceRevision != featureTip {
		t.Fatalf("unexpected review: %+v", review)
	}
	clean, conflict := review.Files[0], review.Files[1]
	if clean.Path != "changes.L5X" || clean.Conflicted || clean.Merged == nil ||
		conflict.Path != "shared.txt" || !conflict.Conflicted || conflict.Merged != nil || conflict.Base.Ref != base {
		t.Fatalf("unexpected captured files: %+v", review.Files)
	}
	capture := NewGitService().CaptureFileComparison(t.Context(), repo, FileComparisonRequest{
		Kind: "local-merge", Path: clean.Path, OldRef: clean.Current.Ref, NewRef: clean.Merged.Ref,
	})
	if capture.HasError || capture.NewRevision.Content != strings.NewReplacer("one", "target", "nine", "source").Replace(baseText) {
		t.Fatalf("computed pair did not capture both sides of the clean edit: %+v", capture)
	}
	release := service.PrepareLocalMergeReview(repo, "feature", "release")
	if release.Status.State != "ready" || release.ID == review.ID || release.Files[1].Conflicted {
		t.Fatalf("release inherited main's conflict: %+v", release)
	}
	if got := strings.TrimSpace(runGitOutput(t, repo, "status", "--porcelain")); got != "" ||
		revParse(t, repo, "HEAD") != featureTip || revParse(t, repo, "main") != mainTip {
		t.Fatalf("preparation changed the worktree or branch tips: %q", got)
	}
	if result := service.ApplyLocalMergeReview(repo, review.ID, nil); result.Reason != "choices_invalid" {
		t.Fatalf("applied without a choice: %+v", result)
	}
	input := []LocalMergeChoice{{Path: conflict.Path, Side: "incoming"}}
	results := make(chan LocalMergeReviewStatus, 2)
	for range 2 {
		go func() { results <- service.ApplyLocalMergeReview(repo, review.ID, input) }()
	}
	first, second := <-results, <-results
	if first.State != "applied" || first.ResultRevision == "" || second != first {
		t.Fatalf("duplicate submit did not return the same result: %+v %+v", first, second)
	}
	if parents := strings.Fields(runGitOutput(t, repo, "rev-list", "--parents", "-1", "main")); len(parents) != 2 ||
		parents[0] != first.ResultRevision || parents[1] != mainTip {
		t.Fatalf("expected one squash commit on main: %v", parents)
	}
	if got := runGitOutput(t, repo, "show", "main:shared.txt"); got != "source conflict\n" {
		t.Fatalf("squash did not keep the exact version: %q", got)
	}
	if revParse(t, repo, "HEAD") != featureTip || revParse(t, repo, "release") != base ||
		revParse(t, repo, "refs/remotes/origin/main") != mainTip || localMergeHead(service.git, repo) != "refs/heads/feature" {
		t.Fatal("merge changed the source, another target, or the remote tracking branch")
	}
	if sessions, err := service.store.list(); err != nil || len(sessions) != 0 ||
		newTestIntegrationService(t).GetLocalMergeReviewStatus(repo, review.ID).Reason != "expired" {
		t.Fatalf("local review persisted into the recovery store: %v %v", sessions, err)
	}
}

func TestLocalMergeReviewRechecksCheckoutAndBothRefs(t *testing.T) {
	service := newTestIntegrationService(t)
	repo := newFeatureBranchRepo(t)
	commitFileAt(t, repo, "feature.txt", "saved feature\n", "feature edit")
	source := revParse(t, repo, "HEAD")

	if got := service.PrepareLocalMergeReview(repo, "main", "feature"); got.Status.Reason != "checkout_changed" {
		t.Fatalf("prepared against a different checkout: %+v", got)
	}
	review := service.PrepareLocalMergeReview(repo, "feature", "main")
	if review.Status.State != "ready" {
		t.Fatalf("prepare: %+v", review.Status)
	}
	writeWorkingFile(t, repo, "shared.txt", "unsaved\n")
	runGitCmd(t, repo, "add", "shared.txt")
	indexBefore := runGitOutput(t, repo, "ls-files", "--stage")
	dirtyReview := service.PrepareLocalMergeReview(repo, "feature", "main")
	if dirtyReview.Status.Reason != "dirty" || len(dirtyReview.Files) == 0 ||
		runGitOutput(t, repo, "ls-files", "--stage") != indexBefore {
		t.Fatalf("dirty review was unavailable or modified the index: %+v", dirtyReview)
	}
	review = dirtyReview
	if result := service.ApplyLocalMergeReview(repo, review.ID, nil); result.Reason != "dirty" {
		t.Fatalf("dirty checkout did not protect apply: %+v", result)
	}
	contents, err := os.ReadFile(filepath.Join(repo, "shared.txt"))
	if err != nil || string(contents) != "unsaved\n" {
		t.Fatalf("changed file was disturbed: %q %v", contents, err)
	}
	runGitCmd(t, repo, "restore", "--source=HEAD", "--staged", "--worktree", "shared.txt")
	runGitCmd(t, repo, "switch", "-c", "same-revision")
	if result := service.ApplyLocalMergeReview(repo, review.ID, nil); result.Reason != "checkout_changed" {
		t.Fatalf("another branch at the same revision was accepted: %+v", result)
	}
	runGitCmd(t, repo, "switch", "feature")
	otherCopy := filepath.Join(t.TempDir(), "target worktree")
	runGitCmd(t, repo, "worktree", "add", otherCopy, "main")
	if result := service.ApplyLocalMergeReview(repo, review.ID, nil); result.Reason != "target_open_elsewhere" {
		t.Fatalf("occupied target was accepted: %+v", result)
	}
	commitFileAt(t, otherCopy, "main.txt", "moved target\n", "target edit")
	target := revParse(t, otherCopy, "HEAD")
	runGitCmd(t, repo, "worktree", "remove", otherCopy)
	if result := service.ApplyLocalMergeReview(repo, review.ID, nil); result.Reason != "refs_changed" {
		t.Fatalf("moved target was accepted: %+v", result)
	}
	refresh := service.PrepareLocalMergeReview(repo, "feature", "main")
	if refresh.TargetRevision != target || refresh.SourceRevision != source || refresh.Status.State != "ready" {
		t.Fatalf("did not capture the moved target: %+v", refresh)
	}
	if status := service.GetLocalMergeReviewStatus(repo, review.ID); status.Reason != "expired" {
		t.Fatalf("superseded review still held evidence: %+v", status)
	}
	commitFileAt(t, repo, "feature.txt", "new source\n", "source moved")
	if result := service.ApplyLocalMergeReview(repo, refresh.ID, nil); result.Reason != "refs_changed" {
		t.Fatalf("moved source was accepted: %+v", result)
	}
}

func TestLocalMergeReviewUsesBuiltInDriver(t *testing.T) {
	service := newTestIntegrationService(t)
	repo := newFeatureBranchRepo(t)
	commitFileAt(t, repo, ".gitattributes", "shared.txt merge=custom\n", "merge attributes")
	runGitCmd(t, repo, "branch", "-f", "main", "HEAD")
	runGitCmd(t, repo, "switch", "main")
	commitFileAt(t, repo, "shared.txt", "target\n", "target edit")
	runGitCmd(t, repo, "switch", "feature")
	commitFileAt(t, repo, "shared.txt", "source\n", "source edit")
	runGitCmd(t, repo, "config", "merge.custom.driver", "echo invoked >custom-merge-ran")
	runGitCmd(t, repo, "config", "merge.renormalize", "true")
	review := service.PrepareLocalMergeReview(repo, "feature", "main")
	if review.Status.State != "ready" || len(review.Files) != 1 || !review.Files[0].Conflicted {
		t.Fatalf("external merge driver overrode the fixed strategy: %+v", review)
	}
	if _, err := os.Stat(filepath.Join(repo, "custom-merge-ran")); !os.IsNotExist(err) {
		t.Fatalf("the merge driver may have run in the active worktree: %v", err)
	}
}

func TestLocalMergeReviewUsesCapturedTargetAttributes(t *testing.T) {
	service := newTestIntegrationService(t)
	repo := newFeatureBranchRepo(t)
	runGitCmd(t, repo, "switch", "main")
	commitFileAt(t, repo, "shared.txt", "target\n", "target edit")
	runGitCmd(t, repo, "switch", "feature")
	commitFileAt(t, repo, "shared.txt", "source\n", "source edit")
	writeWorkingFile(t, repo, ".gitattributes", "shared.txt merge=union\n")
	unstaged := service.PrepareLocalMergeReview(repo, "feature", "main")
	runGitCmd(t, repo, "add", ".gitattributes")
	staged := service.PrepareLocalMergeReview(repo, "feature", "main")
	for _, review := range []LocalMergeReview{unstaged, staged} {
		if review.Status.Reason != "dirty" || len(review.Files) != 1 || !review.Files[0].Conflicted {
			t.Fatalf("unsaved attributes altered the prepared merge: %+v", review)
		}
	}
	runGitCmd(t, repo, "restore", "--staged", ".gitattributes")
	if err := os.Remove(filepath.Join(repo, ".gitattributes")); err != nil {
		t.Fatal(err)
	}
	if result := service.ApplyLocalMergeReview(repo, staged.ID, nil); result.Reason != "choices_invalid" {
		t.Fatalf("discarding unsaved attributes bypassed a required conflict choice: %+v", result)
	}
	runGitCmd(t, repo, "switch", "main")
	commitFileAt(t, repo, ".gitattributes", "shared.txt merge=union\n", "saved target attributes")
	runGitCmd(t, repo, "switch", "feature")
	saved := service.PrepareLocalMergeReview(repo, "feature", "main")
	if saved.Status.State != "ready" || len(saved.Files) != 1 || saved.Files[0].Conflicted {
		t.Fatalf("merge did not honor the saved target's built-in attributes: %+v", saved)
	}
}

func TestLocalMergeReviewRefusesSymbolicBranches(t *testing.T) {
	service := newTestIntegrationService(t)
	repo := newFeatureBranchRepo(t)
	commitFileAt(t, repo, "feature.txt", "source edit\n", "source edit")
	target := revParse(t, repo, "main")
	runGitCmd(t, repo, "update-ref", "refs/remotes/origin/main", target)
	review := service.PrepareLocalMergeReview(repo, "feature", "main")
	if review.Status.State != "ready" {
		t.Fatalf("prepare: %+v", review.Status)
	}
	runGitCmd(t, repo, "symbolic-ref", "refs/heads/main", "refs/remotes/origin/main")
	if got := service.ApplyLocalMergeReview(repo, review.ID, nil); got.Reason != "refs_changed" {
		t.Fatalf("apply accepted a symbolic target: %+v", got)
	}
	if got := service.PrepareLocalMergeReview(repo, "feature", "main"); got.Status.Reason != "refs_changed" {
		t.Fatalf("preparation accepted a symbolic target: %+v", got)
	}
	if got := revParse(t, repo, "refs/remotes/origin/main"); got != target {
		t.Fatalf("remote-tracking ref advanced: %s", got)
	}
	if got := strings.TrimSpace(runGitOutput(t, repo, "symbolic-ref", "refs/heads/main")); got != "refs/remotes/origin/main" {
		t.Fatalf("symbolic target was overwritten: %s", got)
	}
	runGitCmd(t, repo, "branch", "release", target)
	runGitCmd(t, repo, "symbolic-ref", "refs/heads/alias", "refs/heads/feature")
	runGitCmd(t, repo, "symbolic-ref", "HEAD", "refs/heads/alias")
	if got := service.PrepareLocalMergeReview(repo, "alias", "release"); got.Status.Reason != "refs_changed" {
		t.Fatalf("preparation accepted a symbolic source: %+v", got)
	}
}

func TestLocalMergeReviewRecognizesUntouchedLFSPayload(t *testing.T) {
	service := newTestIntegrationService(t)
	repo := newFeatureBranchRepo(t)
	payload := strings.Repeat("saved ACD data\x00", 100)
	pointer := fmt.Sprintf("version https://git-lfs.github.com/spec/v1\noid sha256:%x\nsize %d\n", sha256.Sum256([]byte(payload)), len(payload))
	commitFileAt(t, repo, ".gitattributes", "*.ACD filter=lfs -text\n", "LFS attributes")
	commitFileAt(t, repo, "project.ACD", pointer, "saved LFS pointer")
	writeWorkingFile(t, repo, "project.ACD", payload)
	review := service.PrepareLocalMergeReview(repo, "feature", "main")
	if review.Status.State != "ready" {
		t.Fatalf("matching unstaged LFS payload blocked the merge: %+v", review.Status)
	}
	writeWorkingFile(t, repo, "project.ACD", "different file")
	if got := service.ApplyLocalMergeReview(repo, review.ID, nil); got.Reason != "dirty" {
		t.Fatalf("a changed LFS payload was treated as clean: %+v", got)
	}
	writeWorkingFile(t, repo, "project.ACD", payload)
	writeWorkingFile(t, repo, "unsaved.txt", "not tracked")
	if got := service.ApplyLocalMergeReview(repo, review.ID, nil); got.Reason != "dirty" {
		t.Fatalf("untracked work was treated as clean: %+v", got)
	}
}

func TestLocalMergeReviewUsesOriginalRenamePathsAndSkipsEmptyResult(t *testing.T) {
	service := newTestIntegrationService(t)
	repo := newFeatureBranchRepo(t)
	text := strings.Repeat("original content\n", 30)
	commitFileAt(t, repo, "before.txt", text, "rename base")
	runGitCmd(t, repo, "branch", "-f", "main", "HEAD")
	runGitCmd(t, repo, "mv", "before.txt", "incoming.txt")
	runGitCmd(t, repo, "commit", "-m", "source renamed")
	runGitCmd(t, repo, "switch", "main")
	runGitCmd(t, repo, "mv", "before.txt", "current.txt")
	runGitCmd(t, repo, "commit", "-m", "target renamed")
	target := revParse(t, repo, "main")
	runGitCmd(t, repo, "switch", "feature")

	review := service.PrepareLocalMergeReview(repo, "feature", "main")
	if review.Status.State != "ready" || len(review.Files) != 1 {
		t.Fatalf("expected one rename conflict: %+v", review)
	}
	file := review.Files[0]
	if !file.Conflicted || file.Base.Path != "before.txt" || file.Current.Path != "current.txt" || file.Incoming.Path != "incoming.txt" {
		t.Fatalf("rename sides did not retain original paths: %+v", file)
	}
	result := service.ApplyLocalMergeReview(repo, review.ID, []LocalMergeChoice{{Path: file.Path, Side: "current"}})
	if result.State != "noop" || revParse(t, repo, "main") != target {
		t.Fatalf("choosing the exact target tree should skip an empty commit: %+v", result)
	}
	review = service.PrepareLocalMergeReview(repo, "feature", "main")
	result = service.ApplyLocalMergeReview(repo, review.ID, []LocalMergeChoice{{Path: review.Files[0].Path, Side: "incoming"}})
	if result.State != "applied" || runGitOutput(t, repo, "ls-tree", "--name-only", "main") != "incoming.txt\nshared.txt\n" {
		t.Fatalf("whole-file rename kept the wrong paths: %+v", result)
	}
}

func TestLocalMergeReviewCanKeepADeletionAndBinaryVersion(t *testing.T) {
	service := newTestIntegrationService(t)
	repo := newFeatureBranchRepo(t)
	runGitCmd(t, repo, "switch", "main")
	commitFileAt(t, repo, "shared.txt", "target modified\n", "target edit")
	commitFileAt(t, repo, "same.bin", "target\x00data", "target binary")
	runGitCmd(t, repo, "switch", "feature")
	runGitCmd(t, repo, "rm", "shared.txt")
	runGitCmd(t, repo, "commit", "-m", "source deleted shared file")
	commitFileAt(t, repo, "same.bin", "source\x00data", "source binary")
	review := service.PrepareLocalMergeReview(repo, "feature", "main")
	if review.Status.State != "ready" || len(review.Files) != 2 {
		t.Fatalf("expected binary add/add and modify/delete: %+v", review)
	}
	binary, deleted := review.Files[0], review.Files[1]
	if binary.Path != "same.bin" || !binary.Conflicted || binary.Base.State != "absent" ||
		binary.Current.State != "present" || binary.Incoming.State != "present" {
		t.Fatalf("binary versions or absent base were lost: %+v", binary)
	}
	if deleted.Path != "shared.txt" || !deleted.Conflicted || deleted.Incoming.State != "absent" ||
		deleted.Incoming.Ref != review.SourceRevision {
		t.Fatalf("the deletion was not verified: %+v", deleted)
	}
	result := service.ApplyLocalMergeReview(repo, review.ID, []LocalMergeChoice{
		{Path: binary.Path, Side: "incoming"},
		{Path: deleted.Path, Side: "incoming"},
	})
	if result.State != "applied" || runGitOutput(t, repo, "ls-tree", "--name-only", "main") != "same.bin\n" ||
		runGitOutput(t, repo, "show", "main:same.bin") != "source\x00data" {
		t.Fatalf("wrong binary or deleted file result: %+v", result)
	}
}

func TestLocalMergeReviewCapturesPreparedACDTree(t *testing.T) {
	service := newTestIntegrationService(t)
	repo, preview := acdComparisonFixture(t)
	runGitCmd(t, repo, "branch", "-M", "main")
	runGitCmd(t, repo, "switch", "-c", "feature")
	updateACDComparisonFixture(t, repo, preview, "new")
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "saved ACD and preview")
	review := service.PrepareLocalMergeReview(repo, "feature", "main")
	if review.Status.State != "ready" {
		t.Fatalf("prepare: %+v", review.Status)
	}
	for _, file := range review.Files {
		if file.Path != browseACD || file.Merged == nil {
			continue
		}
		capture := captureACDContract(t, t.Context(), NewGitService(), repo, FileComparisonRequest{
			Kind: "local-merge", Path: file.Path, OldRef: file.Current.Ref, NewRef: file.Merged.Ref,
		})
		if capture.HasError || capture.OldRevision.Status != ACDPreviewVerified || capture.NewRevision.Status != ACDPreviewVerified ||
			capture.NewRevision.Revision != file.Merged.Ref {
			t.Fatalf("expected a verified ACD capture at the prepared tree: %+v", capture)
		}
		assertACDRevisionBytes(t, capture.NewRevision, acdFixtureBytes(t, preview))
		return
	}
	t.Fatalf("ACD file omitted from review: %+v", review)
}
