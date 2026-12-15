package services

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"iofabrik/internal/acdpair"
	"iofabrik/internal/acdpairtest"
)

func acdSourceLessFixture(t *testing.T) (repo, selected, oldOID string) {
	t.Helper()
	repo, _ = acdComparisonFixture(t)
	selected = acdpair.Preview(browseACD) + "/" + acdpair.ContentRoot + "/Routine.xml"
	writeActionFile(t, repo, selected, []byte("physical A\r\n"))
	runGitCmd(t, repo, "rm", "--", browseACD)
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Controlled source-less physical preview")
	oldOID = strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	return
}

func TestCaptureACDComparisonSourceLessPhysicalOriginals(t *testing.T) {
	for _, kind := range []string{"working", "refs", "commit"} {
		t.Run(kind, func(t *testing.T) {
			repo, selected, oldOID := acdSourceLessFixture(t)
			oldBody, currentBody := []byte("physical A\r\n"), []byte("\xef\xbb\xbfphysical B\r\n")
			writeActionFile(t, repo, selected, currentBody)
			request := FileComparisonRequest{Kind: kind, Path: selected, OldRef: oldOID}
			if kind != "working" {
				runGitCmd(t, repo, "add", ".")
				runGitCmd(t, repo, "commit", "-m", "Controlled physical preview edit")
				request.NewRef = strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
			}
			control := NewGitService().CaptureFileComparison(t.Context(), repo, request)
			if control.HasError || control.OldRevision.Content != string(oldBody) || control.NewRevision.Content != string(currentBody) {
				t.Fatal("independent ordinary Raw control is not readable")
			}
			got := NewGitService().CaptureACDComparison(t.Context(), repo, request)
			if got.HasError {
				t.Fatal("source-less context discarded readable Git originals")
			}
			for _, revision := range []ACDComparisonRevision{got.OldRevision, got.NewRevision} {
				if revision.State != "unavailable" || revision.SourcePath != "" || revision.SourceSHA256 != "" {
					t.Fatal("physical root was promoted into a guessed source identity or empty project")
				}
			}
			found := false
			for _, file := range got.FileDiffs {
				if file.File.Path == selected {
					found = true
					oldBytes, e1 := base64.StdEncoding.DecodeString(file.OldContentBase64)
					newBytes, e2 := base64.StdEncoding.DecodeString(file.NewContentBase64)
					if e1 != nil || e2 != nil || !bytes.Equal(oldBytes, oldBody) || !bytes.Equal(newBytes, currentBody) || file.OldRevision.Path != selected || file.NewRevision.Path != selected || file.OldRevision.State != "present" || file.NewRevision.State != "present" {
						t.Fatal("physical originals changed with unavailable context")
					}
				}
			}
			if !found {
				t.Fatal("selected Git subject lost every physical original")
			}
		})
	}
}

func resignPhysicalPreview(t *testing.T, repo, source string) {
	t.Helper()
	directory := filepath.Join(repo, filepath.FromSlash(acdpair.Preview(source)))
	data, err := os.ReadFile(filepath.Join(directory, acdpair.ManifestName))
	if err != nil {
		t.Fatal(err)
	}
	var manifest acdpair.Manifest
	if err := json.Unmarshal(data, &manifest); err != nil {
		t.Fatal(err)
	}
	sourceBytes, err := os.ReadFile(filepath.Join(repo, filepath.FromSlash(source)))
	if err != nil {
		t.Fatal(err)
	}
	manifest.Source.Path = source
	manifest.Source.Digest = acdpair.HashBytes(sourceBytes)
	manifest.Files = nil
	for _, file := range previewFixtureInventory(t, directory) {
		if file.Path != acdpair.ManifestName {
			manifest.Files = append(manifest.Files, file)
		}
	}
	acdpairtest.Sign(&manifest)
	writeBrowseManifest(t, directory, manifest)
}

