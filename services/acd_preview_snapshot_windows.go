package services

import (
	"fmt"
	"io/fs"
	"os"
	"syscall"

	"golang.org/x/sys/windows"
)

const previewSnapshotReadFlags = os.O_RDONLY

var reopenPreviewFile = windows.NewLazySystemDLL("kernel32.dll").NewProc("ReOpenFile")

func openStablePreviewSource(root *os.Root, name string, expected fs.FileInfo) (*os.File, error) {
	file, err := openObservedPreviewFile(root, name, expected)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	// Studio keeps a writable handle open between saves. Allow that handle and
	// compare actual source bytes twice instead of relying on LastWriteTime.
	handle, _, err := reopenPreviewFile.Call(file.Fd(), windows.GENERIC_READ,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, windows.FILE_FLAG_OPEN_REPARSE_POINT)
	if windows.Handle(handle) == windows.InvalidHandle {
		return nil, err
	}
	stable := os.NewFile(handle, file.Name())
	opened, err := stable.Stat()
	if err != nil || previewSnapshotReparse(opened) || !samePreviewEntry(expected, opened) {
		stable.Close()
		return nil, previewScanFailure(ACDPreviewChanged)
	}
	return stable, nil
}

func previewSnapshotReparse(info fs.FileInfo) bool {
	return info.Sys().(*syscall.Win32FileAttributeData).FileAttributes&syscall.FILE_ATTRIBUTE_REPARSE_POINT != 0
}

func previewSnapshotHardlink(file *os.File, _ fs.FileInfo) (bool, error) {
	var data syscall.ByHandleFileInformation
	err := syscall.GetFileInformationByHandle(syscall.Handle(file.Fd()), &data)
	return data.NumberOfLinks > 1, err
}

func previewSnapshotIdentity(info fs.FileInfo) string {
	data := info.Sys().(*syscall.Win32FileAttributeData)
	return fmt.Sprintf("%x:%x", data.CreationTime.Nanoseconds(), data.FileAttributes)
}
