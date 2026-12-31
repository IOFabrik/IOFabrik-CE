//go:build !windows

package services

import (
	"errors"
	"fmt"
	"golang.org/x/sys/unix"
	"os"
	"path/filepath"
)

func platformPreviewStateDirectory() string {
	return filepath.Join(GetDataLocationsSnapshot().LocalDataDir, "LDSDK")
}

func lockPreviewFile(file *os.File, exclusive, wait bool) error {
	mode := unix.LOCK_SH
	if exclusive {
		mode = unix.LOCK_EX
	}
	if !wait {
		mode |= unix.LOCK_NB
	}
	return unix.Flock(int(file.Fd()), mode)
}

func previewFileIdentity(path string) (string, error) {
	var info unix.Stat_t
	if err := unix.Lstat(path, &info); err != nil {
		return "", err
	}
	if info.Mode&unix.S_IFMT == unix.S_IFLNK {
		return "", fmt.Errorf("linked path")
	}
	return fmt.Sprintf("%x:%x", info.Dev, info.Ino), nil
}

// fileInUse matters only on Windows, where Git cannot replace an open file.
func fileInUse(string) bool { return false }

func setPreviewHidden(string) error { return nil }

func platformPreviewSDKPackageDirectory() string { return "" }

func previewPlatformReady() error    { return fmt.Errorf("Windows x64 is required") }
func previewLockBusy(err error) bool { return errors.Is(err, unix.EWOULDBLOCK) }

func previewSDKServiceProblem() string { return "" }
