package services

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"iofabrik/internal/ldsdkprotocol"
)

func newReviewTestService(t *testing.T) *GitService {
	t.Helper()
	svc := NewGitService()
	t.Cleanup(func() {
		if err := svc.ServiceShutdown(); err != nil {
			t.Error(err)
		}
	})
	return svc
}

func openTestReview(t *testing.T, svc *GitService, project string) ChangeRequestSnapshot {
	t.Helper()
	result := svc.EnsureChangeRequestSnapshotsLocal(project, 12, "main", "", false)
	if !result.Success || result.Snapshot.Handle == "" {
		t.Fatalf("capture: %+v", result)
	}
	return result.Snapshot
}

func reviewMutationID(t *testing.T, svc *GitService, project string) string {
	t.Helper()
	common, err := gitCommonDirPath(svc.runner, project)
	if err != nil {
		t.Fatal(err)
	}
	id, err := previewMutationID(common)
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func TestChangeRequestReviewPreservesPendingACDGeneration(t *testing.T) {
	preview, project, source := previewTestService(t)
	runGitCmd(t, project, "remote", "add", "origin", newChangeRequestFixture(t).OriginPath)
	commitChangeRequestFile(t, project, "notes.txt", "local", "save project")
	svc := newReviewTestService(t)
	preview.runHelper = previewFakeHelper(t, func(ldsdkprotocol.Request) {
		snapshot := openTestReview(t, svc, project)
		result := svc.PrepareChangeRequestMerge(project, snapshot, []GitHubChangeRequestFile{{Path: "logic.txt", Status: "added"}})
		if len(result.Files) != 1 || result.Files[0].Merged == nil {
			t.Fatalf("prepare: %+v", result)
		}
		tree := result.Files[0].Merged.Ref
		capture := svc.CaptureFileComparison(t.Context(), project, FileComparisonRequest{
			Kind: "local-merge", Path: "logic.txt", OldRef: tree, NewRef: tree,
		})
		if capture.HasError || capture.NewRevision.Content != "work change\n" {
			t.Fatal("could not read the pinned result during generation")
		}
		if !svc.ReleaseChangeRequestReview(project, snapshot.Handle).Success {
			t.Fatal("could not retire review")
		}
	})
	requirePreviewSuccess(t, generateTestPreview(t, preview, project, source))
	before := reviewMutationID(t, svc, project)
	if !svc.runner.RunGit(project, "update-ref", "refs/heads/another", "HEAD").Success || reviewMutationID(t, svc, project) == before {
		t.Error("ordinary ref updates must still invalidate pending previews")
	}
}

func TestChangeRequestReviewRejectsRedirectedRepository(t *testing.T) {
	fixture := newChangeRequestFixture(t)
	project := t.TempDir()
	t.Setenv("GIT_DIR", filepath.Join(fixture.ConsumerPath, ".git"))
	svc := newReviewTestService(t)
	if result := svc.EnsureChangeRequestSnapshotsLocal(project, 12, "main", fixture.HeadOID, false); result.Success {
		t.Fatal("opened a review using a different project's Git directory")
	}
	if result := svc.RecoverChangeRequestReviews(project); result.Success {
		t.Fatal("allowed recovery to clean a different project's review refs")
	}
}

func TestChangeRequestReviewOwnsExactCapture(t *testing.T) {
	f := newChangeRequestFixture(t)
	project := f.ConsumerPath
	svc, other := newReviewTestService(t), newReviewTestService(t)
	first, next := openTestReview(t, svc, project), openTestReview(t, svc, project)
	if first.Handle == next.Handle || first.HeadRef == next.HeadRef || first.HeadOID != next.HeadOID {
		t.Fatal("refreshing identical revisions must still isolate the captures")
	}
	other.ReleaseChangeRequestReview(project, next.Handle)
	svc.ReleaseChangeRequestReview(f.AuthorPath, next.Handle)
	for range 2 {
		if !svc.ReleaseChangeRequestReview(project, first.Handle).Success {
			t.Fatal("release must be idempotent")
		}
	}
	refs := gitOutput(t, project, "for-each-ref", "--format=%(refname)", changeRequestRefNamespace)
	if strings.Contains(refs, first.Handle) || !strings.Contains(refs, next.HeadRef) {
		t.Fatalf("wrong refs released: %s", refs)
	}
	if svc.PrepareChangeRequestMerge(project, first, nil).ErrorCode != GitHubChangeRequestErrorMergeUnavailable ||
		other.PrepareChangeRequestMerge(project, next, nil).ErrorCode != GitHubChangeRequestErrorMergeUnavailable ||
		svc.PrepareChangeRequestMerge(project, next, nil).ErrorCode != "" {
		t.Fatal("only the current owner should be able to prepare the remaining capture")
	}
}

func TestChangeRequestReviewReleaseAfterWorktreeMove(t *testing.T) {
	f := newChangeRequestFixture(t)
	root := t.TempDir()
	linked := filepath.Join(root, "linked")
	runGitCmd(t, f.ConsumerPath, "worktree", "add", "--detach", linked, "HEAD")
	svc := newReviewTestService(t)
	snapshot := openTestReview(t, svc, linked)
	marker := svc.requestReviews.open[snapshot.Handle].marker.Name()

	runGitCmd(t, f.ConsumerPath, "worktree", "move", linked, filepath.Join(root, "moved"))
	runGitCmd(t, f.AuthorPath, "worktree", "add", "--detach", linked, "HEAD")
	runGitCmd(t, linked, "update-ref", snapshot.HeadRef, "HEAD")
	replacement := gitOutput(t, linked, "rev-parse", "HEAD")
	if result := svc.ReleaseChangeRequestReview(linked, snapshot.Handle); !result.Success {
		t.Fatal(result.Error)
	}
	if got := gitOutput(t, linked, "for-each-ref", "--format=%(objectname)", snapshot.HeadRef); got != replacement {
		t.Error("release modified the replacement repository")
	}
	if refs := gitOutput(t, f.ConsumerPath, "for-each-ref", "--format=%(refname)", changeRequestRefPrefix(snapshot.Handle)); refs != "" {
		t.Errorf("release left review refs in the original repository: %s", refs)
	}
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Error("release left the original review marker")
	}
}

