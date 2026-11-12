package services

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"iofabrik/internal/acdpair"
)

func adversarialGitPreview(t *testing.T) (project, preview, tree string) {
	t.Helper()
	project, preview, _ = browsePreviewFixture(t)
	actionGit(t, project, "init")
	actionGit(t, project, "config", "core.autocrlf", "false")
	actionGit(t, project, "config", "core.ignorecase", "false")
	actionGit(t, project, "add", ".")
	return project, preview, strings.TrimSpace(actionGit(t, project, "write-tree"))
}

func assertGitPreviewPathUnavailable(t *testing.T, service *FileSystemService, project string, snapshot ACDPreviewSnapshot, name string) {
	t.Helper()
	for _, file := range snapshot.Files {
		if file.Path == name {
			t.Fatalf("unsafe file %q became readable inventory", name)
		}
	}
	if got, err := service.ReadWorkingCopyACDPreviewFile(t.Context(), project, browseACD, snapshot.SnapshotID, name, 0, 1); err == nil || got != "" {
		t.Fatalf("unsafe file %q became readable bytes: %q, %v", name, got, err)
	}
}

func TestGitACDPreviewRejectsUnsafeAncestorModes(t *testing.T) {
	for _, mode := range []string{"120000", "160000"} {
		t.Run(mode, func(t *testing.T) {
			project, _, _ := adversarialGitPreview(t)
			object := strings.TrimSpace(actionGit(t, project, "rev-parse", ":"+browseACD))
			if mode == "160000" {
				actionGit(t, project, "-c", "user.name=Preview Test", "-c", "user.email=preview@example.invalid", "commit", "--no-verify", "-m", "fixture")
				object = strings.TrimSpace(actionGit(t, project, "rev-parse", "HEAD"))
			}
			actionGit(t, project, "read-tree", "--empty")
			actionGit(t, project, "update-index", "--add", "--cacheinfo", mode+","+object+",Projects")
			tree := strings.TrimSpace(actionGit(t, project, "write-tree"))
			service := NewFileSystemService()
			snapshot := service.ReadGitACDPreview(t.Context(), project, browseACD, tree)
			if snapshot.Status != ACDPreviewUnsafe || len(snapshot.Files) != 0 {
				t.Fatalf("ancestor mode %s returned %+v, want unsafe without files", mode, snapshot)
			}
		})
	}
}

func TestGitACDPreviewExcludesCaseCollidingOriginals(t *testing.T) {
	const routine = acdpair.ContentRoot + "/Routine.xml"
	for _, collision := range []string{
		"Projects/Controller.preview/RSLogix5000Content/routine.xml",
		"Projects/Controller.preview/rslogix5000content/Routine.xml",
		"projects/Controller.preview/RSLogix5000Content/Routine.xml",
		"Projects/controller.preview/RSLogix5000Content/Routine.xml",
	} {
		t.Run(collision, func(t *testing.T) {
			project, _, _ := adversarialGitPreview(t)
			original := acdpair.Preview(browseACD) + "/" + routine
			object := strings.TrimSpace(actionGit(t, project, "rev-parse", ":"+original))
			actionGit(t, project, "update-index", "--add", "--cacheinfo", "100644,"+object+","+collision)
			tree := strings.TrimSpace(actionGit(t, project, "write-tree"))
			service := NewFileSystemService()
			snapshot := service.ReadGitACDPreview(t.Context(), project, browseACD, tree)
			if snapshot.Status != ACDPreviewUnsafe {
				t.Fatalf("case collision returned %q, want unsafe", snapshot.Status)
			}
			assertGitPreviewPathUnavailable(t, service, project, snapshot, routine)
		})
	}
}

