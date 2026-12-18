package services

import (
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func localReviewBytes(t *testing.T, repo string, paths ...string) string {
	t.Helper()
	var snapshot strings.Builder
	for _, path := range paths {
		data, err := os.ReadFile(filepath.Join(repo, path))
		if err != nil {
			t.Fatal(err)
		}
		fmt.Fprintf(&snapshot, "%d:%s", len(data), data)
	}
	return snapshot.String()
}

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
	remote := filepath.Join(t.TempDir(), "origin.git")
	runGitCmd(t, repo, "clone", "--bare", "--no-local", repo, remote)
	runGitCmd(t, repo, "remote", "add", "origin", remote)
	runGitCmd(t, repo, "branch", "--set-upstream-to=origin/main", "main")
	remoteRefs := runGitOutput(t, remote, "for-each-ref")
	checkout := func() string {
		return localReviewBytes(t, repo, ".git/HEAD", ".git/index", "shared.txt", "changes.L5X")
	}
	before := checkout()
	trace := filepath.Join(t.TempDir(), "merge.jsonl")
	t.Setenv("GIT_TRACE2_EVENT", trace)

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
	if got := runGitOutput(t, repo, "--no-optional-locks", "status", "--porcelain"); got != "" || checkout() != before ||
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
		revParse(t, repo, "refs/remotes/origin/main") != mainTip || localMergeHead(service.git, repo) != "refs/heads/feature" ||
		checkout() != before || runGitOutput(t, remote, "for-each-ref") != remoteRefs {
		t.Fatal("merge changed the source, another target, or the remote tracking branch")
	}
	events, err := os.ReadFile(trace)
	if err != nil || !strings.Contains(string(events), `"name":"merge-tree"`) ||
		strings.Count(string(events), `"name":"commit-tree"`) != 1 ||
		strings.Contains(string(events), `"name":"push"`) || strings.Contains(string(events), `"name":"fetch"`) {
		t.Fatalf("expected isolated review, one local save and no branch exchange: %v", err)
	}
	if sessions, err := service.store.list(); err != nil || len(sessions) != 0 ||
		newTestIntegrationService(t).GetLocalMergeReviewStatus(repo, review.ID).Reason != "expired" {
		t.Fatalf("local review persisted into the recovery store: %v %v", sessions, err)
	}
}

func TestLocalMergeReviewProtectsSavedSyncResult(t *testing.T) {
	service := newTestIntegrationService(t)
	repo := newFeatureBranchRepo(t)
	commitFileAt(t, repo, "feature.txt", "feature\n", "new work")
	target := revParse(t, repo, "main")
	review := service.PrepareLocalMergeReview(repo, "feature", "main")
	if review.Status.State != "ready" {
		t.Fatal(review.Status)
	}

	// A Sync can reserve the common repository after this review opened.
	id, err := newIntegrationSessionID()
	if err != nil {
		t.Fatal(err)
	}
	session := integrationSession{
		SessionID: id, RepositoryCommonDir: repositoryLockKey(service.git, repo), OpenProjectPath: repo,
		UpdateKind: integrationUpdateKindDefaultSync, State: integrationStateUpdated,
		SourceRef: "refs/heads/main", FeatureOIDAfterMerge: target, WorktreeID: reviewWorktreeID(service.git, repo),
	}
	if err := service.store.save(session); err != nil {
		t.Fatal(err)
	}
	before := localReviewBytes(t, repo, ".git/HEAD", ".git/index", "feature.txt")
	status := service.GetLocalMergeReviewStatus(repo, review.ID)
	result := service.ApplyLocalMergeReview(repo, review.ID, nil)
	if status.Reason != "operation_in_progress" || result.Reason != status.Reason {
		t.Fatalf("saved Sync result was not protected: status=%+v apply=%+v", status, result)
	}
	if revParse(t, repo, "main") != target || !service.GetSessionState(id).Active ||
		before != localReviewBytes(t, repo, ".git/HEAD", ".git/index", "feature.txt") {
		t.Fatal("merge changed the project or invalidated Continue Sync")
	}
	if result := service.CancelSession(id, "saved"); !result.Success {
		t.Fatal(result)
	}
	if result := service.ApplyLocalMergeReview(repo, review.ID, nil); result.State != "applied" {
		t.Fatalf("completed Sync still blocks the merge: %+v", result)
	}
}

func TestLocalMergeReviewChecksHiddenEditsWithoutChangingIndex(t *testing.T) {
	for _, flag := range []string{"--assume-unchanged", "--skip-worktree"} {
		t.Run(flag, func(t *testing.T) {
			repo := newFeatureBranchRepo(t)
			service := newTestIntegrationService(t)
			commitFileAt(t, repo, "file.txt", "saved\n", "new work")
			runGitCmd(t, repo, "update-index", flag, "file.txt")
			before := localReviewBytes(t, repo, ".git/index", ".git/HEAD")
			review := service.PrepareLocalMergeReview(repo, "feature", "main")
			if review.Status.State != "ready" {
				t.Fatalf("clean file blocked: %+v", review.Status)
			}
			if flag == "--skip-worktree" {
				if err := os.Remove(filepath.Join(repo, "file.txt")); err != nil {
					t.Fatal(err)
				}
				if status := service.GetLocalMergeReviewStatus(repo, review.ID); status.State != "ready" {
					t.Fatalf("intentionally absent file blocked: %+v", status)
				}
			}
			writeWorkingFile(t, repo, "file.txt", "unsaved\n")
			modified := localReviewBytes(t, repo, "file.txt")
			if status := service.GetLocalMergeReviewStatus(repo, review.ID); status.Reason != "dirty" {
				t.Fatalf("missed hidden edit: %+v", status)
			}
			if result := service.ApplyLocalMergeReview(repo, review.ID, nil); result.Reason != "dirty" {
				t.Fatalf("applied with hidden edit: %+v", result)
			}
			if before != localReviewBytes(t, repo, ".git/index", ".git/HEAD") || revParse(t, repo, "main") != review.TargetRevision ||
				localReviewBytes(t, repo, "file.txt") != modified {
				t.Fatal("checking hidden files changed the project")
			}
		})
	}
}

