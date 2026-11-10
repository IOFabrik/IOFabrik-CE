package services

import (
	"fmt"
	"io/fs"
	"os"
	"syscall"
)

const previewSnapshotReadFlags = os.O_RDONLY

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
