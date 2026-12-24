package services

import (
	"bytes"
	"context"
	"encoding/base64"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"iofabrik/internal/acdpair"
	"iofabrik/internal/acdpairtest"
)

type previewMutationContext struct {
	context.Context
	file   *os.File
	mutate func()
	done   bool
}

func (c *previewMutationContext) Err() error {
	position, err := c.file.Seek(0, io.SeekCurrent)
	if err != nil {
		return err
	}
	// The first read has consumed the source. Mutate before the EOF read so
	// a one-pass hash still sees the original bytes and a second pass differs.
	if !c.done && position > 0 {
		c.done = true
		c.mutate()
	}
	return c.Context.Err()
}

func TestWorkingCopyACDPreviewDetectsSourceWriteDuringVerification(t *testing.T) {
	project, preview, _ := browsePreviewFixture(t)
	source := filepath.Join(project, filepath.FromSlash(browseACD))
	file, err := os.Open(source)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	before, err := file.Stat()
	if err != nil {
		t.Fatal(err)
	}
	captured := capturedPreview{source: browseACD, entries: map[string]acdpair.Entry{}, files: map[string][]byte{}}
	for _, entry := range previewFixtureInventory(t, preview) {
		name := acdpair.Preview(browseACD) + "/" + entry.Path
		data, readErr := os.ReadFile(filepath.Join(preview, filepath.FromSlash(entry.Path)))
		if readErr != nil {
			t.Fatal(readErr)
		}
		captured.entries[name] = acdpair.Entry{Mode: "100644", Size: int64(len(data))}
		captured.files[name] = data
	}
	manifestPath := acdpair.Preview(browseACD) + "/" + acdpair.ManifestName
	manifest, err := os.ReadFile(filepath.Join(preview, acdpair.ManifestName))
	if err != nil {
		t.Fatal(err)
	}
	captured.entries[manifestPath] = acdpair.Entry{Mode: "100644", Size: int64(len(manifest))}
	captured.files[manifestPath] = manifest
	ctx := &previewMutationContext{Context: t.Context(), file: file, mutate: func() {
		writer, openErr := os.OpenFile(source, os.O_WRONLY, 0)
		if openErr != nil {
			t.Fatal(openErr)
		}
		if _, writeErr := writer.WriteAt([]byte("edited ACD bytes"), 0); writeErr != nil {
			writer.Close()
			t.Fatal(writeErr)
		}
		if closeErr := writer.Close(); closeErr != nil {
			t.Fatal(closeErr)
		}
		if timeErr := os.Chtimes(source, before.ModTime(), before.ModTime()); timeErr != nil {
			t.Fatal(timeErr)
		}
	}}
	if status := captured.verify(ctx, file, before.Size()); status != ACDPreviewChanged {
		t.Fatalf("source write during verification returned %q", status)
	}
	if !ctx.done {
		t.Fatal("source mutation was not exercised")
	}
}

const browseACD = "Projects/Controller.ACD"

func browsePreviewFixture(t *testing.T) (project, preview string, manifest acdpair.Manifest) {
	t.Helper()
	project, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	preview = filepath.Join(project, filepath.FromSlash(acdpair.Preview(browseACD)))
	sourceBytes := []byte("signed ACD bytes")
	writeActionFile(t, project, browseACD, sourceBytes)
	writePreviewFixture(t, preview, "\xef\xbb\xbforiginal\r\n\x00bytes\r\n")
	manifest = acdpair.Manifest{
		SchemaVersion: acdpair.SchemaVersion,
		Source:        acdpair.File{Path: browseACD, Digest: acdpair.HashBytes(sourceBytes)},
		Generator:     acdpair.Generator{HelperVersion: "test", VendorRevision: "0123456789abcdef0123456789abcdef01234567", FormatVersion: 2},
		Files:         previewFixtureInventory(t, preview),
	}
	for _, file := range manifest.Files {
		if file.Path == acdpair.OptionsPath {
			manifest.Generator.ConfigurationSHA256 = file.SHA256
		}
	}
	acdpairtest.Sign(&manifest)
	writeBrowseManifest(t, preview, manifest)
	return project, preview, manifest
}

