//go:build !windows

package services

import (
	"errors"
	"os"
	"os/exec"
	"syscall"
)

// Git can launch hooks and transports. Cancelling only Git would leave those
// descendants running after the operation has released its publication lease.
func (r *CommandRunner) cancelGitProcessTree(cmd *exec.Cmd) {
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.Setpgid = true
	cmd.Cancel = func() error {
		err := syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		if errors.Is(err, syscall.ESRCH) {
			return os.ErrProcessDone
		}
		return err
	}
}
