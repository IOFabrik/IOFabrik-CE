package services

import (
	"bytes"
	"iofabrik/internal/acdpair"
	"os"
	"path/filepath"
	"testing"
)

func forgePreviewHashes(t *testing.T, root string) {
	t.Helper()
	p := filepath.Join(root, acdpair.ManifestName)
	data, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	var m acdpair.Manifest
	if err := acdpair.Decode(data, &m); err != nil {
		t.Fatal(err)
	}
	for i := range m.Files {
		if m.Files[i].Path == acdpair.ContentRoot+"/Routine.xml" {
			data := []byte("independently edited generated content")
			if err := os.WriteFile(filepath.Join(root, filepath.FromSlash(m.Files[i].Path)), data, 0600); err != nil {
				t.Fatal(err)
			}
			m.Files[i].Digest = acdpair.HashBytes(data)
		}
	}
	if err := previewWriteJSON(p, m); err != nil {
		t.Fatal(err)
	}
}

func TestPreviewSignatureDiagnosticDoesNotGateSave(t *testing.T) {
	svc, _, repo := pairedSaveFixture(t)
	forgePreviewHashes(t, filepath.Join(repo, "Controller.preview"))
	runGitCmd(t, repo, "add", ".")
	var output bytes.Buffer
	if handled, code := RunLDSDKCommand([]string{"--ldsdk-verify", "--repo", repo, "--staged"}, &output, &output, &output); !handled || code == 0 {
		t.Fatal("standalone diagnostic accepted recomputed hashes with an invalid signature")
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

func TestPreviewStagingRejectsForgedHashes(t *testing.T) {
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
		gitDir, err := gitDirPath(s.runner, repo)
		if err != nil {
			t.Fatal(err)
		}
		matches, err := filepath.Glob(filepath.Join(gitDir, "iofabrik-previews", "*", "new"))
		if err != nil || len(matches) != 1 {
			t.Fatalf("missing staging directory: %v", err)
		}
		forgePreviewHashes(t, matches[0])
		return nil
	}
	if generateTestPreview(t, s, repo, source).Success {
		t.Fatal("published unauthenticated staging bytes")
	}
	after, err := os.ReadFile(filepath.Join(destination, acdpair.ManifestName))
	if err != nil || string(after) != string(before) {
		t.Fatal("signature refusal changed the previous preview")
	}
}
