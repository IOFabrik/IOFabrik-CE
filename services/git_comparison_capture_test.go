package services

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestDiffWorkingRaw_UsesSnapshotInsteadOfIndex(t *testing.T) {
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	path := filepath.Join(repo, "project.L5X")
	write := func(content string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("snapshot A\n")
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "snapshot A")
	write("staged B\n")
	runGitCmd(t, repo, "add", ".")
	write("working C\n")
	result := NewGitService().DiffWorkingRaw(repo, "project.L5X")
	if result.HasError || !strings.Contains(result.RawDiff, "-snapshot A\n+working C\n") || strings.Contains(result.RawDiff, "staged B") {
		t.Fatalf("Working Changes must compare A with C: %#v", result)
	}
}

func TestCaptureFileComparison_SnapshotWorkingPair(t *testing.T) {
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	name := "quoted \"PLC\" ü.L5X"
	writeComparisonFile(t, repo, name, "snapshot A\n")
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "A")
	oldOID := strings.TrimSpace(runGitOutput(t, repo, "rev-parse", "HEAD"))
	writeComparisonFile(t, repo, name, "staged B\n")
	runGitCmd(t, repo, "add", ".")
	writeComparisonFile(t, repo, name, "working C\n")
	request := FileComparisonRequest{Kind: "working", Path: name}
	svc := NewGitService()
	got := svc.CaptureFileComparison(t.Context(), repo, request)
	if got.HasError || got.OldRevision.State != "present" || got.NewRevision.State != "present" {
		t.Fatalf("capture failed: %#v", got)
	}
	if got.OldRevision.Content != "snapshot A\n" || got.NewRevision.Content != "working C\n" || got.OldRevision.Revision != oldOID {
		t.Fatalf("wrong captured pair: %#v", got)
	}
	if len(got.Files) != 1 || got.Files[0].Path != name || got.FileDiff.HasError || !strings.Contains(got.FileDiff.RawDiff, "-snapshot A\n+working C\n") {
		t.Fatalf("list or Raw disagrees: %#v", got)
	}
	// A capture owns its bytes after subsequent writes. Reopening must not reuse it.
	writeComparisonFile(t, repo, name, "working D\n")
	next := svc.CaptureFileComparison(t.Context(), repo, request)
	if next.HasError || next.Identity == got.Identity || next.NewRevision.Content != "working D\n" || got.NewRevision.Content != "working C\n" {
		t.Fatalf("reopened capture reused old bytes: %#v", next)
	}
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "D")
	last := svc.CaptureFileComparison(t.Context(), repo, request)
	if last.HasError || last.OldRevision.Content != "working D\n" || last.OldRevision.Revision == oldOID || len(last.Files) != 0 {
		t.Fatalf("reopened capture reused HEAD: %#v", last)
	}
}

