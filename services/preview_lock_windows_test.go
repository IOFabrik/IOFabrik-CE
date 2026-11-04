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
	marker := filepath.Join(s.stateDir, "sdk-interrupted.json")
	if err := os.WriteFile(marker, []byte("legacy marker"), 0600); err != nil {
		t.Fatal(err)
	}
	err = s.recoverSDKWork()
	windows.CloseHandle(handle)
	if !previewLockBusy(err) {
		t.Fatalf("live helper not reported: %v", err)
	}
	if _, err := os.Stat(marker); err != nil {
		t.Fatal("active marker touched", err)
	}
	if err := s.recoverSDKWork(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatal("stale marker survived retry", err)
	}
}