func writeBrowseManifest(t *testing.T, preview string, manifest acdpair.Manifest) {
	t.Helper()
	if err := previewWriteJSON(filepath.Join(preview, acdpair.ManifestName), manifest); err != nil {
		t.Fatal(err)
	}
}

func assertBrowseRawBytes(t *testing.T, svc *FileSystemService, project, preview string, snapshot ACDPreviewSnapshot) {
	t.Helper()
	var total int64
	for _, file := range snapshot.Files {
		if !acdpair.SafePath(file.Path) || !acdpair.Owned(file.Path) {
			t.Fatalf("unexpected path in Raw: %q", file.Path)
		}
		encoded, err := svc.ReadWorkingCopyACDPreviewFile(t.Context(), project, browseACD, snapshot.SnapshotID, file.Path, 0, file.Size)
		if err != nil {
			t.Fatal(err)
		}
		data, err := base64.StdEncoding.DecodeString(encoded)
		want, readErr := os.ReadFile(filepath.Join(preview, filepath.FromSlash(file.Path)))
		if err != nil || readErr != nil || int64(len(data)) != file.Size || !bytes.Equal(data, want) {
			t.Fatalf("captured bytes for %q differ from original: %v %v", file.Path, err, readErr)
		}
		total += file.Size
	}
	if len(snapshot.Files) > maxWorkingPreviewFiles || total > maxPreviewGroupBytes {
		t.Fatalf("capture exceeded bounds: %d files, %d bytes", len(snapshot.Files), total)
	}
}

func TestWorkingCopyACDPreviewVerification(t *testing.T) {
	for _, test := range []struct {
		name   string
		change func(*testing.T, string, string, acdpair.Manifest)
		status ACDPreviewStatus
	}{
		{name: "signed offline", status: ACDPreviewVerified},
		{name: "stale source", status: ACDPreviewStale, change: func(t *testing.T, project, _ string, _ acdpair.Manifest) {
			writeActionFile(t, project, browseACD, []byte("edited ACD bytes"))
		}},
		{name: "LFS pointer", status: ACDPreviewStale, change: func(t *testing.T, project, _ string, manifest acdpair.Manifest) {
			pointer := fmt.Sprintf("version https://git-lfs.github.com/spec/v1\noid sha256:%s\nsize %d\n", manifest.Source.SHA256, manifest.Source.SizeBytes)
			writeActionFile(t, project, browseACD, []byte(pointer))
		}},
		{name: "unsigned", status: ACDPreviewUntrusted, change: func(t *testing.T, _, preview string, manifest acdpair.Manifest) {
			manifest.Signature = acdpair.Signature{}
			writeBrowseManifest(t, preview, manifest)
		}},
		{name: "unsupported schema", status: ACDPreviewInvalid, change: func(t *testing.T, _, preview string, manifest acdpair.Manifest) {
			manifest.SchemaVersion++
			writeBrowseManifest(t, preview, manifest)
		}},
		{name: "tampered content", status: ACDPreviewInvalid, change: func(t *testing.T, _, preview string, _ acdpair.Manifest) {
			writeActionFile(t, preview, acdpair.ContentRoot+"/Routine.xml", []byte("independently edited bytes"))
		}},
		{name: "missing manifest", status: ACDPreviewMissing, change: func(t *testing.T, _, preview string, _ acdpair.Manifest) {
			if err := os.Remove(filepath.Join(preview, acdpair.ManifestName)); err != nil {
				t.Fatal(err)
			}
		}},
		{name: "oversized data", status: ACDPreviewOversized, change: func(t *testing.T, _, preview string, _ acdpair.Manifest) {
			file, err := os.Create(filepath.Join(preview, acdpair.ContentRoot, "extra.xml"))
			if err != nil {
				t.Fatal(err)
			}
			defer file.Close()
			if err := file.Truncate(maxViewerBytes + 1); err != nil {
				t.Fatal(err)
			}
		}},
		{name: "too many files", status: ACDPreviewOversized, change: func(t *testing.T, _, preview string, _ acdpair.Manifest) {
			for i := range maxWorkingPreviewFiles {
				writeActionFile(t, preview, fmt.Sprintf("%s/extra-%04d.xml", acdpair.ContentRoot, i), nil)
			}
		}},
	} {
		t.Run(test.name, func(t *testing.T) {
			project, preview, manifest := browsePreviewFixture(t)
			if test.change != nil {
				test.change(t, project, preview, manifest)
			}
			svc := NewFileSystemService()
			result := svc.ReadWorkingCopyACDPreview(t.Context(), project, browseACD)
			if result.Status != test.status || len(result.Files) == 0 {
				t.Fatalf("capture returned status %q with %d files, expected %q and Raw", result.Status, len(result.Files), test.status)
			}
			assertBrowseRawBytes(t, svc, project, preview, result)
			if test.status == ACDPreviewVerified && len(result.Files) != len(manifest.Files)+1 {
				t.Fatalf("verified capture omitted files: %d", len(result.Files))
			}
		})
	}
}

