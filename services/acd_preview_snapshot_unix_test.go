//go:build !windows

package services

import (
	"path/filepath"
	"testing"

	"golang.org/x/sys/unix"
	"iofabrik/internal/acdpair"
)

func TestWorkingCopyACDPreviewRejectsNonregularFile(t *testing.T) {
	project, preview, _ := browsePreviewFixture(t)
	if err := unix.Mkfifo(filepath.Join(preview, acdpair.ContentRoot, "pipe.xml"), 0600); err != nil {
		t.Fatal(err)
	}
	svc := NewFileSystemService()
	result := svc.ReadWorkingCopyACDPreview(t.Context(), project, browseACD)
	if result.Status != ACDPreviewUnsafe || len(result.Files) == 0 {
		t.Fatalf("nonregular file returned %q with %d safe files", result.Status, len(result.Files))
	}
	assertBrowseRawBytes(t, svc, project, preview, result)
}
