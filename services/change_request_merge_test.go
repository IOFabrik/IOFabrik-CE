package services

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"iofabrik/internal/acdpair"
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

	svc := newReviewTestService(t)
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
	if result.ErrorCode != "" || result.ConflictCount != 1 || len(result.Files) != len(files) {
		t.Fatalf("unexpected result: %+v", result)
	}
	for i, row := range result.Files {
		if row.Path != files[i].Path || (i < 4 && row.Merged == nil) {
			t.Fatalf("wrong GitHub row %d: %+v", i, row)
		}
	}
	renamed := result.Files[3]
	if renamed.Before.Path != "prior.txt" || renamed.After.Path != "renamed.txt" ||
		renamed.Before.Ref != base || renamed.After.Ref != head || renamed.Before.Mode != "100644" ||
		renamed.Before.Fingerprint != gitOutput(t, project, "rev-parse", base+":prior.txt") ||
		renamed.After.Fingerprint != renamed.Before.Fingerprint || result.Files[2].After.State != "absent" {
		t.Fatalf("wrong request diff versions: %+v", renamed)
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
	if svc.PrepareChangeRequestMerge(project, bad, files).ErrorCode == "" {
		t.Fatal("accepted the wrong target")
	}
	runGitCmd(t, project, "replace", "--graft", head, target)
	if gitOutput(t, project, "merge-base", head, target) != target {
		t.Fatal("test graft did not change ordinary merge-base calculation")
	}
	reopened := svc.EnsureChangeRequestSnapshotsLocal(project, 42, "release", head, false)
	if !reopened.Success || reopened.Snapshot.BaseOID != base {
		t.Fatalf("local replacement changed request history: %+v", reopened)
	}
	if svc.ServiceShutdown() != nil ||
		gitOutput(t, project, "for-each-ref", "--format=%(refname)", changeRequestRefNamespace) != "" {
		t.Fatal("project cleanup left request review refs behind")
	}
}

func TestChangeRequestMergeKeepsCapturedTipsAndInterruptedCheckout(t *testing.T) {
	f := newChangeRequestFixture(t)
	repo := f.ConsumerPath
	runGitCmd(t, repo, "switch", "-c", "local-decision")
	commitChangeRequestFile(t, repo, "shared.txt", "local\n", "Local edit")
	runGitCmd(t, repo, "switch", "main")
	commitChangeRequestFile(t, repo, "shared.txt", "other\n", "Other edit")
	if _, err := runGitAllowFail(t, repo, "merge", "--no-commit", "local-decision"); err == nil {
		t.Fatal("expected a pending merge")
	}
	writeChangeRequestFile(t, repo, "shared.txt", "staged decision\n")
	runGitCmd(t, repo, "add", "shared.txt")
	writeChangeRequestFile(t, repo, "shared.txt", "unsaved work\n")
	state := func() string {
		return localReviewBytes(t, repo, ".git/HEAD", ".git/index", ".git/MERGE_HEAD", ".git/MERGE_MSG", "shared.txt") +
			gitOutput(t, repo, "for-each-ref", "refs/heads", "refs/remotes")
	}
	before := state()
	svc := newReviewTestService(t)
	snapshot := openTestReview(t, svc, repo)

	// Both GitHub tips move between capture and the first preparation.
	commitChangeRequestFile(t, f.AuthorPath, "unrelated.txt", "later target\n", "Advance target")
	runGitCmd(t, f.AuthorPath, "switch", "work")
	commitChangeRequestFile(t, f.AuthorPath, "logic.txt", "later source\n", "Advance source")
	runGitCmd(t, f.AuthorPath, "push", "origin", "main", "HEAD:refs/pull/12/head")
	remote := gitOutput(t, f.OriginPath, "show-ref")
	result := svc.PrepareChangeRequestMerge(repo, snapshot, []GitHubChangeRequestFile{{Path: "logic.txt", Status: "added"}})
	if len(result.Files) != 1 || result.Files[0].Merged == nil {
		t.Fatalf("missing result: %+v", result)
	}
	tree := result.Files[0].Merged.Ref
	if gitOutput(t, repo, "rev-parse", changeRequestRefPrefix(snapshot.Handle)+"/result") != tree ||
		gitOutput(t, repo, "show", tree+":logic.txt") != "work change" ||
		gitOutput(t, repo, "show", tree+":unrelated.txt") != "someone else" {
		t.Fatal("the result did not retain both captured tips")
	}
	if !svc.ReleaseChangeRequestReview(repo, snapshot.Handle).Success || before != state() ||
		gitOutput(t, f.OriginPath, "show-ref") != remote {
		t.Fatal("review changed the interrupted merge, branch refs or remote")
	}
}

