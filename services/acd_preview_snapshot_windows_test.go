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
	assertBrowseRawBytes(t, preview, result.Files)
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
