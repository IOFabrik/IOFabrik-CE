//go:build windows

package services

import (
	"os"
	"runtime"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Mark the directory we opened, even if its path changes during setup.
func hideIOFabrikDirectory(dir *os.Root) error {
	file, err := dir.Open(".")
	if err != nil {
		return err
	}
	defer file.Close()
	handle, _, callErr := reopenPreviewFile.Call(file.Fd(),
		windows.FILE_READ_ATTRIBUTES|windows.FILE_WRITE_ATTRIBUTES,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OPEN_REPARSE_POINT)
	runtime.KeepAlive(file)
	h := windows.Handle(handle)
	if h == windows.InvalidHandle {
		return callErr
	}
	defer windows.CloseHandle(h)
	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(h, &info); err != nil {
		return err
	}
	// FILE_BASIC_INFO. Zero timestamps preserve the directory's existing times.
	basic := struct {
		times      [4]int64
		attributes uint32
		padding    uint32
	}{attributes: info.FileAttributes | windows.FILE_ATTRIBUTE_HIDDEN}
	return windows.SetFileInformationByHandle(h, windows.FileBasicInfo,
		(*byte)(unsafe.Pointer(&basic)), uint32(unsafe.Sizeof(basic)))
}
