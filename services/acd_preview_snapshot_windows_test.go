package services

import (
	"os"
	"path/filepath"
	"testing"
)

func TestWorkingCopyACDPreviewWindowsHiddenAndJunction(t *testing.T) {
	project, preview, _ := browsePreviewFixture(t)
	if err := setPreviewHidden(preview); err != nil {
		t.Fatal(err)
	}
	svc := NewFileSystemService()
	result := svc.ReadWorkingCopyACDPreview(t.Context(), project, browseACD)
	if result.Status != ACDPreviewVerified {
		t.Fatalf("hidden signed preview returned %q", result.Status)
	}
	assertBrowseRawBytes(t, svc, project, preview, result)
	target := "Backing"
	if err := os.Rename(preview, filepath.Join(filepath.Dir(preview), target)); err != nil {
		t.Fatal(err)
	}
	command := NewCommandRunner().Run(filepath.Dir(preview), "cmd.exe", "/c", "mklink", "/J", filepath.Base(preview), target)
	if !command.Success {
		t.Fatalf("create test junction: %s %s", command.Error, command.Stderr)
	}
	result = svc.ReadWorkingCopyACDPreview(t.Context(), project, browseACD)
	if result.Status != ACDPreviewUnsafe || len(result.Files) != 0 {
		t.Fatalf("junction returned %q with %d files", result.Status, len(result.Files))
	}
}

func TestWorkingCopyACDPreviewWindowsRetriesWhileSourceIsOpenForWrite(t *testing.T) {
	project, preview, _ := browsePreviewFixture(t)
	source := filepath.Join(project, filepath.FromSlash(browseACD))
	writer, err := os.OpenFile(source, os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer writer.Close()
	svc := NewFileSystemService()
	// The bytes and last-write time still match the manifest. The open writer
	// must be refused because it can change the ACD during verification.
	result := svc.ReadWorkingCopyACDPreview(t.Context(), project, browseACD)
	if result.Status != ACDPreviewChanged || len(result.Files) != 0 {
		t.Fatalf("open ACD writer returned %q with %d files", result.Status, len(result.Files))
	}
	if _, err := writer.WriteAt([]byte("edited ACD bytes"), 0); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	result = svc.ReadWorkingCopyACDPreview(t.Context(), project, browseACD)
	if result.Status != ACDPreviewStale {
		t.Fatalf("same-size edit returned %q", result.Status)
	}
	assertBrowseRawBytes(t, svc, project, preview, result)
}
