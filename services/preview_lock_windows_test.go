//go:build windows

package services

import (
	"context"
	"golang.org/x/sys/windows"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPreviewRunnerPreservesNativeSDKProfile(t *testing.T) {
	native := filepath.Dir(filepath.Dir(platformPreviewStateDirectory()))
	t.Setenv("LOCALAPPDATA", t.TempDir())
	runner := NewCommandRunner()
	runner.previewOwner = true
	command, cleanup := runner.prepare(context.Background(), "", "unused-helper.exe", nil)
	defer cleanup()
	for _, value := range command.Env {
		if key, value, ok := strings.Cut(value, "="); ok && strings.EqualFold(key, "LOCALAPPDATA") {
			if value != native {
				t.Fatalf("SDK inherited redirected profile: %q", value)
			}
			return
		}
	}
	t.Fatal("SDK profile missing")
}

func TestPreviewRetryHonorsWindowsHelperShareMode(t *testing.T) {
	s := &PreviewGenerationService{stateDir: t.TempDir()}
	if err := os.MkdirAll(s.stateDir, 0700); err != nil {
		t.Fatal(err)
	}
	path, err := windows.UTF16PtrFromString(filepath.Join(s.stateDir, "sdk.lock"))
	if err != nil {
		t.Fatal(err)
	}
	handle, err := windows.CreateFile(path, windows.GENERIC_READ|windows.GENERIC_WRITE, 0, nil, windows.OPEN_ALWAYS, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	err = s.recoverSDKWork()
	windows.CloseHandle(handle)
	if !previewLockBusy(err) {
		t.Fatalf("live helper not reported: %v", err)
	}
	if err := s.recoverSDKWork(); err != nil {
		t.Fatal(err)
	}
}

func TestPreviewCleanupAfterWindowsReleasesPrivateCopy(t *testing.T) {
	s := &PreviewGenerationService{stateDir: t.TempDir()}
	id := newPreviewOperationID()
	work := filepath.Join(s.stateDir, "operations", id)
	input := filepath.Join(work, "input.ACD")
	writeActionFile(t, work, "input.ACD", []byte("private test copy"))
	record := filepath.Join(s.stateDir, "app-work", id)
	workID, err := previewFileIdentity(work)
	if err != nil {
		t.Fatal(err)
	}
	if err := previewWriteJSON(record, workID); err != nil {
		t.Fatal(err)
	}
	p, err := windows.UTF16PtrFromString(input)
	if err != nil {
		t.Fatal(err)
	}
	func() {
		h, err := windows.CreateFile(p, windows.GENERIC_READ, windows.FILE_SHARE_READ, nil, windows.OPEN_EXISTING, 0, 0)
		if err != nil {
			t.Fatal(err)
		}
		defer windows.CloseHandle(h)
		if err := s.recoverSDKWork(); err != nil {
			t.Fatal("locked old copy blocked a new request", err)
		}
		if _, err := os.Stat(record); err != nil {
			t.Fatal("cleanup lost ownership of the locked input", err)
		}
	}()
	if err := s.recoverSDKWork(); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{work, record} {
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Fatal("old operation not reclaimed", path, err)
		}
	}
}

func TestFileInUseSeesEveryOpenHandle(t *testing.T) {
	name := filepath.Join(t.TempDir(), "Line.ACD")
	if err := os.WriteFile(name, []byte("ACD"), 0400); err != nil {
		t.Fatal(err)
	}
	if fileInUse(name) || fileInUse(name+".missing") {
		t.Fatal("a closed or missing file was reported as open")
	}
	p, err := windows.UTF16PtrFromString(name)
	if err != nil {
		t.Fatal(err)
	}
	// Even a program that shares everything keeps Git from replacing the file.
	h, err := windows.CreateFile(p, windows.GENERIC_READ, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil, windows.OPEN_EXISTING, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(h)
	if !fileInUse(name) {
		t.Fatal("an open file was not reported")
	}
}
