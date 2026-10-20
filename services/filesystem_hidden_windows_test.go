//go:build windows

package services

import (
	"os"
	"path/filepath"
	"testing"

	"golang.org/x/sys/windows"
)

func TestListDirectory_WindowsHiddenAttribute(t *testing.T) {
	for _, kind := range []struct {
		name  string
		isDir bool
	}{
		{"file", false},
		{"folder", true},
	} {
		for _, flags := range []struct {
			name  string
			value uint32
		}{
			{"normal", 0},
			{"system", windows.FILE_ATTRIBUTE_SYSTEM},
			{"readonly", windows.FILE_ATTRIBUTE_READONLY},
			{"combined", windows.FILE_ATTRIBUTE_SYSTEM | windows.FILE_ATTRIBUTE_READONLY | windows.FILE_ATTRIBUTE_NOT_CONTENT_INDEXED},
		} {
			t.Run(kind.name+"/"+flags.name, func(t *testing.T) {
				dir := filepath.Join(t.TempDir(), "nested folder 日本語")
				if err := os.Mkdir(dir, 0755); err != nil {
					t.Fatal(err)
				}
				path := filepath.Join(dir, "ordinary name 日本語")
				var err error
				if kind.isDir {
					err = os.Mkdir(path, 0755)
				} else {
					err = os.WriteFile(path, []byte("content"), 0644)
				}
				if err != nil {
					t.Fatal(err)
				}
				ptr, err := windows.UTF16PtrFromString(path)
				if err != nil {
					t.Fatal(err)
				}
				original := hiddenTestAttributes(t, path)
				t.Cleanup(func() { _ = windows.SetFileAttributes(ptr, original) })
				svc := NewFileSystemService()
				for _, hidden := range []bool{false, true, false} {
					attributes := (original | flags.value) &^ windows.FILE_ATTRIBUTE_HIDDEN
					if hidden {
						attributes |= windows.FILE_ATTRIBUTE_HIDDEN
					}
					if err := windows.SetFileAttributes(ptr, attributes); err != nil {
						t.Fatal(err)
					}
					for _, result := range []DirectoryContents{
						svc.ListDirectory(dir),
						svc.ListDirectoryWithOptions(dir, false),
						svc.ListDirectoryWithOptions(dir, true),
					} {
						if result.Error != "" {
							t.Fatal(result.Error)
						}
						wantCount := 1
						if hidden && !result.IncludeHidden {
							wantCount = 0
						}
						if len(result.Entries) != wantCount {
							t.Fatalf("hidden=%v, includeHidden=%v: got %+v", hidden, result.IncludeHidden, result.Entries)
						}
						if wantCount == 1 {
							entry := result.Entries[0]
							if entry.Path != path || entry.IsHidden != hidden || entry.IsDirectory != kind.isDir || entry.ModTime == 0 {
								t.Errorf("unexpected metadata: %+v", entry)
							}
							if !kind.isDir && entry.Size != int64(len("content")) {
								t.Errorf("file size = %d, want %d", entry.Size, len("content"))
							}
						}
					}
					if got := hiddenTestAttributes(t, path); got != attributes {
						t.Errorf("listing changed attributes: got %#x, want %#x", got, attributes)
					}
				}
			})
		}
	}
}
