package services

import (
	"bytes"
	"compress/zlib"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"iofabrik/internal/acdpair"
	"iofabrik/internal/acdpairtest"
)

func gitBrowseFixture(t *testing.T) (string, string, acdpair.Manifest) {
	t.Helper()
	project, preview, manifest := browsePreviewFixture(t)
	runGitCmd(t, project, "init")
	runGitCmd(t, project, "config", "user.name", "Preview Test")
	runGitCmd(t, project, "config", "user.email", "preview@example.invalid")
	runGitCmd(t, project, "config", "commit.gpgsign", "false")
	runGitCmd(t, project, "config", "core.autocrlf", "false")
	commitGitBrowse(t, project)
	return project, preview, manifest
}

func commitGitBrowse(t *testing.T, project string) string {
	t.Helper()
	runGitCmd(t, project, "add", "-f", "--all")
	runGitCmd(t, project, "commit", "--no-verify", "-m", "Preview fixture")
	return strings.TrimSpace(runGitOutput(t, project, "rev-parse", "HEAD"))
}

func readGitBrowseFile(t *testing.T, svc *FileSystemService, project, source string, capture ACDPreviewSnapshot, name string) []byte {
	t.Helper()
	for _, file := range capture.Files {
		if file.Path != name {
			continue
		}
		encoded, err := svc.ReadWorkingCopyACDPreviewFile(t.Context(), project, source, capture.SnapshotID, name, 0, file.Size)
		if err != nil {
			t.Fatal(err)
		}
		data, err := base64.StdEncoding.DecodeString(encoded)
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	t.Fatalf("capture omitted %q: %+v", name, capture)
	return nil
}

func TestGitACDPreviewCapturesImmutableVerifiedInventory(t *testing.T) {
	project, preview, manifest := gitBrowseFixture(t)
	original, err := os.ReadFile(filepath.Join(preview, acdpair.ContentRoot, "Routine.xml"))
	if err != nil {
		t.Fatal(err)
	}
	svc := NewFileSystemService()
	first := svc.ReadGitACDPreview(t.Context(), project, browseACD, "HEAD")
	wantTree := strings.TrimSpace(runGitOutput(t, project, "rev-parse", "HEAD^{tree}"))
	if first.Status != ACDPreviewVerified || first.SnapshotID == "" || first.Revision != wantTree {
		t.Fatalf("capture = %+v, want verified immutable tree %s", first, wantTree)
	}
	response, err := json.Marshal(first)
	if err != nil || bytes.Contains(response, []byte("dataBase64")) || len(response) > 4096 {
		t.Fatalf("inventory unexpectedly transferred bodies: %d bytes, %v", len(response), err)
	}
	writeActionFile(t, preview, acdpair.ContentRoot+"/Routine.xml", []byte("changed working copy"))
	unchanged := svc.ReadGitACDPreview(t.Context(), project, browseACD, "HEAD")
	if unchanged.Status != ACDPreviewVerified || !bytes.Equal(readGitBrowseFile(t, svc, project, browseACD, unchanged, acdpair.ContentRoot+"/Routine.xml"), original) {
		t.Fatal("working copy bytes supplied a historical snapshot")
	}
	manifest.Files = nil
	for _, file := range previewFixtureInventory(t, preview) {
		if file.Path != acdpair.ManifestName {
			manifest.Files = append(manifest.Files, file)
		}
	}
	acdpairtest.Sign(&manifest)
	writeBrowseManifest(t, preview, manifest)
	commitGitBrowse(t, project)
	if !bytes.Equal(readGitBrowseFile(t, svc, project, browseACD, first, acdpair.ContentRoot+"/Routine.xml"), original) {
		t.Fatal("moving HEAD changed an existing capture")
	}
	second := svc.ReadGitACDPreview(t.Context(), project, browseACD, "HEAD")
	if second.Status != ACDPreviewVerified || second.Revision == first.Revision || second.SnapshotID == first.SnapshotID {
		t.Fatalf("new HEAD did not capture a separate verified tree: %+v", second)
	}
}

func TestGitACDPreviewVerifiesLFSPointerWithoutPayload(t *testing.T) {
	project, _, manifest := gitBrowseFixture(t)
	pointer := fmt.Sprintf("version https://git-lfs.github.com/spec/v1\noid sha256:%s\nsize %d\n", manifest.Source.SHA256, manifest.Source.SizeBytes)
	writeActionFile(t, project, browseACD, []byte(pointer))
	commitGitBrowse(t, project)
	if err := os.Remove(filepath.Join(project, filepath.FromSlash(browseACD))); err != nil {
		t.Fatal(err)
	}
	svc := NewFileSystemService()
	capture := svc.ReadGitACDPreview(t.Context(), project, browseACD, "HEAD")
	if capture.Status != ACDPreviewVerified || capture.SnapshotID == "" {
		t.Fatalf("LFS pointer without a payload did not verify: %+v", capture)
	}
	if capture.SourcePath != browseACD || capture.SourceSHA256 != manifest.Source.SHA256 || capture.SourceSizeBytes != manifest.Source.SizeBytes {
		t.Fatalf("LFS capture lost the absent payload identity: %+v", capture)
	}
	if _, err := os.Stat(filepath.Join(project, ".git", "lfs", "objects")); !os.IsNotExist(err) {
		t.Fatalf("test unexpectedly contains hydrated LFS payloads: %v", err)
	}
}

func TestGitACDPreviewStreamsRegularSourceIdentity(t *testing.T) {
	project, preview, manifest := gitBrowseFixture(t)
	source := bytes.Repeat([]byte("regular ACD payload\x00\r\n"), 128<<10)
	writeActionFile(t, project, browseACD, source)
	manifest.Source.Digest = acdpair.HashBytes(source)
	acdpairtest.Sign(&manifest)
	writeBrowseManifest(t, preview, manifest)
	commitGitBrowse(t, project)
	service := NewFileSystemService()
	snapshot := service.ReadGitACDPreview(t.Context(), project, browseACD, "HEAD")
	if snapshot.Status != ACDPreviewVerified || snapshot.SourceSHA256 != manifest.Source.SHA256 || snapshot.SourceSizeBytes != int64(len(source)) {
		t.Fatalf("regular source identity = %+v", snapshot)
	}
	if service.acdPreviews.used >= int64(len(source)) {
		t.Fatalf("capture retained the large source payload: %d bytes", service.acdPreviews.used)
	}
	// A source-only commit must identify its actual source, never repeat the
	// earlier signed identity from a now-stale preview manifest.
	source[len(source)-1] ^= 1
	writeActionFile(t, project, browseACD, source)
	commitGitBrowse(t, project)
	stale := service.ReadGitACDPreview(t.Context(), project, browseACD, "HEAD")
	if want := acdpair.HashBytes(source); stale.Status != ACDPreviewStale || stale.SourceSHA256 != want.SHA256 || stale.SourceSizeBytes != want.SizeBytes {
		t.Fatalf("stale source identity = %+v", stale)
	}
}

func TestGitACDPreviewUsesEachRenamedSourcePath(t *testing.T) {
	project, preview, manifest := gitBrowseFixture(t)
	previous := strings.TrimSpace(runGitOutput(t, project, "rev-parse", "HEAD"))
	newSource := "Renamed/Other.ACD"
	newPreview := filepath.Join(project, filepath.FromSlash(acdpair.Preview(newSource)))
	if err := os.MkdirAll(filepath.Dir(newPreview), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(filepath.Join(project, filepath.FromSlash(browseACD)), filepath.Join(project, filepath.FromSlash(newSource))); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(preview, newPreview); err != nil {
		t.Fatal(err)
	}
	manifest.Source.Path = newSource
	acdpairtest.Sign(&manifest)
	writeBrowseManifest(t, newPreview, manifest)
	current := commitGitBrowse(t, project)
	svc := NewFileSystemService()
	for _, side := range []struct{ source, revision string }{{browseACD, previous}, {newSource, current}} {
		capture := svc.ReadGitACDPreview(t.Context(), project, side.source, side.revision)
		if capture.Status != ACDPreviewVerified || len(readGitBrowseFile(t, svc, project, side.source, capture, acdpair.ContentRoot+"/Routine.xml")) == 0 {
			t.Fatalf("rename side %s at %s = %+v", side.source, side.revision, capture)
		}
	}
}

func TestGitACDPreviewDistinguishesMissingAndUnavailableEvidence(t *testing.T) {
	project, preview, _ := gitBrowseFixture(t)
	svc := NewFileSystemService()
	for _, tc := range []struct {
		name, source, revision string
		status                 ACDPreviewStatus
	}{
		{"missing source", "Projects/Absent.ACD", "HEAD", ACDPreviewSourceMissing},
		{"missing revision", browseACD, "refs/heads/absent", ACDPreviewUnavailable},
		{"unsafe source", "../Controller.ACD", "HEAD", ACDPreviewUnsafe},
	} {
		t.Run(tc.name, func(t *testing.T) {
			capture := svc.ReadGitACDPreview(t.Context(), project, tc.source, tc.revision)
			if capture.Status != tc.status || capture.SnapshotID != "" || len(capture.Files) != 0 {
				t.Fatalf("capture = %+v, want %s", capture, tc.status)
			}
		})
	}
	if err := os.RemoveAll(preview); err != nil {
		t.Fatal(err)
	}
	commitGitBrowse(t, project)
	if capture := svc.ReadGitACDPreview(t.Context(), project, browseACD, "HEAD"); capture.Status != ACDPreviewMissing {
		t.Fatalf("missing preview = %+v", capture)
	}
}

func TestGitACDPreviewInvalidIntegrityRetainsSafeCapturedOriginals(t *testing.T) {
	project, preview, _ := gitBrowseFixture(t)
	changed := []byte("independent source edit\r\n\x00")
	writeActionFile(t, preview, acdpair.ContentRoot+"/Routine.xml", changed)
	commitGitBrowse(t, project)
	svc := NewFileSystemService()
	capture := svc.ReadGitACDPreview(t.Context(), project, browseACD, "HEAD")
	if capture.Status != ACDPreviewInvalid || capture.SnapshotID == "" {
		t.Fatalf("invalid inventory = %+v, want invalid and safe Raw", capture)
	}
	if got := readGitBrowseFile(t, svc, project, browseACD, capture, acdpair.ContentRoot+"/Routine.xml"); !bytes.Equal(got, changed) {
		t.Fatal("invalid capture lost its exact original bytes")
	}
}

func TestGitACDPreviewUnsafeSourceRetainsSafeCapturedOriginals(t *testing.T) {
	for _, scenario := range []string{"symlink", "submodule", "source case collision"} {
		t.Run(scenario, func(t *testing.T) {
			project, preview, manifest := gitBrowseFixture(t)
			object := strings.TrimSpace(runGitOutput(t, project, "rev-parse", ":"+browseACD))
			switch scenario {
			case "symlink":
				runGitCmd(t, project, "update-index", "--cacheinfo", "120000,"+object+","+browseACD)
			case "submodule":
				object = strings.TrimSpace(runGitOutput(t, project, "rev-parse", "HEAD"))
				runGitCmd(t, project, "update-index", "--cacheinfo", "160000,"+object+","+browseACD)
			case "source case collision":
				runGitCmd(t, project, "update-index", "--add", "--cacheinfo", "100644,"+object+",Projects/controller.acd")
			}
			tree := strings.TrimSpace(runGitOutput(t, project, "write-tree"))
			// Even an unavailable unsafe source must not prevent independent
			// reads of the ordinary preview blobs beside it.
			if err := os.Remove(filepath.Join(project, ".git", "objects", object[:2], object[2:])); err != nil {
				t.Fatal(err)
			}
			service := NewFileSystemService()
			snapshot := service.ReadGitACDPreview(t.Context(), project, browseACD, tree)
			if snapshot.Status != ACDPreviewUnsafe || snapshot.SnapshotID == "" || len(snapshot.Files) != len(manifest.Files)+1 {
				t.Fatalf("unsafe source discarded safe preview originals: %+v", snapshot)
			}
			if snapshot.SourcePath != browseACD || snapshot.SourceSHA256 != "" || snapshot.SourceSizeBytes != 0 {
				t.Fatalf("unsafe source supplied a captured payload identity: %+v", snapshot)
			}
			assertBrowseRawBytes(t, service, project, preview, snapshot)
		})
	}
}

func TestGitACDPreviewCorruptBlobRetainsHealthyCapturedOriginals(t *testing.T) {
	const routine = acdpair.ContentRoot + "/Routine.xml"
	for _, scenario := range []struct {
		name, file string
		size       int
	}{
		{"source", browseACD, 100},
		{"streamed source", browseACD, 4096},
		{"routine", acdpair.Preview(browseACD) + "/" + routine, 100},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			project, preview, manifest := gitBrowseFixture(t)
			tree := strings.TrimSpace(runGitOutput(t, project, "rev-parse", "HEAD^{tree}"))
			object := strings.TrimSpace(runGitOutput(t, project, "rev-parse", ":"+scenario.file))
			var corrupt bytes.Buffer
			compressed := zlib.NewWriter(&corrupt)
			if _, err := fmt.Fprintf(compressed, "blob %d\x00short", scenario.size); err != nil {
				t.Fatal(err)
			}
			if err := compressed.Close(); err != nil {
				t.Fatal(err)
			}
			loose := filepath.Join(project, ".git", "objects", object[:2], object[2:])
			if err := os.Chmod(loose, 0600); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(loose, corrupt.Bytes(), 0600); err != nil {
				t.Fatal(err)
			}
			// The header remains readable, while the body is shorter than its
			// claimed size. Git aborts a shared content batch at this object.
			if got := strings.TrimSpace(runGitOutput(t, project, "cat-file", "-s", object)); got != fmt.Sprint(scenario.size) {
				t.Fatalf("corrupt fixture lost readable size metadata: %q", got)
			}
			service := NewFileSystemService()
			snapshot := service.ReadGitACDPreview(t.Context(), project, browseACD, tree)
			wantFiles := len(manifest.Files) + 1
			if scenario.file != browseACD {
				wantFiles--
			}
			if snapshot.Status != ACDPreviewUnavailable || snapshot.SnapshotID == "" || len(snapshot.Files) != wantFiles {
				t.Fatalf("corrupt blob discarded healthy originals: %+v, want %d files", snapshot, wantFiles)
			}
			if scenario.file == browseACD && (snapshot.SourceSHA256 != "" || snapshot.SourceSizeBytes != 0) {
				t.Fatalf("incomplete source supplied a captured identity: %+v", snapshot)
			}
			for _, file := range snapshot.Files {
				if scenario.file != browseACD && file.Path == routine {
					t.Fatal("incomplete routine body became a readable original")
				}
			}
			assertBrowseRawBytes(t, service, project, preview, snapshot)
		})
	}
}

