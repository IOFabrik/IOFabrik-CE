package services

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func unsetComparisonEnv(t *testing.T, key string) {
	t.Helper()
	t.Setenv(key, "")
	if err := os.Unsetenv(key); err != nil {
		t.Fatal(err)
	}
}
func comparisonStoredObject(t *testing.T, repo string, data string) string {
	t.Helper()
	name := filepath.Join(repo, "controlled-replacement-input")
	if err := os.WriteFile(name, []byte(data), 0600); err != nil {
		t.Fatal(err)
	}
	oid := strings.TrimSpace(actionGit(t, repo, "hash-object", "-w", "--no-filters", name))
	if err := os.Remove(name); err != nil {
		t.Fatal(err)
	}
	return oid
}
func comparisonReplacementFixture(t *testing.T, kind string) (repo, original, target, ref string) {
	t.Helper()
	repo = createTestRepo(t)
	t.Cleanup(func() { cleanupTestRepo(t, repo) })
	writeComparisonFile(t, repo, "Controller.L5X", "saved\n")
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Controlled original generation")
	ref = strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	if kind == "blob" {
		original = strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD:Controller.L5X"))
		target = comparisonStoredObject(t, repo, "replacement\n")
	} else {
		original = ref
		writeComparisonFile(t, repo, "Controller.L5X", "replacement\n")
		runGitCmd(t, repo, "add", "Controller.L5X")
		tree := strings.TrimSpace(actionGit(t, repo, "write-tree"))
		target = strings.TrimSpace(actionGit(t, repo, "commit-tree", tree, "-m", "Controlled replacement root"))
	}
	return
}

func TestComparisonCapturePreservesReplacementRefs(t *testing.T) {
	for _, kind := range []string{"blob", "commit"} {
		t.Run(kind, func(t *testing.T) {
			unsetComparisonEnv(t, "GIT_NO_REPLACE_OBJECTS")
			unsetComparisonEnv(t, "GIT_REPLACE_REF_BASE")
			unsetComparisonEnv(t, "GIT_NAMESPACE")
			repo, original, target, ref := comparisonReplacementFixture(t, kind)
			runGitCmd(t, repo, "replace", original, target)
			physical := "replacement\n"
			if kind == "commit" {
				physical = "saved\n"
			}
			writeComparisonFile(t, repo, "Controller.L5X", physical)
			want := actionGit(t, repo, "show", "HEAD:Controller.L5X")
			oracle := actionGit(t, repo, "diff", "--name-status", "-z", "HEAD", "--")
			if want != "replacement\n" || kind == "blob" && oracle != "" || kind == "commit" && oracle != "M\x00Controller.L5X\x00" {
				t.Fatal("ordinary Git replacement oracle differs")
			}
			svc := NewGitService()
			working := svc.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "Controller.L5X"})
			if working.HasError || working.OldRevision.Content != want || working.NewRevision.Content != physical || working.FileDiff.HasError || len(working.Files) != map[bool]int{true: 1, false: 0}[oracle != ""] {
				t.Fatal("private view changed replacement scope or original bytes")
			}
			status := svc.LocalStatus(repo)
			if status.HasError || status.HasChanges != (oracle != "") || len(status.ChangedFiles) != len(working.Files) {
				t.Fatal("replacement interpretation differs between working review and local status")
			}
			historical := svc.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "refs", Path: "Controller.L5X", OldRef: ref, NewRef: ref})
			if historical.HasError || historical.OldRevision.Content != want || historical.NewRevision.Content != want || len(historical.Files) != 0 || historical.FileDiff.HasError || historical.FileDiff.RawDiff != "" {
				t.Fatal("immutable original did not use effective replacement bytes")
			}
			history := svc.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "commit", Path: "Controller.L5X", NewRef: ref})
			if history.HasError || history.OldRevision.State != "absent" || history.NewRevision.Content != want || len(history.Files) != 1 || history.Files[0].Status != "added" {
				t.Fatal("replacement root commit invented an old project or lost the source")
			}
		})
	}
}

func TestComparisonCaptureHonorsReplacementControls(t *testing.T) {
	for _, control := range []string{"disabled-empty", "disabled-zero", "disabled-one", "config-disabled", "custom-base", "empty-base", "namespace"} {
		t.Run(control, func(t *testing.T) {
			unsetComparisonEnv(t, "GIT_NO_REPLACE_OBJECTS")
			unsetComparisonEnv(t, "GIT_REPLACE_REF_BASE")
			unsetComparisonEnv(t, "GIT_NAMESPACE")
			repo, original, target, _ := comparisonReplacementFixture(t, "blob")
			base := "refs/replace/"
			switch control {
			case "custom-base":
				base = "refs/review-replace/"
				t.Setenv("GIT_REPLACE_REF_BASE", base)
			case "prefix-base":
				base = "refs/review-prefix/sub/"
				t.Setenv("GIT_REPLACE_REF_BASE", "refs/review-prefix")
			case "empty-base":
				base = "refs/review-empty/"
				t.Setenv("GIT_REPLACE_REF_BASE", "")
			case "namespace":
				t.Setenv("GIT_NAMESPACE", "review")
			}
			runGitCmd(t, repo, "update-ref", base+original, target)
			switch control {
			case "disabled-empty":
				t.Setenv("GIT_NO_REPLACE_OBJECTS", "")
			case "disabled-zero":
				t.Setenv("GIT_NO_REPLACE_OBJECTS", "0")
			case "disabled-one":
				t.Setenv("GIT_NO_REPLACE_OBJECTS", "1")
			case "config-disabled":
				runGitCmd(t, repo, "config", "core.useReplaceRefs", "false")
			}
			want := actionGit(t, repo, "show", "HEAD:Controller.L5X")
			writeComparisonFile(t, repo, "Controller.L5X", want)
			if actionGit(t, repo, "diff", "--name-status", "-z", "HEAD", "--") != "" {
				t.Fatal("ordinary controlled Git state is not clean")
			}
			got := NewGitService().CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "Controller.L5X"})
			if got.HasError || got.OldRevision.Content != want || got.NewRevision.Content != want || len(got.Files) != 0 || got.FileDiff.HasError || got.FileDiff.RawDiff != "" {
				t.Fatal("inherited replacement control changed effective scope or bytes")
			}
		})
	}
}