func TestCaptureFileComparison_AbsencePathsAndSurfaces(t *testing.T) {
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	writeComparisonFile(t, repo, "old file.L5X", "unchanged body\n")
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "root")
	rootOID := strings.TrimSpace(runGitOutput(t, repo, "rev-parse", "HEAD"))
	svc := NewGitService()
	root := svc.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "commit", Path: "old file.L5X", NewRef: rootOID})
	if root.HasError || root.OldRevision.State != "absent" || root.NewRevision.Content != "unchanged body\n" || root.FileDiff.Status != "added" {
		t.Fatalf("root commit must prove absence: %#v", root)
	}
	runGitCmd(t, repo, "mv", "old file.L5X", "new file.L5X")
	rename := svc.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "new file.L5X"})
	if rename.HasError || rename.OldRevision.Path != "old file.L5X" || rename.NewRevision.Path != "new file.L5X" || rename.FileDiff.Status != "renamed" || rename.FileDiff.OldPath != "old file.L5X" {
		t.Fatalf("rename lost source path: %#v", rename)
	}
	runGitCmd(t, repo, "commit", "-m", "rename")
	renameOID := strings.TrimSpace(runGitOutput(t, repo, "rev-parse", "HEAD"))
	writeComparisonFile(t, repo, "copy.L5X", "unchanged body\n")
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "rename and copy")
	tipOID := strings.TrimSpace(runGitOutput(t, repo, "rev-parse", "HEAD"))
	for _, kind := range []string{"commit", "refs"} {
		t.Run(kind, func(t *testing.T) {
			got := svc.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: kind, Path: "new file.L5X", OldRef: rootOID, NewRef: renameOID})
			if got.HasError || got.OldRevision.Path != "old file.L5X" || got.OldRevision.Content != "unchanged body\n" || got.NewRevision.Revision != renameOID || got.FileDiff.OldPath != "old file.L5X" {
				t.Fatalf("immutable adapter lost pair: %#v", got)
			}
		})
	}
	copyEvidence := runGitOutput(t, repo, "diff", "--name-status", "-C", "--find-copies-harder", renameOID, tipOID, "--")
	if !strings.Contains(copyEvidence, "C100\tnew file.L5X\tcopy.L5X") {
		t.Fatal("Git must establish the explicit copied-file source record")
	}
	copy := svc.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "refs", Path: "copy.L5X", OldPath: "new file.L5X", Status: "copied", OldRef: renameOID, NewRef: tipOID})
	if copy.HasError || copy.FileDiff.Status != "copied" || copy.OldRevision.Path != "new file.L5X" || copy.NewRevision.Content != "unchanged body\n" {
		t.Fatalf("copy lost its source: %#v", copy)
	}
	if err := os.Remove(filepath.Join(repo, "new file.L5X")); err != nil {
		t.Fatal(err)
	}
	deleted := svc.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "new file.L5X"})
	if deleted.HasError || deleted.OldRevision.State != "present" || deleted.NewRevision.State != "absent" || deleted.FileDiff.Status != "deleted" {
		t.Fatalf("delete did not retain proven absence: %#v", deleted)
	}
	writeComparisonFile(t, repo, "empty.L5X", "")
	added := svc.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "empty.L5X"})
	if added.HasError || added.OldRevision.State != "absent" || added.NewRevision.State != "present" || added.NewRevision.Content != "" || added.FileDiff.Status != "added" {
		t.Fatalf("empty untracked file confused with absence: %#v", added)
	}
}

func TestCaptureFileComparison_UnbornAndUnavailable(t *testing.T) {
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	writeComparisonFile(t, repo, "first.L5X", "first body")
	svc := NewGitService()
	got := svc.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "first.L5X"})
	if got.HasError || got.OldRevision.State != "absent" || got.NewRevision.Content != "first body" || len(got.Files) != 1 {
		t.Fatalf("unborn repository: %#v", got)
	}
	invalid := svc.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "refs", Path: "first.L5X", OldRef: "missing", NewRef: "missing"})
	if !invalid.HasError || invalid.OldRevision.State == "absent" || invalid.NewRevision.State == "absent" {
		t.Fatalf("invalid refs became absence: %#v", invalid)
	}
	for _, path := range []string{"../outside.L5X", ".git/config", ":(glob)*"} {
		got := svc.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: path})
		if !got.HasError {
			t.Fatalf("accepted invalid path %q: %#v", path, got)
		}
	}
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "first")
	if err := os.Remove(filepath.Join(repo, "first.L5X")); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(repo, "first.L5X"), 0700); err != nil {
		t.Fatal(err)
	}
	got = svc.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "first.L5X"})
	if got.HasError || got.NewRevision.State != "unavailable" || !got.FileDiff.HasError || got.FileDiff.Status == "deleted" {
		t.Fatalf("unreadable current content became deletion: %#v", got)
	}
}