func TestGitACDPreviewNeverFetchesMissingPromisorBlobs(t *testing.T) {
	project, _, tree := adversarialGitPreview(t)
	original := acdpair.Preview(browseACD) + "/" + acdpair.ContentRoot + "/Routine.xml"
	object := strings.TrimSpace(actionGit(t, project, "rev-parse", ":"+original))
	actionGit(t, project, "config", "extensions.partialClone", "origin")
	actionGit(t, project, "config", "remote.origin.promisor", "true")
	actionGit(t, project, "config", "remote.origin.partialCloneFilter", "blob:none")
	actionGit(t, project, "config", "remote.origin.url", filepath.ToSlash(t.TempDir()))
	if err := os.Remove(filepath.Join(project, ".git", "objects", object[:2], object[2:])); err != nil {
		t.Fatal(err)
	}
	trace := filepath.Join(t.TempDir(), "git-trace.jsonl")
	t.Setenv("GIT_TRACE2_EVENT", trace)
	// Callers cannot opt a captured revision into network access.
	t.Setenv("GIT_NO_LAZY_FETCH", "0")
	snapshot := NewFileSystemService().ReadGitACDPreview(t.Context(), project, browseACD, tree)
	if snapshot.Status != ACDPreviewUnavailable {
		t.Fatalf("missing stored blob returned %q, want unavailable", snapshot.Status)
	}
	data, err := os.ReadFile(trace)
	if err != nil {
		t.Fatal(err)
	}
	for _, line := range bytes.Split(data, []byte{'\n'}) {
		var event struct {
			Event string   `json:"event"`
			Argv  []string `json:"argv"`
		}
		if len(line) == 0 {
			continue
		}
		if err := json.Unmarshal(line, &event); err != nil {
			t.Fatal(err)
		}
		for _, arg := range event.Argv {
			if arg == "fetch" || arg == "fetch-pack" || arg == "upload-pack" {
				t.Fatalf("offline capture attempted network command: %s", line)
			}
		}
	}
}

func TestGitACDPreviewIgnoresReplacementObjects(t *testing.T) {
	project, preview, tree := adversarialGitPreview(t)
	const routine = acdpair.ContentRoot + "/Routine.xml"
	original, err := os.ReadFile(filepath.Join(preview, filepath.FromSlash(routine)))
	if err != nil {
		t.Fatal(err)
	}
	object := strings.TrimSpace(actionGit(t, project, "rev-parse", ":"+acdpair.Preview(browseACD)+"/"+routine))
	writeActionFile(t, project, "replacement.txt", []byte("replaced original"))
	replacement := strings.TrimSpace(actionGit(t, project, "hash-object", "-w", "replacement.txt"))
	actionGit(t, project, "replace", object, replacement)
	service := NewFileSystemService()
	snapshot := service.ReadGitACDPreview(t.Context(), project, browseACD, tree)
	if snapshot.Status != ACDPreviewVerified {
		t.Fatalf("replacement changed immutable tree verification: %q", snapshot.Status)
	}
	got, err := service.ReadWorkingCopyACDPreviewFile(t.Context(), project, browseACD, snapshot.SnapshotID, routine, 0, int64(len(original)))
	if want := base64.StdEncoding.EncodeToString(original); err != nil || got != want {
		t.Fatalf("replacement changed captured original: %q, %v", got, err)
	}
}

func TestGitACDPreviewCancellationPublishesNoCapture(t *testing.T) {
	project, _, tree := adversarialGitPreview(t)
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	service := NewFileSystemService()
	snapshot := service.ReadGitACDPreview(ctx, project, browseACD, tree)
	if snapshot.Status == ACDPreviewVerified || snapshot.SnapshotID != "" || len(snapshot.Files) != 0 {
		t.Fatalf("cancelled capture published evidence: %+v", snapshot)
	}
	if service.acdPreviews.used != 0 || len(service.acdPreviews.entries) != 0 {
		t.Fatal("cancelled capture retained a cache entry")
	}
}

