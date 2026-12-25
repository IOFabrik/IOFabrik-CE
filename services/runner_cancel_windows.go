//go:build windows

package services

import (
	"os"
	"os/exec"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Git for Windows may start a second git.exe behind its launcher, as well as
// hooks and transports. Terminate that tree before releasing the operation's
// lease: a git.exe that continues can still move the branch after the caller
// reported a failure. The stop itself starts no other program, because starting
// one can take many seconds on a busy computer. SDK helpers deliberately retain
// their separate cleanup policy.
func (r *CommandRunner) cancelGitProcessTree(cmd *exec.Cmd) {
	killParent := cmd.Cancel
	cmd.Cancel = func() error {
		// Open Git first. Reading the lock takes time, and Windows can give the
		// ID to another program when Git ends meanwhile.
		id := uint32(cmd.Process.Pid)
		root, err := openTreeProcess(id)
		if err != nil {
			return killParent()
		}
		lock := r.openIndexLock(cmd)
		if event, _ := windows.WaitForSingleObject(root.handle, 0); event == windows.WAIT_OBJECT_0 {
			_ = windows.CloseHandle(root.handle)
			return os.ErrProcessDone // The command keeps its own result.
		}
		if stopProcessTree(id, root) != nil {
			return killParent()
		}
		// Git removes its lock when it fails, but not when it is stopped.
		if lock != "" && !fileInUse(lock) {
			_ = os.Remove(lock)
		}
		return nil
	}
}

// openIndexLock returns the index.lock that a program holds open now, if this
// command can be its owner. The lock belongs to the command if nobody holds it
// open after the command stopped. A lock that nobody holds open can belong to a
// Git command in a terminal that waits for its editor, so it must stay. The
// command still runs meanwhile, and its caller still waits for the result.
func (r *CommandRunner) openIndexLock(cmd *exec.Cmd) string {
	if r.indexFile != "" || !writesIndex(cmd.Args[1:]) {
		return ""
	}
	lock, err := gitAdminPath(NewCommandRunner(), cmd.Dir, "index.lock")
	if err != nil || !fileInUse(lock) {
		return ""
	}
	return lock
}

type treeProcess struct {
	handle windows.Handle
	parent uint32
	order  uint64 // Increases with each process that Windows starts.
}

// stopProcessTree ends a process and all its descendants, one generation at a
// time, and waits until they are gone. A process that has ended cannot start
// another one. The open handles keep Windows from reusing the process IDs. It
// closes the handle of the first process too.
func stopProcessTree(id uint32, first treeProcess) error {
	tree := map[uint32]treeProcess{id: first}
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
		var err error
		if generation, err = openChildren(tree); err != nil {
			return err
		}
	}
	return nil
}

// openChildren adds the running children of the processes in the tree to it, and
// returns them.
func openChildren(tree map[uint32]treeProcess) ([]treeProcess, error) {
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
		// Windows reuses process IDs. A real child started after its parent, and
		// the opened process can be a later one than the listed one.
		if child.parent != entry.ParentProcessID || child.order < parent.order {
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
	var info windows.PROCESS_BASIC_INFORMATION
	err = windows.NtQueryInformationProcess(handle, windows.ProcessBasicInformation, unsafe.Pointer(&info), uint32(unsafe.Sizeof(info)), nil)
	var order uint64
	if err == nil {
		order, err = startOrder(handle)
	}
	if err != nil {
		_ = windows.CloseHandle(handle)
		return treeProcess{}, err
	}
	return treeProcess{handle, uint32(info.InheritedFromUniqueProcessId), order}, nil
}

// startOrder prefers the number that Windows gives each process at its start. A
// clock correction can make a child look older than its parent. Windows versions
// before 1803 do not report the number, so the creation time has to do there.
func startOrder(handle windows.Handle) (uint64, error) {
	var number uint64
	if windows.NtQueryInformationProcess(handle, windows.ProcessSequenceNumber, unsafe.Pointer(&number), uint32(unsafe.Sizeof(number)), nil) == nil {
		return number, nil
	}
	var created, exited, kernel, user windows.Filetime
	err := windows.GetProcessTimes(handle, &created, &exited, &kernel, &user)
	return uint64(created.Nanoseconds()), err
}
