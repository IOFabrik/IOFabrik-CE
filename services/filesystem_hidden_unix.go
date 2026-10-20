//go:build !windows

package services

import "os"

func hasHiddenAttribute(_ os.FileInfo) bool {
	return false
}
