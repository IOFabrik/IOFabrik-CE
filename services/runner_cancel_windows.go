//go:build windows

package services

import (
	"context"
	"io"
	"os/exec"
	"path/filepath"
	"strconv"
	"time"

	"golang.org/x/sys/windows"
)

// Git for Windows may start a second git.exe behind its launcher, as well as
// hooks and transports. Terminate that tree before releasing the operation's
// lease. SDK helpers deliberately retain their separate cleanup policy.
func (r *CommandRunner) cancelGitProcessTree(cmd *exec.Cmd) {
	killParent := cmd.Cancel
	cmd.Cancel = func() error {
		systemDir, err := windows.GetSystemDirectory()
		if err == nil {
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			result := r.runWithWriters(ctx, "", io.Discard, io.Discard,
				filepath.Join(systemDir, "taskkill.exe"), "/PID", strconv.Itoa(cmd.Process.Pid), "/T", "/F")
			if result.Success {
				return nil
			}
		}
		return killParent()
	}
}
