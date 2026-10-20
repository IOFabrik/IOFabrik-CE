package services

import (
	"bytes"
	"iofabrik/internal/acdpair"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCommitFilesACDWithoutPreview(t *testing.T) {
	for _, licensed := range []bool{false, true} {
		t.Run(map[bool]string{false: "unlicensed", true: "licensed"}[licensed], func(t *testing.T) {
			SetLDSDKLicenseProvider(func() bool { return licensed })
			t.Cleanup(func() { SetLDSDKLicenseProvider(nil) })
			repo := createSaveTestRepo(t)
			t.Cleanup(func() { cleanupTestRepo(t, repo) })
			writeActionFile(t, repo, "Controller.ACD", []byte("offline ACD bytes"))
			if result := NewGitService().CommitFiles(repo, "Save source", []string{"Controller.ACD"}); !result.Success {
				t.Fatal(result.Error)
			}
			if got := actionGit(t, repo, "show", "HEAD:Controller.ACD"); got != "offline ACD bytes" {
				t.Fatalf("source changed: %q", got)
			}
			if _, err := os.Lstat(filepath.Join(repo, "Controller.preview")); !os.IsNotExist(err) {
				t.Fatalf("Save generated a preview: %v", err)
			}
		})
	}
}

func TestCommitFilesIgnoresUnrelatedPreviewState(t *testing.T) {
	for _, state := range []string{"missing", "malformed", "unsigned", "stale", "edited", "incomplete", "orphaned"} {
		t.Run(state, func(t *testing.T) {
			svc, _, repo := pairedSaveFixture(t)
			runGitCmd(t, repo, "add", ".")
			runGitCmd(t, repo, "commit", "-m", "existing project")
			previewPath := filepath.Join(repo, "Controller.preview")
			switch state {
			case "missing":
				if err := os.RemoveAll(previewPath); err != nil {
					t.Fatal(err)
				}
			case "malformed":
				writeActionFile(t, repo, "Controller.preview/manifest.json", []byte("invalid json"))
			case "unsigned":
				data, err := os.ReadFile(filepath.Join(previewPath, acdpair.ManifestName))
				if err != nil {
					t.Fatal(err)
				}
				var manifest acdpair.Manifest
				if err := acdpair.Decode(data, &manifest); err != nil {
					t.Fatal(err)
				}
				manifest.Signature = acdpair.Signature{}
				if err := previewWriteJSON(filepath.Join(previewPath, acdpair.ManifestName), manifest); err != nil {
					t.Fatal(err)
				}
			case "stale":
				writeActionFile(t, repo, "Controller.ACD", []byte("updated source"))
			case "edited":
				writeActionFile(t, repo, "Controller.preview/RSLogix5000Content/Routine.xml", []byte("manually edited preview"))
			case "incomplete":
				if err := os.Remove(filepath.Join(previewPath, "RSLogix5000Content", "Routine.xml")); err != nil {
					t.Fatal(err)
				}
			case "orphaned":
				if err := os.Remove(filepath.Join(repo, "Controller.ACD")); err != nil {
					t.Fatal(err)
				}
			}
			// Inconsistent previews may already exist in an unchanged snapshot.
			runGitCmd(t, repo, "add", ".")
			runGitCmd(t, repo, "commit", "-m", "optional preview state")
			writeActionFile(t, repo, "other.txt", []byte("staged"))
			runGitCmd(t, repo, "add", "other.txt")
			writeActionFile(t, repo, "other.txt", []byte("working"))
			writeActionFile(t, repo, "selected.txt", []byte("selected"))
			before := actionGit(t, repo, "status", "--porcelain=v1", "-z", "--", "Controller.ACD", "Controller.preview")
			if result := svc.CommitFiles(repo, "Save text", []string{"selected.txt"}); !result.Success {
				t.Fatal(result.Error)
			}
			if got := strings.TrimSpace(actionGit(t, repo, "diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD")); got != "selected.txt" {
				t.Fatalf("Save expanded the selection: %q", got)
			}
			if got := actionGit(t, repo, "status", "--porcelain=v1", "-z", "--", "Controller.ACD", "Controller.preview"); got != before {
				t.Fatalf("Save changed source or previews: before %q, after %q", before, got)
			}
			if got := actionGit(t, repo, "show", ":other.txt"); got != "staged" {
				t.Fatalf("unrelated staging changed: %q", got)
			}
			if got, err := os.ReadFile(filepath.Join(repo, "other.txt")); err != nil || string(got) != "working" {
				t.Fatalf("unrelated working contents changed: %q, %v", got, err)
			}
		})
	}
}

func TestCommitFilesSelectsIndividualPreviewFiles(t *testing.T) {
	for _, trackedSource := range []bool{false, true} {
		t.Run(map[bool]string{false: "orphaned preview", true: "tracked source"}[trackedSource], func(t *testing.T) {
			SetLDSDKLicenseProvider(func() bool { return true })
			t.Cleanup(func() { SetLDSDKLicenseProvider(nil) })
			repo := createSaveTestRepo(t)
			t.Cleanup(func() { cleanupTestRepo(t, repo) })
			if trackedSource {
				writeActionFile(t, repo, "Controller.ACD", []byte("old source"))
			}
			path := "Controller.preview/RSLogix5000Content/Routine.xml"
			writeActionFile(t, repo, path, []byte("old preview"))
			runGitCmd(t, repo, "add", ".")
			runGitCmd(t, repo, "commit", "-m", "base")
			writeActionFile(t, repo, "Controller.ACD", []byte("unselected source"))
			writeActionFile(t, repo, path, []byte("edited preview"))
			writeActionFile(t, repo, "Controller.preview/manifest.json", []byte("malformed metadata"))
			svc := NewGitService()
			if result := svc.CommitFiles(repo, "Save one preview", []string{path}); !result.Success {
				t.Fatal(result.Error)
			}
			if got := strings.TrimSpace(actionGit(t, repo, "diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD")); got != path {
				t.Fatalf("saved additional files: %q", got)
			}
			if err := os.Remove(filepath.Join(repo, filepath.FromSlash(path))); err != nil {
				t.Fatal(err)
			}
			if result := svc.CommitFiles(repo, "Delete one preview", []string{path}); !result.Success {
				t.Fatal(result.Error)
			}
			if result := svc.CommitFiles(repo, "Save source after preview deletion", []string{"Controller.ACD"}); !result.Success {
				t.Fatal(result.Error)
			}
			if _, err := os.Lstat(filepath.Join(repo, filepath.FromSlash(path))); !os.IsNotExist(err) {
				t.Fatalf("Save restored deleted preview: %v", err)
			}
			if got := actionGit(t, repo, "ls-tree", "-r", "--name-only", "HEAD", "Controller.preview"); got != "" {
				t.Fatalf("Save enrolled preview metadata: %q", got)
			}
		})
	}
}

func TestCommitFilesACDRenameAndDeletionLeavePreview(t *testing.T) {
	for _, action := range []string{"rename", "delete"} {
		t.Run(action, func(t *testing.T) {
			SetLDSDKLicenseProvider(func() bool { return true })
			t.Cleanup(func() { SetLDSDKLicenseProvider(nil) })
			repo := createSaveTestRepo(t)
			t.Cleanup(func() { cleanupTestRepo(t, repo) })
			writeActionFile(t, repo, "Controller.ACD", []byte("source"))
			preview := "Controller.preview/manual.txt"
			writeActionFile(t, repo, preview, []byte("keep this folder"))
			runGitCmd(t, repo, "add", ".")
			runGitCmd(t, repo, "commit", "-m", "base")
			selected := "Controller.ACD"
			if action == "rename" {
				selected = "Renamed.ACD"
				runGitCmd(t, repo, "mv", "Controller.ACD", selected)
			} else if err := os.Remove(filepath.Join(repo, selected)); err != nil {
				t.Fatal(err)
			}
			if result := NewGitService().CommitFiles(repo, "Change source path", []string{selected}); !result.Success {
				t.Fatal(result.Error)
			}
			if got := actionGit(t, repo, "show", "HEAD:"+preview); got != "keep this folder" {
				t.Fatalf("saved preview changed: %q", got)
			}
			if got, err := os.ReadFile(filepath.Join(repo, filepath.FromSlash(preview))); err != nil || string(got) != "keep this folder" {
				t.Fatalf("working preview changed: %q, %v", got, err)
			}
			if _, err := os.Lstat(filepath.Join(repo, "Renamed.preview")); !os.IsNotExist(err) {
				t.Fatalf("Save moved or created preview: %v", err)
			}
		})
	}
}

func TestCommitFilesRespectsPreviewIgnoreRules(t *testing.T) {
	SetLDSDKLicenseProvider(func() bool { return true })
	t.Cleanup(func() { SetLDSDKLicenseProvider(nil) })
	repo := createSaveTestRepo(t)
	t.Cleanup(func() { cleanupTestRepo(t, repo) })
	writeActionFile(t, repo, ".gitignore", []byte("*.preview/\n"))
	writeActionFile(t, repo, "Controller.ACD", []byte("source"))
	preview := "Controller.preview/RSLogix5000Content/Routine.xml"
	writeActionFile(t, repo, preview, []byte("ignored preview"))
	svc := NewGitService()
	if result := svc.CommitFiles(repo, "Save source", []string{"Controller.ACD", ".gitignore"}); !result.Success {
		t.Fatal(result.Error)
	}
	if result := svc.CommitFiles(repo, "Save ignored preview", []string{preview}); result.Success {
		t.Fatal("Save enrolled an ignored preview")
	}
	if got := actionGit(t, repo, "ls-files", "--", "Controller.preview"); got != "" {
		t.Fatalf("Save force-added preview: %q", got)
	}
}

func TestCommitFilesACDLFSWithoutPreview(t *testing.T) {
	if !NewLFSService().IsLFSInstalled() {
		t.Skip("Git LFS is unavailable")
	}
	SetLDSDKLicenseProvider(func() bool { return true })
	t.Cleanup(func() { SetLDSDKLicenseProvider(nil) })
	repo := createSaveTestRepo(t)
	t.Cleanup(func() { cleanupTestRepo(t, repo) })
	runGitCmd(t, repo, "lfs", "install", "--local")
	runGitCmd(t, repo, "lfs", "track", "*.ACD")
	content := bytes.Repeat([]byte{0, 255, 'A'}, 1024)
	writeActionFile(t, repo, "Controller.ACD", content)
	svc := NewGitService()
	if result := svc.CommitFiles(repo, "Save LFS source", []string{"Controller.ACD", ".gitattributes"}); !result.Success {
		t.Fatal(result.Error)
	}
	if got := actionGit(t, repo, "show", "HEAD:Controller.ACD"); !isLFSPointer([]byte(got)) {
		t.Fatalf("ACD did not use its configured LFS filter: %q", got)
	}
	if got, err := os.ReadFile(filepath.Join(repo, "Controller.ACD")); err != nil || !bytes.Equal(got, content) {
		t.Fatalf("working source changed: %v", err)
	}
	if err := os.RemoveAll(filepath.Join(repo, ".git", "lfs", "objects")); err != nil {
		t.Fatal(err)
	}
	writeActionFile(t, repo, "notes.txt", []byte("unrelated"))
	if result := svc.CommitFiles(repo, "Save unrelated text", []string{"notes.txt"}); !result.Success {
		t.Fatal(result.Error)
	}
}
