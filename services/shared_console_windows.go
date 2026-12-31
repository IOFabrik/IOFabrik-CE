//go:build windows

package services

import (
	"log"
	"os/exec"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Windows starts a console host for every console program that gets no console
// from the program that starts it. The app has no console, so this happened for
// each Git command and took as long as Git itself. Git and the programs that Git
// starts now share one hidden console.
var sharedConsole struct {
	sync.Mutex
	unavailable bool
}

var (
	kernel32              = windows.NewLazySystemDLL("kernel32.dll")
	attachConsole         = kernel32.NewProc("AttachConsole")
	freeConsole           = kernel32.NewProc("FreeConsole")
	getConsoleProcessList = kernel32.NewProc("GetConsoleProcessList")
	setConsoleCtrlHandler = kernel32.NewProc("SetConsoleCtrlHandler")
)

// Ctrl+C goes to every program of a console, and Wails ends the app for it. If a
// hook sends Ctrl+C or Ctrl+Break, the app must keep running.
var ignoreInterrupts = windows.NewCallback(func(event uint32) uintptr {
	if event == windows.CTRL_C_EVENT || event == windows.CTRL_BREAK_EVENT {
		return 1
	}
	return 0
})

// gitWindowAttr starts Git without a visible window.
func gitWindowAttr() *syscall.SysProcAttr {
	attr := hideWindowAttr()
	if joinSharedConsole() {
		attr.CreationFlags &^= windows.CREATE_NO_WINDOW // This flag asks for a console of its own.
	}
	return attr
}

// joinSharedConsole reports whether this program has a console that Git can use.
// It asks each time, because someone can end the console host.
func joinSharedConsole() bool {
	sharedConsole.Lock()
	defer sharedConsole.Unlock()
	if hasConsole() {
		return true
	}
	if sharedConsole.unavailable {
		return false
	}
	if err := takeHiddenConsole(); err != nil {
		log.Printf("[shared_console] each Git command gets its own console: %v", err)
		sharedConsole.unavailable = true
		return false
	}
	return true
}

func hasConsole() bool {
	var id uint32
	count, _, _ := getConsoleProcessList.Call(uintptr(unsafe.Pointer(&id)), 1)
	return count != 0
}

// takeHiddenConsole joins the hidden console of a short-lived Git command. A
// console lives until the last program leaves it. A console that this program
// creates itself would show a window first.
func takeHiddenConsole() error {
	holder := exec.Command(GitPath(), "hash-object", "--stdin") // Waits for its input.
	holder.SysProcAttr = hideWindowAttr()
	input, err := holder.StdinPipe()
	if err != nil {
		return err
	}
	if err := holder.Start(); err != nil {
		return err
	}
	defer func() {
		_ = input.Close()
		_ = holder.Wait()
	}()
	_, _, _ = freeConsole.Call() // The host of an earlier console can be gone.
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(5 * time.Millisecond) {
		joined, _, err := attachConsole.Call(uintptr(holder.Process.Pid))
		if joined != 0 {
			_, _, _ = setConsoleCtrlHandler.Call(ignoreInterrupts, 1) // Joining a console can remove earlier handlers.
			return nil
		}
		if time.Now().After(deadline) { // The command has no console until it has started.
			return err
		}
	}
}
