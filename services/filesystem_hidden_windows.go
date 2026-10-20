//go:build windows

package services

import (
	"os"
	"syscall"
)

func hasHiddenAttribute(info os.FileInfo) bool {
	if info == nil {
		return false
	}
	attributes, ok := info.Sys().(*syscall.Win32FileAttributeData)
	return ok && attributes != nil && attributes.FileAttributes&syscall.FILE_ATTRIBUTE_HIDDEN != 0
}