func TestGitACDPreviewCorruptBlobRecoveryBoundsProcesses(t *testing.T) {
	project, preview, _ := gitBrowseFixture(t)
	for index := range 64 {
		writeActionFile(t, preview, fmt.Sprintf("%s/Corrupt%03d.xml", acdpair.ContentRoot, index), []byte(fmt.Sprintf("distinct original %03d", index)))
	}
	runGitCmd(t, project, "add", "-f", "--all")
	tree := strings.TrimSpace(runGitOutput(t, project, "write-tree"))
	indexed := runGitOutput(t, project, "ls-files", "--stage", "--", acdpair.Preview(browseACD)+"/"+acdpair.ContentRoot+"/Corrupt*")
	var corrupt bytes.Buffer
	compressed := zlib.NewWriter(&corrupt)
	if _, err := compressed.Write([]byte("blob 100\x00short")); err != nil {
		t.Fatal(err)
	}
	if err := compressed.Close(); err != nil {
		t.Fatal(err)
	}
	objects := 0
	for _, line := range strings.Split(strings.TrimSpace(indexed), "\n") {
		fields := strings.Fields(line)
		if len(fields) != 4 {
			t.Fatalf("invalid corrupt-object fixture index: %q", line)
		}
		object := fields[1]
		loose := filepath.Join(project, ".git", "objects", object[:2], object[2:])
		if err := os.Chmod(loose, 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(loose, corrupt.Bytes(), 0600); err != nil {
			t.Fatal(err)
		}
		objects++
	}
	if objects != 64 {
		t.Fatalf("constructed %d corrupt objects, want 64", objects)
	}
	trace := filepath.Join(t.TempDir(), "trace.jsonl")
	t.Setenv("GIT_TRACE2_EVENT", trace)
	service := NewFileSystemService()
	snapshot := service.ReadGitACDPreview(t.Context(), project, browseACD, tree)
	if snapshot.Status != ACDPreviewUnavailable || snapshot.SnapshotID == "" {
		t.Fatalf("bounded recovery lost every healthy original: %+v", snapshot)
	}
	// The manifest follows all damaged routines in sorted batch order. It
	// must remain inspectable without starting one process per bad object.
	readGitBrowseFile(t, service, project, browseACD, snapshot, acdpair.ManifestName)
	for _, file := range snapshot.Files {
		if strings.Contains(file.Path, "Corrupt") {
			t.Fatalf("corrupt object became a readable original: %q", file.Path)
		}
	}
	assertBrowseRawBytes(t, service, project, preview, snapshot)
	data, err := os.ReadFile(trace)
	if err != nil {
		t.Fatal(err)
	}
	batches := 0
	for _, line := range bytes.Split(data, []byte{'\n'}) {
		if len(line) == 0 {
			continue
		}
		var event struct {
			Event string   `json:"event"`
			Argv  []string `json:"argv"`
		}
		if err := json.Unmarshal(line, &event); err != nil {
			t.Fatal(err)
		}
		if event.Event == "start" && strings.Contains(strings.Join(event.Argv, " "), "cat-file --batch") && !strings.Contains(strings.Join(event.Argv, " "), "--batch-check") {
			batches++
		}
	}
	if batches < 2 || batches > 16 {
		t.Fatalf("corrupt-object recovery started %d content processes, want 2 through 16", batches)
	}
}

func TestGitACDPreviewRejectsCompleteBlobWithWrongObjectIdentity(t *testing.T) {
	for _, source := range []bool{false, true} {
		t.Run(fmt.Sprintf("source=%t", source), func(t *testing.T) {
			project, preview, manifest := gitBrowseFixture(t)
			file := acdpair.Preview(browseACD) + "/" + acdpair.ContentRoot + "/Routine.xml"
			if source {
				file = browseACD
			}
			original, err := os.ReadFile(filepath.Join(project, filepath.FromSlash(file)))
			if err != nil {
				t.Fatal(err)
			}
			object := strings.TrimSpace(runGitOutput(t, project, "rev-parse", ":"+file))
			tree := strings.TrimSpace(runGitOutput(t, project, "rev-parse", "HEAD^{tree}"))
			var corrupt bytes.Buffer
			compressed := zlib.NewWriter(&corrupt)
			if _, err := fmt.Fprintf(compressed, "blob %d\x00%s", len(original), bytes.Repeat([]byte{'X'}, len(original))); err != nil {
				t.Fatal(err)
			}
			if err := compressed.Close(); err != nil {
				t.Fatal(err)
			}
			loose := filepath.Join(project, ".git", "objects", object[:2], object[2:])
			if err := os.Chmod(loose, 0600); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(loose, corrupt.Bytes(), 0600); err != nil {
				t.Fatal(err)
			}
			service := NewFileSystemService()
			snapshot := service.ReadGitACDPreview(t.Context(), project, browseACD, tree)
			wantFiles := len(manifest.Files) + 1
			if !source {
				wantFiles--
			}
			if snapshot.Status != ACDPreviewInvalid || snapshot.SnapshotID == "" || len(snapshot.Files) != wantFiles {
				t.Fatalf("proven Git object mismatch lost its integrity failure or healthy originals: %+v", snapshot)
			}
			if source && snapshot.SourceSHA256 != "" {
				t.Fatal("unauthenticated source body supplied an identity")
			}
			for _, captured := range snapshot.Files {
				if !source && captured.Path == acdpair.ContentRoot+"/Routine.xml" {
					t.Fatal("a blob with the wrong object identity became readable")
				}
			}
			assertBrowseRawBytes(t, service, project, preview, snapshot)
		})
	}
}

func TestGitACDPreviewRetainsUnsafeStatusAfterMissingObject(t *testing.T) {
	project, preview, _ := gitBrowseFixture(t)
	const routine = acdpair.ContentRoot + "/Routine.xml"
	object := strings.TrimSpace(runGitOutput(t, project, "rev-parse", ":"+acdpair.Preview(browseACD)+"/"+routine))
	runGitCmd(t, project, "update-index", "--add", "--cacheinfo", "120000,"+object+","+acdpair.Preview(browseACD)+"/"+acdpair.ContentRoot+"/Extra.xml")
	tree := strings.TrimSpace(runGitOutput(t, project, "write-tree"))
	if err := os.Remove(filepath.Join(project, ".git", "objects", object[:2], object[2:])); err != nil {
		t.Fatal(err)
	}
	service := NewFileSystemService()
	snapshot := service.ReadGitACDPreview(t.Context(), project, browseACD, tree)
	if snapshot.Status != ACDPreviewUnsafe || snapshot.SnapshotID == "" {
		t.Fatalf("missing object downgraded a proven unsafe path: %+v", snapshot)
	}
	assertGitPreviewPathUnavailable(t, service, project, snapshot, acdpair.ContentRoot+"/Extra.xml")
	assertGitPreviewPathUnavailable(t, service, project, snapshot, routine)
	assertBrowseRawBytes(t, service, project, preview, snapshot)
}

func TestACDPreviewRetainsIntegrityFailureWhenCaptureCacheIsFull(t *testing.T) {
	for _, git := range []bool{false, true} {
		t.Run(fmt.Sprintf("git=%t", git), func(t *testing.T) {
			project, preview, _ := gitBrowseFixture(t)
			service := NewFileSystemService()
			read := func() ACDPreviewSnapshot {
				if git {
					return service.ReadGitACDPreview(t.Context(), project, browseACD, "HEAD")
				}
				return service.ReadWorkingCopyACDPreview(t.Context(), project, browseACD)
			}
			active := read()
			if active.Status != ACDPreviewVerified || active.SnapshotID == "" {
				t.Fatalf("cannot construct active capture: %+v", active)
			}
			service.acdPreviews.byteLimit = service.acdPreviews.used
			if healthy := read(); healthy.Status != ACDPreviewBusy || healthy.SnapshotID != "" || len(healthy.Files) != 0 {
				t.Fatalf("healthy capture did not report cache saturation: %+v", healthy)
			}
			original := readGitBrowseFile(t, service, project, browseACD, active, acdpair.ContentRoot+"/Routine.xml")
			writeActionFile(t, preview, acdpair.ContentRoot+"/Routine.xml", []byte("invalid inventory bytes"))
			if git {
				commitGitBrowse(t, project)
			}
			invalid := read()
			if invalid.Status != ACDPreviewInvalid || invalid.SnapshotID != "" || len(invalid.Files) != 0 {
				t.Fatalf("full cache hid a proven integrity failure: %+v", invalid)
			}
			if got := readGitBrowseFile(t, service, project, browseACD, active, acdpair.ContentRoot+"/Routine.xml"); !bytes.Equal(got, original) {
				t.Fatal("failed cache reservation changed an existing active capture")
			}
		})
	}
}

func TestGitACDPreviewRetainsInvalidPointerStatusAfterCorruptRoutine(t *testing.T) {
	project, preview, _ := gitBrowseFixture(t)
	writeActionFile(t, project, browseACD, []byte("version https://git-lfs.github.com/spec/v1\noid sha256:invalid\nsize 16\n"))
	runGitCmd(t, project, "add", "--", browseACD)
	tree := strings.TrimSpace(runGitOutput(t, project, "write-tree"))
	const routine = acdpair.ContentRoot + "/Routine.xml"
	object := strings.TrimSpace(runGitOutput(t, project, "rev-parse", ":"+acdpair.Preview(browseACD)+"/"+routine))
	var corrupt bytes.Buffer
	compressed := zlib.NewWriter(&corrupt)
	if _, err := compressed.Write([]byte("blob 100\x00short")); err != nil {
		t.Fatal(err)
	}
	if err := compressed.Close(); err != nil {
		t.Fatal(err)
	}
	loose := filepath.Join(project, ".git", "objects", object[:2], object[2:])
	if err := os.Chmod(loose, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(loose, corrupt.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	service := NewFileSystemService()
	snapshot := service.ReadGitACDPreview(t.Context(), project, browseACD, tree)
	if snapshot.Status != ACDPreviewInvalid || snapshot.SnapshotID == "" || snapshot.SourceSHA256 != "" {
		t.Fatalf("later corrupt body hid an authenticated invalid pointer: %+v", snapshot)
	}
	assertGitPreviewPathUnavailable(t, service, project, snapshot, routine)
	assertBrowseRawBytes(t, service, project, preview, snapshot)
}