func TestComparisonCaptureRejectsReplacementPolicyRaces(t *testing.T) {
	for _, kind := range []string{"blob", "commit"} {
		for _, change := range []string{"install", "retarget", "remove", "disable-env", "change-base", "disable-config"} {
			t.Run(kind+"/"+change, func(t *testing.T) {
				unsetComparisonEnv(t, "GIT_NO_REPLACE_OBJECTS")
				unsetComparisonEnv(t, "GIT_REPLACE_REF_BASE")
				unsetComparisonEnv(t, "GIT_NAMESPACE")
				repo, original, target, _ := comparisonReplacementFixture(t, kind)
				if change != "install" {
					runGitCmd(t, repo, "replace", original, target)
				}
				writeComparisonFile(t, repo, "Controller.L5X", "replacement\n")
				other := comparisonStoredObject(t, repo, "another replacement\n")
				if kind == "commit" {
					writeComparisonFile(t, repo, "Controller.L5X", "another replacement\n")
					runGitCmd(t, repo, "add", "Controller.L5X")
					tree := strings.TrimSpace(actionGit(t, repo, "write-tree"))
					other = strings.TrimSpace(actionGit(t, repo, "commit-tree", tree, "-m", "Controlled second replacement root"))
					writeComparisonFile(t, repo, "Controller.L5X", "replacement\n")
				}
				changed := false
				got := NewGitService().captureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "Controller.L5X"}, func() {
					changed = true
					switch change {
					case "install":
						runGitCmd(t, repo, "replace", original, target)
					case "retarget":
						runGitCmd(t, repo, "replace", "-f", original, other)
					case "remove":
						runGitCmd(t, repo, "replace", "-d", original)
					case "disable-env":
						t.Setenv("GIT_NO_REPLACE_OBJECTS", "1")
					case "change-base":
						t.Setenv("GIT_REPLACE_REF_BASE", "refs/review-changed/")
					case "disable-config":
						runGitCmd(t, repo, "config", "core.useReplaceRefs", "false")
					}
				})
				if !changed || !got.HasError || got.Identity != "" || got.OldRevision.Content != "" || got.NewRevision.Content != "" {
					t.Fatal("changed replacement mapping or interpretation published a capture")
				}
			})
		}
	}
}

func TestCaptureACDComparisonPreservesCommitReplacement(t *testing.T) {
	unsetComparisonEnv(t, "GIT_NO_REPLACE_OBJECTS")
	unsetComparisonEnv(t, "GIT_REPLACE_REF_BASE")
	unsetComparisonEnv(t, "GIT_NAMESPACE")
	repo, preview := acdComparisonFixture(t)
	original := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	updateACDComparisonFixture(t, repo, preview, "replacement")
	runGitCmd(t, repo, "add", ".")
	tree := strings.TrimSpace(actionGit(t, repo, "write-tree"))
	target := strings.TrimSpace(actionGit(t, repo, "commit-tree", tree, "-m", "Controlled replacement complete context"))
	runGitCmd(t, repo, "replace", original, target)
	if actionGit(t, repo, "diff", "--name-status", "-z", "HEAD", "--") != "" {
		t.Fatal("complete replacement context oracle not clean")
	}
	got := NewGitService().CaptureACDComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: browseACD})
	if got.HasError || got.OldRevision.Status != ACDPreviewVerified || got.NewRevision.Status != ACDPreviewVerified || len(got.Files) != 0 || len(got.FileDiffs) != 0 {
		t.Fatal("replacement commit lost full verified pair or invented physical edits")
	}
	changed := NewGitService().captureACDComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: browseACD}, func() { runGitCmd(t, repo, "replace", "-d", original) })
	if !changed.HasError || changed.Identity != "" || len(changed.OldRevision.Files) != 0 || len(changed.NewRevision.Files) != 0 || len(changed.FileDiffs) != 0 {
		t.Fatal("replacement race published a partial full-project context")
	}
}

func TestComparisonCaptureRefusesNoncanonicalReplacementBase(t *testing.T) {
	unsetComparisonEnv(t, "GIT_NO_REPLACE_OBJECTS")
	unsetComparisonEnv(t, "GIT_REPLACE_REF_BASE")
	repo, _, _, _ := comparisonReplacementFixture(t, "blob")
	t.Setenv("GIT_REPLACE_REF_BASE", "refs/review-prefix")
	got := NewGitService().CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "Controller.L5X"})
	if !got.HasError || got.Identity != "" {
		t.Fatal("unsupported replacement namespace was treated as complete")
	}
}
