package services

import (
	"bytes"
	"compress/zlib"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"iofabrik/internal/acdpair"
	"iofabrik/internal/acdpairtest"
)

func acdGitIntegrityFixture(t *testing.T, format string) (string, string) {
	t.Helper()
	repo, preview, _ := browsePreviewFixture(t)
	runGitCmd(t, repo, "init", "--object-format="+format)
	runGitCmd(t, repo, "config", "user.name", "Test")
	runGitCmd(t, repo, "config", "user.email", "test@example.com")
	runGitCmd(t, repo, "config", "core.autocrlf", "false")
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Signed integrity fixture")
	return repo, preview
}

func acdGitIntegrityObject(t *testing.T, repo, kind string, data []byte) string {
	t.Helper()
	var output, diagnostic bytes.Buffer
	result := NewCommandRunner().runWithInput(t.Context(), repo, bytes.NewReader(data), &output, &diagnostic,
		GitPath(), "hash-object", "--literally", "-t", kind, "-w", "--stdin")
	if !result.Success {
		t.Fatalf("write controlled %s object: %s", kind, diagnostic.String())
	}
	return strings.TrimSpace(output.String())
}

func acdGitIntegrityReplaceTree(t *testing.T, repo, tree, path string, change func([]byte) []byte) string {
	t.Helper()
	if path == "" {
		return acdGitIntegrityObject(t, repo, "tree", change([]byte(actionGit(t, repo, "cat-file", "tree", tree))))
	}
	name, remaining, _ := strings.Cut(path, "/")
	child := strings.TrimSpace(actionGit(t, repo, "rev-parse", tree+":"+name))
	replacement := acdGitIntegrityReplaceTree(t, repo, child, remaining, change)
	oldOID, err := hex.DecodeString(child)
	if err != nil {
		t.Fatal(err)
	}
	newOID, err := hex.DecodeString(replacement)
	if err != nil {
		t.Fatal(err)
	}
	raw := []byte(actionGit(t, repo, "cat-file", "tree", tree))
	needle := append([]byte(" "+name+"\x00"), oldOID...)
	if bytes.Count(raw, needle) != 1 {
		t.Fatal("controlled ancestor entry is not unique")
	}
	return acdGitIntegrityObject(t, repo, "tree", bytes.Replace(raw, needle, append([]byte(" "+name+"\x00"), newOID...), 1))
}

func TestCaptureACDComparisonRejectsMalformedTreeComponents(t *testing.T) {
	for _, format := range []string{"sha1", "sha256"} {
		for _, test := range []struct{ name, directory, entry string }{
			{"ancestor slash alias", "", acdpair.Preview(browseACD) + "/" + acdpair.ContentRoot + "/Routine.xml"},
			{"preview slash alias", acdpair.Preview(browseACD), acdpair.ContentRoot + "/Routine.xml"},
			{"duplicate component", acdpair.Preview(browseACD) + "/" + acdpair.ContentRoot, "Routine.xml"},
			{"dot component", acdpair.Preview(browseACD) + "/" + acdpair.ContentRoot, "."},
			{"parent component", acdpair.Preview(browseACD) + "/" + acdpair.ContentRoot, ".."},
		} {
			t.Run(format+"/"+test.name, func(t *testing.T) {
				repo, _ := acdGitIntegrityFixture(t, format)
				blob := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD:"+acdpair.Preview(browseACD)+"/"+acdpair.ContentRoot+"/Routine.xml"))
				oid, err := hex.DecodeString(blob)
				if err != nil {
					t.Fatal(err)
				}
				tree := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD^{tree}"))
				tree = acdGitIntegrityReplaceTree(t, repo, tree, test.directory, func(raw []byte) []byte {
					return append(append(raw, []byte("100644 "+test.entry+"\x00")...), oid...)
				})
				commit := strings.TrimSpace(actionGit(t, repo, "commit-tree", tree, "-p", "HEAD", "-m", "Controlled malformed tree"))
				got := NewGitService().CaptureACDComparison(t.Context(), repo,
					FileComparisonRequest{Kind: "refs", Path: browseACD, OldRef: "HEAD", NewRef: commit})
				if !got.HasError && got.NewRevision.Status == ACDPreviewVerified {
					t.Fatal("malformed raw tree components supplied a verified preview")
				}
			})
		}
	}
}

