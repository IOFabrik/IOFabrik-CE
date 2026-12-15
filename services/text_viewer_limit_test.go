package services

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestTextViewerSizeLimitMatchesWorkingAndRevisionReads(t *testing.T) {
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	sizes := []int{12 << 20}
	if os.Getenv("IOFABRIK_VIEWER_QUALIFICATION") == "1" {
		sizes = []int{maxViewerBytes - 1, maxViewerBytes, maxViewerBytes + 1}
	}
	for _, size := range sizes {
		name := "program.L5X"
		if err := os.WriteFile(filepath.Join(repo, name), []byte(strings.Repeat("x", size)), 0600); err != nil {
			t.Fatal(err)
		}
		runGitCmd(t, repo, "add", name)
		runGitCmd(t, repo, "commit", "-m", "Update file")
		working := NewFileSystemService().ReadTextFile(filepath.Join(repo, name))
		revision := NewGitService().ReadFileAtRevisionLarge(repo, name, "HEAD")
		tooLarge := size > maxViewerBytes
		if working.Success == tooLarge || revision.HasError != tooLarge || working.TooLarge != tooLarge || revision.TooLarge != tooLarge {
			t.Fatalf("size %d: working success=%v, revision error=%v", size, working.Success, revision.HasError)
		}
		if tooLarge {
			if revision.Content != "" || working.Content != "" || revision.Error != working.Error {
				t.Fatal("oversized text must be withheld with the same size-limit message")
			}
		} else if len(working.Content) != size || len(revision.Content) != size {
			t.Fatal("files at the limit should be displayed in full")
		}
	}
}

func requireViewerQualification(t *testing.T) {
	t.Helper()
	if os.Getenv("IOFABRIK_VIEWER_QUALIFICATION") != "1" {
		t.Skip("set IOFABRIK_VIEWER_QUALIFICATION=1 for the full-size viewer qualification")
	}
}
