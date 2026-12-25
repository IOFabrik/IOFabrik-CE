package services

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"iofabrik/internal/acdpair"
	"iofabrik/internal/ldsdkprotocol"
)

// rebuildFakeHelper builds an ACD whose bytes identify the files it was given.
func rebuildFakeHelper(t *testing.T, change func(ldsdkprotocol.Request, *ldsdkprotocol.Result)) func(context.Context, string, io.Writer, io.Writer, string, ...string) CommandResult {
	t.Helper()
	return func(_ context.Context, work string, stdout, _ io.Writer, _ string, args ...string) CommandResult {
		fail := func(err error) CommandResult { t.Error(err); return CommandResult{} }
		data, err := os.ReadFile(args[1])
		if err != nil {
			return fail(err)
		}
		var request ldsdkprotocol.Request
		if err := json.Unmarshal(data, &request); err != nil {
			return fail(err)
		}
		for _, stage := range []string{"reconstruct", "build", "export", "explode"} {
			line, _ := json.Marshal(ldsdkprotocol.Progress{ProtocolVersion: ldsdkprotocol.Version, OperationID: request.OperationID, Stage: stage})
			_, _ = stdout.Write(append(line, '\n'))
		}
		output := filepath.Join(work, "output")
		if err := os.CopyFS(output, os.DirFS(request.SourcePath)); err != nil {
			return fail(err)
		}
		if err := os.WriteFile(filepath.Join(output, ".gitattributes"), []byte(acdpair.Attributes), 0600); err != nil {
			return fail(err)
		}
		files := previewFixtureInventory(t, output)
		inventory, _ := json.Marshal(files)
		acd := "built from " + acdpair.HashBytes(inventory).SHA256
		if err := os.WriteFile(filepath.Join(work, ldsdkprotocol.RebuiltACD), []byte(acd), 0600); err != nil {
			return fail(err)
		}
		manifest := acdpair.Manifest{SchemaVersion: acdpair.SchemaVersion, Source: acdpair.File{Digest: acdpair.HashBytes([]byte(acd))},
			Generator: acdpair.Generator{HelperVersion: ldsdkprotocol.HelperVersion, VendorRevision: ldsdkprotocol.VendorRevision, FormatVersion: ldsdkprotocol.FormatVersion}, Files: files}
		for _, f := range files {
			if f.Path == acdpair.OptionsPath {
				manifest.Generator.ConfigurationSHA256 = f.SHA256
			}
		}
		result := ldsdkprotocol.Result{ProtocolVersion: ldsdkprotocol.Version, OperationID: request.OperationID, Success: true,
			OutputRoot: output, SDKCleanupConfirmed: true, Manifest: &manifest}
		if change != nil {
			change(request, &result)
		}
		if err := previewWriteJSON(filepath.Join(work, "result.json"), result); err != nil {
			return fail(err)
		}
		return CommandResult{Success: result.Success}
	}
}

func rebuildTestService(t *testing.T) *PreviewGenerationService {
	t.Helper()
	s, _, _ := previewTestService(t)
	s.runHelper = rebuildFakeHelper(t, nil)
	return s
}

func changedOnBoth(t *testing.T) string {
	t.Helper()
	speed, level := tagXML("Speed", "1"), tagXML("Level", "1")
	return newProjectRepo(t,
		map[string]string{"Tags/Speed.xml": speed, "Tags/Level.xml": level},
		map[string]string{"Tags/Speed.xml": tagXML("Speed", "2"), "Tags/Level.xml": level},
		map[string]string{"Tags/Speed.xml": speed, "Tags/Level.xml": tagXML("Level", "2")})
}

func requireSavedPair(t *testing.T, repo, revision string) acdpair.Manifest {
	t.Helper()
	snapshot, err := readACDTree(t.Context(), NewCommandRunner(), repo, revision)
	if err != nil {
		t.Fatal(err)
	}
	manifest, err := acdpair.ValidateGroup(snapshot, rebuildACD)
	if err != nil {
		t.Fatal(err)
	}
	return manifest
}