func TestCaptureACDComparisonReusedRootKeepsIndependentRaw(t *testing.T) {
	for _, invalidUTF8 := range []bool{false, true} {
		t.Run(map[bool]string{false: "text", true: "non-UTF-8"}[invalidUTF8], func(t *testing.T) {
			repo, preview := acdComparisonFixture(t)
			selected := acdpair.Preview(browseACD) + "/" + acdpair.ContentRoot + "/Routine.xml"
			original := []byte("\xef\xbb\xbffirst physical source\r\n")
			if invalidUTF8 {
				original = []byte{0xff, 'A', '\r', '\n'}
			}
			writeActionFile(t, repo, selected, original)
			resignPhysicalPreview(t, repo, browseACD)
			otherSource := "Projects/Other.ACD"
			otherPreview := filepath.Join(repo, filepath.FromSlash(acdpair.Preview(otherSource)))
			writeActionFile(t, repo, otherSource, []byte("distinct second project source"))
			for name, data := range acdFixtureBytes(t, preview) {
				writeActionFile(t, otherPreview, name, data)
			}
			current := []byte(strings.Repeat("second project descriptor\r\n", 40))
			writeActionFile(t, otherPreview, acdpair.ContentRoot+"/Routine.xml", current)
			resignPhysicalPreview(t, repo, otherSource)
			runGitCmd(t, repo, "add", ".")
			runGitCmd(t, repo, "commit", "-m", "Controlled independent signed contexts")
			targetSource := strings.TrimSuffix(browseACD, ".ACD") + ".acd"
			runGitCmd(t, repo, "rm", "--", browseACD)
			runGitCmd(t, repo, "mv", otherSource, targetSource)
			if err := os.RemoveAll(preview); err != nil {
				t.Fatal(err)
			}
			if err := os.Rename(otherPreview, preview); err != nil {
				t.Fatal(err)
			}
			resignPhysicalPreview(t, repo, targetSource)
			got := NewGitService().CaptureACDComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: selected})
			if got.HasError || got.OldRevision.Status != ACDPreviewVerified || got.NewRevision.Status != ACDPreviewVerified || got.OldRevision.SourcePath != otherSource || got.NewRevision.SourcePath != targetSource {
				t.Fatal("actual Git source correspondence no longer verifies")
			}
			found := false
			for _, file := range got.FileDiffs {
				if file.File.Path == selected {
					found = true
					oldBytes, e1 := base64.StdEncoding.DecodeString(file.OldContentBase64)
					// Only the new context owns this exact physical path. Raw still
					// needs the previous bytes from the out-of-context fallback.
					var newOriginal string
					for _, source := range got.NewRevision.Files {
						if got.NewRevision.PreviewPath+"/"+source.Path == selected {
							newOriginal = source.ContentBase64
						}
					}
					newBytes, e2 := base64.StdEncoding.DecodeString(newOriginal)
					if e1 != nil || e2 != nil || !bytes.Equal(oldBytes, original) || !bytes.Equal(newBytes, current) || file.OldRevision.Path != selected || file.NewRevision.Path != selected {
						t.Fatal("context ownership replaced the physical source originals")
					}
					if file.NewContentBase64 != "" || file.NewRevision.Content != "" {
						t.Fatal("the current physical original was sent twice")
					}
					if invalidUTF8 && (file.OldRevision.State != "unavailable" || !file.FileDiff.HasError || file.FileDiff.RawDiff != "") {
						t.Fatal("unreadable text became an empty supported patch")
					}
				}
			}
			if !found {
				t.Fatal("physical modified source was omitted")
			}
		})
	}
}

func TestCaptureACDComparisonOutsideContextWorkingRace(t *testing.T) {
	repo, selected, _ := acdSourceLessFixture(t)
	writeActionFile(t, repo, selected, []byte("physical B\r\n"))
	service := NewGitService()
	old, _, err := service.comparisonPair(t.Context(), repo, FileComparisonRequest{Kind: "working"})
	if err != nil {
		t.Fatal(err)
	}
	before, err := service.comparisonFiles(t.Context(), repo, old, "")
	if err != nil {
		t.Fatal(err)
	}
	mutated := false
	got := service.captureACDComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: selected}, func() { mutated = true; writeActionFile(t, repo, selected, []byte("physical C\r\n")) })
	if !mutated {
		t.Fatal("capture did not reach the controlled final barrier")
	}
	after, err := service.comparisonFiles(t.Context(), repo, old, "")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(before)
	a, _ := json.Marshal(after)
	if !bytes.Equal(a, b) {
		t.Fatal("controlled race changed file status instead of only its bytes")
	}
	if !got.HasError || got.Identity != "" || len(got.FileDiffs) != 0 {
		t.Fatal("outside-context bytes bypassed the final capture barrier")
	}
}

func TestCaptureACDComparisonSourceLessParentAndUnsafeRaw(t *testing.T) {
	for _, variant := range []string{"removed-parent", "file-parent", "directory", "symlink", "unreadable"} {
		t.Run(variant, func(t *testing.T) {
			repo, selected, _ := acdSourceLessFixture(t)
			name := filepath.Join(repo, filepath.FromSlash(selected))
			switch variant {
			case "removed-parent":
				if err := os.RemoveAll(filepath.Join(repo, "Projects")); err != nil {
					t.Fatal(err)
				}
			case "file-parent":
				if err := os.RemoveAll(filepath.Join(repo, filepath.FromSlash(acdpair.Preview(browseACD)))); err != nil {
					t.Fatal(err)
				}
				writeActionFile(t, repo, acdpair.Preview(browseACD), []byte("regular ancestor"))
			case "directory":
				if err := os.Remove(name); err != nil {
					t.Fatal(err)
				}
				if err := os.Mkdir(name, 0700); err != nil {
					t.Fatal(err)
				}
			case "symlink":
				if err := os.Remove(name); err != nil {
					t.Fatal(err)
				}
				outside := filepath.Join(t.TempDir(), "outside.xml")
				if err := os.WriteFile(outside, []byte("outside private bytes"), 0600); err != nil {
					t.Fatal(err)
				}
				if err := os.Symlink(outside, name); err != nil {
					t.Skip(err)
				}
			case "unreadable":
				if runtime.GOOS == "windows" || os.Getuid() == 0 {
					t.Skip("permissions fixture requires an unprivileged Unix user")
				}
				if err := os.Chmod(name, 0000); err != nil {
					t.Fatal(err)
				}
			}
			got := NewGitService().CaptureACDComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: selected})
			if got.HasError {
				if variant == "unreadable" {
					return
				}
				t.Fatal("safe available physical originals were discarded")
			}
			found := false
			for _, file := range got.FileDiffs {
				if file.File.Path == selected {
					found = true
					want := "unavailable"
					if variant == "removed-parent" || variant == "file-parent" {
						want = "absent"
					}
					if file.NewRevision.State != want || file.NewContentBase64 != "" {
						t.Fatal("unsafe or unreadable bytes were followed or claimed absent")
					}
				}
			}
			if !found {
				t.Fatal("missing or unsafe exact Git subject was omitted")
			}
		})
	}
}