func TestCaptureFileComparison_ReportsDamagedL5X(t *testing.T) {
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	const damaged, valid = "<Tag Name=\"Pump\xff\"/>\n", "<Tag Name=\"Größe\"/>\n"
	names := []string{"committed.L5X", "working.l5x", "notes.txt"}
	writeComparisonFile(t, repo, names[0], damaged)
	writeComparisonFile(t, repo, names[1], valid)
	writeComparisonFile(t, repo, names[2], damaged)
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "A")
	writeComparisonFile(t, repo, names[0], valid)
	writeComparisonFile(t, repo, names[1], damaged)
	writeComparisonFile(t, repo, names[2], valid)
	svc := NewGitService()
	read := func(name string) FileComparisonCapture {
		got := svc.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: name})
		if got.HasError {
			t.Fatalf("capture of %s failed: %#v", name, got)
		}
		return got
	}
	check := func(label string, bad, good ComparisonRevision) {
		if bad.State != "unavailable" || bad.SourceKind != ComparisonSourceFile || bad.Error != unsupportedTextEncoding || bad.Content != "" {
			t.Fatalf("damaged %s version was delivered: %#v", label, bad)
		}
		if good.State != "present" || good.Content != valid {
			t.Fatalf("valid version beside the damaged %s version was not delivered: %#v", label, good)
		}
	}
	committed, working, notes := read(names[0]), read(names[1]), read(names[2])
	check("committed", committed.OldRevision, committed.NewRevision)
	check("working", working.NewRevision, working.OldRevision)
	if notes.OldRevision.Content != damaged || notes.NewRevision.Content != valid || notes.FileDiff.HasError {
		t.Fatalf("other text files no longer read as before: %#v", notes)
	}
}

func TestCaptureFileComparison_RejectsChangesDuringCapture(t *testing.T) {
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	writeComparisonFile(t, repo, "project.L5X", "A\n")
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "A")
	writeComparisonFile(t, repo, "project.L5X", "B\n")
	svc := NewGitService()
	got := svc.captureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "project.L5X"}, func() { writeComparisonFile(t, repo, "project.L5X", "C\n") })
	if !got.HasError || got.Identity != "" || got.FileDiff.RawDiff != "" {
		t.Fatalf("published mixed working capture: %#v", got)
	}
	got = svc.captureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "project.L5X"}, func() {
		runGitCmd(t, repo, "add", ".")
		runGitCmd(t, repo, "commit", "-m", "C")
	})
	if !got.HasError || got.Identity != "" {
		t.Fatalf("published mixed HEAD capture: %#v", got)
	}
}

func TestLocalStatus_UsesSnapshotWorkingScope(t *testing.T) {
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	writeComparisonFile(t, repo, "project.L5X", "A\n")
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "A")
	writeComparisonFile(t, repo, "project.L5X", "B\n")
	runGitCmd(t, repo, "add", ".")
	writeComparisonFile(t, repo, "project.L5X", "A\n")
	got := NewGitService().Status(repo)
	if got.HasError || got.HasChanges || len(got.ChangedFiles) != 0 {
		t.Fatalf("index-only edits must not appear as current source changes: %#v", got)
	}
	// Removing a file only from the index does not remove its current bytes.
	runGitCmd(t, repo, "rm", "--cached", "-f", "--", "project.L5X")
	got = NewGitService().Status(repo)
	if got.HasError || got.HasChanges || len(got.ChangedFiles) != 0 {
		t.Fatalf("index membership must not invent deletion of current bytes: %#v", got)
	}
}