func planRebuild(t *testing.T, s *IntegrationSessionService, repo string) (LocalMergeReview, ACDRebuildPlan) {
	t.Helper()
	review := s.PrepareLocalMergeReview(repo, "feature", "main")
	if review.Status.State != "ready" {
		t.Fatalf("review is not ready: %+v", review.Status)
	}
	plan := s.PlanLocalMergeRebuild(repo, review.ID, nil)
	if !plan.Success || len(plan.Projects) != 1 || plan.Projects[0].Project != rebuildACD {
		t.Fatalf("unexpected rebuild plan: %+v", plan)
	}
	return review, plan
}

func TestLocalMergeSavesAVerifiedACDInOneCommit(t *testing.T) {
	for _, storage := range []string{"Git", "Git LFS"} {
		t.Run(storage, func(t *testing.T) {
			builder, repo := rebuildTestService(t), changedOnBoth(t)
			if storage == "Git LFS" {
				for _, branch := range []string{"main", "feature"} {
					runGitCmd(t, repo, "switch", branch)
					runGitCmd(t, repo, "lfs", "install", "--local")
					writeActionFile(t, repo, ".gitattributes", []byte("*.ACD filter=lfs diff=lfs merge=lfs -text\n"))
					runGitCmd(t, repo, "add", "--renormalize", ".")
					runGitCmd(t, repo, "add", ".gitattributes")
					runGitCmd(t, repo, "commit", "-m", "store ACD files in Git LFS")
				}
			}
			s := newTestIntegrationService(t)
			review, plan := planRebuild(t, s, repo)
			if built := builder.BuildACD(repo, plan.Tree, rebuildACD, newPreviewOperationID()); !built.Success || len(built.Unchecked) != 0 {
				t.Fatalf("build failed: %+v", built)
			}
			target := revParse(t, repo, "main")
			result := s.ApplyLocalMergeReview(repo, review.ID, nil, rebuildACD)
			if result.State != "applied" || revParse(t, repo, "main~1") != target {
				t.Fatalf("merge was not saved as one commit: %+v", result)
			}
			manifest := requireSavedPair(t, repo, "main")
			for name, value := range map[string]string{"Tags/Speed.xml": tagXML("Speed", "2"), "Tags/Level.xml": tagXML("Level", "2")} {
				if got := runGitOutput(t, repo, "show", "main:"+rebuildContent+name); got != value {
					t.Fatalf("%s = %q", name, got)
				}
			}
			saved := runGitOutput(t, repo, "show", "main:"+rebuildACD)
			if storage == "Git LFS" {
				object := manifest.Source.SHA256
				data, err := os.ReadFile(filepath.Join(repo, ".git", "lfs", "objects", object[:2], object[2:4], object))
				if err != nil || !strings.HasPrefix(saved, "version https://git-lfs") {
					t.Fatalf("ACD was not stored in Git LFS: %q, %v", saved, err)
				}
				saved = string(data)
			}
			if !strings.HasPrefix(saved, "built from ") {
				t.Fatalf("unexpected ACD: %q", saved)
			}
			if got, _ := os.ReadFile(filepath.Join(repo, rebuildACD)); string(got) != "feature ACD" || runGitOutput(t, repo, "status", "--porcelain") != "" {
				t.Fatalf("the merge changed open project files: %q", got)
			}
		})
	}
}

func TestLocalMergeSavesNoACDWithoutConfirmation(t *testing.T) {
	builder, repo := rebuildTestService(t), changedOnBoth(t)
	s := newTestIntegrationService(t)
	review, plan := planRebuild(t, s, repo)
	if built := builder.BuildACD(repo, plan.Tree, rebuildACD, newPreviewOperationID()); !built.Success {
		t.Fatal(built)
	}
	if result := s.ApplyLocalMergeReview(repo, review.ID, nil); result.State != "applied" {
		t.Fatalf("merge without the ACD failed: %+v", result)
	}
	if got := runGitOutput(t, repo, "show", "main:"+rebuildACD); got != "main ACD" {
		t.Fatalf("unconfirmed ACD was saved: %q", got)
	}
}

