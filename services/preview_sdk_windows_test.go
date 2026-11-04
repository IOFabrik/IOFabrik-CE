//go:build windows

package services

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/sys/windows"
)

// Explicit opt-in: this exercises the installed SDK and its native per-user
// recovery storage. It never removes an existing interruption record.
func TestPreviewWindowsSDKIntegration(t *testing.T) {
	source := os.Getenv("LDSDK_TEST_SOURCE")
	helper := os.Getenv("LDSDK_TEST_HELPER_DIR")
	if source == "" || helper == "" {
		t.Skip("set LDSDK_TEST_SOURCE and LDSDK_TEST_HELPER_DIR for real Windows SDK testing")
	}
	if err := verifyPreviewHelper(helper); err != nil {
		t.Fatal(err)
	}
	SetLDSDKLicenseProvider(func() bool { return true })
	t.Cleanup(func() { SetLDSDKLicenseProvider(nil) })
	// TestMain isolates ordinary service tests. The real helper validates its
	// request against the Windows user's native operation directory.
	previousState := previewStateDirectory
	previewStateDirectory = platformPreviewStateDirectory
	t.Cleanup(func() { previewStateDirectory = previousState })
	s := NewPreviewGenerationService()
	for _, name := range []string{"app-inflight.json", "sdk-interrupted.json", "sdk-interrupted.json.tmp"} {
		if _, err := os.Lstat(filepath.Join(s.stateDir, name)); !os.IsNotExist(err) {
			t.Fatalf("SDK recovery state must be settled before testing: %s (%v)", name, err)
		}
	}
	pending, err := os.ReadDir(filepath.Join(s.stateDir, "app-work"))
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	if len(pending) != 0 {
		t.Fatal("preserve existing app work before running the native integration test")
	}
	s.resolveHelper = func() (string, error) { return filepath.Join(helper, "LDSDK.Helper.exe"), nil }
	root := createTestRepo(t)
	t.Cleanup(func() { cleanupTestRepo(t, root) })
	selected := filepath.Join(root, "Controller.ACD")
	if err := copyFile(source, selected); err != nil {
		t.Fatal(err)
	}
	for name, content := range map[string]string{
		".gitignore":     "*.ACD\n",
		".gitattributes": "* text=auto eol=crlf\n*.xml text eol=crlf ident\n",
		"notes.txt":      "unrelated staged content\n",
	} {
		if err := os.WriteFile(filepath.Join(root, name), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	runGitCmd(t, root, "add", ".")
	hash := func(path string) string {
		t.Helper()
		value, err := previewHashFile(path)
		if err != nil {
			t.Fatal(err)
		}
		return value
	}
	sourceHash, indexHash := hash(source), hash(filepath.Join(root, ".git", "index"))
	destination := filepath.Join(root, "Controller.preview")
	// Optionally reproduce a missing version and retry the same selected path
	// with supported bytes, using the bundled helper and real SDK service.
	if unsupported := os.Getenv("LDSDK_TEST_MISSING_VERSION_SOURCE"); unsupported != "" {
		if err := copyFile(unsupported, selected); err != nil {
			t.Fatal(err)
		}
		result := generateTestPreview(t, s, root, selected)
		if result.Success || !strings.Contains(result.Error, "is not installed") {
			t.Fatalf("missing version not reported: %+v", result)
		}
		if _, err := os.Stat(destination); !os.IsNotExist(err) {
			t.Fatal("failed conversion published output", err)
		}
		if err := copyFile(source, selected); err != nil {
			t.Fatal(err)
		}
	}
	for attempt := 0; attempt < 2; attempt++ {
		requirePreviewSuccess(t, generateTestPreview(t, s, root, selected))
		if hash(source) != sourceHash || hash(selected) != sourceHash || hash(filepath.Join(root, ".git", "index")) != indexHash {
			t.Fatal("generation changed the fixture, selected source, or unrelated staging")
		}
		path, err := windows.UTF16PtrFromString(destination)
		if err != nil {
			t.Fatal(err)
		}
		attributes, err := windows.GetFileAttributes(path)
		if err != nil || attributes&windows.FILE_ATTRIBUTE_HIDDEN == 0 {
			t.Fatalf("preview is not hidden: %v", err)
		}
		if attempt == 0 {
			if err := os.WriteFile(filepath.Join(destination, "notes.txt"), []byte("keep me"), 0600); err != nil {
				t.Fatal(err)
			}
		}
	}
	if _, err := os.Lstat(filepath.Join(destination, "notes.txt")); !os.IsNotExist(err) {
		t.Fatalf("regeneration retained manually added preview content: %v", err)
	}
	for _, name := range []string{"app-inflight.json", "sdk-interrupted.json", "sdk-interrupted.json.tmp"} {
		if _, err := os.Lstat(filepath.Join(s.stateDir, name)); !os.IsNotExist(err) {
			t.Fatalf("SDK recovery state remains after successful generation: %s (%v)", name, err)
		}
	}
	// Saving the source does not enroll the generated preview files.
	if err := os.Remove(filepath.Join(root, ".gitignore")); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, root, "checkout", "-b", "feat/optional-sdk-test")
	git := NewGitService()
	if result := git.CommitFiles(root, "Save ACD without preview", []string{"Controller.ACD"}); !result.Success {
		t.Fatal(result.Error)
	}
	if got := actionGit(t, root, "ls-tree", "-r", "--name-only", "HEAD", "Controller.preview"); got != "" {
		t.Fatalf("Save expanded the source selection: %q", got)
	}
	t.Log("Real SDK generation replaced the whole preview folder while preserving source/index bytes and Hidden attributes")
}