func TestLocalStatus_IndexRemovalWithConvertedContent(t *testing.T) {
	for _, mode := range []string{"crlf", "lfs"} {
		t.Run(mode, func(t *testing.T) {
			repo := createTestRepo(t)
			defer cleanupTestRepo(t, repo)
			if mode == "crlf" {
				runGitCmd(t, repo, "config", "core.autocrlf", "true")
			} else {
				if !NewCommandRunner().RunGit(repo, "lfs", "version").Success {
					t.Skip("git-lfs is required for filter identity acceptance")
				}
				runGitCmd(t, repo, "lfs", "install", "--local")
				writeComparisonFile(t, repo, ".gitattributes", "*.L5X filter=lfs diff=lfs merge=lfs -text\n")
			}
			writeComparisonFile(t, repo, "project.L5X", "unchanged source\r\n")
			runGitCmd(t, repo, "add", ".")
			runGitCmd(t, repo, "commit", "-m", "baseline")
			runGitCmd(t, repo, "rm", "--cached", "--", "project.L5X")
			svc := NewGitService()
			status := svc.Status(repo)
			capture := svc.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "project.L5X"})
			if status.HasError || status.HasChanges || len(status.ChangedFiles) != 0 || capture.HasError || len(capture.Files) != 0 || capture.FileDiff.RawDiff != "" {
				t.Fatal("unchanged converted source must not be reported as a current edit")
			}
		})
	}
}

func TestCaptureFileComparison_ShallowParentIsUnavailable(t *testing.T) {
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	writeComparisonFile(t, repo, "project.L5X", "previous\n")
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "root")
	writeComparisonFile(t, repo, "project.L5X", "current\n")
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "non-root")
	destination := filepath.Join(t.TempDir(), "shallow")
	runGitCmd(t, repo, "clone", "--depth=1", "--no-local", repo, destination)
	got := NewGitService().CaptureFileComparison(t.Context(), destination, FileComparisonRequest{Kind: "commit", Path: "project.L5X", NewRef: "HEAD"})
	if !got.HasError || got.OldRevision.State == "absent" || got.FileDiff.Status == "added" {
		t.Fatal("a shallow boundary must not invent absence of the previous snapshot")
	}
}

func TestComparisonScopeDoesNotHideIndexFromOperations(t *testing.T) {
	for _, operation := range []string{"clean guard", "stash", "switch"} {
		t.Run(operation, func(t *testing.T) {
			repo := createTestRepo(t)
			defer cleanupTestRepo(t, repo)
			writeComparisonFile(t, repo, "project.L5X", "snapshot A\n")
			runGitCmd(t, repo, "add", ".")
			runGitCmd(t, repo, "commit", "-m", "A")
			branch := strings.TrimSpace(runGitOutput(t, repo, "branch", "--show-current"))
			runGitCmd(t, repo, "checkout", "-b", "other")
			writeComparisonFile(t, repo, "project.L5X", "other snapshot\n")
			runGitCmd(t, repo, "add", ".")
			runGitCmd(t, repo, "commit", "-m", "other")
			runGitCmd(t, repo, "checkout", branch)
			writeComparisonFile(t, repo, "project.L5X", "index B\n")
			runGitCmd(t, repo, "add", ".")
			writeComparisonFile(t, repo, "project.L5X", "snapshot A\n")
			svc := NewGitService()
			if svc.Status(repo).HasChanges {
				t.Fatal("comparison should have no source changes")
			}
			switch operation {
			case "clean guard":
				if svc.requireCleanWorkingTree(repo) == nil {
					t.Fatal("mutation guard ignored the index")
				}
			case "stash":
				if result := svc.StashPush(repo, "keep index"); !result.Success {
					t.Fatal("stash ignored the index")
				}
			case "switch":
				if result := svc.StashAndSwitchBranch(repo, "other", false); result.Success {
					t.Fatal("branch switch ignored pending index changes")
				}
				if current, err := svc.GetCurrentBranch(repo); err != nil || current != branch ||
					runGitOutput(t, repo, "show", ":project.L5X") != "index B\n" || runGitOutput(t, repo, "stash", "list") != "" {
					t.Fatal("refused switch changed the branch, index or stash")
				}
			}
		})
	}
}