func TestGitACDPreviewKeepsActiveCapturesOwnedAcrossDiskAndGitReads(t *testing.T) {
	project, preview, tree := adversarialGitPreview(t)
	service := NewFileSystemService()
	first := service.ReadGitACDPreview(t.Context(), project, browseACD, tree)
	if first.Status != ACDPreviewVerified || first.SnapshotID == "" {
		t.Fatalf("initial Git capture returned %+v", first)
	}
	service.acdPreviews.byteLimit = service.acdPreviews.used
	service.ReleaseWorkingCopyACDPreview(project, "Other.ACD", first.SnapshotID)
	blocked := service.ReadWorkingCopyACDPreview(t.Context(), project, browseACD)
	if blocked.Status != ACDPreviewBusy || blocked.SnapshotID != "" {
		t.Fatalf("another scope released an active Git capture: %+v", blocked)
	}
	assertBrowseRawBytes(t, service, project, preview, first)
	service.ReleaseWorkingCopyACDPreview(project, browseACD, first.SnapshotID)
	next := service.ReadWorkingCopyACDPreview(t.Context(), project, browseACD)
	if next.Status != ACDPreviewVerified || next.SnapshotID == "" {
		t.Fatalf("released Git capture did not make room for disk capture: %+v", next)
	}
	assertBrowseRawBytes(t, service, project, preview, next)
	const routine = acdpair.ContentRoot + "/Routine.xml"
	if _, err := service.ReadWorkingCopyACDPreviewFile(t.Context(), project, browseACD, first.SnapshotID, routine, 0, 1); err == nil {
		t.Fatal("evicted Git capture remained available")
	}
}

func TestGitACDPreviewNeverAppliesWorkingTreeFilters(t *testing.T) {
	project, preview, _ := adversarialGitPreview(t)
	writeActionFile(t, project, ".gitattributes", []byte("Projects/** filter=poison\n"))
	actionGit(t, project, "config", "filter.poison.clean", "cat")
	actionGit(t, project, "config", "filter.poison.smudge", "printf filtered")
	actionGit(t, project, "config", "filter.poison.required", "true")
	actionGit(t, project, "add", ".gitattributes")
	tree := strings.TrimSpace(actionGit(t, project, "write-tree"))
	service := NewFileSystemService()
	snapshot := service.ReadGitACDPreview(t.Context(), project, browseACD, tree)
	if snapshot.Status != ACDPreviewVerified {
		t.Fatalf("working tree filters changed raw Git capture: %q", snapshot.Status)
	}
	assertBrowseRawBytes(t, service, project, preview, snapshot)
}

func TestGitACDPreviewMissingSourceRetainsSafeOriginals(t *testing.T) {
	project, preview, _ := adversarialGitPreview(t)
	actionGit(t, project, "update-index", "--force-remove", browseACD)
	tree := strings.TrimSpace(actionGit(t, project, "write-tree"))
	service := NewFileSystemService()
	snapshot := service.ReadGitACDPreview(t.Context(), project, browseACD, tree)
	if snapshot.Status != ACDPreviewSourceMissing || snapshot.SnapshotID == "" || len(snapshot.Files) == 0 {
		t.Fatalf("missing ACD discarded independently safe originals: %+v", snapshot)
	}
	assertBrowseRawBytes(t, service, project, preview, snapshot)
}

func TestGitACDPreviewBoundsCapturedInventory(t *testing.T) {
	for _, scenario := range []string{"single file", "aggregate bytes", "file count"} {
		t.Run(scenario, func(t *testing.T) {
			project, _, _ := adversarialGitPreview(t)
			var entries strings.Builder
			if scenario == "file count" {
				object := strings.TrimSpace(actionGit(t, project, "rev-parse", ":"+acdpair.Preview(browseACD)+"/"+acdpair.ContentRoot+"/Routine.xml"))
				for index := range maxWorkingPreviewFiles {
					fmt.Fprintf(&entries, "100644 %s\t%s/%s/Extra%04d.xml\n", object, acdpair.Preview(browseACD), acdpair.ContentRoot, index)
				}
			} else {
				size, copies := maxWorkingPreviewBytes+1, 1
				if scenario == "aggregate bytes" {
					size, copies = maxWorkingPreviewBytes/2+1, 2
				}
				writeActionFile(t, project, "large-object.bin", bytes.Repeat([]byte{0}, size))
				object := strings.TrimSpace(actionGit(t, project, "hash-object", "-w", "large-object.bin"))
				for index := range copies {
					fmt.Fprintf(&entries, "100644 %s\t%s/%s/Big%d.xml\n", object, acdpair.Preview(browseACD), acdpair.ContentRoot, index)
				}
			}
			updated := NewCommandRunner().RunGitWithStdin(project, entries.String(), "update-index", "--index-info")
			if !updated.Success {
				t.Fatalf("constructing bounded fixture failed: %s", updated.Stderr)
			}
			tree := strings.TrimSpace(actionGit(t, project, "write-tree"))
			snapshot := NewFileSystemService().ReadGitACDPreview(t.Context(), project, browseACD, tree)
			if snapshot.Status != ACDPreviewOversized {
				t.Fatalf("%s returned %q, want oversized", scenario, snapshot.Status)
			}
			var size int64
			for _, file := range snapshot.Files {
				size += file.Size
			}
			if len(snapshot.Files) > maxWorkingPreviewFiles || size > maxWorkingPreviewBytes {
				t.Fatalf("oversized capture published %d files and %d bytes", len(snapshot.Files), size)
			}
		})
	}
}