func TestChangeRequestMergeRejectsMovedPrivateRefWithoutLosingDiff(t *testing.T) {
	repo := newChangeRequestFixture(t).ConsumerPath
	svc := newReviewTestService(t)
	snapshot := openTestReview(t, svc, repo)
	prefix := changeRequestRefPrefix(snapshot.Handle)
	runGitCmd(t, repo, "update-ref", prefix+"/basetip", snapshot.BaseOID)
	result := svc.PrepareChangeRequestMerge(repo, snapshot, []GitHubChangeRequestFile{{Path: "logic.txt", Status: "added"}})
	if result.ErrorCode != GitHubChangeRequestErrorMergeUnavailable || len(result.Files) != 0 ||
		gitOutput(t, repo, "for-each-ref", prefix+"/result") != "" {
		t.Fatalf("published an unverified result: %+v", result)
	}
	diff := svc.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{
		Kind: "local-merge", Path: "logic.txt", Status: "added", OldRef: snapshot.BaseOID, NewRef: snapshot.HeadOID,
	})
	if diff.HasError || diff.FileDiff.HasError || !strings.Contains(diff.FileDiff.RawDiff, "+work change") {
		t.Fatalf("captured Diff unavailable: %+v", diff)
	}
}

func TestChangeRequestMergeFollowsTargetRenameOverExactSourceCopy(t *testing.T) {
	f := newChangeRequestFixture(t)
	repo := f.AuthorPath
	const original = "1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n11\n12\n13\n14\n15\n16\n"
	const edited = "Source1\nSource2\nSource3\nSource4\nSource5\n6\n7\n8\n9\n10\n11\n12\n13\n14\n15\n16\n"
	base := commitChangeRequestFile(t, repo, "Tuning.txt", original, "Add tuning")
	head := commitChangeRequestFile(t, repo, "Tuning.txt", edited, "Edit source")
	runGitCmd(t, repo, "checkout", "-b", "release", base)
	runGitCmd(t, repo, "mv", "Tuning.txt", "Final.txt")
	writeChangeRequestFile(t, repo, "Final.txt", strings.Replace(original, "16", "Target", 1))
	commitChangeRequestFile(t, repo, "Copy.txt", edited, "Rename, edit and add a separate copy")
	runGitCmd(t, repo, "push", "origin", head+":refs/pull/45/head", "release")

	svc := newReviewTestService(t)
	snapshot := svc.EnsureChangeRequestSnapshotsLocal(f.ConsumerPath, 45, "release", head, false)
	result := svc.PrepareChangeRequestMerge(f.ConsumerPath, snapshot.Snapshot, []GitHubChangeRequestFile{{Path: "Tuning.txt", Status: "modified"}})
	if len(result.Files) != 1 || result.Files[0].Merged == nil {
		t.Fatalf("missing merged file: %+v", result)
	}
	file := result.Files[0].Merged
	if file.Path != "Final.txt" || gitOutput(t, f.ConsumerPath, "show", file.Ref+":"+file.Path) != strings.TrimSuffix(edited, "16\n")+"Target" {
		t.Fatalf("lost target edit after rename: %+v", file)
	}
}