func TestCaptureFileComparison_PreservesSurfaceAddition(t *testing.T) {
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	writeComparisonFile(t, repo, "Existing.L5X", "same source\n")
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "baseline")
	base := strings.TrimSpace(runGitOutput(t, repo, "rev-parse", "HEAD"))
	runGitCmd(t, repo, "checkout", "-b", "added-project")
	writeComparisonFile(t, repo, "Added.L5X", "same source\n")
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "new file")
	tip := strings.TrimSpace(runGitOutput(t, repo, "rev-parse", "HEAD"))
	svc := NewGitService()
	detail := svc.ShowCommit(repo, tip)
	if detail.HasError || len(detail.Files) != 1 || detail.Files[0].Status != "added" {
		t.Fatal("history must establish an added file")
	}
	plan, err := prepareMergeTree(svc.runner, repo, base, tip)
	if err != nil || len(plan.Files) != 1 || plan.Files[0].Status != "added" {
		t.Fatal("merge must establish an added file")
	}
	for _, kind := range []string{"commit", "refs"} {
		got := svc.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: kind, Path: "Added.L5X", OldRef: base, NewRef: tip})
		if got.HasError || got.OldRevision.State != "absent" || got.NewRevision.Content != "same source\n" || got.FileDiff.Status != "added" || got.FileDiff.OldPath != "" || !strings.Contains(got.FileDiff.RawDiff, "+same source\n") {
			t.Fatalf("%s substituted an existing source for the proven added-file pair", kind)
		}
	}
}

func TestSaveDisplayedCopyKeepsRecreatedOriginal(t *testing.T) {
	for _, all := range []bool{false, true} {
		t.Run(map[bool]string{false: "selected", true: "all"}[all], func(t *testing.T) {
			repo := createSaveTestRepo(t)
			defer cleanupTestRepo(t, repo)
			writeComparisonFile(t, repo, "Original.L5X", "original source\n")
			runGitCmd(t, repo, "add", ".")
			runGitCmd(t, repo, "commit", "-m", "baseline")
			runGitCmd(t, repo, "mv", "Original.L5X", "Copy.L5X")
			writeComparisonFile(t, repo, "Original.L5X", "original source\n")
			svc := NewGitService()
			files := svc.Status(repo).ChangedFiles
			if len(files) != 1 || files[0].Path != "Copy.L5X" || files[0].Status != "copied" {
				t.Fatal("the current file list must identify the copy")
			}
			var saved OperationResult
			if all {
				saved = svc.CommitAll(repo, "save copy")
			} else {
				saved = svc.CommitFiles(repo, "save copy", []string{"Copy.L5X"})
			}
			if !saved.Success {
				t.Fatal(saved.Error)
			}
			for _, name := range []string{"Original.L5X", "Copy.L5X"} {
				got := svc.ReadFileAtRevisionLarge(repo, name, "HEAD")
				if got.HasError || got.Content != "original source\n" {
					t.Fatalf("saving the displayed copy removed %s from the snapshot", name)
				}
				current, err := os.ReadFile(filepath.Join(repo, name))
				if err != nil || string(current) != "original source\n" {
					t.Fatal("save changed original current bytes")
				}
			}
		})
	}
}