func TestRebuildFailureKeepsNoACD(t *testing.T) {
	builder, repo := rebuildTestService(t), changedOnBoth(t)
	s := newTestIntegrationService(t)
	review, plan := planRebuild(t, s, repo)
	changed := acdpair.ContentRoot + "/Tags/Speed.xml"
	failure := func(code string, diagnostics string) {
		builder.runHelper = rebuildFakeHelper(t, func(request ldsdkprotocol.Request, result *ldsdkprotocol.Result) {
			*result = ldsdkprotocol.Result{ProtocolVersion: ldsdkprotocol.Version, OperationID: request.OperationID,
				FailureCode: code, DiagnosticReference: "diagnostics.log", SDKCleanupConfirmed: true}
			if code == "contentDiffers" {
				result.Differences = []string{changed}
			}
			if err := os.WriteFile(filepath.Join(request.WorkDirectory, "diagnostics.log"), []byte(diagnostics), 0600); err != nil {
				t.Error(err)
			}
		})
	}
	for _, tc := range []struct{ code, diagnostics, message string }{
		{"contentDiffers", "", "does not match the merged files"},
		{"buildFailed", "", "could not build an ACD"},
		{"versionUnavailable", "OperationFailedException: Required Logix Designer version: 36.0 is not installed.", "version 36.0 is not installed"},
	} {
		failure(tc.code, tc.diagnostics)
		built := builder.BuildACD(repo, plan.Tree, rebuildACD, newPreviewOperationID())
		if built.Success || !strings.Contains(built.Error, tc.message) || slices.Contains(built.Differences, changed) != (tc.code == "contentDiffers") {
			t.Fatalf("%s: unexpected result: %+v", tc.code, built)
		}
	}
	build := rebuildFakeHelper(t, nil)
	builder.helperTimeout = time.Millisecond
	builder.runHelper = func(ctx context.Context, work string, stdout, stderr io.Writer, helper string, args ...string) CommandResult {
		<-ctx.Done()
		return build(ctx, work, stdout, stderr, helper, args...)
	}
	if built := builder.BuildACD(repo, plan.Tree, rebuildACD, newPreviewOperationID()); built.Success || !strings.Contains(built.Error, "timed out") {
		t.Fatalf("timeout was not reported: %+v", built)
	}
	if builder.OpenBuiltACD(repo, plan.Tree, rebuildACD).Success {
		t.Fatal("a failed build offered a file")
	}
	if result := s.ApplyLocalMergeReview(repo, review.ID, nil, rebuildACD); result.Reason != "acd_unavailable" || revParse(t, repo, "main") != review.TargetRevision {
		t.Fatalf("a failed build was saved: %+v", result)
	}
	if result := s.ApplyLocalMergeReview(repo, review.ID, nil); result.State != "applied" {
		t.Fatalf("a failed build blocked the merge: %+v", result)
	}
}

func TestChangedBranchCannotReceiveAnEarlierACD(t *testing.T) {
	builder, repo := rebuildTestService(t), changedOnBoth(t)
	s := newTestIntegrationService(t)
	review, plan := planRebuild(t, s, repo)
	if built := builder.BuildACD(repo, plan.Tree, rebuildACD, newPreviewOperationID()); !built.Success {
		t.Fatal(built)
	}
	saveProject(t, repo, "later ACD", map[string]string{"Tags/Speed.xml": tagXML("Speed", "1"), "Tags/Level.xml": tagXML("Level", "3")})
	if result := s.ApplyLocalMergeReview(repo, review.ID, nil, rebuildACD); result.State != "stale" {
		t.Fatalf("the earlier review was saved: %+v", result)
	}
	review, _ = planRebuild(t, s, repo)
	if result := s.ApplyLocalMergeReview(repo, review.ID, nil, rebuildACD); result.Reason != "acd_unavailable" {
		t.Fatalf("an ACD from earlier files was saved: %+v", result)
	}
}

