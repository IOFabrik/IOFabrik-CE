package services

import (
	"os"
	"path"
	"path/filepath"
	"strings"
	"testing"

	"iofabrik/internal/acdpair"
)

// moveACDFixture moves an ACD together with its untouched preview folder.
func moveACDFixture(t *testing.T, repo, from, to string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(repo, filepath.FromSlash(path.Dir(to))), 0700); err != nil {
		t.Fatal(err)
	}
	for _, move := range [][2]string{{from, to}, {acdpair.Preview(from), acdpair.Preview(to)}} {
		if move[0] == move[1] {
			continue // Only the extension of the ACD changes.
		}
		if err := os.Rename(filepath.Join(repo, filepath.FromSlash(move[0])), filepath.Join(repo, filepath.FromSlash(move[1]))); err != nil {
			t.Fatal(err)
		}
	}
}

var movedACDs = map[string]string{
	"renamed":               "Projects/Renamed.ACD",
	"moved":                 "Moved/Controller.ACD",
	"parent folder renamed": "Plant/Line 1/Controller.ACD",
	"extension case":        "Projects/Controller.acd",
}

func TestMovedACDPreviewStaysVerified(t *testing.T) {
	for name, source := range movedACDs {
		t.Run(name, func(t *testing.T) {
			project, _, _ := browsePreviewFixture(t)
			moveACDFixture(t, project, browseACD, source)
			if got := NewFileSystemService().ReadWorkingCopyACDPreview(t.Context(), project, source); got.Status != ACDPreviewVerified {
				t.Fatalf("status %q", got.Status)
			}
		})
	}
}

func TestCopiedACDPreviewStaysVerified(t *testing.T) {
	project, _, _ := browsePreviewFixture(t)
	if err := os.CopyFS(filepath.Join(project, "Copy"), os.DirFS(filepath.Join(project, "Projects"))); err != nil {
		t.Fatal(err)
	}
	for _, source := range []string{browseACD, "Copy/Controller.ACD"} {
		if got := NewFileSystemService().ReadWorkingCopyACDPreview(t.Context(), project, source); got.Status != ACDPreviewVerified {
			t.Fatalf("%s: status %q", source, got.Status)
		}
	}
}

func TestMovedACDPreviewStillNeedsItsOwnSource(t *testing.T) {
	project, _, _ := browsePreviewFixture(t)
	moveACDFixture(t, project, browseACD, "Projects/Renamed.ACD")
	writeActionFile(t, project, "Projects/Renamed.ACD", []byte("another ACD"))
	if got := NewFileSystemService().ReadWorkingCopyACDPreview(t.Context(), project, "Projects/Renamed.ACD"); got.Status != ACDPreviewStale {
		t.Fatalf("status %q", got.Status)
	}
}

func TestCaptureACDComparisonOfMovedPair(t *testing.T) {
	for name, source := range movedACDs {
		if name == "extension case" {
			continue
		}
		t.Run(name, func(t *testing.T) {
			repo, _ := acdComparisonFixture(t)
			old := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
			moveACDFixture(t, repo, browseACD, source)
			runGitCmd(t, repo, "add", "-A")
			check := func(request FileComparisonRequest) {
				t.Helper()
				request.Path, request.OldPath, request.Status = source, browseACD, "renamed"
				got := captureACDContract(t, t.Context(), NewGitService(), repo, request)
				if got.HasError || got.OldRevision.Status != ACDPreviewVerified || got.NewRevision.Status != ACDPreviewVerified {
					t.Errorf("%s: old %q, new %q, error %v", request.Kind, got.OldRevision.Status, got.NewRevision.Status, got.HasError)
				}
			}
			check(FileComparisonRequest{Kind: "working"})
			runGitCmd(t, repo, "commit", "-m", "Move project")
			check(FileComparisonRequest{Kind: "refs", OldRef: old, NewRef: strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))})
		})
	}
}