func TestChangeRequestMergeDoesNotInventOneBaseForCrissCrossConflicts(t *testing.T) {
	f := newChangeRequestFixture(t)
	repo := f.AuthorPath
	merge := func(first, second, contents string) string {
		writeChangeRequestFile(t, repo, "shared.txt", contents)
		runGitCmd(t, repo, "add", "shared.txt")
		tree := gitOutput(t, repo, "write-tree")
		return gitOutput(t, repo, "commit-tree", tree, "-p", first, "-p", second, "-m", "Merge both ancestors")
	}
	source := merge(f.HeadOID, f.AdvancedMainOID, "source\n")
	target := merge(f.AdvancedMainOID, f.HeadOID, "target\n")
	runGitCmd(t, repo, "push", "origin", source+":refs/pull/44/head", target+":refs/heads/release")
	svc := newReviewTestService(t)
	snapshot := svc.EnsureChangeRequestSnapshotsLocal(f.ConsumerPath, 44, "release", source, false)
	result := svc.PrepareChangeRequestMerge(f.ConsumerPath, snapshot.Snapshot, []GitHubChangeRequestFile{{Path: "shared.txt"}})
	if len(result.Files) != 1 || result.Files[0].Conflict == nil || result.Files[0].Conflict.Base.State != "unavailable" {
		t.Fatalf("ambiguous base presented as verified: %+v", result)
	}
}

func TestChangeRequestLargeTextUsesExactComparisonCapture(t *testing.T) {
	f := newChangeRequestFixture(t)
	repo := f.AuthorPath
	const oldPath, path = "dump[1].csv", "updated[1].csv"
	shared := strings.Repeat(strings.Repeat("x", 1023)+"\n", 12*1024)
	base := commitChangeRequestFile(t, repo, oldPath, shared+"before\n", "Large original")
	runGitCmd(t, repo, "mv", oldPath, path)
	head := commitChangeRequestFile(t, repo, path, shared+"after\n", "One-line edit")
	other := commitChangeRequestFile(t, repo, path, "unrelated\n", "Unrelated content")
	runGitCmd(t, repo, "replace", head, other)
	svc := NewGitService()
	got := svc.EnsureChangeRequestFileContent(repo, base, oldPath, head, path)
	capture := svc.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{
		Kind: "local-merge", OldRef: base, NewRef: head, OldPath: oldPath, Path: path, Status: "renamed",
	})
	patch := capture.FileDiff
	if !got.Comparable || capture.HasError || patch.HasError || patch.Status != "renamed" || patch.OldPath != oldPath ||
		patch.Path != path || len(patch.RawDiff) > 8192 || !strings.Contains(patch.RawDiff, "-before\n+after\n") {
		t.Fatal("lost the exact small patch for the large renamed file")
	}
	if capture.OldRevision.Content != shared+"before\n" || capture.NewRevision.Content != shared+"after\n" {
		t.Fatal("capture did not return both full originals")
	}
}

func TestChangeRequestContentPreservesLeadingSpace(t *testing.T) {
	fixture := newContentFixture(t)
	svc := NewGitService()
	const path = " panel.png"
	head := commitChangeRequestFile(t, fixture.RepoPath, path, "selected", "add image")
	got := svc.EnsureChangeRequestFileContent(fixture.RepoPath, fixture.BaseOID, path, head, path)
	if !got.Comparable || got.OldSide.Exists || got.NewSide.Path != path || got.NewSide.Size != 8 {
		t.Fatalf("lost literal name in Diff: %+v", got)
	}
	head = commitChangeRequestFile(t, fixture.RepoPath, "panel.png", "another image", "add similar name")
	got = svc.EnsureChangeRequestFileContent(fixture.RepoPath, "", "", head, path)
	if !got.Comparable || got.NewSide.Path != path || got.NewSide.Size != 8 {
		t.Fatalf("checked another file for Merged Preview: %+v", got)
	}
	tree := gitOutput(t, fixture.RepoPath, "rev-parse", head+"^{tree}")
	media := svc.ReadChangeRequestMedia(t.Context(), fixture.RepoPath, tree, path)
	if !media.Success || media.Data != base64.StdEncoding.EncodeToString([]byte("selected")) {
		t.Fatalf("wrong merged image: %+v", media)
	}
}

