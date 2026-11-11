package services

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"iofabrik/internal/acdpair"
	"iofabrik/internal/acdpairtest"
)

const largeBrowseTag = acdpair.ContentRoot + "/Tags/Large.xml"

func signedBrowseTag(t *testing.T, preview string, manifest acdpair.Manifest, value []byte) {
	t.Helper()
	writeActionFile(t, preview, largeBrowseTag, value)
	manifest.Files = slices.DeleteFunc(previewFixtureInventory(t, preview), func(file acdpair.File) bool {
		return file.Path == acdpair.ManifestName
	})
	acdpairtest.Sign(&manifest)
	writeBrowseManifest(t, preview, manifest)
}

func TestACDPreviewInitialResponseContainsOnlyInventory(t *testing.T) {
	project, preview, manifest := browsePreviewFixture(t)
	large := bytes.Repeat([]byte("unrelated tag data"), 256<<10)
	signedBrowseTag(t, preview, manifest, large)
	svc := NewFileSystemService()

	result := svc.ReadWorkingCopyACDPreview(t.Context(), project, browseACD)
	if result.Status != ACDPreviewVerified {
		t.Fatalf("signed capture status = %q, want verified", result.Status)
	}
	found := false
	for _, file := range result.Files {
		if file.Path == largeBrowseTag && file.Size == int64(len(large)) {
			found = true
		}
	}
	if !found {
		t.Fatal("verified inventory omitted the large tag")
	}
	response, err := json.Marshal(result)
	if err != nil {
		t.Fatal(err)
	}
	if len(response) > 4096 || bytes.Contains(response, []byte("dataBase64")) {
		t.Fatalf("opening the preview returned file contents in the %d-byte response", len(response))
	}

	// A large file is still covered by verification before the inventory is usable.
	large[len(large)-1] ^= 1
	if err := os.WriteFile(filepath.Join(preview, filepath.FromSlash(largeBrowseTag)), large, 0644); err != nil {
		t.Fatal(err)
	}
	tampered := svc.ReadWorkingCopyACDPreview(t.Context(), project, browseACD)
	if tampered.Status != ACDPreviewInvalid || len(tampered.Files) == 0 {
		t.Fatalf("tampered capture status = %q, want invalid with safe Raw inventory", tampered.Status)
	}
}

func TestACDPreviewXMLHeaderStopsBeforeTagValue(t *testing.T) {
	project, preview, manifest := browsePreviewFixture(t)
	svc := NewFileSystemService()
	header := []byte("\xef\xbb\xbf<?xml version=\"1.0\" encoding=\"utf-8\"?>\r\n<!-- > --><Tag Name=\"Large\" Description=\"x > y\">")
	content := append(bytes.Clone(header), bytes.Repeat([]byte("<Data>value</Data>"), 128<<10)...)
	content = append(content, "</Tag>"...)
	signedBrowseTag(t, preview, manifest, content)
	snapshot := svc.ReadWorkingCopyACDPreview(t.Context(), project, browseACD)
	got, err := svc.ReadWorkingCopyACDPreviewXMLHeader(t.Context(), project, browseACD, snapshot.SnapshotID, largeBrowseTag, 16<<10)
	if want := base64.StdEncoding.EncodeToString(header); err != nil || got != want {
		t.Fatalf("read XML header = %q, %v, want %q", got, err, want)
	}
	if _, err := svc.ReadWorkingCopyACDPreviewXMLHeader(t.Context(), project, browseACD, snapshot.SnapshotID, largeBrowseTag, int64(len(header)-1)); err == nil {
		t.Fatal("accepted an XML header beyond the requested byte limit")
	}
	signedBrowseTag(t, preview, manifest, []byte("<!DOCTYPE Tag [<!ENTITY x 'value'>]><Tag Name=\"&x;\"/>"))
	newSnapshot := svc.ReadWorkingCopyACDPreview(t.Context(), project, browseACD)
	if _, err := svc.ReadWorkingCopyACDPreviewXMLHeader(t.Context(), project, browseACD, newSnapshot.SnapshotID, largeBrowseTag, 16<<10); err == nil {
		t.Fatal("accepted an XML header with a DTD")
	}
}

