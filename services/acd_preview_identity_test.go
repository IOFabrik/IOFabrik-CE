package services

import (
	"encoding/base64"
	"os"
	"path/filepath"
	"testing"

	"iofabrik/internal/acdpair"
)

func TestWorkingACDPreviewIdentifiesCapturedSourceAndOriginals(t *testing.T) {
	project, _, manifest := browsePreviewFixture(t)
	service := NewFileSystemService()
	snapshot := service.ReadWorkingCopyACDPreview(t.Context(), project, browseACD)
	if snapshot.Status != ACDPreviewVerified || snapshot.SourcePath != browseACD ||
		snapshot.SourceSHA256 != manifest.Source.SHA256 || snapshot.SourceSizeBytes != manifest.Source.SizeBytes {
		t.Fatalf("capture lost its source identity: %+v", snapshot)
	}
	for _, file := range snapshot.Files {
		encoded, err := service.ReadWorkingCopyACDPreviewFile(t.Context(), project, browseACD, snapshot.SnapshotID, file.Path, 0, file.Size)
		if err != nil {
			t.Fatal(err)
		}
		data, err := base64.StdEncoding.DecodeString(encoded)
		if err != nil {
			t.Fatal(err)
		}
		if want := acdpair.HashBytes(data); file.SHA256 != want.SHA256 || file.Size != want.SizeBytes {
			t.Fatalf("inventory identifies different bytes for %q", file.Path)
		}
	}

	// A stale preview must identify the ACD that was read, rather than repeat
	// the old source identity claimed by its signed manifest.
	updated := []byte("changed source with a stale preview")
	if err := os.WriteFile(filepath.Join(project, filepath.FromSlash(browseACD)), updated, 0644); err != nil {
		t.Fatal(err)
	}
	stale := service.ReadWorkingCopyACDPreview(t.Context(), project, browseACD)
	want := acdpair.HashBytes(updated)
	if stale.Status != ACDPreviewStale || stale.SourcePath != browseACD ||
		stale.SourceSHA256 != want.SHA256 || stale.SourceSizeBytes != want.SizeBytes {
		t.Fatalf("stale capture repeated the manifest identity: %+v", stale)
	}
}