func TestCaptureACDComparisonRejectsWrongBlobIdentityAndRetainsHealthyOriginals(t *testing.T) {
	for _, format := range []string{"sha1", "sha256"} {
		for _, source := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/source=%t", format, source), func(t *testing.T) {
				repo, preview := acdGitIntegrityFixture(t, format)
				wanted := acdFixtureBytes(t, preview)
				relative := acdpair.ContentRoot + "/Routine.xml"
				name := acdpair.Preview(browseACD) + "/" + relative
				if source {
					name = browseACD
				}
				original, err := os.ReadFile(filepath.Join(repo, filepath.FromSlash(name)))
				if err != nil {
					t.Fatal(err)
				}
				oid := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD:"+name))
				var encoded bytes.Buffer
				writer := zlib.NewWriter(&encoded)
				if _, err := fmt.Fprintf(writer, "blob %d\x00%s", len(original), bytes.Repeat([]byte{'X'}, len(original))); err != nil {
					t.Fatal(err)
				}
				if err := writer.Close(); err != nil {
					t.Fatal(err)
				}
				object := filepath.Join(repo, ".git", "objects", oid[:2], oid[2:])
				if err := os.Chmod(object, 0600); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(object, encoded.Bytes(), 0600); err != nil {
					t.Fatal(err)
				}
				got := captureACDContract(t, t.Context(), NewGitService(), repo, FileComparisonRequest{Kind: "working", Path: browseACD})
				if got.HasError || got.NewRevision.Status != ACDPreviewVerified || got.OldRevision.Status == ACDPreviewVerified {
					t.Fatalf("corruption status: error=%t old=%s current=%s", got.HasError, got.OldRevision.Status, got.NewRevision.Status)
				}
				if source && got.OldRevision.SourceSha256 != "" {
					t.Fatal("wrong-identity source retained a captured source identity")
				}
				if !source {
					delete(wanted, relative)
				}
				assertACDRevisionBytes(t, got.OldRevision, wanted)
			})
		}
	}
}

func TestCaptureACDComparisonRejectsNoncanonicalTreeMode(t *testing.T) {
	for _, format := range []string{"sha1", "sha256"} {
		t.Run(format, func(t *testing.T) {
			repo, _ := acdGitIntegrityFixture(t, format)
			tree := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD^{tree}"))
			tree = acdGitIntegrityReplaceTree(t, repo, tree, acdpair.Preview(browseACD)+"/"+acdpair.ContentRoot, func(raw []byte) []byte {
				before, after := []byte("100644 Routine.xml\x00"), []byte("100664 Routine.xml\x00")
				if bytes.Count(raw, before) != 1 {
					t.Fatal("controlled routine mode was not unique")
				}
				return bytes.Replace(raw, before, after, 1)
			})
			commit := strings.TrimSpace(actionGit(t, repo, "commit-tree", tree, "-p", "HEAD", "-m", "Controlled noncanonical mode"))
			got := NewGitService().CaptureACDComparison(t.Context(), repo,
				FileComparisonRequest{Kind: "refs", Path: browseACD, OldRef: "HEAD", NewRef: commit})
			if !got.HasError && got.NewRevision.Status == ACDPreviewVerified {
				t.Fatal("a mode normalized by ls-tree supplied a verified preview")
			}
		})
	}
}

func TestCaptureACDComparisonBoundsExpandedTreeListing(t *testing.T) {
	repo, _ := acdGitIntegrityFixture(t, "sha1")
	// Eighteen distinct trees produce a bounded 131071 directory records, with
	// no additional files. Shared empty subtrees must not evade the byte limit.
	child := acdGitIntegrityObject(t, repo, "tree", nil)
	for range 16 {
		oid, err := hex.DecodeString(child)
		if err != nil {
			t.Fatal(err)
		}
		raw := append([]byte("40000 a\x00"), oid...)
		raw = append(append(raw, []byte("40000 b\x00")...), oid...)
		child = acdGitIntegrityObject(t, repo, "tree", raw)
	}
	oid, err := hex.DecodeString(child)
	if err != nil {
		t.Fatal(err)
	}
	tree := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD^{tree}"))
	tree = acdGitIntegrityReplaceTree(t, repo, tree, "", func(raw []byte) []byte {
		return append(append(raw, []byte("40000 zz-shared\x00")...), oid...)
	})
	commit := strings.TrimSpace(actionGit(t, repo, "commit-tree", tree, "-p", "HEAD", "-m", "Controlled shared-tree expansion"))
	got := NewGitService().CaptureACDComparison(t.Context(), repo,
		FileComparisonRequest{Kind: "refs", Path: browseACD, OldRef: commit, NewRef: commit})
	if !got.HasError || got.Identity != "" || len(got.OldRevision.Files) != 0 || len(got.NewRevision.Files) != 0 {
		t.Fatal("expanded tree listing bypassed the capture metadata limit")
	}
}