func TestChangeRequestReviewReleaseRejectsReplacedCommonDirectory(t *testing.T) {
	f := newChangeRequestFixture(t)
	svc := newReviewTestService(t)
	snapshot := openTestReview(t, svc, f.ConsumerPath)
	marker := svc.requestReviews.open[snapshot.Handle].marker.Name()
	moved := f.ConsumerPath + "-moved"
	if err := os.Rename(f.ConsumerPath, moved); err != nil {
		if runtime.GOOS == "windows" {
			t.Skipf("cannot move a directory containing a locked marker: %v", err)
		}
		t.Fatal(err)
	}
	if err := os.Rename(f.AuthorPath, f.ConsumerPath); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(marker, nil, 0600); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, f.ConsumerPath, "update-ref", snapshot.HeadRef, "HEAD")
	if svc.ReleaseChangeRequestReview(f.ConsumerPath, snapshot.Handle).Success {
		t.Error("release accepted a replacement marker with the same name")
	}
	if _, err := os.Stat(marker); err != nil || gitOutput(t, f.ConsumerPath, "for-each-ref", "--format=%(objectname)", snapshot.HeadRef) != f.AdvancedMainOID {
		t.Error("release changed the replacement repository")
	}
	if result := svc.RecoverChangeRequestReviews(moved); !result.Success {
		t.Fatal(result.Error)
	}
	if refs := gitOutput(t, moved, "for-each-ref", "--format=%(refname)", changeRequestRefPrefix(snapshot.Handle)); refs != "" {
		t.Errorf("original review was not recoverable: %s", refs)
	}
}