func TestWorkingPreviewFileLimit(t *testing.T) {
	project, preview, _ := browsePreviewFixture(t)
	root, status := openWorkingPreviewProject(project, browseACD)
	if root == nil {
		t.Fatalf("project could not be opened: %q", status)
	}
	defer root.Close()
	add := func(i int) {
		writeActionFile(t, preview, fmt.Sprintf("%s/extra-%05d.xml", acdpair.ContentRoot, i), nil)
	}
	for i := len(scanWorkingPreview(t.Context(), root, browseACD).files); i < 10_000; i++ {
		add(i)
	}
	if got := scanWorkingPreview(t.Context(), root, browseACD); got.status != ACDPreviewVerified || len(got.files) != 10_000 {
		t.Fatalf("10,000 files returned %q with %d files", got.status, len(got.files))
	}
	add(10_000)
	if got := scanWorkingPreview(t.Context(), root, browseACD); got.status != ACDPreviewOversized || len(got.files) != 10_000 {
		t.Fatalf("10,001 files returned %q with %d files", got.status, len(got.files))
	}
}

func TestWorkingCopyACDPreviewUnsafePaths(t *testing.T) {
	project, _, _ := browsePreviewFixture(t)
	svc := NewFileSystemService()
	for _, source := range []string{"../Controller.ACD", "Projects//Controller.ACD", "Projects/Controller.ACD:stream", "Projects\\Controller.ACD", "other.preview/Controller.ACD", "Projects/.git/Controller.ACD"} {
		result := svc.ReadWorkingCopyACDPreview(t.Context(), project, source)
		if result.Status != ACDPreviewUnsafe || len(result.Files) != 0 {
			t.Errorf("accepted unsafe path %q: %q", source, result.Status)
		}
	}
}

func TestWorkingCopyACDPreviewRejectsLinkedEntries(t *testing.T) {
	project, preview, _ := browsePreviewFixture(t)
	outside := filepath.Join(t.TempDir(), "outside.xml")
	if err := os.WriteFile(outside, []byte("outside preview"), 0600); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(preview, acdpair.ContentRoot, "Link.xml")
	if err := os.Symlink(outside, link); err != nil {
		if runtime.GOOS == "windows" {
			t.Skipf("symlinks unavailable: %v", err)
		}
		t.Fatal(err)
	}
	result := NewFileSystemService().ReadWorkingCopyACDPreview(t.Context(), project, browseACD)
	if result.Status != ACDPreviewUnsafe || len(result.Files) == 0 {
		t.Fatalf("linked content returned %q with %d safe files", result.Status, len(result.Files))
	}
	for _, file := range result.Files {
		if file.Path == acdpair.ContentRoot+"/Link.xml" {
			t.Fatal("captured bytes through a link")
		}
	}
}

func TestWorkingCopyACDPreviewRejectsHardlinkedSource(t *testing.T) {
	project, preview, _ := browsePreviewFixture(t)
	source := filepath.Join(project, filepath.FromSlash(browseACD))
	if err := os.Link(source, source+".linked"); err != nil {
		t.Fatalf("create test hardlink: %v", err)
	}
	svc := NewFileSystemService()
	result := svc.ReadWorkingCopyACDPreview(t.Context(), project, browseACD)
	if result.Status != ACDPreviewUnsafe || len(result.Files) == 0 {
		t.Fatalf("hardlinked ACD returned %q with %d files", result.Status, len(result.Files))
	}
	assertBrowseRawBytes(t, svc, project, preview, result)
}

