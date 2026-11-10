//go:build !windows

package services

import (
	"fmt"
	"io/fs"
	"os"
	"syscall"
)

// A FIFO substituted after Lstat must not block the reader.
const previewSnapshotReadFlags = syscall.O_RDONLY | syscall.O_NONBLOCK

func openStablePreviewSource(root *os.Root, name string, expected fs.FileInfo) (*os.File, error) {
	return openObservedPreviewFile(root, name, expected)
}

func previewSnapshotReparse(_ fs.FileInfo) bool { return false }

func previewSnapshotHardlink(_ *os.File, info fs.FileInfo) (bool, error) {
	return info.Sys().(*syscall.Stat_t).Nlink > 1, nil
}

func previewSnapshotIdentity(info fs.FileInfo) string {
	stat := info.Sys().(*syscall.Stat_t)
	return fmt.Sprintf("%x:%x", stat.Dev, stat.Ino)
}