func TestACDPreviewXMLMetadataSkipsLargeInlineDefaults(t *testing.T) {
	project, preview, manifest := browsePreviewFixture(t)
	owner := acdpair.ContentRoot + "/AddOnInstructionDefinitions/PathAOI/PathAOI.xml"
	prefix := "\xef\xbb\xbf<?xml version=\"1.0\" encoding=\"utf-8\"?>\r\n<!-- metadata --><AddOnInstructionDefinition Name=\"ActualAOI\" xmlns:x=\"urn:fixture\">"
	parameters := "<Parameters><Parameter Name=\"Input\" DataType=\"DINT\" Usage=\"Input\"/></Parameters>"
	before := "<LocalTags><LocalTag Name=\"Counter\" DataType=\"DINT\" Description=\"a &amp; b\">"
	after := "</LocalTag><LocalTag Name=\"After\" DataType=\"BOOL\"/></LocalTags></AddOnInstructionDefinition>"
	body := "<DefaultData>" + string(bytes.Repeat([]byte("<Data Value=\"opaque\"/>"), 20000)) + "</DefaultData>"
	original := []byte(prefix + parameters + before + body + after)
	writeActionFile(t, preview, owner, original)
	manifest.Files = slices.DeleteFunc(previewFixtureInventory(t, preview), func(file acdpair.File) bool {
		return file.Path == acdpair.ManifestName
	})
	acdpairtest.Sign(&manifest)
	writeBrowseManifest(t, preview, manifest)
	svc := NewFileSystemService()
	snapshot := svc.ReadWorkingCopyACDPreview(t.Context(), project, browseACD)
	if snapshot.Status != ACDPreviewVerified {
		t.Fatalf("capture returned %q", snapshot.Status)
	}
	paths := []string{"Parameters/Parameter", "LocalTags/LocalTag"}
	got, err := svc.ReadWorkingCopyACDPreviewXMLMetadata(t.Context(), project, browseACD, snapshot.SnapshotID, owner, paths, 256<<10)
	want := base64.StdEncoding.EncodeToString([]byte(prefix + parameters + before + after))
	if err != nil || got != want {
		t.Fatalf("metadata = %q, %v, want %q", got, err, want)
	}
	if _, err := svc.ReadWorkingCopyACDPreviewXMLMetadata(t.Context(), project, browseACD, snapshot.SnapshotID, owner, paths, 16); err == nil {
		t.Fatal("accepted metadata beyond the response size limit")
	}
	if _, err := svc.ReadWorkingCopyACDPreviewXMLMetadata(t.Context(), t.TempDir(), browseACD, snapshot.SnapshotID, owner, paths, 256<<10); err == nil {
		t.Fatal("accepted a snapshot from another project")
	}
	raw, err := svc.ReadWorkingCopyACDPreviewFile(t.Context(), project, browseACD, snapshot.SnapshotID, owner, 0, int64(len(original)))
	if err != nil || raw != base64.StdEncoding.EncodeToString(original) {
		t.Fatal("metadata projection changed the captured original")
	}
}

func TestACDPreviewXMLMetadataRejectsUnsafeXML(t *testing.T) {
	for _, content := range []string{
		"<!DOCTYPE Program [<!ENTITY data 'value'>]><Program Name=\"&data;\"/>",
		"<Program><LocalTags><LocalTag Name=\"Tag\"><Data></LocalTag></LocalTags></Program>",
		"<Program/><Program/>",
		"<Program/><?xml version=\"1.0\"?>",
		"<Program>" + strings.Repeat("<Data>", 300) + strings.Repeat("</Data>", 300) + "</Program>",
	} {
		t.Run(content[:min(len(content), 32)], func(t *testing.T) {
			svc := NewFileSystemService()
			scope := acdPreviewScope{t.TempDir(), browseACD}
			id := svc.acdPreviews.store(scope, map[string][]byte{"owner.xml": []byte(content)})
			if _, err := svc.ReadWorkingCopyACDPreviewXMLMetadata(t.Context(), scope.project, browseACD, id, "owner.xml", []string{"LocalTags/LocalTag"}, 256<<10); err == nil {
				t.Fatal("accepted invalid or over-depth source XML")
			}
		})
	}
}

