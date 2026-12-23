package services

import (
	"bytes"
	"iofabrik/internal/acdpair"
	"os"
	"path/filepath"
	"testing"
)

func editPreviewFile(t *testing.T, root string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(root, acdpair.ContentRoot, "Routine.xml"), []byte("independently edited generated content"), 0600); err != nil {
		t.Fatal(err)
	}
}

func TestPreviewDiagnosticDoesNotGateSave(t *testing.T) {
	svc, _, repo := pairedSaveFixture(t)
	editPreviewFile(t, filepath.Join(repo, "Controller.preview"))
	runGitCmd(t, repo, "add", ".")
	var output bytes.Buffer
	if handled, code := RunLDSDKCommand([]string{"--ldsdk-verify", "--repo", repo, "--staged"}, &output, &output, &output); !handled || code == 0 {
		t.Fatal("standalone diagnostic accepted an edited preview")
	}
	path := "Controller.preview/RSLogix5000Content/Routine.xml"
	if result := svc.CommitFiles(repo, "Save edited preview", []string{path}); !result.Success {
		t.Fatal(result.Error)
	}
	if got := actionGit(t, repo, "show", "HEAD:"+path); got != "independently edited generated content" {
		t.Fatalf("Save changed the selected preview: %q", got)
	}
	if got := actionGit(t, repo, "ls-tree", "-r", "--name-only", "HEAD", "Controller.ACD"); got != "" {
		t.Fatalf("Save expanded the preview selection: %q", got)
	}
}

func TestPreviewStagingRejectsChangedFile(t *testing.T) {
	s, repo, source := previewTestService(t)
	requirePreviewSuccess(t, generateTestPreview(t, s, repo, source))
	destination := filepath.Join(repo, "Controller.preview")
	before, err := os.ReadFile(filepath.Join(destination, acdpair.ManifestName))
	if err != nil {
		t.Fatal(err)
	}
	s.publicationFault = func(stage string) error {
		if stage != "staged" {
			return nil
		}
		matches, err := filepath.Glob(filepath.Join(repo, ".iofabrik-preview-*.prepare", ".git", "new"))
		if err != nil || len(matches) != 1 {
			t.Fatalf("missing staging directory: %v", err)
		}
		editPreviewFile(t, matches[0])
		return nil
	}
	if generateTestPreview(t, s, repo, source).Success {
		t.Fatal("published changed staging bytes")
	}
	after, err := os.ReadFile(filepath.Join(destination, acdpair.ManifestName))
	if err != nil || string(after) != string(before) {
		t.Fatal("refusal changed the previous preview")
	}
}
