//go:build windows

package services

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/w32"
	"golang.org/x/sys/windows"
)

func copyClipboardText(text string) error {
	return setClipboardText(text, w32.SetClipboardText)
}

func setClipboardText(text string, set func(string) error) error {
	// Reject embedded NULs before opening and clearing the system clipboard.
	if strings.IndexByte(text, 0) >= 0 {
		return os.ErrInvalid
	}
	return set(text)
}

// Shell extensions can require a single-threaded COM apartment.
func withShellApartment(action func() error) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	err := windows.CoInitializeEx(0, windows.COINIT_APARTMENTTHREADED|windows.COINIT_DISABLE_OLE1DDE)
	// S_FALSE means this thread already initialized COM in the same mode.
	if err != nil && err != syscall.Errno(1) {
		return err
	}
	defer windows.CoUninitialize()
	return action()
}

func openAssociatedFile(path string) error {
	return openShellFile(path, windows.ShellExecute)
}

func openShellFile(path string, launch func(windows.Handle, *uint16, *uint16, *uint16, *uint16, int32) error) error {
	absolute, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	file, err := windows.UTF16PtrFromString(absolute)
	if err != nil {
		return err
	}
	return withShellApartment(func() error {
		// A nil verb uses the registered default action for this file type.
		return launch(0, nil, file, nil, nil, windows.SW_SHOWNORMAL)
	})
}

// SHFILEOPSTRUCTW from shellapi.h. The source is a list of UTF-16 paths.
type shellFileOperation struct {
	window   windows.Handle
	action   uint32
	from     *uint16
	to       *uint16
	flags    uint16
	aborted  int32
	mappings windows.Handle
	title    *uint16
}

var shFileOperation = windows.NewLazySystemDLL("shell32.dll").NewProc("SHFileOperationW")

const (
	foDelete               = 0x0003
	fofSilent              = 0x0004
	fofNoConfirmation      = 0x0010
	fofAllowUndo           = 0x0040
	fofNoErrorUI           = 0x0400
	fofNoConnectedElements = 0x2000
	fofWantNukeWarning     = 0x4000
)

func moveItemToTrash(path string) error {
	return recycleItem(path, func(op *shellFileOperation) uintptr {
		result, _, _ := shFileOperation.Call(uintptr(unsafe.Pointer(op)))
		return result
	})
}

func recycleItem(path string, perform func(*shellFileOperation) uintptr) error {
	// Only absolute paths qualify for recycling. Never let the shell expand
	// wildcards or include related items in an operation on a single selection.
	absolute, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	if path == "" || strings.ContainsAny(absolute, "*?") || filepath.Dir(absolute) == absolute {
		return os.ErrInvalid
	}
	from, err := windows.UTF16FromString(absolute)
	if err != nil {
		return err
	}
	from = append(from, 0) // Terminate the one-item list as well as the path.
	op := shellFileOperation{
		action: foDelete,
		from:   &from[0],
		// Require a warning if Windows cannot recycle the selection.
		flags: fofAllowUndo | fofWantNukeWarning | fofNoConnectedElements | fofSilent | fofNoConfirmation | fofNoErrorUI,
	}
	return withShellApartment(func() error {
		if code := perform(&op); code != 0 {
			return fmt.Errorf("recycle item: shell error %#x", code)
		}
		if op.aborted != 0 {
			return windows.ERROR_CANCELLED
		}
		return nil
	})
}