func TestChangeRequestContentFetchesOnlyCapturedLFSObject(t *testing.T) {
	const body = "selected image"
	digest := acdpair.HashBytes([]byte(body))
	// A file:// LFS remote can hard-link its cache. Use the same download
	// protocol as GitHub so the viewer can enforce its normal file checks.
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == "POST" && strings.HasSuffix(r.URL.Path, "/objects/batch"):
			var request struct {
				Operation string
				Objects   []struct{ OID string }
			}
			if err := json.NewDecoder(r.Body).Decode(&request); err != nil || request.Operation != "download" ||
				len(request.Objects) != 1 || request.Objects[0].OID != digest.SHA256 {
				t.Errorf("unexpected LFS request: %+v", request)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			w.Header().Set("Content-Type", "application/vnd.git-lfs+json")
			fmt.Fprintf(w, `{"objects":[{"oid":"%s","size":%d,"actions":{"download":{"href":"http://%s/image"}}}]}`, digest.SHA256, len(body), r.Host)
		case r.Method == "GET" && r.URL.Path == "/image":
			fmt.Fprint(w, body)
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	pointer := func(content string) string {
		return fmt.Sprintf("version https://git-lfs.github.com/spec/v1\noid sha256:%s\nsize %d\n", acdpair.HashBytes([]byte(content)).SHA256, len(content))
	}
	for _, path := range []string{"panel[1].png", "image,panel1.png"} {
		t.Run(path, func(t *testing.T) {
			repo := newContentFixture(t).RepoPath
			if !NewCommandRunner().RunGit(repo, "lfs", "version").Success {
				t.Skip("git-lfs is required for the local transfer fixture")
			}
			t.Setenv("GIT_LFS_SKIP_SMUDGE", "0")
			if path == "panel[1].png" {
				runGitCmd(t, repo, "checkout", "-b", "feature/pump=2")
			}
			runGitCmd(t, repo, "remote", "add", "origin", server.URL+"/project.git")
			runGitCmd(t, repo, "remote", "add", "other", filepath.Join(t.TempDir(), "other.git"))
			runGitCmd(t, repo, "config", "branch."+gitOutput(t, repo, "branch", "--show-current")+".remote", "other")
			runGitCmd(t, repo, "config", "remote.lfsdefault", "other")
			writeChangeRequestFile(t, repo, "panel1.png", pointer("unselected"))
			head := commitChangeRequestFile(t, repo, path, pointer(body), "add LFS images")
			tree := gitOutput(t, repo, "rev-parse", head+"^{tree}")
			svc := NewGitService()
			before := reviewMutationID(t, svc, repo)
			got := svc.EnsureChangeRequestFileContent(repo, "", "", head, path)
			media := svc.ReadChangeRequestMedia(t.Context(), repo, tree, path)
			if reviewMutationID(t, svc, repo) != before {
				t.Error("reading LFS content invalidated a pending preview")
			}
			if !got.Comparable || !got.NewSide.LFSHydrated || !media.Success || media.Data != base64.StdEncoding.EncodeToString([]byte(body)) {
				t.Fatalf("missing captured image: %+v, %+v", got, media)
			}
			// Smudge can exit successfully after copying only the pointer to stdout.
			t.Setenv("GIT_LFS_SKIP_SMUDGE", "1")
			if got := svc.EnsureChangeRequestFileContent(repo, "", "", head, "panel1.png"); got.Comparable || got.NewSide.LFSHydrated {
				t.Fatal("reported a missing object as available")
			}
			if status := gitOutput(t, repo, "status", "--porcelain"); status != "" {
				t.Fatalf("changed the local checkout: %s", status)
			}
		})
	}
}

func TestChangeRequestMediaUsesVerifiedBytesAboveTextLimit(t *testing.T) {
	fixture := cachedComparisonLFSFixture(t, "default")
	body := bytes.Repeat([]byte{0xff, 0, 'x'}, 4<<20)
	digest := acdpair.HashBytes(body)
	objects := filepath.Dir(filepath.Dir(filepath.Dir(fixture.objects[fixture.oldRef])))
	object := filepath.Join(objects, digest.SHA256[:2], digest.SHA256[2:4], digest.SHA256)
	if err := os.MkdirAll(filepath.Dir(object), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(object, body, 0600); err != nil {
		t.Fatal(err)
	}
	pointer := fmt.Sprintf("version https://git-lfs.github.com/spec/v1\noid sha256:%s\nsize %d\n", digest.SHA256, digest.SizeBytes)
	const name = "valve[1].step"
	ref := commitChangeRequestFile(t, fixture.repo, name, pointer, "Add model pointer")
	tree := gitOutput(t, fixture.repo, "rev-parse", ref+"^{tree}")
	svc := NewGitService()
	media := svc.ReadChangeRequestMedia(t.Context(), fixture.repo, tree, name)
	got, err := base64.StdEncoding.DecodeString(media.Data)
	if err != nil || !media.Success || media.Size != digest.SizeBytes || !bytes.Equal(got, body) {
		t.Fatalf("wrong captured model: %v, %d bytes, %s", err, media.Size, media.Error)
	}
	body[0] = 0
	if err := os.WriteFile(object, body, 0600); err != nil {
		t.Fatal(err)
	}
	if svc.ReadChangeRequestMedia(t.Context(), fixture.repo, ref, name).Success {
		t.Fatal("accepted a corrupted LFS cache")
	}
	if svc.ReadChangeRequestMedia(t.Context(), fixture.repo, "HEAD", name).Success {
		t.Fatal("accepted a moving revision")
	}
}

func TestChangeRequestMergeRejectsConflictedACDPreviewOutsideListedRows(t *testing.T) {
	result := prepareACDCompanionConflict(t, false, "Mixer.preview/RSLogix5000Content/Controller.xml")
	if len(result.Files) != 1 || !result.Files[0].PreviewConflict || result.Files[0].Conflict != nil ||
		result.Files[0].Merged == nil || result.Files[0].Merged.State != "unavailable" {
		t.Fatalf("expected a blocked ACD preview: %+v", result)
	}
}

func TestChangeRequestMergeKeepsACDDeletionWithConflictedCompanion(t *testing.T) {
	result := prepareACDCompanionConflict(t, true, "Mixer.preview/RSLogix5000Content/Controller.xml")
	if len(result.Files) != 1 || !result.Files[0].PreviewConflict || result.Files[0].Conflict != nil ||
		result.Files[0].Merged == nil || result.Files[0].Merged.State != "absent" {
		t.Fatalf("expected a verified ACD deletion and a preview conflict: %+v", result)
	}
}

func TestChangeRequestMergeKeepsUnownedNotesConflictSeparate(t *testing.T) {
	const notes = "Mixer.preview/notes.txt"
	result := prepareACDCompanionConflict(t, false, notes, GitHubChangeRequestFile{Path: notes, Status: "modified"})
	if len(result.Files) != 2 || result.Files[0].PreviewConflict || result.Files[0].Conflict != nil ||
		result.Files[0].Merged == nil || result.Files[0].Merged.State != "present" || result.Files[1].Conflict == nil {
		t.Fatalf("misattributed a conflict in user notes: %+v", result)
	}
}

func prepareACDCompanionConflict(t *testing.T, remove bool, path string, listed ...GitHubChangeRequestFile) ChangeRequestMerge {
	t.Helper()
	f := newChangeRequestFixture(t)
	repo := f.AuthorPath
	if err := os.MkdirAll(filepath.Dir(filepath.Join(repo, path)), 0755); err != nil {
		t.Fatal(err)
	}
	writeChangeRequestFile(t, repo, path, "before\n")
	base := commitChangeRequestFile(t, repo, "Mixer.ACD", "before\n", "paired project")
	runGitCmd(t, repo, "checkout", "-b", "feature")
	status := "modified"
	if remove {
		status = "removed"
		runGitCmd(t, repo, "rm", "-r", "--", "Mixer.ACD", "Mixer.preview")
		runGitCmd(t, repo, "commit", "-m", "remove paired project")
	} else {
		writeChangeRequestFile(t, repo, path, "source\n")
		commitChangeRequestFile(t, repo, "Mixer.ACD", "source\n", "project changes")
	}
	head := gitOutput(t, repo, "rev-parse", "HEAD")
	runGitCmd(t, repo, "push", "origin", "HEAD:refs/pull/43/head")
	runGitCmd(t, repo, "checkout", "-b", "release", base)
	commitChangeRequestFile(t, repo, path, "target\n", "preview change")
	runGitCmd(t, repo, "push", "origin", "release")
	svc := newReviewTestService(t)
	captured := svc.EnsureChangeRequestSnapshotsLocal(f.ConsumerPath, 43, "release", head, false)
	files := append([]GitHubChangeRequestFile{{Path: "Mixer.ACD", Status: status}}, listed...)
	return svc.PrepareChangeRequestMerge(f.ConsumerPath, captured.Snapshot, files)
}