func TestBlockedProjectCannotSaveABuiltACD(t *testing.T) {
	builder, repo := rebuildTestService(t), changedOnBoth(t)
	commitFileAt(t, repo, rebuildACD, "later save", "save ACD only")
	s := newTestIntegrationService(t)
	review, plan := planRebuild(t, s, repo)
	if plan.Projects[0].Blocked == "" {
		t.Fatal("outdated preview was not blocked")
	}
	if built := builder.BuildACD(repo, plan.Tree, rebuildACD, newPreviewOperationID()); !built.Success {
		t.Fatal(built)
	}
	if result := s.ApplyLocalMergeReview(repo, review.ID, nil, rebuildACD); result.Reason != "acd_unavailable" {
		t.Fatalf("a blocked project was saved: %+v", result)
	}
}

// refuseCommitAndListACDs plants a hook that refuses the next commit. The result
// checks that the new ACD was in the project folder before the commit, so a
// crash cannot lose it, and that the refused commit left no file behind.
func refuseCommitAndListACDs(t *testing.T, repo string) (check func()) {
	t.Helper()
	list := filepath.ToSlash(filepath.Join(t.TempDir(), "list"))
	hook := filepath.Join(repo, ".git", "hooks", "reference-transaction")
	script := fmt.Sprintf("#!/bin/sh\n[ \"$1\" = prepared ] || exit 0\nls '%s' > '%s'\nexit 1\n", filepath.ToSlash(repo), list)
	if err := errors.Join(os.MkdirAll(filepath.Dir(hook), 0755), os.WriteFile(hook, []byte(script), 0755)); err != nil {
		t.Fatal(err)
	}
	before, err := filepath.Glob(filepath.Join(repo, "*.ACD"))
	if err != nil {
		t.Fatal(err)
	}
	return func() {
		t.Helper()
		during, readErr := os.ReadFile(list)
		after, err := filepath.Glob(filepath.Join(repo, "*.ACD"))
		if err := errors.Join(readErr, err, os.Remove(hook)); err != nil {
			t.Fatal(err)
		}
		if strings.Count(string(during), ".ACD") != len(before)+1 {
			t.Fatalf("the new ACD was not saved before the commit: %s", during)
		}
		if !slices.Equal(before, after) {
			t.Fatalf("a refused commit left another ACD: %v", after)
		}
	}
}

// refuseNewFiles makes the project folder refuse new files until allow is called.
func refuseNewFiles(t *testing.T, repo string) (allow func()) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("a read-only folder still accepts new files")
	}
	allow = func() { _ = os.Chmod(repo, 0700) }
	t.Cleanup(allow)
	if err := os.Chmod(repo, 0500); err != nil {
		t.Fatal(err)
	}
	return allow
}

// A crash can repeat a save, and the second file would look like another build.
func TestRebuiltACDIsSavedOnce(t *testing.T) {
	root := t.TempDir()
	built := filepath.Join(t.TempDir(), "built.ACD")
	if err := os.WriteFile(built, []byte("built"), 0600); err != nil {
		t.Fatal(err)
	}
	writeActionFile(t, root, "Line-rebuilt.ACD", []byte("another build"))
	outside := map[string]string{rebuildACD: built}
	for range 2 {
		message, undo, failure := saveOutsideGit(root, outside)
		if failure != "" || !strings.Contains(message, "Line-rebuilt-2.ACD") {
			t.Fatalf("message = %q, failure = %q", message, failure)
		}
		defer undo()
	}
	files, err := filepath.Glob(filepath.Join(root, "*"))
	if err != nil || len(files) != 2 {
		t.Fatalf("the same ACD was saved twice: %v, %v", files, err)
	}
	// Undo belongs to the save that created the file.
	_, undo, _ := saveOutsideGit(root, outside)
	undo()
	if _, err := os.Stat(filepath.Join(root, "Line-rebuilt-2.ACD")); err != nil {
		t.Fatalf("undo removed a file from an earlier save: %v", err)
	}
	// One missing ACD keeps the others out of the project folder too.
	outside = map[string]string{"Alpha.ACD": built, "Beta.ACD": built + ".missing"}
	if message, _, failure := saveOutsideGit(root, outside); message != "" || !strings.Contains(failure, "Beta.ACD") {
		t.Fatalf("message = %q, failure = %q", message, failure)
	}
	if _, err := os.Stat(filepath.Join(root, "Alpha-rebuilt.ACD")); !os.IsNotExist(err) {
		t.Fatalf("a failed save left a file: %v", err)
	}
}

