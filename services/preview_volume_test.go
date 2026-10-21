package services

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestPreviewGenerationAcrossWorktreeVolumes(t *testing.T) {
	s, mainRoot, _ := previewTestService(t)
	otherVolume := os.Getenv("IOFABRIK_TEST_OTHER_VOLUME")
	if otherVolume == "" && runtime.GOOS != "windows" {
		otherVolume = "/dev/shm"
	}
	if otherVolume == "" {
		t.Skip("set IOFABRIK_TEST_OTHER_VOLUME to a writable directory on another volume")
	}
	parent, err := os.MkdirTemp(otherVolume, "iofabrik-preview-volume-")
	if err != nil {
		t.Skipf("other volume unavailable: %v", err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(parent) })
	mainID, err := previewFileIdentity(mainRoot)
	if err != nil {
		t.Fatal(err)
	}
	otherID, err := previewFileIdentity(parent)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Split(mainID, ":")[0] == strings.Split(otherID, ":")[0] {
		t.Skip("test directories are on the same volume")
	}
	runGitCmd(t, mainRoot, "add", ".")
	runGitCmd(t, mainRoot, "commit", "-m", "Initial project")
	root := filepath.Join(parent, "project")
	runGitCmd(t, mainRoot, "worktree", "add", "-b", "preview-volume", root, "HEAD")
	t.Cleanup(func() { s.runner.RunGit(mainRoot, "worktree", "remove", "--force", root) })
	source := filepath.Join(root, "Controller.ACD")
	for attempt := 0; attempt < 2; attempt++ {
		requirePreviewSuccess(t, generateTestPreview(t, s, root, source))
		if _, err := os.Stat(filepath.Join(root, "Controller.preview", "RSLogix5000Content", "Routine.xml")); err != nil {
			t.Fatal("complete preview was not published on the worktree volume", err)
		}
		if attempt == 0 {
			writeActionFile(t, root, "Controller.preview/obsolete.txt", []byte("disposable old output"))
		} else if _, err := os.Stat(filepath.Join(root, "Controller.preview", "obsolete.txt")); !os.IsNotExist(err) {
			t.Fatal("regeneration did not replace the entire folder", err)
		}
	}
	destination := filepath.Join(root, "Controller.preview")
	writeActionFile(t, root, "Controller.preview/notes.txt", []byte("keep prior folder on failure"))
	before, err := previewHashTree(destination)
	if err != nil {
		t.Fatal(err)
	}
	s.publicationFault = func(phase string) error {
		if phase == "installed" {
			return fmt.Errorf("injected publication failure")
		}
		return nil
	}
	if result := generateTestPreview(t, s, root, source); result.Success {
		t.Fatal("publication failure reported success")
	}
	if after, err := previewHashTree(destination); err != nil || after != before {
		t.Fatal("cross-volume failure did not restore the complete previous folder", err)
	}
}

func TestPreviewStagingStaysOutsideOrdinaryGitContent(t *testing.T) {
	s, root, source := previewTestService(t)
	writeActionFile(t, root, ".gitignore", []byte("!**\n"))
	runGitCmd(t, root, "add", ".")
	runGitCmd(t, root, "commit", "-m", "Initial project")
	s.publicationFault = func(phase string) error {
		if phase != "staged" && phase != "prepared" {
			return nil
		}
		for _, args := range [][]string{
			{"status", "--porcelain", "--untracked-files=all"},
			{"add", "--dry-run", "--all"},
		} {
			result := s.runner.RunGit(root, args...)
			if !result.Success || strings.Contains(result.Stdout, ".iofabrik-preview-") {
				t.Fatalf("%s staging leaked into %v: %+v", phase, args, result)
			}
		}
		if phase == "prepared" {
			result := s.runner.RunGit(root, "clean", "-fdn")
			if !result.Success || strings.Contains(result.Stdout, ".iofabrik-preview-") {
				t.Fatalf("ordinary cleanup can delete recovery staging: %+v", result)
			}
		}
		return nil
	}
	requirePreviewSuccess(t, generateTestPreview(t, s, root, source))
	if _, err := os.Stat(filepath.Join(root, "Controller.preview", ".gitignore")); !os.IsNotExist(err) {
		t.Fatal("staging ignore rule leaked into the published preview", err)
	}
	if data, err := os.ReadFile(filepath.Join(root, ".gitignore")); err != nil || string(data) != "!**\n" {
		t.Fatal("generation changed user ignore rules", err)
	}
}

func TestPreviewRefusesTrackedStagingPrefix(t *testing.T) {
	s, root, source := previewTestService(t)
	id := newPreviewOperationID()
	stage := previewStagePath(filepath.Join(root, "Controller.preview"), id)
	relativeStage, _ := filepath.Rel(root, stage)
	writeActionFile(t, root, filepath.Join(relativeStage, "new", "notes.txt"), []byte("tracked user file"))
	runGitCmd(t, root, "add", ".")
	runGitCmd(t, root, "commit", "-m", "Track existing content")
	if err := os.RemoveAll(stage); err != nil {
		t.Fatal(err)
	}
	before := runGitOutput(t, root, "status", "--porcelain")
	if result := s.GeneratePreview(root, source, id); result.Success {
		t.Fatal("reused a tracked staging prefix")
	}
	if after := runGitOutput(t, root, "status", "--porcelain"); after != before {
		t.Fatal("generation changed tracked user content")
	}
}
