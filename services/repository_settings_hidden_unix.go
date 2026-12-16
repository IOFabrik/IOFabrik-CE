//go:build !windows

package services

import "os"

// The dot-prefixed name already hides this directory on macOS and Linux.
func hideIOFabrikDirectory(_ *os.Root) error {
	return nil
}