func TestLocalMergeReviewProtectsInterruptedMerge(t *testing.T) {
	service := newTestIntegrationService(t)
	repo := newFeatureBranchRepo(t)
	runGitCmd(t, repo, "switch", "main")
	target := commitFileAt(t, repo, "shared.txt", "target\n", "target edit")
	runGitCmd(t, repo, "switch", "feature")
	source := commitFileAt(t, repo, "shared.txt", "source\n", "source edit")
	review := service.PrepareLocalMergeReview(repo, "feature", "main")
	if review.Status.State != "ready" {
		t.Fatal(review.Status)
	}
	if _, err := runGitAllowFail(t, repo, "merge", "--no-commit", "main"); err == nil {
		t.Fatal("expected a live conflict")
	}
	// Even after the last choice is staged, the active merge owns this checkout.
	writeWorkingFile(t, repo, "shared.txt", "saved decision\n")
	runGitCmd(t, repo, "add", "shared.txt")
	state := func() string {
		return localReviewBytes(t, repo, ".git/HEAD", ".git/index", ".git/MERGE_HEAD", ".git/MERGE_MSG", "shared.txt")
	}
	before := state()
	result := service.ApplyLocalMergeReview(repo, review.ID, []LocalMergeChoice{{Path: "shared.txt", Side: "incoming"}})
	refresh := service.PrepareLocalMergeReview(repo, "feature", "main")
	if result.Reason != "operation_in_progress" || refresh.Status.Reason != "operation_in_progress" ||
		state() != before || revParse(t, repo, "HEAD") != source || revParse(t, repo, "main") != target {
		t.Fatalf("interrupted merge lost ownership: %+v %+v", result, refresh.Status)
	}
}

func TestLocalMergeReviewRejectsReplacementCheckout(t *testing.T) {
	service := newTestIntegrationService(t)
	repo := newFeatureBranchRepo(t)
	commitFileAt(t, repo, "feature.txt", "saved feature\n", "feature edit")
	review := service.PrepareLocalMergeReview(repo, "feature", "main")
	if review.Status.State != "ready" {
		t.Fatal(review.Status)
	}

	// A replacement can have the same path, branch names, tips and objects.
	original := repo + "-original"
	if err := os.Rename(repo, original); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(original) })
	if err := os.CopyFS(repo, os.DirFS(original)); err != nil {
		t.Fatal(err)
	}
	status := service.GetLocalMergeReviewStatus(repo, review.ID)
	applied := service.ApplyLocalMergeReview(repo, review.ID, nil)
	if status.State != "stale" || applied.State != "stale" || revParse(t, repo, "main") != review.TargetRevision {
		t.Fatalf("replacement accepted old review: status=%+v apply=%+v", status, applied)
	}
	fresh := service.PrepareLocalMergeReview(repo, "feature", "main")
	if fresh.Status.State != "ready" || review.WorktreeID == "" || fresh.WorktreeID == "" || fresh.WorktreeID == review.WorktreeID {
		t.Fatal("replacement checkout did not get a distinct identity")
	}
	if next := service.PrepareLocalMergeReview(repo, "feature", "main"); next.WorktreeID != fresh.WorktreeID {
		t.Fatal("ordinary refresh lost the working copy identity")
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
	if got := service.ApplyLocalMergeReview(repo, review.ID, nil); got.State != "stale" || got.Reason != "dirty" {
		t.Fatalf("reused a review after an outside edit: %+v", got)
	}
	review = service.PrepareLocalMergeReview(repo, "feature", "main")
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

func TestLocalMergeReviewBlocksTargetReservedByDetachedWorktree(t *testing.T) {
	service := newTestIntegrationService(t)
	repo := newFeatureBranchRepo(t)
	for _, line := range []string{"one", "two", "three"} {
		commitFileAt(t, repo, "shared.txt", line+"\n", line)
	}
	runGitCmd(t, repo, "branch", "-f", "main", "HEAD")
	commitFileAt(t, repo, "new.txt", "incoming\n", "change")
	review := service.PrepareLocalMergeReview(repo, "feature", "main")
	if review.Status.State != "ready" {
		t.Fatalf("prepare: %+v", review.Status)
	}
	other := filepath.Join(t.TempDir(), "other copy")
	runGitCmd(t, repo, "worktree", "add", other, "main")
	runGitCmd(t, other, "bisect", "start", "HEAD", "HEAD~3")
	if err := os.Rename(other, other+"-offline"); err != nil {
		t.Fatal(err)
	}
	if got := service.ApplyLocalMergeReview(repo, review.ID, nil); got.Reason != "target_open_elsewhere" ||
		revParse(t, repo, "main") != review.TargetRevision {
		t.Fatalf("a detached operation owns main: %+v", got)
	}
	if err := os.Rename(other+"-offline", other); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, other, "bisect", "reset")
	runGitCmd(t, other, "switch", "--detach")
	if err := os.Rename(other, other+"-offline"); err != nil {
		t.Fatal(err)
	}
	if got := service.ApplyLocalMergeReview(repo, review.ID, nil); got.State != "applied" {
		t.Fatalf("an ordinary detached copy must not reserve main: %+v", got)
	}
}