func TestCaptureACDComparisonPreservesEffectiveBlobReplacementIdentity(t *testing.T) {
	for _, control := range []string{"chain", "custom-base", "config-disabled", "environment-disabled"} {
		t.Run(control, func(t *testing.T) {
			unsetComparisonEnv(t, "GIT_NO_REPLACE_OBJECTS")
			unsetComparisonEnv(t, "GIT_REPLACE_REF_BASE")
			unsetComparisonEnv(t, "GIT_NAMESPACE")
			repo, preview := acdGitIntegrityFixture(t, "sha1")
			relative := acdpair.ContentRoot + "/Routine.xml"
			oldBytes, err := os.ReadFile(filepath.Join(preview, filepath.FromSlash(relative)))
			if err != nil {
				t.Fatal(err)
			}
			manifestPath := acdpair.Preview(browseACD) + "/" + acdpair.ManifestName
			routinePath := acdpair.Preview(browseACD) + "/" + relative
			originalRoutine := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD:"+routinePath))
			originalManifest := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD:"+manifestPath))
			replacement := []byte("replacement routine bytes\r\n")
			writeActionFile(t, preview, relative, replacement)
			var manifest acdpair.Manifest
			data, err := os.ReadFile(filepath.Join(preview, acdpair.ManifestName))
			if err != nil || json.Unmarshal(data, &manifest) != nil {
				t.Fatal("read controlled signed manifest")
			}
			manifest.Files = nil
			for _, file := range previewFixtureInventory(t, preview) {
				if file.Path != acdpair.ManifestName {
					manifest.Files = append(manifest.Files, file)
				}
			}
			acdpairtest.Sign(&manifest)
			writeBrowseManifest(t, preview, manifest)
			newRoutine := strings.TrimSpace(actionGit(t, repo, "hash-object", "-w", "--no-filters", routinePath))
			newManifest := strings.TrimSpace(actionGit(t, repo, "hash-object", "-w", "--no-filters", manifestPath))
			intermediate := comparisonStoredObject(t, repo, "intermediate replacement\n")
			base := "refs/replace/"
			if control == "custom-base" {
				base = "refs/integrity-replace/"
				t.Setenv("GIT_REPLACE_REF_BASE", base)
			}
			runGitCmd(t, repo, "update-ref", base+originalRoutine, intermediate)
			runGitCmd(t, repo, "update-ref", base+intermediate, newRoutine)
			runGitCmd(t, repo, "update-ref", base+originalManifest, newManifest)
			if control == "config-disabled" {
				runGitCmd(t, repo, "config", "core.useReplaceRefs", "false")
			} else if control == "environment-disabled" {
				t.Setenv("GIT_NO_REPLACE_OBJECTS", "0")
			}
			got := captureACDContract(t, t.Context(), NewGitService(), repo, FileComparisonRequest{Kind: "working", Path: browseACD})
			if got.HasError || got.OldRevision.Status != ACDPreviewVerified || got.NewRevision.Status != ACDPreviewVerified {
				t.Fatalf("replacement status: error=%t old=%s current=%s", got.HasError, got.OldRevision.Status, got.NewRevision.Status)
			}
			want := replacement
			if strings.HasSuffix(control, "disabled") {
				want = oldBytes
			}
			found := false
			for _, file := range got.OldRevision.Files {
				if file.Path == relative {
					data, err := base64.StdEncoding.DecodeString(file.ContentBase64)
					if err != nil || !bytes.Equal(data, want) {
						t.Fatal("historical bytes differ from the effective replacement view")
					}
					found = true
				}
			}
			if !found {
				t.Fatal("replacement control lost the routine original")
			}
		})
	}
}
