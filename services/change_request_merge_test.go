package services

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPrepareChangeRequestMergeUsesCapturedTipsAndGitHubInventory(t *testing.T) {
	f := newChangeRequestFixture(t)
	repo := f.AuthorPath
	runGitCmd(t, repo, "checkout", "-b", "base", f.MergeBaseOID)
	writeChangeRequestFile(t, repo, "shared.txt", "a\nb\nc\nd\ne\n")
	writeChangeRequestFile(t, repo, "conflict.txt", "common\n")
	writeChangeRequestFile(t, repo, "removed.txt", "common\n")
	writeChangeRequestFile(t, repo, "same.txt", "common\n")
	base := commitChangeRequestFile(t, repo, "prior.txt", "original\n", "base files")

	runGitCmd(t, repo, "checkout", "-b", "source")
	writeChangeRequestFile(t, repo, "shared.txt", "source\nb\nc\nd\ne\n")
	writeChangeRequestFile(t, repo, "same.txt", "shared change\n")
	runGitCmd(t, repo, "rm", "removed.txt")
	runGitCmd(t, repo, "mv", "prior.txt", "renamed.txt")
	head := commitChangeRequestFile(t, repo, "conflict.txt", "source\n", "source changes")
	runGitCmd(t, repo, "push", "origin", "HEAD:refs/pull/42/head")

	runGitCmd(t, repo, "checkout", "-b", "release", base)
	writeChangeRequestFile(t, repo, "shared.txt", "a\nb\nc\nd\ntarget\n")
	writeChangeRequestFile(t, repo, "same.txt", "shared change\n")
	writeChangeRequestFile(t, repo, "only-target.txt", "target\n")
	target := commitChangeRequestFile(t, repo, "conflict.txt", "target\n", "target changes")
	runGitCmd(t, repo, "push", "origin", "release")

	svc := NewGitService()
	project := f.ConsumerPath
	writeChangeRequestFile(t, project, "shared.txt", "unsaved work\n")
	runGitCmd(t, project, "add", "shared.txt")
	writeChangeRequestFile(t, project, "shared.txt", "working copy\n")
	index := gitOutput(t, project, "write-tree")
	captured := svc.EnsureChangeRequestSnapshotsLocal(project, 42, "release", head, false)
	if !captured.Success || captured.Snapshot.BaseTipOID != target || captured.Snapshot.BaseOID != base {
		t.Fatalf("capture: %+v", captured)
	}
	files := []GitHubChangeRequestFile{
		{Path: "shared.txt", Status: "modified"},
		{Path: "same.txt", Status: "modified"},
		{Path: "removed.txt", Status: "removed"},
		{Path: "renamed.txt", PreviousPath: "prior.txt", Status: "renamed"},
		{Path: "conflict.txt", Status: "modified"},
	}
	result := svc.PrepareChangeRequestMerge(project, captured.Snapshot, files)
	if result.Error != "" || result.ConflictCount != 1 || len(result.Files) != len(files) {
		t.Fatalf("unexpected result: %+v", result)
	}
	for i, row := range result.Files {
		if row.Path != files[i].Path || (i < 4 && row.Merged == nil) {
			t.Fatalf("wrong GitHub row %d: %+v", i, row)
		}
	}
	tree := result.Files[0].Merged.Ref
	if got := gitOutput(t, project, "show", tree+":shared.txt"); got != "source\nb\nc\nd\ntarget" {
		t.Fatalf("missing contributions: %q", got)
	}
	if got := gitOutput(t, project, "show", tree+":only-target.txt"); got != "target" {
		t.Fatalf("missing target-only file: %q", got)
	}
	if result.Files[1].Merged.State != "present" || result.Files[1].ContentRef != head ||
		result.Files[2].Merged.State != "absent" || result.Files[3].Merged.Path != "renamed.txt" {
		t.Fatalf("unexpected clean files: %+v", result.Files)
	}
	conflict := result.Files[4].Conflict
	if result.Files[4].Merged != nil || conflict == nil || conflict.Current.Ref != target ||
		conflict.Incoming.Ref != head || conflict.Base.Ref != base {
		t.Fatalf("wrong conflict evidence: %+v", conflict)
	}
	diff := svc.CaptureFileComparison(t.Context(), project, FileComparisonRequest{
		Kind: "refs", Path: "shared.txt", OldRef: base, NewRef: head,
	})
	if diff.HasError || !strings.Contains(diff.NewRevision.Content, "source") || strings.Contains(diff.NewRevision.Content, "target") {
		t.Fatalf("wrong source diff: %+v", diff)
	}
	preview := svc.CaptureFileComparison(t.Context(), project, FileComparisonRequest{
		Kind: "local-merge", Path: "shared.txt", OldRef: tree, NewRef: tree,
	})
	if preview.HasError || preview.NewRevision.Content != "source\nb\nc\nd\ntarget\n" {
		t.Fatalf("wrong merged content: %+v", preview)
	}
	partial := svc.PrepareChangeRequestMerge(project, captured.Snapshot, files[:1])
	if partial.ConflictCount != 1 || len(partial.Files) != 1 || partial.Files[0].Merged.Ref != tree {
		t.Fatalf("partial inventory changed the result: %+v", partial)
	}
	payload, err := os.ReadFile(filepath.Join(project, "shared.txt"))
	if err != nil || string(payload) != "working copy\n" || gitOutput(t, project, "write-tree") != index ||
		gitOutput(t, project, "rev-parse", "HEAD") != f.AdvancedMainOID {
		t.Fatal("review changed the active checkout")
	}
	bad := captured.Snapshot
	bad.BaseTipOID = head
	if svc.PrepareChangeRequestMerge(project, bad, files).Error == "" {
		t.Fatal("accepted the wrong target")
	}
}

func TestChangeRequestMergeRejectsConflictedACDPreviewOutsideListedRows(t *testing.T) {
	f := newChangeRequestFixture(t)
	repo := f.AuthorPath
	preview := "Mixer.preview/RSLogix5000Content"
	if err := os.MkdirAll(filepath.Join(repo, preview), 0755); err != nil {
		t.Fatal(err)
	}
	path := preview + "/Controller.xml"
	writeChangeRequestFile(t, repo, path, "before\n")
	base := commitChangeRequestFile(t, repo, "Mixer.ACD", "before\n", "paired project")
	runGitCmd(t, repo, "checkout", "-b", "feature")
	writeChangeRequestFile(t, repo, path, "source\n")
	head := commitChangeRequestFile(t, repo, "Mixer.ACD", "source\n", "project changes")
	runGitCmd(t, repo, "push", "origin", "HEAD:refs/pull/43/head")
	runGitCmd(t, repo, "checkout", "-b", "release", base)
	commitChangeRequestFile(t, repo, path, "target\n", "preview change")
	runGitCmd(t, repo, "push", "origin", "release")
	svc := NewGitService()
	captured := svc.EnsureChangeRequestSnapshotsLocal(f.ConsumerPath, 43, "release", head, false)
	result := svc.PrepareChangeRequestMerge(f.ConsumerPath, captured.Snapshot, []GitHubChangeRequestFile{{Path: "Mixer.ACD", Status: "modified"}})
	if len(result.Files) != 1 || !result.Files[0].PreviewConflict || result.Files[0].Conflict != nil ||
		result.Files[0].Merged == nil || result.Files[0].Merged.State != "unavailable" {
		t.Fatalf("expected a blocked ACD preview: %+v", result)
	}
}