func TestLocalMergeReviewRejectsMissingMergedBlob(t *testing.T) {
	service := newTestIntegrationService(t)
	repo := newFeatureBranchRepo(t)
	base := "first\none\ntwo\nthree\nfour\nfive\nsix\nseven\nlast\n"
	commitFileAt(t, repo, "shared.txt", base, "base file")
	runGitCmd(t, repo, "branch", "-f", "main", "HEAD")
	commitFileAt(t, repo, "shared.txt", strings.Replace(base, "last", "source", 1), "source edit")
	runGitCmd(t, repo, "switch", "main")
	commitFileAt(t, repo, "shared.txt", strings.Replace(base, "first", "target", 1), "target edit")
	runGitCmd(t, repo, "switch", "feature")
	review := service.PrepareLocalMergeReview(repo, "feature", "main")
	if review.Status.State != "ready" || len(review.Files) != 1 || review.Files[0].Merged == nil {
		t.Fatalf("expected a clean merged file: %+v", review)
	}
	oid := revParse(t, repo, review.Files[0].Merged.Ref+":shared.txt")
	if oid == revParse(t, repo, "main:shared.txt") || oid == revParse(t, repo, "HEAD:shared.txt") {
		t.Fatal("expected a new, unreferenced merge blob")
	}
	if err := os.Remove(filepath.Join(repo, ".git", "objects", oid[:2], oid[2:])); err != nil {
		t.Fatal(err)
	}
	if got := service.ApplyLocalMergeReview(repo, review.ID, nil); got.Reason != "result_unavailable" || revParse(t, repo, "main") != review.TargetRevision {
		t.Fatalf("a missing merged blob must invalidate the review before saving: %+v", got)
	}
}

