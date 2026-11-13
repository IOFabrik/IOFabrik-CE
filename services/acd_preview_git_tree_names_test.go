package services

import (
	"bytes"
	"encoding/hex"
	"strings"
	"testing"

	"iofabrik/internal/acdpair"
	"iofabrik/internal/acdpairtest"
)

// Write raw tree objects because normal index commands reject malformed names.
func writeGitPreviewRawObject(t *testing.T, project, kind string, data []byte) []byte {
	t.Helper()
	var output bytes.Buffer
	result := NewCommandRunner().runWithInput(t.Context(), project, bytes.NewReader(data), &output, &output,
		GitPath(), "hash-object", "--literally", "-t", kind, "-w", "--stdin")
	if !result.Success {
		t.Fatalf("write raw %s: %s", kind, output.Bytes())
	}
	object, err := hex.DecodeString(strings.TrimSpace(output.String()))
	if err != nil {
		t.Fatal(err)
	}
	return object
}

func replaceGitPreviewRawTreeEntry(t *testing.T, project, revision, name string, object []byte) []byte {
	t.Helper()
	data := []byte(runGitOutput(t, project, "cat-file", "tree", revision))
	for offset := 0; offset < len(data); {
		end := bytes.IndexByte(data[offset:], 0)
		if end < 0 || offset+end+1+len(object) > len(data) {
			t.Fatal("invalid raw tree framing")
		}
		end += offset
		_, entryName, _ := strings.Cut(string(data[offset:end]), " ")
		if entryName == name {
			copy(data[end+1:end+1+len(object)], object)
			return writeGitPreviewRawObject(t, project, "tree", data)
		}
		offset = end + 1 + len(object)
	}
	t.Fatalf("raw tree omitted %q", name)
	return nil
}

func TestGitACDPreviewRejectsMalformedTreeComponents(t *testing.T) {
	for _, scenario := range []struct {
		label, name string
		previewRoot bool
	}{
		{"slash alias", "X/Y.xml", false},
		{"root slash alias", acdpair.ContentRoot + "/Routine.xml", true},
		{"backslash", `Bad\Name.xml`, false},
		{"empty", "", false},
		{"dot", ".", false},
		{"dot dot", "..", false},
		{"duplicate name", "Routine.xml", false},
	} {
		t.Run(scenario.label, func(t *testing.T) {
			project, preview, manifest := gitBrowseFixture(t)
			const nested = acdpair.ContentRoot + "/X/Y.xml"
			const healthy = "healthy nested signed bytes"
			writeActionFile(t, preview, nested, []byte(healthy))
			manifest.Files = nil
			for _, file := range previewFixtureInventory(t, preview) {
				if file.Path != acdpair.ManifestName {
					manifest.Files = append(manifest.Files, file)
				}
			}
			acdpairtest.Sign(&manifest)
			writeBrowseManifest(t, preview, manifest)
			commitGitBrowse(t, project)
			blob := writeGitPreviewRawObject(t, project, "blob", []byte("extra unauthenticated bytes"))
			directory := "HEAD:" + acdpair.Preview(browseACD)
			if !scenario.previewRoot {
				directory += "/" + acdpair.ContentRoot
			}
			content := []byte(runGitOutput(t, project, "cat-file", "tree", directory))
			content = append(content, []byte("100644 "+scenario.name+"\x00")...)
			content = append(content, blob...)
			contentObject := writeGitPreviewRawObject(t, project, "tree", content)
			previewObject := contentObject
			if !scenario.previewRoot {
				previewObject = replaceGitPreviewRawTreeEntry(t, project, "HEAD:"+acdpair.Preview(browseACD), acdpair.ContentRoot, contentObject)
			}
			projectsObject := replaceGitPreviewRawTreeEntry(t, project, "HEAD:Projects", "Controller.preview", previewObject)
			rootObject := replaceGitPreviewRawTreeEntry(t, project, "HEAD^{tree}", "Projects", projectsObject)
			service := NewFileSystemService()
			capture := service.ReadGitACDPreview(t.Context(), project, browseACD, hex.EncodeToString(rootObject))
			if scenario.name == "" {
				// Git refuses this malformed object before emitting an empty-name
				// record. Preserve the already captured root originals as unavailable.
				if capture.Status != ACDPreviewUnavailable {
					t.Fatalf("empty raw name returned %q, want unavailable", capture.Status)
				}
				readGitBrowseFile(t, service, project, browseACD, capture, acdpair.ManifestName)
				return
			}
			if capture.Status != ACDPreviewUnsafe {
				t.Fatalf("malformed %q returned %q with %d files, want unsafe", scenario.name, capture.Status, len(capture.Files))
			}
			if got := readGitBrowseFile(t, service, project, browseACD, capture, nested); string(got) != healthy {
				t.Fatalf("malformed entry hid independently safe nested bytes: %q", got)
			}
			if scenario.label == "duplicate name" {
				assertGitPreviewPathUnavailable(t, service, project, capture, acdpair.ContentRoot+"/Routine.xml")
			} else {
				for _, file := range capture.Files {
					if scenario.label != "slash alias" && file.Path == acdpair.ContentRoot+"/"+scenario.name {
						t.Fatalf("malformed component became readable: %q", file.Path)
					}
				}
			}
		})
	}
}

func TestGitACDPreviewRejectsMalformedAncestorComponents(t *testing.T) {
	for _, ancestor := range []string{"ACD parent", "project root"} {
		t.Run(ancestor, func(t *testing.T) {
			project, _, _ := gitBrowseFixture(t)
			blob := writeGitPreviewRawObject(t, project, "blob", []byte("extra unauthenticated ancestor alias bytes"))
			revision, name := "HEAD:Projects", "Controller.preview/"+acdpair.ContentRoot+"/Routine.xml"
			if ancestor == "project root" {
				revision, name = "HEAD^{tree}", "Projects/"+name
			}
			data := []byte(runGitOutput(t, project, "cat-file", "tree", revision))
			data = append(data, []byte("100644 "+name+"\x00")...)
			data = append(data, blob...)
			rootObject := writeGitPreviewRawObject(t, project, "tree", data)
			if ancestor == "ACD parent" {
				rootObject = replaceGitPreviewRawTreeEntry(t, project, "HEAD^{tree}", "Projects", rootObject)
			}
			capture := NewFileSystemService().ReadGitACDPreview(t.Context(), project, browseACD, hex.EncodeToString(rootObject))
			if capture.Status != ACDPreviewUnsafe || capture.SnapshotID != "" || len(capture.Files) != 0 {
				t.Fatalf("malformed %s name returned %+v, want unsafe before reading preview blobs", ancestor, capture)
			}
		})
	}
}
