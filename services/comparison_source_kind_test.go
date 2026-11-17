package services

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"iofabrik/internal/acdpair"
)

func TestComparisonSourceKindUsesObservedContentAndAbsence(t *testing.T) {
	repo, preview := acdComparisonFixture(t)
	git := NewGitService()
	request := FileComparisonRequest{Kind: "working", Path: browseACD}
	good := git.CaptureACDComparison(t.Context(), repo, request)
	if good.HasError || good.OldRevision.SourceKind != ComparisonSourceFile || good.NewRevision.SourceKind != ComparisonSourceFile {
		t.Fatal("full source evidence missing", good.Error)
	}
	data, err := os.ReadFile(filepath.Join(preview, acdpair.ManifestName))
	if err != nil {
		t.Fatal(err)
	}
	var manifest acdpair.Manifest
	if err := json.Unmarshal(data, &manifest); err != nil {
		t.Fatal(err)
	}
	pointer := fmt.Sprintf("version https://git-lfs.github.com/spec/v1\noid sha256:%s\nsize %d\n", manifest.Source.SHA256, manifest.Source.SizeBytes)
	writeActionFile(t, repo, browseACD, []byte(pointer))
	current := git.CaptureACDComparison(t.Context(), repo, request)
	if current.HasError || current.NewRevision.SourceKind != ComparisonSourceLFSPointer || current.NewRevision.State == "present" {
		t.Fatal("actual current pointer must expose recovery evidence without claiming available content", current.Error)
	}
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "stored source pointer")
	saved := git.CaptureACDComparison(t.Context(), repo, request)
	if saved.HasError || saved.OldRevision.SourceKind != ComparisonSourceLFSPointer || saved.OldRevision.Status != ACDPreviewVerified {
		t.Fatal("historical canonical pointer identity lost", saved.Error)
	}
	if err := os.Remove(filepath.Join(repo, browseACD)); err != nil {
		t.Fatal(err)
	}
	absent := git.CaptureACDComparison(t.Context(), repo, request)
	if absent.HasError || absent.NewRevision.SourceKind != ComparisonSourceAbsent || absent.NewRevision.State != "absent" {
		t.Fatal("proven source absence was guessed unavailable", absent.Error)
	}
}
func TestFileComparisonSourceKindDistinguishesEmptyUnsafeAndPointer(t *testing.T) {
	repo := createTestRepo(t)
	t.Cleanup(func() { cleanupTestRepo(t, repo) })
	writeComparisonFile(t, repo, "Controller.L5X", "")
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "empty source")
	git := NewGitService()
	request := FileComparisonRequest{Kind: "working", Path: "Controller.L5X"}
	empty := git.CaptureFileComparison(t.Context(), repo, request)
	if empty.HasError || empty.NewRevision.SourceKind != ComparisonSourceFile || empty.NewRevision.State != "present" {
		t.Fatal("readable empty source became unavailable")
	}
	pointer := fmt.Sprintf("version https://git-lfs.github.com/spec/v1\noid sha256:%s\nsize %d\n", acdpair.HashBytes([]byte("payload")).SHA256, 7)
	writeComparisonFile(t, repo, request.Path, pointer)
	got := git.CaptureFileComparison(t.Context(), repo, request)
	if got.HasError || got.NewRevision.SourceKind != ComparisonSourceLFSPointer || got.NewRevision.State != "unavailable" {
		t.Fatal("pointer inferred from presentation instead of bytes")
	}
	writeComparisonFile(t, repo, request.Path, "version https://git-lfs.github.com/spec/v1\noid sha256:invalid\nsize 7\n")
	invalid := git.CaptureFileComparison(t.Context(), repo, request)
	if invalid.NewRevision.SourceKind == ComparisonSourceLFSPointer {
		t.Fatal("malformed pointer claimed canonical recovery evidence")
	}
}