func TestLocalMergeReviewPrivateIndexSkipsProjectHooks(t *testing.T) {
	service := newTestIntegrationService(t)
	repo := newFeatureBranchRepo(t)
	commitFileAt(t, repo, "shared.txt", "source\n", "source edit")
	runGitCmd(t, repo, "switch", "main")
	commitFileAt(t, repo, "shared.txt", "target\n", "target edit")
	runGitCmd(t, repo, "switch", "feature")
	hooks := t.TempDir()
	if err := os.WriteFile(filepath.Join(hooks, "post-index-change"), []byte("#!/bin/sh\nprintf changed > hook-ran\n"), 0755); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, repo, "config", "core.hooksPath", filepath.ToSlash(hooks))
	review := service.PrepareLocalMergeReview(repo, "feature", "main")
	if review.Status.State != "ready" || len(review.Files) != 1 || !review.Files[0].Conflicted {
		t.Fatalf("expected a conflict: %+v", review)
	}
	result := service.ApplyLocalMergeReview(repo, review.ID, []LocalMergeChoice{{Path: "shared.txt", Side: "incoming"}})
	if _, err := os.Stat(filepath.Join(repo, "hook-ran")); !os.IsNotExist(err) || result.State != "applied" {
		t.Fatalf("scratch index triggered the project's hook: %v, %+v", err, result)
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

func TestLocalMergeReviewRejectsInheritedGitPaths(t *testing.T) {
	repo := newFeatureBranchRepo(t)
	commitFileAt(t, repo, "file.txt", "work\n", "new work")
	other := filepath.Join(t.TempDir(), "other")
	runGitCmd(t, repo, "clone", "--no-local", repo, other)
	runGitCmd(t, other, "branch", "main", "origin/main")
	runGitCmd(t, other, "branch", "only-in-other")
	service := newTestIntegrationService(t)
	review := service.PrepareLocalMergeReview(repo, "feature", "main")
	if review.Status.State != "ready" {
		t.Fatal(review.Status)
	}
	for key, path := range map[string]string{
		"GIT_DIR":        filepath.Join(other, ".git"),
		"GIT_INDEX_FILE": filepath.Join(other, ".git", "index"),
	} {
		t.Run(key, func(t *testing.T) {
			t.Setenv(key, path)
			if branches := service.GetLocalMergeBranches(repo); branches.Error == "" || len(branches.Targets) != 0 {
				t.Fatalf("discovered branches through %s: %+v", key, branches)
			}
			if plan, err := prepareMergeTree(service.git, repo, review.TargetRevision, review.SourceRevision); err == nil || plan != nil {
				t.Fatalf("prepared through %s", key)
			}
			if status := service.GetLocalMergeReviewStatus(repo, review.ID); status.State != "blocked" {
				t.Fatalf("ready through %s: %+v", key, status)
			}
			if result := service.ApplyLocalMergeReview(repo, review.ID, nil); result.State != "blocked" {
				t.Fatalf("applied through %s: %+v", key, result)
			}
		})
	}
	if revParse(t, other, "main") != review.TargetRevision || revParse(t, repo, "main") != review.TargetRevision {
		t.Fatal("merge moved a target through inherited Git paths")
	}
}

func wrapLocalMergeGit(t *testing.T, script string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the Git wrapper uses a POSIX shell")
	}
	t.Setenv("MERGE_REVIEW_GIT", GitPath())
	wrapper := filepath.Join(t.TempDir(), "git")
	if err := os.WriteFile(wrapper, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	resolveMu.Lock()
	resolvedGit = wrapper
	resolveMu.Unlock()
	t.Cleanup(RefreshCLIPaths)
}

func TestLocalMergeReviewRechecksCheckoutAfterValidatingResult(t *testing.T) {
	for _, tc := range []struct {
		at, branch string
		linked     bool
	}{
		{"worktree list", "other", false},
		{"update-ref", "main", false},
		{"update-ref", "other", false},
		{"update-ref", "main", true},
	} {
		t.Run(fmt.Sprintf("%s/%s/linked=%t", tc.at, tc.branch, tc.linked), func(t *testing.T) {
			service := newTestIntegrationService(t)
			repo := newFeatureBranchRepo(t)
			commitFileAt(t, repo, "shared.txt", "saved\n", "change")
			runGitCmd(t, repo, "branch", "other", "HEAD")
			checkout, reason := repo, "checkout_changed"
			if tc.linked {
				checkout, reason = filepath.Join(t.TempDir(), "other copy"), "target_open_elsewhere"
				runGitCmd(t, repo, "worktree", "add", checkout, "other")
			}
			review := service.PrepareLocalMergeReview(repo, "feature", "main")
			if review.Status.State != "ready" {
				t.Fatalf("prepare: %+v", review.Status)
			}
			t.Setenv("MERGE_REVIEW_MARKER", filepath.Join(t.TempDir(), "created"))
			t.Setenv("MERGE_REVIEW_AT", tc.at)
			t.Setenv("MERGE_REVIEW_BRANCH", tc.branch)
			t.Setenv("MERGE_REVIEW_CHECKOUT", checkout)
			// Switch after commit-tree, including just before update-ref starts.
			// "other" keeps both reviewed tips and all working files unchanged.
			wrapLocalMergeGit(t, `#!/bin/sh
if [ "$1" = commit-tree ]; then touch "$MERGE_REVIEW_MARKER"; fi
if [ -f "$MERGE_REVIEW_MARKER" ] && { [ "$1" = "$MERGE_REVIEW_AT" ] || [ "$1 $2" = "$MERGE_REVIEW_AT" ]; }; then
  "$MERGE_REVIEW_GIT" -C "$MERGE_REVIEW_CHECKOUT" switch "$MERGE_REVIEW_BRANCH" </dev/null || exit 1
fi
exec "$MERGE_REVIEW_GIT" "$@"
`)
			got := service.ApplyLocalMergeReview(repo, review.ID, nil)
			if got.Reason != reason || revParse(t, repo, "main") != review.TargetRevision ||
				localMergeHead(service.git, checkout) != "refs/heads/"+tc.branch || runGitOutput(t, checkout, "status", "--porcelain") != "" {
				t.Fatalf("checkout moved during final validation: %+v", got)
			}
		})
	}
}

func TestLocalMergeReviewReconcilesUncertainRefUpdate(t *testing.T) {
	for _, phase := range []string{"before", "after"} {
		t.Run(phase, func(t *testing.T) {
			service := newTestIntegrationService(t)
			repo := newFeatureBranchRepo(t)
			commitFileAt(t, repo, "shared.txt", "saved\n", "change")
			review := service.PrepareLocalMergeReview(repo, "feature", "main")
			if review.Status.State != "ready" {
				t.Fatal(review.Status)
			}
			t.Setenv("MERGE_REVIEW_FAIL", phase)
			wrapLocalMergeGit(t, `#!/bin/sh
if [ "$1" = update-ref ]; then
  if [ "$MERGE_REVIEW_FAIL" = after ]; then "$MERGE_REVIEW_GIT" "$@"; fi
  exit 1
fi
exec "$MERGE_REVIEW_GIT" "$@"
`)
			got := service.ApplyLocalMergeReview(repo, review.ID, nil)
			if phase == "before" {
				if got.Reason != "ref_locked" || revParse(t, repo, "main") != review.TargetRevision {
					t.Fatalf("early failure was treated as a save: %+v", got)
				}
				return
			}
			if got.State != "applied" || got.ResultRevision != revParse(t, repo, "main") ||
				revParse(t, repo, "main^") != review.TargetRevision || service.GetLocalMergeReviewStatus(repo, review.ID) != got ||
				service.ApplyLocalMergeReview(repo, review.ID, nil) != got {
				t.Fatalf("lost the completed squash after Git returned an error: %+v", got)
			}
		})
	}
}

func TestLocalMergeReviewPollingPreservesPreviewJobs(t *testing.T) {
	state := t.TempDir()
	previous := previewStateDirectory
	previewStateDirectory = func() string { return state }
	t.Cleanup(func() { previewStateDirectory = previous })
	service := newTestIntegrationService(t)
	repo := newFeatureBranchRepo(t)
	commitFileAt(t, repo, "shared.txt", "saved\n", "change")
	common, err := gitCommonDirPath(service.git, repo)
	if err != nil {
		t.Fatal(err)
	}
	before, err := previewMutationID(common)
	if err != nil {
		t.Fatal(err)
	}
	review := service.PrepareLocalMergeReview(repo, "feature", "main")
	if got := service.GetLocalMergeReviewStatus(repo, review.ID); got.State != "ready" {
		t.Fatalf("poll: %+v", got)
	}
	if after, err := previewMutationID(common); err != nil || after != before {
		t.Fatalf("read-only review invalidated a preview: %q -> %q, %v", before, after, err)
	}
	if got := service.ApplyLocalMergeReview(repo, review.ID, nil); got.State != "applied" {
		t.Fatalf("apply: %+v", got)
	}
	if after, err := previewMutationID(common); err != nil || after == before {
		t.Fatalf("saving the merge did not invalidate a preview: %q -> %q, %v", before, after, err)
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

func TestLocalMergeReviewRenameAcrossMultipleMergeBases(t *testing.T) {
	service := newTestIntegrationService(t)
	repo := newFeatureBranchRepo(t)
	base := "a\nb\nc\nd\ne\nf\ng\nh\n"
	commitFileAt(t, repo, "F", base, "common")
	runGitCmd(t, repo, "branch", "-f", "main", "HEAD")
	runGitCmd(t, repo, "commit", "--allow-empty", "-m", "X")
	x := revParse(t, repo, "HEAD")
	runGitCmd(t, repo, "switch", "main")
	runGitCmd(t, repo, "commit", "--allow-empty", "-m", "Y")
	y := revParse(t, repo, "HEAD")
	runGitCmd(t, repo, "merge", "--no-edit", x)
	runGitCmd(t, repo, "mv", "F", "G")
	commitFileAt(t, repo, "G", strings.Replace(base, "d", "target", 1), "rename and edit")
	runGitCmd(t, repo, "switch", "feature")
	runGitCmd(t, repo, "merge", "--no-edit", y)
	commitFileAt(t, repo, "F", strings.Replace(base, "d", "source", 1), "source edit")
	review := service.PrepareLocalMergeReview(repo, "feature", "main")
	if len(review.Files) != 1 || !review.Files[0].Conflicted || review.Files[0].Incoming.Path != "F" || review.Files[0].Incoming.State != "present" {
		t.Fatalf("the incoming file was mistaken for a deletion: %+v", review)
	}
	got := service.ApplyLocalMergeReview(repo, review.ID, []LocalMergeChoice{{Path: review.Files[0].Path, Side: "incoming"}})
	if got.State != "applied" || revParse(t, repo, "main^{tree}") != revParse(t, repo, "feature^{tree}") {
		t.Fatalf("expected the original source path and content: %+v", got)
	}
}

func TestLocalMergeReviewChecksAmbiguousRenameAgainstConflictStages(t *testing.T) {
	service := newTestIntegrationService(t)
	repo := newFeatureBranchRepo(t)
	base := "a\nb\nc\nd\ne\nf\ng\nh\n"
	commitFileAt(t, repo, "A", base, "first copy")
	commitFileAt(t, repo, "B", base, "second copy")
	runGitCmd(t, repo, "branch", "-f", "main", "HEAD")
	commitFileAt(t, repo, "B", strings.Replace(base, "d", "source", 1), "source edit")
	runGitCmd(t, repo, "switch", "main")
	for _, pair := range [][2]string{{"A", "C"}, {"B", "D"}} {
		runGitCmd(t, repo, "mv", pair[0], pair[1])
		commitFileAt(t, repo, pair[1], strings.Replace(base, "d", "target", 1), "rename and edit")
	}
	runGitCmd(t, repo, "switch", "feature")
	review := service.PrepareLocalMergeReview(repo, "feature", "main")
	if len(review.Files) != 1 || !review.Files[0].Conflicted {
		t.Fatalf("expected one rename conflict: %+v", review)
	}
	file := review.Files[0]
	got := service.ApplyLocalMergeReview(repo, review.ID, []LocalMergeChoice{{Path: file.Path, Side: "incoming"}})
	if file.Incoming.State == "unavailable" && got.Reason == "choices_invalid" {
		return
	}
	if file.Incoming.Path != "B" || got.State != "applied" || revParse(t, repo, "main:B") != revParse(t, repo, "feature:B") {
		t.Fatalf("the conflict was paired with an unrelated copy: %+v, %+v", file, got)
	}
}

func TestLocalMergeReviewRejectsUnrepresentedDirectoryConflict(t *testing.T) {
	service := newTestIntegrationService(t)
	repo := newFeatureBranchRepo(t)
	commitFileAt(t, repo, "old/a", "a\n", "first file")
	commitFileAt(t, repo, "old/b", "b\n", "second file")
	runGitCmd(t, repo, "branch", "-f", "main", "HEAD")
	commitFileAt(t, repo, "old/c", "c\n", "add in original directory")
	commitFileAt(t, repo, "shared.txt", "source\n", "source edit")
	runGitCmd(t, repo, "switch", "main")
	for _, dir := range []string{"left", "right"} {
		if err := os.Mkdir(filepath.Join(repo, dir), 0755); err != nil {
			t.Fatal(err)
		}
	}
	runGitCmd(t, repo, "mv", "old/a", "left/a")
	runGitCmd(t, repo, "mv", "old/b", "right/b")
	commitFileAt(t, repo, "shared.txt", "target\n", "split directory and edit")
	runGitCmd(t, repo, "switch", "feature")
	review := service.PrepareLocalMergeReview(repo, "feature", "main")
	if review.ID != "" || review.Status.Reason != "unsupported_conflict" {
		t.Fatalf("unresolved directory location was not blocked: %+v", review)
	}
}

func TestLocalMergeReviewKeepsCleanPathAcrossFileDirectoryConflict(t *testing.T) {
	service := newTestIntegrationService(t)
	repo := newFeatureBranchRepo(t)
	runGitCmd(t, repo, "switch", "main")
	commitFileAt(t, repo, "A", "same bytes\n", "add file on target")
	runGitCmd(t, repo, "switch", "feature")
	commitFileAt(t, repo, "A/file", "same bytes\n", "add nested file on source")
	review := service.PrepareLocalMergeReview(repo, "feature", "main")
	if review.Status.State != "ready" || len(review.Files) != 2 {
		t.Fatalf("the conflict must not hide a matching added file: %+v", review)
	}
	conflict, added := review.Files[0], review.Files[1]
	if conflict.Path != "A" || !conflict.Conflicted || conflict.Current.State != "unavailable" ||
		conflict.Incoming.State != "absent" || added.Path != "A/file" || added.Status != "added" ||
		added.PreviousPath != "" || added.Current.State != "absent" || added.Merged == nil || added.Merged.State != "present" {
		t.Fatalf("incorrect conflict and clean path: %+v", review.Files)
	}
	capture := NewGitService().CaptureFileComparison(t.Context(), repo, FileComparisonRequest{
		Kind: "local-merge", Path: added.Path, OldPath: added.Path, Status: added.Status,
		OldRef: added.Current.Ref, NewRef: added.Merged.Ref,
	})
	if capture.HasError || capture.OldRevision.State != "absent" || capture.OldRevision.Path != added.Path ||
		capture.NewRevision.Content != "same bytes\n" {
		t.Fatalf("preview incorrectly paired the added path with the conflict: %+v", capture)
	}
	if got := service.ApplyLocalMergeReview(repo, review.ID, []LocalMergeChoice{{Path: "A", Side: "current"}}); got.Reason != "choices_invalid" {
		t.Fatalf("restoring the file would overwrite clean descendants: %+v", got)
	}
	got := service.ApplyLocalMergeReview(repo, review.ID, []LocalMergeChoice{{Path: "A", Side: "incoming"}})
	if got.State != "applied" || revParse(t, repo, "main^{tree}") != revParse(t, repo, "feature^{tree}") {
		t.Fatalf("expected the reviewed directory and no conflict artifacts: %+v", got)
	}
}

func TestLocalMergeReviewSavesExecutableModeWithIdenticalContent(t *testing.T) {
	for _, conflict := range []bool{false, true} {
		t.Run(fmt.Sprintf("conflict=%t", conflict), func(t *testing.T) {
			service := newTestIntegrationService(t)
			repo := newFeatureBranchRepo(t)
			runGitCmd(t, repo, "config", "core.filemode", "false")
			runGitCmd(t, repo, "switch", "main")
			commitFileAt(t, repo, "build.sh", "echo ready\n", "regular file")
			runGitCmd(t, repo, "switch", "feature")
			if conflict {
				writeWorkingFile(t, repo, "build.sh", "echo ready\n")
			} else {
				runGitCmd(t, repo, "merge", "--ff-only", "main")
			}
			runGitCmd(t, repo, "add", "--chmod=+x", "build.sh")
			runGitCmd(t, repo, "commit", "-m", "executable file")
			review := service.PrepareLocalMergeReview(repo, "feature", "main")
			if len(review.Files) != 1 || review.Files[0].Conflicted != conflict {
				t.Fatalf("expected a mode change: %+v", review)
			}
			file := review.Files[0]
			var choices []LocalMergeChoice
			if conflict {
				choices = []LocalMergeChoice{{Path: file.Path, Side: "incoming"}}
			}
			oid := revParse(t, repo, "main:build.sh")
			if file.Current.Fingerprint != oid || file.Incoming.Fingerprint != oid || file.Current.Mode != "100644" || file.Incoming.Mode != "100755" ||
				!conflict && (file.Merged == nil || file.Merged.Fingerprint != file.Incoming.Fingerprint || file.Merged.Mode != file.Incoming.Mode) {
				t.Fatalf("expected exact mode and content on each side: %+v", file)
			}
			if got := service.ApplyLocalMergeReview(repo, review.ID, choices); got.State != "applied" ||
				revParse(t, repo, "main^{tree}") != revParse(t, repo, "feature^{tree}") {
				t.Fatalf("executable mode was not saved: %+v", got)
			}
		})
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

func TestLocalMergeReviewIgnoresUnsavedCheckoutEncoding(t *testing.T) {
	repo := newFeatureBranchRepo(t)
	commitFileAt(t, repo, "shared.txt", "saved\n", "change")
	review := newTestIntegrationService(t).PrepareLocalMergeReview(repo, "feature", "main")
	if review.Status.State != "ready" || len(review.Files) != 1 || review.Files[0].Merged == nil {
		t.Fatalf("prepare: %+v", review)
	}
	writeWorkingFile(t, repo, ".gitattributes", "shared.txt working-tree-encoding=UTF-16\n")
	capture := NewGitService().CaptureFileComparison(t.Context(), repo, FileComparisonRequest{
		Kind: "local-merge", Path: "shared.txt", OldRef: review.TargetRevision, NewRef: review.Files[0].Merged.Ref,
	})
	if capture.HasError || capture.FileDiff.Binary || capture.OldRevision.Content != "base\n" || capture.NewRevision.Content != "saved\n" {
		t.Fatalf("preview did not use saved bytes: %+v", capture)
	}
}

func TestLocalMergeReviewCapturesBinaryMediaWithoutTextConversion(t *testing.T) {
	repo := newFeatureBranchRepo(t)
	for _, file := range []struct{ path, data, mime string }{
		{"diagram.PNG", "\x89PNG\r\n\x1a\n\x00\xff", "image/png"},
		{"report.pdf", "%PDF-1.6\n%\xff\xfe\n", "application/pdf"},
	} {
		commitFileAt(t, repo, file.path, file.data, "add media")
		review := newTestIntegrationService(t).PrepareLocalMergeReview(repo, "feature", "main")
		if review.Status.State != "ready" {
			t.Fatalf("prepare: %+v", review.Status)
		}
		tree := revParse(t, repo, review.SourceRevision+"^{tree}")
		writeWorkingFile(t, repo, file.path, "new unsaved file")
		capture := NewGitService().CaptureFileComparison(t.Context(), repo, FileComparisonRequest{
			Kind: "local-merge", Path: file.path, OldRef: review.TargetRevision, NewRef: tree,
		})
		payload := capture.NewRevision.Binary
		if capture.HasError || !capture.FileDiff.Binary || capture.OldRevision.State != "absent" ||
			capture.NewRevision.Content != "" || payload == nil || payload.MimeType != file.mime ||
			payload.Data != base64.StdEncoding.EncodeToString([]byte(file.data)) {
			t.Fatalf("incorrect captured media: %+v", capture)
		}
		runGitCmd(t, repo, "restore", "--", file.path)
	}
}

func TestLocalMergeReviewPreservesTargetMoveIntoPreview(t *testing.T) {
	repo, service := newFeatureBranchRepo(t), newTestIntegrationService(t)
	commitFileAt(t, repo, "Pump.ACD", "base\n", "base")
	commitFileAt(t, repo, "notes.xml", "<Routine/>\n", "original notes")
	runGitCmd(t, repo, "branch", "target")
	commitFileAt(t, repo, "Pump.ACD", "incoming\n", "incoming")
	runGitCmd(t, repo, "switch", "target")
	runGitCmd(t, repo, "rm", "notes.xml")
	commitFileAt(t, repo, "Pump.preview/RSLogix5000Content/Routine.xml", "<Routine/>\n", "move into preview")
	target := commitFileAt(t, repo, "Pump.ACD", "current\n", "current")
	runGitCmd(t, repo, "switch", "feature")
	review := service.PrepareLocalMergeReview(repo, "feature", "target")
	if review.Status.State != "ready" || revParse(t, repo, "target") != target {
		t.Fatal(review.Status)
	}
	result := service.ApplyLocalMergeReview(repo, review.ID, []LocalMergeChoice{{Path: "Pump.ACD", Side: "incoming"}})
	if result.State != "applied" || runGitOutput(t, repo, "show", "target:Pump.ACD") != "incoming\n" ||
		revParse(t, repo, "target:Pump.preview") != revParse(t, repo, target+":Pump.preview") ||
		runGitOutput(t, repo, "ls-tree", "target", "--", "notes.xml") != "" {
		t.Fatal("controller choice changed the target's file move", result)
	}
}

func TestLocalMergeReviewAllowsOrphanXMLConflict(t *testing.T) {
	repo, service := newFeatureBranchRepo(t), newTestIntegrationService(t)
	const xml = "Pump.preview/RSLogix5000Content/Routine.xml"
	for _, branch := range []string{"main", "feature"} {
		runGitCmd(t, repo, "switch", branch)
		commitFileAt(t, repo, "Pump.preview/manifest.json", "manifest", "manifest")
		commitFileAt(t, repo, xml, branch, "conflicting preview")
	}
	before := revParse(t, repo, "main")
	review := service.PrepareLocalMergeReview(repo, "feature", "main")
	if review.Status.State != "ready" || len(review.Files) != 1 || !review.Files[0].Conflicted ||
		review.Files[0].Path != xml || revParse(t, repo, "main") != before {
		t.Fatal("expected a standalone XML choice", review.Status, review.Files)
	}
	result := service.ApplyLocalMergeReview(repo, review.ID, []LocalMergeChoice{{Path: xml, Side: "incoming"}})
	if result.State != "applied" || runGitOutput(t, repo, "show", "main:"+xml) != "feature" {
		t.Fatal(result)
	}
}

func TestLocalMergeReviewResolvesCaseOnlyRenameConflict(t *testing.T) {
	repo, s := newFeatureBranchRepo(t), newTestIntegrationService(t)
	runGitCmd(t, repo, "config", "core.ignorecase", "false")
	for _, rename := range [][2]string{{"main", "Pump.xml"}, {"feature", "pump.xml"}} {
		runGitCmd(t, repo, "switch", rename[0])
		runGitCmd(t, repo, "mv", "shared.txt", rename[1])
		runGitCmd(t, repo, "commit", "-m", "rename file")
	}
	review := s.PrepareLocalMergeReview(repo, "feature", "main")
	if review.Status.State != "ready" || len(review.Files) != 1 || !review.Files[0].Conflicted {
		t.Fatal("expected a choice between the two names", review.Status)
	}
	got := s.ApplyLocalMergeReview(repo, review.ID, []LocalMergeChoice{{Path: review.Files[0].Path, Side: "incoming"}})
	if got.State != "applied" || revParse(t, repo, "main^{tree}") != revParse(t, repo, "feature^{tree}") {
		t.Fatal("expected only the chosen name", got)
	}
}

func TestLocalMergeReviewBlocksCaseCollisionsInResult(t *testing.T) {
	for _, pair := range [][2]string{
		{"Pump.ACD", "pump.ACD"},
		{"Pump.preview/a.xml", "pump.preview/b.xml"},
		{"Pump.preview/RSLogix5000Content/A.xml", "Pump.preview/rslogix5000content/B.xml"},
		{"Reports/a.txt", "reports/b.txt"},
		{"Reports", "reports/b.txt"},
	} {
		t.Run(pair[0], func(t *testing.T) {
			repo, s := newFeatureBranchRepo(t), newTestIntegrationService(t)
			runGitCmd(t, repo, "config", "core.ignorecase", "false")
			runGitCmd(t, repo, "switch", "main")
			target := commitFileAt(t, repo, pair[0], "current", "current")
			runGitCmd(t, repo, "switch", "feature")
			commitFileAt(t, repo, pair[1], "incoming", "add alias")
			review := s.PrepareLocalMergeReview(repo, "feature", "main")
			if review.Status.State != "blocked" || review.ID != "" || revParse(t, repo, "main") != target {
				t.Fatal("accepted a non-portable result", review.Status)
			}
		})
	}
}

func TestLocalMergeReviewPreservesGitPreviewResult(t *testing.T) {
	for _, action := range []string{"delete", "both delete", "replace", "rename", "unpaired spelling"} {
		t.Run(action, func(t *testing.T) {
			repo, s := newFeatureBranchRepo(t), newTestIntegrationService(t)
			const source = "Pump.ACD"
			const xml = "Pump.preview/RSLogix5000Content/Routine.xml"
			commitFileAt(t, repo, source, "original", "add controller")
			runGitCmd(t, repo, "branch", "-f", "main", "HEAD")
			runGitCmd(t, repo, "switch", "main")
			if action == "both delete" || action == "unpaired spelling" {
				runGitCmd(t, repo, "rm", source)
				runGitCmd(t, repo, "commit", "-m", "delete controller")
			} else {
				commitFileAt(t, repo, xml, "old preview", "generate preview")
			}
			runGitCmd(t, repo, "switch", "feature")
			if action != "unpaired spelling" {
				commitFileAt(t, repo, "Pump.preview/notes.txt", "keep", "project notes")
			}
			switch action {
			case "delete", "both delete":
				if action == "both delete" {
					commitFileAt(t, repo, xml, "later preview", "generate preview")
				}
				runGitCmd(t, repo, "rm", source)
				runGitCmd(t, repo, "commit", "-m", "delete controller")
			case "replace":
				commitFileAt(t, repo, source, "new", "replace controller")
			case "rename":
				runGitCmd(t, repo, "mv", source, "Moved.ACD")
				runGitCmd(t, repo, "commit", "-m", "rename controller")
			case "unpaired spelling":
				commitFileAt(t, repo, "pump.preview/rslogix5000content/Routine.xml", "preview", "add XML")
			}
			expected := strings.TrimSpace(runGitOutput(t, repo, "merge-tree", "--write-tree", "main", "feature"))
			review := s.PrepareLocalMergeReview(repo, "feature", "main")
			if result := s.ApplyLocalMergeReview(repo, review.ID, nil); result.State != "applied" {
				t.Fatal(review.Status, result)
			}
			if got := revParse(t, repo, "main^{tree}"); got != expected {
				t.Fatalf("merged tree = %s, want Git's %s", got, expected)
			}
		})
	}
}

func TestLocalMergeReviewChoosesControllerAndXMLSeparately(t *testing.T) {
	const root = "Pump.preview/RSLogix5000Content/"
	const xml = root + "routine.xml"
	for _, tt := range []struct {
		name, acdChoice, xmlChoice, wantACD, wantXML string
	}{
		{"current controller", "current", "incoming", "main", "feature"},
		{"incoming controller", "incoming", "current", "feature", "main"},
		{"identical controller", "", "current", "identical", "main"},
		{"regenerated preview", "", "current", "feature", "main"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			repo, service := newFeatureBranchRepo(t), newTestIntegrationService(t)
			if tt.name == "regenerated preview" {
				commitFileAt(t, repo, "Pump.ACD", "main", "original controller")
				runGitCmd(t, repo, "branch", "-f", "main", "HEAD")
			}
			for _, branch := range []string{"main", "feature"} {
				runGitCmd(t, repo, "switch", branch)
				controller := branch
				if tt.name == "identical controller" {
					controller = "identical"
				}
				if tt.name != "regenerated preview" || branch == "feature" {
					commitFileAt(t, repo, "Pump.ACD", controller, "controller")
				}
				commitFileAt(t, repo, xml, branch, "generated routine")
				commitFileAt(t, repo, root+branch+".xml", branch, "generated addition")
			}
			commitFileAt(t, repo, "Pump.preview/notes.txt", "notes", "unrelated file")
			review := service.PrepareLocalMergeReview(repo, "feature", "main")
			var choices []LocalMergeChoice
			if tt.acdChoice != "" {
				choices = append(choices, LocalMergeChoice{Path: "Pump.ACD", Side: tt.acdChoice})
			}
			var conflicts []string
			for _, file := range review.Files {
				if file.Conflicted {
					conflicts = append(conflicts, file.Path)
				}
			}
			if len(conflicts) != len(choices)+1 || conflicts[len(choices)] != xml || (tt.acdChoice != "" && conflicts[0] != "Pump.ACD") {
				t.Fatal("expected a choice for each conflicted path", review.Status, conflicts)
			}
			if result := service.ApplyLocalMergeReview(repo, review.ID, choices); result.Reason != "choices_invalid" {
				t.Fatal("expected a separate XML decision", review.Status, result)
			}
			choices = append(choices, LocalMergeChoice{Path: xml, Side: tt.xmlChoice})
			if result := service.ApplyLocalMergeReview(repo, review.ID, choices); result.State != "applied" {
				t.Fatal(result)
			}
			for name, expected := range map[string]string{
				"Pump.ACD": tt.wantACD, xml: tt.wantXML, root + "main.xml": "main",
				root + "feature.xml": "feature", "Pump.preview/notes.txt": "notes",
			} {
				if got := runGitOutput(t, repo, "show", "main:"+name); got != expected {
					t.Fatalf("%s = %q, want %q", name, got, expected)
				}
			}
		})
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
