//go:build !windows

package services

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestDesktopToolsReceiveLiteralData(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PATH", dir)
	t.Setenv("RECORD", dir)
	// Replace desktop tools with recorders so the test cannot change the
	// system clipboard, start the user's viewer, or remove a real file.
	for _, name := range []string{"pbcopy", "xclip", "open", "xdg-open", "gio", "osascript"} {
		script := `#!/bin/sh
set -eu
case "${0##*/}" in
  xclip|pbcopy) /bin/cat > "$RECORD/copied" ;;
  xdg-open|open) test "$#" -eq 1 && printf %s "$1" > "$RECORD/opened" ;;
  gio) test "$#" -eq 2 && test "$1" = trash && printf %s "$2" > "$RECORD/trashed" ;;
  osascript) for item; do :; done; printf %s "$item" > "$RECORD/trashed" ;;
esac
`
		if err := os.WriteFile(filepath.Join(dir, name), []byte(script), 0700); err != nil {
			t.Fatal(err)
		}
	}
	svc := NewFileSystemService()
	path := filepath.Join(dir, "Pump & Valve (日本語) 100% 'A'.txt")
	if err := os.WriteFile(path, nil, 0600); err != nil {
		t.Fatal(err)
	}
	text := path + "\nSecond line"
	for _, tc := range []struct {
		name, input string
		run         func(string) OpenFileResult
	}{
		{"copied", text, svc.CopyToClipboard},
		{"trashed", path, svc.MoveToTrash},
		{"opened", path, svc.OpenFile},
	} {
		if result := tc.run(tc.input); !result.Success {
			t.Fatal(result.Error)
		}
		// The default viewer is launched asynchronously.
		deadline := time.Now().Add(5 * time.Second)
		for {
			got, err := os.ReadFile(filepath.Join(dir, tc.name))
			if err == nil && string(got) == tc.input {
				break
			}
			if tc.name != "opened" || time.Now().After(deadline) {
				t.Fatalf("%s: got %q, err %v", tc.name, got, err)
			}
			time.Sleep(10 * time.Millisecond)
		}
	}
}

func TestMissingDesktopToolsReportFailure(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PATH", dir)
	svc := NewFileSystemService()
	copyResult := svc.CopyToClipboard("example")
	trashResult := svc.MoveToTrash(dir)
	if copyResult.Success || svc.OpenFile(dir).Success || trashResult.Success {
		t.Fatal("expected an error when the desktop tools are unavailable")
	}
	if runtime.GOOS == "linux" {
		if !strings.Contains(copyResult.Error, "Install xclip or xsel") {
			t.Fatalf("missing clipboard installation guidance: %q", copyResult.Error)
		}
		if !strings.Contains(trashResult.Error, "Install gio or xdg-trash") {
			t.Fatalf("missing trash installation guidance: %q", trashResult.Error)
		}
	}
}

func TestDesktopToolFailureIsNotReportedAsMissing(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PATH", dir)
	for _, name := range []string{"xclip", "gio", "pbcopy", "osascript"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("#!/bin/sh\nexit 1\n"), 0700); err != nil {
			t.Fatal(err)
		}
	}
	svc := NewFileSystemService()
	for _, got := range []OpenFileResult{svc.CopyToClipboard("example"), svc.MoveToTrash(dir)} {
		if got.Success || got.Error == "" || strings.Contains(got.Error, "Install") {
			t.Fatalf("expected a runtime error from the installed tool, got %+v", got)
		}
	}
}
