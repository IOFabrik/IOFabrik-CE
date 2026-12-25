//go:build windows

package services

import (
	"os/exec"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Git for Windows may start a second git.exe behind its launcher, as well as
// hooks and transports. Terminate that tree before releasing the operation's
// lease: a git.exe that continues can still move the branch after the caller
// reported a failure. This starts no other program, because starting one can
// take many seconds on a busy computer. SDK helpers deliberately retain their
// separate cleanup policy.
func (r *CommandRunner) cancelGitProcessTree(cmd *exec.Cmd) {
	killParent := cmd.Cancel
	cmd.Cancel = func() error {
		if stopProcessTree(uint32(cmd.Process.Pid)) != nil {
			return killParent()
		}
		return nil
	}
}

type treeProcess struct {
	handle  windows.Handle
	created int64
}

// stopProcessTree ends a process and all its descendants, one generation at a
// time, and waits until they are gone. A process that has ended cannot start
// another one. The open handles keep Windows from reusing the process IDs.
func stopProcessTree(root uint32) error {
	first, err := openTreeProcess(root)
	if err != nil {
		return err
	}
	tree := map[uint32]treeProcess{root: first}
	defer func() {
		for _, process := range tree {
			_ = windows.CloseHandle(process.handle)
		}
	}()
	deadline := time.Now().Add(10 * time.Second)
	for generation := []treeProcess{first}; len(generation) != 0; {
		for _, process := range generation {
			_ = windows.TerminateProcess(process.handle, 1) // Fails if it has already ended.
		}
		for _, process := range generation {
			_, _ = windows.WaitForSingleObject(process.handle, uint32(max(0, time.Until(deadline).Milliseconds())))
		}
		if generation, err = openChildren(tree); err != nil {
			return err
		}
	}
	return nil
}

// openChildren adds the running children of the processes in the tree to it, and
// returns them.
func openChildren(tree map[uint32]treeProcess) ([]treeProcess, error) {
	var listed windows.Filetime
	windows.GetSystemTimePreciseAsFileTime(&listed) // time.Now can be older than a new child.
	snapshot, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return nil, err
	}
	defer windows.CloseHandle(snapshot)
	var children []treeProcess
	entry := windows.ProcessEntry32{Size: uint32(unsafe.Sizeof(windows.ProcessEntry32{}))}
	for err = windows.Process32First(snapshot, &entry); err == nil; err = windows.Process32Next(snapshot, &entry) {
		parent, found := tree[entry.ParentProcessID]
		if _, known := tree[entry.ProcessID]; !found || known {
			continue
		}
		child, err := openTreeProcess(entry.ProcessID)
		if err != nil {
			continue // It has already ended.
		}
		// Windows reuses process IDs. A real child is younger than its parent
		// and older than this list.
		if child.created < parent.created || child.created > listed.Nanoseconds() {
			_ = windows.CloseHandle(child.handle)
			continue
		}
		tree[entry.ProcessID] = child
		children = append(children, child)
	}
	return children, nil
}

func openTreeProcess(id uint32) (treeProcess, error) {
	handle, err := windows.OpenProcess(windows.PROCESS_TERMINATE|windows.PROCESS_QUERY_LIMITED_INFORMATION|windows.SYNCHRONIZE, false, id)
	if err != nil {
		return treeProcess{}, err
	}
	var created, exited, kernel, user windows.Filetime
	if err := windows.GetProcessTimes(handle, &created, &exited, &kernel, &user); err != nil {
		_ = windows.CloseHandle(handle)
		return treeProcess{}, err
	}
	return treeProcess{handle, created.Nanoseconds()}, nil
}