func TestGitACDPreviewIgnoresUnrelatedOversizedUnavailablePreview(t *testing.T) {
	project, preview, _ := adversarialGitPreview(t)
	writeActionFile(t, project, "Other.ACD", []byte("unrelated"))
	writeActionFile(t, project, "Other.preview/manifest.json", []byte("damaged manifest"))
	writeActionFile(t, project, "Other.preview/RSLogix5000Content/Huge.xml", bytes.Repeat([]byte{0}, maxWorkingPreviewBytes+1))
	actionGit(t, project, "add", "Other.ACD", "Other.preview")
	object := strings.TrimSpace(actionGit(t, project, "rev-parse", ":Other.preview/RSLogix5000Content/Huge.xml"))
	tree := strings.TrimSpace(actionGit(t, project, "write-tree"))
	if err := os.Remove(filepath.Join(project, ".git", "objects", object[:2], object[2:])); err != nil {
		t.Fatal(err)
	}
	service := NewFileSystemService()
	snapshot := service.ReadGitACDPreview(t.Context(), project, browseACD, tree)
	if snapshot.Status != ACDPreviewVerified {
		t.Fatalf("unrelated invalid/unavailable preview affected selected capture: %q", snapshot.Status)
	}
	assertBrowseRawBytes(t, service, project, preview, snapshot)
}

func TestGitACDPreviewAcceptsExecutableRegularFilesLikeDiskCapture(t *testing.T) {
	project, preview, _ := adversarialGitPreview(t)
	const routine = acdpair.ContentRoot + "/Routine.xml"
	for _, name := range []string{browseACD, acdpair.Preview(browseACD) + "/" + routine, acdpair.Preview(browseACD) + "/" + acdpair.ManifestName} {
		object := strings.TrimSpace(actionGit(t, project, "rev-parse", ":"+name))
		actionGit(t, project, "update-index", "--cacheinfo", "100755,"+object+","+name)
	}
	tree := strings.TrimSpace(actionGit(t, project, "write-tree"))
	service := NewFileSystemService()
	snapshot := service.ReadGitACDPreview(t.Context(), project, browseACD, tree)
	if snapshot.Status != ACDPreviewVerified {
		t.Fatalf("regular executable file differed from working capture rules: %q", snapshot.Status)
	}
	assertBrowseRawBytes(t, service, project, preview, snapshot)
}

func TestGitACDPreviewIgnoresUnavailableSiblingSourceBlob(t *testing.T) {
	project, preview, _ := adversarialGitPreview(t)
	writeActionFile(t, project, "Projects/Other.ACD", []byte("unavailable unrelated ACD"))
	actionGit(t, project, "add", "Projects/Other.ACD")
	object := strings.TrimSpace(actionGit(t, project, "rev-parse", ":Projects/Other.ACD"))
	tree := strings.TrimSpace(actionGit(t, project, "write-tree"))
	if err := os.Remove(filepath.Join(project, ".git", "objects", object[:2], object[2:])); err != nil {
		t.Fatal(err)
	}
	service := NewFileSystemService()
	snapshot := service.ReadGitACDPreview(t.Context(), project, browseACD, tree)
	if snapshot.Status != ACDPreviewVerified {
		t.Fatalf("unrelated missing sibling ACD affected selected capture: %q", snapshot.Status)
	}
	assertBrowseRawBytes(t, service, project, preview, snapshot)
}