func TestACDPreviewReadsStayInTheirCapturedProjectAndRevision(t *testing.T) {
	project, preview, manifest := browsePreviewFixture(t)
	otherProject, otherPreview, otherManifest := browsePreviewFixture(t)
	signedBrowseTag(t, preview, manifest, []byte("0123456789"))
	signedBrowseTag(t, otherPreview, otherManifest, []byte("abcdefghij"))
	svc := NewFileSystemService()
	first := svc.ReadWorkingCopyACDPreview(t.Context(), project, browseACD)
	other := svc.ReadWorkingCopyACDPreview(t.Context(), otherProject, browseACD)
	signedBrowseTag(t, preview, manifest, []byte("ABCDEFGHIJ"))
	second := svc.ReadWorkingCopyACDPreview(t.Context(), project, browseACD)

	for _, tc := range []struct {
		name, project, snapshot, want string
	}{
		{"older revision", project, first.SnapshotID, "234"},
		{"current revision", project, second.SnapshotID, "CDE"},
		{"different project", otherProject, other.SnapshotID, "cde"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			got, err := svc.ReadWorkingCopyACDPreviewFile(t.Context(), tc.project, browseACD, tc.snapshot, largeBrowseTag, 2, 3)
			if want := base64.StdEncoding.EncodeToString([]byte(tc.want)); err != nil || got != want {
				t.Fatalf("read = %q, %v, want %q", got, err, want)
			}
		})
	}
	for _, tc := range []struct {
		project, acd, snapshot, file string
		offset, length               int64
	}{
		{otherProject, browseACD, first.SnapshotID, largeBrowseTag, 0, 1},
		{project, "other.ACD", first.SnapshotID, largeBrowseTag, 0, 1},
		{project, browseACD, first.SnapshotID, "../Controller.ACD", 0, 1},
		{project, browseACD, first.SnapshotID, largeBrowseTag, -1, 1},
		{project, browseACD, first.SnapshotID, largeBrowseTag, 1, -1},
		{project, browseACD, first.SnapshotID, largeBrowseTag, 9, math.MaxInt64},
	} {
		if data, err := svc.ReadWorkingCopyACDPreviewFile(t.Context(), tc.project, tc.acd, tc.snapshot, tc.file, tc.offset, tc.length); err == nil || data != "" {
			t.Fatalf("out-of-scope read returned %q, %v for %+v", data, err, tc)
		}
	}
}

func TestACDPreviewEvictsInactiveSnapshotsAndReverifiesOnOpen(t *testing.T) {
	project, preview, manifest := browsePreviewFixture(t)
	otherProject, otherPreview, otherManifest := browsePreviewFixture(t)
	large := bytes.Repeat([]byte("A"), 2<<20)
	signedBrowseTag(t, preview, manifest, large)
	signedBrowseTag(t, otherPreview, otherManifest, large)
	svc := NewFileSystemService()
	svc.acdPreviews.byteLimit = 3 << 20

	first := svc.ReadWorkingCopyACDPreview(t.Context(), project, browseACD)
	if first.Status != ACDPreviewVerified || first.SnapshotID == "" {
		t.Fatalf("first open returned %q", first.Status)
	}
	if blocked := svc.ReadWorkingCopyACDPreview(t.Context(), otherProject, browseACD); blocked.Status != ACDPreviewBusy {
		t.Fatalf("active snapshot should hold its bytes under pressure, got %q", blocked.Status)
	}
	svc.ReleaseWorkingCopyACDPreview(project, browseACD, first.SnapshotID)
	second := svc.ReadWorkingCopyACDPreview(t.Context(), otherProject, browseACD)
	if second.Status != ACDPreviewVerified || second.SnapshotID == "" {
		t.Fatalf("second open returned %q", second.Status)
	}
	if _, err := svc.ReadWorkingCopyACDPreviewFile(t.Context(), project, browseACD, first.SnapshotID, largeBrowseTag, 0, 1); err == nil {
		t.Fatal("evicted snapshot is still readable")
	}
	svc.ReleaseWorkingCopyACDPreview(otherProject, browseACD, second.SnapshotID)
	writeActionFile(t, preview, largeBrowseTag, []byte("tampered"))
	reopened := svc.ReadWorkingCopyACDPreview(t.Context(), project, browseACD)
	if reopened.Status != ACDPreviewInvalid || reopened.SnapshotID == "" || reopened.SnapshotID == first.SnapshotID {
		t.Fatalf("reopening should verify current bytes and keep the safe Raw, got %q", reopened.Status)
	}
	data, err := svc.ReadWorkingCopyACDPreviewFile(t.Context(), project, browseACD, reopened.SnapshotID, largeBrowseTag, 0, 8)
	if err != nil || data != base64.StdEncoding.EncodeToString([]byte("tampered")) {
		t.Fatalf("safe Raw returned %q, %v", data, err)
	}
}
