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
	// ReOpenFile can deny attribute access on a directory. An empty NT
	// name opens the directory handle itself, even if its path was replaced.
	name, _ := windows.NewNTUnicodeString("")
	attrs := windows.OBJECT_ATTRIBUTES{RootDirectory: windows.Handle(file.Fd()), ObjectName: name}
	attrs.Length = uint32(unsafe.Sizeof(attrs))
	var h windows.Handle
	var status windows.IO_STATUS_BLOCK
	err = windows.NtCreateFile(&h, windows.FILE_READ_ATTRIBUTES|windows.FILE_WRITE_ATTRIBUTES,
		&attrs, &status, nil, 0, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		windows.FILE_OPEN, windows.FILE_DIRECTORY_FILE|windows.FILE_OPEN_REPARSE_POINT, 0, 0)
	runtime.KeepAlive(file)
	if err != nil {
		return err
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