func TestLocalMergeSavesAnUntrackedACDBesideTheOriginal(t *testing.T) {
	builder, repo := rebuildTestService(t), newFeatureBranchRepo(t)
	speed, level := tagXML("Speed", "1"), tagXML("Level", "1")
	writeActionFile(t, repo, ".gitignore", []byte("*.ACD\n"))
	saveProject(t, repo, "base ACD", map[string]string{"Tags/Speed.xml": speed, "Tags/Level.xml": level})
	runGitCmd(t, repo, "branch", "-f", "main", "HEAD")
	saveProject(t, repo, "feature ACD", map[string]string{"Tags/Speed.xml": speed, "Tags/Level.xml": tagXML("Level", "2")})
	runGitCmd(t, repo, "switch", "main")
	saveProject(t, repo, "main ACD", map[string]string{"Tags/Speed.xml": tagXML("Speed", "2"), "Tags/Level.xml": level})
	runGitCmd(t, repo, "switch", "feature")
	writeActionFile(t, repo, "Line-rebuilt.ACD", []byte("earlier rebuild"))
	s := newTestIntegrationService(t)
	review, plan := planRebuild(t, s, repo)
	if built := builder.BuildACD(repo, plan.Tree, rebuildACD, newPreviewOperationID()); !built.Success {
		t.Fatal(built)
	}
	allow := refuseNewFiles(t, repo)
	if result := s.ApplyLocalMergeReview(repo, review.ID, nil, rebuildACD); result.Reason != "acd_unavailable" ||
		!strings.Contains(result.Message, "could not be saved in the project folder") || revParse(t, repo, "main") != review.TargetRevision {
		t.Fatalf("merged a preview without its ACD: %+v", result)
	}
	allow()
	saved := refuseCommitAndListACDs(t, repo)
	if result := s.ApplyLocalMergeReview(repo, review.ID, nil, rebuildACD); result.State == "applied" {
		t.Fatal("the hook did not refuse the commit")
	}
	saved()
	result := s.ApplyLocalMergeReview(repo, review.ID, nil, rebuildACD)
	if result.State != "applied" || !strings.Contains(result.Message, "Line-rebuilt-2.ACD") {
		t.Fatalf("unexpected result: %+v", result)
	}
	if runGitOutput(t, repo, "ls-tree", "main", "--", rebuildACD) != "" {
		t.Fatal("an ACD outside Git was added to the commit")
	}
	for name, prefix := range map[string]string{rebuildACD: "main ACD", "Line-rebuilt.ACD": "earlier rebuild", "Line-rebuilt-2.ACD": "built from "} {
		if data, err := os.ReadFile(filepath.Join(repo, name)); err != nil || !strings.HasPrefix(string(data), prefix) {
			t.Fatalf("%s = %q, %v", name, data, err)
		}
	}
}