func TestChangeRequestReviewReleaseWaitsForFinalReader(t *testing.T) {
	project := newChangeRequestFixture(t).ConsumerPath
	svc := newReviewTestService(t)
	snapshot := openTestReview(t, svc, project)
	reader := svc.readChangeRequestReview(project, snapshot)
	if reader == nil {
		t.Fatal("review missing")
	}
	finished := make(chan OperationResult, 1)
	go func() { finished <- svc.ReleaseChangeRequestReview(project, snapshot.Handle) }()
	deadline := time.Now().Add(5 * time.Second)
	for {
		// Once retired, no later reader can observe the old capture.
		next := svc.readChangeRequestReview(project, snapshot)
		if next == nil {
			break
		}
		next.readers.Done()
		if time.Now().After(deadline) {
			reader.readers.Done()
			t.Fatal("review did not retire")
		}
		runtime.Gosched()
	}
	resolved, ok := svc.resolveChangeRequestCommit(project, snapshot.HeadRef)
	reader.readers.Done()
	if !ok || resolved != snapshot.HeadOID {
		t.Fatal("active reader lost its input")
	}
	if result := <-finished; !result.Success {
		t.Fatal(result.Error)
	}
	if _, ok := svc.resolveChangeRequestCommit(project, snapshot.HeadRef); ok {
		t.Fatal("released revision retained")
	}
}

func TestChangeRequestReviewRecoveryProtectsLiveOwners(t *testing.T) {
	f := newChangeRequestFixture(t)
	project := f.ConsumerPath
	linked := filepath.Join(t.TempDir(), "linked")
	runGitCmd(t, project, "worktree", "add", "--detach", linked, "HEAD")
	active, abandoned, reopened := newReviewTestService(t), NewGitService(), newReviewTestService(t)
	live, stale := openTestReview(t, active, project), openTestReview(t, abandoned, project)
	if result := abandoned.PrepareChangeRequestMerge(project, stale, nil); result.ErrorCode != "" {
		t.Fatalf("prepare: %+v", result)
	}
	// Simulate process death: the OS releases its lock without running cleanup.
	if err := abandoned.requestReviews.open[stale.Handle].marker.Close(); err != nil {
		t.Fatal(err)
	}
	untagged := changeRequestRefPrefix(strings.Repeat("a", 32)) + "/head"
	runGitCmd(t, project, "update-ref", untagged, live.HeadOID)
	for range 2 {
		if result := reopened.RecoverChangeRequestReviews(linked); !result.Success {
			t.Fatal(result.Error)
		}
	}
	refs := gitOutput(t, project, "for-each-ref", "--format=%(refname)", changeRequestRefNamespace)
	if strings.Contains(refs, stale.Handle) || !strings.Contains(refs, live.HeadRef) || !strings.Contains(refs, untagged) {
		t.Fatalf("recovery touched the wrong refs: %s", refs)
	}
	if _, err := os.Stat(abandoned.requestReviews.open[stale.Handle].marker.Name()); !os.IsNotExist(err) {
		t.Fatal("abandoned lock marker was not removed")
	}
}

func TestChangeRequestReviewSlowDownloadDoesNotBlockSync(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a POSIX upload-pack gate")
	}
	f := newChangeRequestFixture(t)
	svc := newReviewTestService(t)
	dir := t.TempDir()
	started, resume := filepath.Join(dir, "started"), filepath.Join(dir, "resume")
	t.Setenv("REVIEW_GATE", dir)
	script := filepath.Join(dir, "wait-for-review")
	body := `#!/bin/sh
touch "$REVIEW_GATE/started"
for i in $(seq 1 200); do
    if test -f "$REVIEW_GATE/resume"; then exec git-upload-pack "$@"; fi
    sleep .05
done
exit 1
`
	if err := os.WriteFile(script, []byte(body), 0700); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, f.ConsumerPath, "config", "remote.origin.uploadpack", script)
	result := make(chan ChangeRequestSnapshotResult, 1)
	go func() {
		result <- svc.EnsureChangeRequestSnapshotsLocal(f.ConsumerPath, 12, "main", f.HeadOID, false)
	}()
	deadline := time.Now().Add(5 * time.Second)
	for {
		if _, err := os.Stat(started); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("review did not reach the download gate")
		}
		time.Sleep(10 * time.Millisecond)
	}
	acquired := make(chan struct{})
	go func() {
		unlock := sharedRepositoryCoordinator.lockRepo(f.ConsumerPath)
		unlock()
		close(acquired)
	}()
	select {
	case <-acquired:
	case <-time.After(2 * time.Second):
		t.Error("download blocked other repository operations")
	}
	if err := os.WriteFile(resume, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if fetched := <-result; !fetched.Success {
		t.Fatal(fetched.Error)
	}
}