func TestCaptureACDComparisonPhysicalFallbackHasQueryBudget(t *testing.T) {
	repo, _, _ := acdSourceLessFixture(t)
	for _, name := range []string{"One.st", "Two.st"} {
		writeActionFile(t, repo, acdpair.Preview(browseACD)+"/"+acdpair.ContentRoot+"/"+name, bytes.Repeat([]byte("x"), 6<<20))
	}
	got := NewGitService().CaptureACDComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: acdpair.Preview(browseACD) + "/" + acdpair.ContentRoot + "/One.st"})
	if got.HasError {
		t.Fatal("query budget discarded independently safe Raw sources")
	}
	var total int
	var limited bool
	for _, file := range got.FileDiffs {
		for _, encoded := range []string{file.OldContentBase64, file.NewContentBase64} {
			data, err := base64.StdEncoding.DecodeString(encoded)
			if err != nil {
				t.Fatal(err)
			}
			total += len(data)
		}
		limited = limited || file.NewRevision.State == "unavailable"
	}
	if total < 12<<20 || limited {
		t.Fatal("readable originals were dropped at the former 10 MiB threshold")
	}
	if !previewSizeFits(maxViewerBytes, maxViewerBytes) || previewSizeFits(maxViewerBytes, maxViewerBytes+1) || previewSizeFits(maxViewerBytes+1, 0) {
		t.Fatal("physical originals must fit both the file and revision bounds")
	}
}

func TestCaptureACDComparisonPhysicalSuffixKeepsExactSpelling(t *testing.T) {
	repo, _, _ := acdSourceLessFixture(t)
	root := "Projects/Plant.PREVIEW"
	runGitCmd(t, repo, "mv", acdpair.Preview(browseACD), root)
	if runtime.GOOS != "windows" {
		for name, data := range acdFixtureBytes(t, filepath.Join(repo, filepath.FromSlash(root))) {
			writeActionFile(t, repo, "Projects/Plant.preview/"+name, data)
		}
	}
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Controlled physical preview suffix spelling")
	selected := root + "/" + acdpair.ContentRoot + "/Routine.xml"
	body := []byte("uppercase physical root\r\n")
	writeActionFile(t, repo, selected, body)
	if runtime.GOOS != "windows" {
		writeActionFile(t, repo, "Projects/Plant.preview/"+acdpair.ContentRoot+"/Routine.xml", []byte("different physical root"))
	}
	got := NewGitService().CaptureACDComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: selected})
	if got.HasError || got.NewRevision.State != "unavailable" || got.NewRevision.PreviewPath != root || got.NewRevision.SourcePath != "" {
		t.Fatal("physical suffix spelling lost Raw or manufactured typed ownership")
	}
	found := false
	for _, file := range got.FileDiffs {
		if strings.HasPrefix(file.File.Path, "Projects/Plant.preview/") {
			t.Fatal("fallback borrowed a different physical root")
		}
		if file.File.Path == selected {
			found = true
			decoded, err := base64.StdEncoding.DecodeString(file.NewContentBase64)
			if err != nil || !bytes.Equal(decoded, body) || file.NewRevision.Path != selected {
				t.Fatal("exact physical spelling did not retain original bytes")
			}
		}
	}
	if !found {
		t.Fatal("selected uppercase physical root was omitted")
	}
}

func TestCaptureACDComparisonGeneratedFileIsNotAProjectSource(t *testing.T) {
	repo, _, _ := acdSourceLessFixture(t)
	selected := acdpair.Preview(browseACD) + "/" + acdpair.ContentRoot + "/Auxiliary.ACD"
	body := []byte("readable generated file\r\n")
	writeActionFile(t, repo, selected, body)
	got := NewGitService().CaptureACDComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: selected})
	if got.HasError {
		t.Fatal("generated physical file lost its captured comparison")
	}
	for _, file := range got.FileDiffs {
		if file.File.Path == selected {
			decoded, err := base64.StdEncoding.DecodeString(file.NewContentBase64)
			if err != nil || !bytes.Equal(decoded, body) || file.NewRevision.State != "present" || file.FileDiff.Binary {
				t.Fatal("a generated file was mistaken for the authoritative binary ACD")
			}
			return
		}
	}
	t.Fatal("generated physical file was excluded from Raw")
}