func TestCaseOnlyRenameAndIndependentHardlinkSource(t *testing.T) {
	for _, mode := range []string{"rename", "hardlink", "case hardlink"} {
		t.Run(mode, func(t *testing.T) {
			repo := createSaveTestRepo(t)
			defer cleanupTestRepo(t, repo)
			writeComparisonFile(t, repo, "Original.L5X", "source\n")
			runGitCmd(t, repo, "add", ".")
			runGitCmd(t, repo, "commit", "-m", "baseline")
			destination, expected := "Copy.L5X", "copied"
			if mode != "hardlink" {
				destination = "original.L5X"
			}
			if mode == "rename" {
				expected = "renamed"
			}
			runGitCmd(t, repo, "mv", "Original.L5X", destination)
			if mode != "rename" {
				if _, err := os.Lstat(filepath.Join(repo, "Original.L5X")); err == nil {
					t.Skip("separate case-variant entries require a case-sensitive filesystem")
				}
				if err := os.Link(filepath.Join(repo, destination), filepath.Join(repo, "Original.L5X")); err != nil {
					t.Skipf("hardlinks unavailable: %v", err)
				}
			}
			// Git configuration cannot change whether two literal directory entries exist.
			// These are Linux filesystem tests, not native Windows alias qualification.
			runGitCmd(t, repo, "config", "core.ignorecase", "true")
			svc := NewGitService()
			files := svc.Status(repo).ChangedFiles
			if len(files) != 1 || files[0].Status != expected {
				t.Fatal("literal directory entries must determine recreated-source identity")
			}
			if result := svc.CommitFiles(repo, "save destination", []string{destination}); !result.Success {
				t.Fatal(result.Error)
			}
			paths := strings.Split(strings.TrimSpace(runGitOutput(t, repo, "ls-tree", "--name-only", "HEAD")), "\n")
			if mode == "rename" && (len(paths) != 1 || paths[0] != destination) {
				t.Fatal("case-only rename was not saved")
			}
			if mode != "rename" && len(paths) != 2 {
				t.Fatal("independent hardlink source disappeared from the snapshot")
			}
			if got := svc.ReadFileAtRevisionLarge(repo, destination, "HEAD"); got.HasError || got.Content != "source\n" {
				t.Fatal("destination source was not saved")
			}
		})
	}
}

func TestRenamedSourceWithParentReplacedByFile(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	writeComparisonFile(t, repo, "Folder/Original.L5X", "source\n")
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "baseline")
	runGitCmd(t, repo, "mv", "Folder/Original.L5X", "Copy.L5X")
	if err := os.Remove(filepath.Join(repo, "Folder")); err != nil {
		t.Fatal(err)
	}
	writeComparisonFile(t, repo, "Folder", "unselected current file\n")
	svc := NewGitService()
	if status := svc.Status(repo); status.HasError || len(status.ChangedFiles) != 2 {
		t.Fatal("non-directory parent must prove the old path is absent")
	}
	if capture := svc.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "Copy.L5X"}); capture.HasError || capture.FileDiff.Status != "renamed" {
		t.Fatal("valid rename comparison became unavailable")
	}
	if result := svc.CommitFiles(repo, "save rename", []string{"Copy.L5X"}); !result.Success {
		t.Fatal(result.Error)
	}
	if got := svc.ReadFileAtRevisionLarge(repo, "Copy.L5X", "HEAD"); got.HasError || got.Content != "source\n" {
		t.Fatal("rename was not saved")
	}
	if got := runGitOutput(t, repo, "ls-tree", "--name-only", "HEAD"); strings.TrimSpace(got) != "Copy.L5X" {
		t.Fatal("saved the unselected replacement parent")
	}
	if current, err := os.ReadFile(filepath.Join(repo, "Folder")); err != nil || string(current) != "unselected current file\n" {
		t.Fatal("changed the unselected replacement parent")
	}
}

func TestComparisonAbsentChildWhenParentBecomesFile(t *testing.T) {
	for _, committed := range []bool{true, false} {
		t.Run(map[bool]string{true: "saved", false: "unborn"}[committed], func(t *testing.T) {
			repo := createTestRepo(t)
			defer cleanupTestRepo(t, repo)
			writeComparisonFile(t, repo, "Folder/Original.L5X", "source\n")
			runGitCmd(t, repo, "add", ".")
			if committed {
				runGitCmd(t, repo, "commit", "-m", "baseline")
			}
			if err := os.RemoveAll(filepath.Join(repo, "Folder")); err != nil {
				t.Fatal(err)
			}
			writeComparisonFile(t, repo, "Folder", "current parent file\n")
			svc := NewGitService()
			status := svc.Status(repo)
			if status.HasError {
				t.Fatal("parent replacement must not disable the file list")
			}
			if !committed {
				for _, file := range status.ChangedFiles {
					if file.Path == "Folder/Original.L5X" {
						t.Fatal("absent staged child was invented as a current addition")
					}
				}
			}
			capture := svc.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "Folder/Original.L5X"})
			if capture.HasError || capture.FileDiff.HasError || capture.NewRevision.State != "absent" {
				t.Fatal("non-directory ancestor must prove current child absence")
			}
			if committed && (capture.OldRevision.State != "present" || capture.FileDiff.Status != "deleted" || !strings.Contains(capture.FileDiff.RawDiff, "-source\n")) {
				t.Fatal("saved child deletion lost its actual pair")
			}
			if !committed && (capture.OldRevision.State != "absent" || capture.FileDiff.RawDiff != "") {
				t.Fatal("an unborn absent child must not produce an addition")
			}
		})
	}
}

