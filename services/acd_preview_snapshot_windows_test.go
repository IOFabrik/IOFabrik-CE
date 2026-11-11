package services

import (
	"os"
	"path/filepath"
	"testing"

	"golang.org/x/sys/windows"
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

func TestWorkingCopyACDPreviewWindowsExclusiveWriterRemainsUnavailable(t *testing.T) {
	project, _, _ := browsePreviewFixture(t)
	source, err := windows.UTF16PtrFromString(filepath.Join(project, filepath.FromSlash(browseACD)))
	if err != nil {
		t.Fatal(err)
	}
	writer, err := windows.CreateFile(source, windows.GENERIC_READ|windows.GENERIC_WRITE, 0, nil,
		windows.OPEN_EXISTING, windows.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(writer)
	result := NewFileSystemService().ReadWorkingCopyACDPreview(t.Context(), project, browseACD)
	if result.Status != ACDPreviewChanged || len(result.Files) != 0 || result.SnapshotID != "" {
		t.Fatalf("exclusive writer returned %q with %d files and snapshot %q", result.Status, len(result.Files), result.SnapshotID)
	}
}

func TestWorkingCopyACDPreviewWindowsAllowsIdleSourceWriter(t *testing.T) {
	project, preview, _ := browsePreviewFixture(t)
	source := filepath.Join(project, filepath.FromSlash(browseACD))
	writer, err := os.OpenFile(source, os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer writer.Close()
	svc := NewFileSystemService()
	// Studio keeps its writer handle open between saves. The saved bytes still
	// match the signed preview while this handle is idle.
	result := svc.ReadWorkingCopyACDPreview(t.Context(), project, browseACD)
	if result.Status != ACDPreviewVerified || len(result.Files) == 0 {
		t.Fatalf("open ACD writer returned %q with %d files", result.Status, len(result.Files))
	}
	assertBrowseRawBytes(t, svc, project, preview, result)
	if _, err := writer.WriteAt([]byte("edited ACD bytes"), 0); err != nil {
		t.Fatal(err)
	}
	result = svc.ReadWorkingCopyACDPreview(t.Context(), project, browseACD)
	if result.Status != ACDPreviewStale {
		t.Fatalf("same-size edit returned %q", result.Status)
	}
	assertBrowseRawBytes(t, svc, project, preview, result)
}