func TestStudioCopyCannotChangeTheSavedACD(t *testing.T) {
	builder, repo := rebuildTestService(t), changedOnBoth(t)
	s := newTestIntegrationService(t)
	review, plan := planRebuild(t, s, repo)
	stages := []string{}
	builder.onProgress = func(p ProgressUpdate) { stages = append(stages, p.Phase) }
	builder.runHelper = rebuildFakeHelper(t, func(_ ldsdkprotocol.Request, result *ldsdkprotocol.Result) {
		result.Unchecked = []string{ldsdkprotocol.UncheckedSafetyLock}
	})
	for range 2 {
		built := builder.BuildACD(repo, plan.Tree, rebuildACD, newPreviewOperationID())
		if !built.Success || !slices.Equal(built.Unchecked, []string{ldsdkprotocol.UncheckedSafetyLock}) {
			t.Fatalf("unexpected build: %+v", built)
		}
	}
	if strings.Join(stages, ",") != "starting,reconstruct,build,export,explode" {
		t.Fatalf("the same files were built again: %v", stages)
	}
	opened := ""
	builder.openFile = func(name string) error { opened = name; return nil }
	if result := builder.OpenBuiltACD(repo, plan.Tree, rebuildACD); !result.Success || filepath.Base(opened) != rebuildACD {
		t.Fatalf("copy was not opened: %+v, %q", result, opened)
	}
	if err := os.WriteFile(opened, []byte("changed in Studio 5000"), 0600); err != nil {
		t.Fatal(err)
	}
	// The engineer verifies what IOFabrik saves, not an earlier edited copy.
	if result := builder.OpenBuiltACD(repo, plan.Tree, rebuildACD); !result.Success || filepath.Base(opened) != rebuildACD {
		t.Fatalf("copy was not opened again: %+v, %q", result, opened)
	}
	if data, err := os.ReadFile(opened); err != nil || !strings.HasPrefix(string(data), "built from ") {
		t.Fatalf("an edited copy was opened again: %q, %v", data, err)
	}
	if result := s.ApplyLocalMergeReview(repo, review.ID, nil, rebuildACD); result.State != "applied" {
		t.Fatal(result)
	}
	requireSavedPair(t, repo, "main")
	if got := runGitOutput(t, repo, "show", "main:"+rebuildACD); !strings.HasPrefix(got, "built from ") {
		t.Fatalf("saved %q", got)
	}
}

func TestOldBuiltACDsAreRemoved(t *testing.T) {
	builder, repo := rebuildTestService(t), changedOnBoth(t)
	_, plan := planRebuild(t, newTestIntegrationService(t), repo)
	folder := filepath.Join(builder.stateDir, "rebuilt")
	for name, age := range map[string]time.Duration{"old": builtRetention + time.Hour, "recent": time.Hour} {
		writeActionFile(t, folder, name+"/"+builtRecord, []byte("[]"))
		saved := time.Now().Add(-age)
		if err := os.Chtimes(filepath.Join(folder, name), saved, saved); err != nil {
			t.Fatal(err)
		}
	}
	if built := builder.BuildACD(repo, plan.Tree, rebuildACD, newPreviewOperationID()); !built.Success {
		t.Fatal(built)
	}
	if _, err := os.Stat(filepath.Join(folder, "old")); !os.IsNotExist(err) {
		t.Fatal("an old build was kept")
	}
	if _, err := os.Stat(filepath.Join(folder, "recent")); err != nil {
		t.Fatal("a recent build was removed")
	}
}

func TestDamagedBuiltACDIsBuiltAgain(t *testing.T) {
	builder, repo := rebuildTestService(t), changedOnBoth(t)
	s := newTestIntegrationService(t)
	review, plan := planRebuild(t, s, repo)
	dir, err := builtDirectory(builder.runner, repo, plan.Tree, rebuildACD)
	if err != nil {
		t.Fatal(err)
	}
	builder.openFile = func(string) error { return nil }
	builds := 0
	builder.onProgress = func(p ProgressUpdate) {
		if p.Phase == "build" {
			builds++
		}
	}
	build := func() {
		t.Helper()
		if built := builder.BuildACD(repo, plan.Tree, rebuildACD, newPreviewOperationID()); !built.Success {
			t.Fatal(built)
		}
	}
	build()
	for i, name := range []string{ldsdkprotocol.RebuiltACD, "output/" + acdpair.ContentRoot + "/Tags/Speed.xml", "output/" + acdpair.ManifestName} {
		if err := os.Truncate(filepath.Join(dir, filepath.FromSlash(name)), 1); err != nil {
			t.Fatal(err)
		}
		if result := builder.OpenBuiltACD(repo, plan.Tree, rebuildACD); result.Success {
			t.Fatalf("opened a build with a damaged %s", name)
		}
		if result := s.ApplyLocalMergeReview(repo, review.ID, nil, rebuildACD); result.Reason != "acd_unavailable" {
			t.Fatalf("saved a build with a damaged %s: %+v", name, result)
		}
		if build(); builds != i+2 {
			t.Fatalf("a build with a damaged %s was used again", name)
		}
	}
	if result := s.ApplyLocalMergeReview(repo, review.ID, nil, rebuildACD); result.State != "applied" {
		t.Fatal(result)
	}
}