func TestWorkingCopyACDPreviewRejectsCaseCollision(t *testing.T) {
	for _, pair := range [][2]string{{"Routine.xml", "routine.xml"}, {"K.xml", "K.xml"}} {
		t.Run(pair[1], func(t *testing.T) {
			project, preview, _ := browsePreviewFixture(t)
			first := acdpair.ContentRoot + "/" + pair[0]
			second := acdpair.ContentRoot + "/" + pair[1]
			writeActionFile(t, preview, first, []byte("first spelling"))
			collision := filepath.Join(preview, filepath.FromSlash(second))
			file, err := os.OpenFile(collision, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
			if os.IsExist(err) {
				t.Skip("filesystem does not distinguish these spellings")
			}
			if err != nil {
				t.Fatal(err)
			}
			file.Close()
			result := NewFileSystemService().ReadWorkingCopyACDPreview(t.Context(), project, browseACD)
			if result.Status != ACDPreviewUnsafe {
				t.Fatalf("case collision returned %q", result.Status)
			}
			for _, file := range result.Files {
				if file.Path == first || file.Path == second {
					t.Errorf("Raw exposed ambiguous path %q", file.Path)
				}
			}
		})
	}
}

func TestWorkingCopyACDPreviewConcurrentReplacement(t *testing.T) {
	for _, replace := range []string{"preview folder", "ACD"} {
		t.Run(replace, func(t *testing.T) {
			project, preview, _ := browsePreviewFixture(t)
			ctx := context.Background()
			root, status := openWorkingPreviewProject(project, browseACD)
			if root == nil {
				t.Fatalf("open project: %q", status)
			}
			defer root.Close()
			before := scanWorkingPreview(ctx, root, browseACD)
			if replace == "preview folder" {
				if err := os.Rename(preview, preview+".old"); err != nil {
					t.Fatal(err)
				}
				if err := copyPreviewTree(preview+".old", preview); err != nil {
					t.Fatal(err)
				}
			} else {
				source := filepath.Join(project, filepath.FromSlash(browseACD))
				if err := os.Rename(source, source+".old"); err != nil {
					t.Fatal(err)
				}
				data, err := os.ReadFile(source + ".old")
				if err != nil {
					t.Fatal(err)
				}
				writeActionFile(t, project, browseACD, data)
				modTime := before.paths[browseACD].ModTime()
				if err := os.Chtimes(source, modTime, modTime); err != nil {
					t.Fatal(err)
				}
			}
			result := captureWorkingPreview(ctx, root, browseACD, before)
			if result.Status != ACDPreviewChanged || len(result.Files) != 0 {
				t.Fatalf("accepted changed observation: %q with %d files", result.Status, len(result.Files))
			}
		})
	}
}

func TestWorkingCopyACDPreviewRevision(t *testing.T) {
	project, preview, _ := browsePreviewFixture(t)
	svc, ctx := NewFileSystemService(), t.Context()
	revision := func() string { return svc.GetWorkingCopyACDPreviewRevision(ctx, project, browseACD) }
	snapshot := svc.ReadWorkingCopyACDPreview(ctx, project, browseACD)
	first := revision()
	if snapshot.Status != ACDPreviewVerified || first == "" || snapshot.Revision != first || revision() != first {
		t.Fatal("capture and repeated metadata reads disagree")
	}
	routine := acdpair.ContentRoot + "/Routine.xml"
	writeActionFile(t, preview, routine, []byte("edit"))
	edit := revision()
	if edit == first {
		t.Fatal("nested file write did not change revision")
	}
	if err := os.Rename(preview, preview+".old"); err != nil {
		t.Fatal(err)
	}
	missing := revision()
	if missing == edit {
		t.Fatal("preview disappearance did not change revision")
	}
	if err := copyPreviewTree(preview+".old", preview); err != nil {
		t.Fatal(err)
	}
	if changed := revision(); changed == missing || changed == edit {
		t.Fatal("replacement preview did not change revision")
	}
	source := filepath.Join(project, filepath.FromSlash(browseACD))
	before := revision()
	timestamp := time.Now().Add(-time.Hour)
	if err := os.Chtimes(source, timestamp, timestamp); err != nil {
		t.Fatal(err)
	}
	if revision() == before {
		t.Fatal("source timestamp change did not change revision")
	}
}