func TestCaptureFileComparison_RealCorpus(t *testing.T) {
	// Private input paths are opt-in. Originals never enter this repository.
	var cases []struct{ Name, A, B, C string }
	manifest := os.Getenv("IOFABRIK_COMPARISON_CORPUS")
	if manifest == "" {
		t.Skip("set IOFABRIK_COMPARISON_CORPUS to the inspected private corpus manifest")
	}
	data, err := os.ReadFile(manifest)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatal(err)
	}
	if len(cases) < 2 {
		t.Fatal("both inspected corpora are required")
	}
	for _, c := range cases {
		t.Run(c.Name, func(t *testing.T) {
			a, err := os.ReadFile(c.A)
			if err != nil {
				t.Fatal(err)
			}
			b, err := os.ReadFile(c.B)
			if err != nil {
				t.Fatal(err)
			}
			current, err := os.ReadFile(c.C)
			if err != nil {
				t.Fatal(err)
			}
			repo := createTestRepo(t)
			defer cleanupTestRepo(t, repo)
			writeComparisonFile(t, repo, "project.L5X", string(a))
			runGitCmd(t, repo, "add", ".")
			runGitCmd(t, repo, "commit", "-m", "A")
			writeComparisonFile(t, repo, "project.L5X", string(b))
			runGitCmd(t, repo, "add", ".")
			writeComparisonFile(t, repo, "project.L5X", string(current))
			got := NewGitService().CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "project.L5X"})
			if got.HasError || got.FileDiff.HasError || got.OldRevision.Content != string(a) || got.NewRevision.Content != string(current) {
				t.Fatal("real-corpus pair differs from independently read original bytes")
			}
			if reflect.DeepEqual(a, current) {
				t.Fatal("acceptance pair must contain an independently inspected edit")
			}
			for _, path := range []string{c.A, c.B, c.C} {
				before, err := os.ReadFile(path)
				if err != nil {
					t.Fatal(err)
				}
				if path == c.A && string(before) != string(a) || path == c.B && string(before) != string(b) || path == c.C && string(before) != string(current) {
					t.Fatal("original changed")
				}
			}
		})
	}
}

func writeComparisonFile(t *testing.T, repo, name, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(filepath.Join(repo, name)), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, name), []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
}

func TestCaptureFileComparisonCanOutlastOneCommand(t *testing.T) {
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	writeComparisonFile(t, repo, "project.L5X", "saved\n")
	runGitCmd(t, repo, "add", "-A")
	runGitCmd(t, repo, "commit", "-m", "Save project")
	writeComparisonFile(t, repo, "project.L5X", "changed\n")
	svc := NewGitService()
	svc.runner.Timeout = 2 * time.Second

	got := svc.captureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "project.L5X", Status: "modified"}, func() {
		time.Sleep(svc.runner.Timeout)
	})
	if got.HasError || got.OldRevision.Content != "saved\n" || got.NewRevision.Content != "changed\n" {
		t.Fatalf("expected both versions after more than one command limit, got %q", got.Error)
	}
}
