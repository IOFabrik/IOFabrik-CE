package services

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestNewFileSystemService(t *testing.T) {
	svc := NewFileSystemService()
	if svc == nil {
		t.Fatal("Expected service to be non-nil")
	}
}

func TestListDirectory_EmptyPath(t *testing.T) {
	svc := NewFileSystemService()

	result := svc.ListDirectory("")

	if result.Error == "" {
		t.Error("Expected error for empty path")
	}
	if len(result.Entries) != 0 {
		t.Errorf("Expected no entries, got %d", len(result.Entries))
	}
}

func TestListDirectory_NonExistentPath(t *testing.T) {
	svc := NewFileSystemService()

	result := svc.ListDirectory("/nonexistent/path/that/does/not/exist")

	if result.Error == "" {
		t.Error("Expected error for non-existent path")
	}
}

func TestListDirectory_FileInsteadOfDirectory(t *testing.T) {
	tmpFile, err := os.CreateTemp("", "test-file-*")
	if err != nil {
		t.Fatalf("Failed to create temp file: %v", err)
	}
	defer os.Remove(tmpFile.Name())
	tmpFile.Close()

	svc := NewFileSystemService()
	result := svc.ListDirectory(tmpFile.Name())

	if result.Error == "" {
		t.Error("Expected error when path is a file, not directory")
	}
}

func TestListDirectory_ValidDirectory(t *testing.T) {
	tmpDir, err := os.MkdirTemp("", "test-dir-*")
	if err != nil {
		t.Fatalf("Failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(tmpDir)

	os.WriteFile(filepath.Join(tmpDir, "file1.txt"), []byte("content"), 0644)
	os.WriteFile(filepath.Join(tmpDir, "file2.go"), []byte("package main"), 0644)
	os.Mkdir(filepath.Join(tmpDir, "subdir"), 0755)

	svc := NewFileSystemService()
	result := svc.ListDirectory(tmpDir)

	if result.Error != "" {
		t.Errorf("Unexpected error: %s", result.Error)
	}
	if len(result.Entries) != 3 {
		t.Errorf("Expected 3 entries, got %d", len(result.Entries))
	}

	// Directories come first
	if len(result.Entries) >= 1 && !result.Entries[0].IsDirectory {
		t.Error("Expected directories to be listed first")
	}
}

func TestListDirectory_HiddenEntries(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{"visible.txt", ".hidden"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("content"), 0644); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range []string{"folder", ".hidden-folder"} {
		if err := os.Mkdir(filepath.Join(dir, name), 0755); err != nil {
			t.Fatal(err)
		}
	}

	svc := NewFileSystemService()
	for _, tc := range []struct {
		name          string
		list          func(string) DirectoryContents
		includeHidden bool
	}{
		{"default", svc.ListDirectory, false},
		{"exclude", func(path string) DirectoryContents { return svc.ListDirectoryWithOptions(path, false) }, false},
		{"include", func(path string) DirectoryContents { return svc.ListDirectoryWithOptions(path, true) }, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			result := tc.list(dir)
			if result.Error != "" {
				t.Fatal(result.Error)
			}
			want := map[string]bool{"visible.txt": false, "folder": false}
			if tc.includeHidden {
				want[".hidden"] = true
				want[".hidden-folder"] = true
			}
			if len(result.Entries) != len(want) || result.IncludeHidden != tc.includeHidden {
				t.Fatalf("unexpected listing: %+v", result)
			}
			for _, entry := range result.Entries {
				hidden, exists := want[entry.Name]
				if !exists || entry.IsHidden != hidden {
					t.Errorf("unexpected entry: %+v", entry)
				}
			}
		})
	}
}

type fileInfoWithoutAttributes struct{ os.FileInfo }

func (fileInfoWithoutAttributes) Sys() any { return nil }

func TestIsHiddenEntry_WithoutMetadata(t *testing.T) {
	for _, info := range []os.FileInfo{nil, fileInfoWithoutAttributes{}} {
		for _, tc := range []struct {
			name   string
			hidden bool
		}{
			{".hidden", true},
			{"visible.txt", false},
		} {
			if got := isHiddenEntry(tc.name, info); got != tc.hidden {
				t.Errorf("isHiddenEntry(%q, %T) = %v, want %v", tc.name, info, got, tc.hidden)
			}
		}
	}
}

func TestListDirectory_FileExtension(t *testing.T) {
	tmpDir, err := os.MkdirTemp("", "test-ext-*")
	if err != nil {
		t.Fatalf("Failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(tmpDir)

	os.WriteFile(filepath.Join(tmpDir, "test.json"), []byte("{}"), 0644)

	svc := NewFileSystemService()
	result := svc.ListDirectory(tmpDir)

	if result.Error != "" {
		t.Errorf("Unexpected error: %s", result.Error)
	}
	if len(result.Entries) != 1 {
		t.Fatalf("Expected 1 entry, got %d", len(result.Entries))
	}
	if result.Entries[0].Extension != "json" {
		t.Errorf("Expected extension 'json', got '%s'", result.Entries[0].Extension)
	}
}

func TestListDirectory_SortedAlphabetically(t *testing.T) {
	tmpDir, err := os.MkdirTemp("", "test-sort-*")
	if err != nil {
		t.Fatalf("Failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(tmpDir)

	os.WriteFile(filepath.Join(tmpDir, "zebra.txt"), []byte("z"), 0644)
	os.WriteFile(filepath.Join(tmpDir, "Apple.txt"), []byte("a"), 0644)
	os.WriteFile(filepath.Join(tmpDir, "banana.txt"), []byte("b"), 0644)

	svc := NewFileSystemService()
	result := svc.ListDirectory(tmpDir)

	if result.Error != "" {
		t.Errorf("Unexpected error: %s", result.Error)
	}
	if len(result.Entries) != 3 {
		t.Fatalf("Expected 3 entries, got %d", len(result.Entries))
	}

	// Case-insensitive alphabetical order
	expected := []string{"Apple.txt", "banana.txt", "zebra.txt"}
	for i, name := range expected {
		if result.Entries[i].Name != name {
			t.Errorf("Expected entry %d to be '%s', got '%s'", i, name, result.Entries[i].Name)
		}
	}
}

func TestOpenFile_EmptyPath(t *testing.T) {
	svc := NewFileSystemService()

	result := svc.OpenFile("")

	if result.Success {
		t.Error("Expected failure for empty path")
	}
	if result.Error == "" {
		t.Error("Expected error message")
	}
}

func TestOpenFile_NonExistentFile(t *testing.T) {
	svc := NewFileSystemService()

	result := svc.OpenFile("/nonexistent/file/path")

	if result.Success {
		t.Error("Expected failure for non-existent file")
	}
}

func TestMoveToTrash_EmptyPath(t *testing.T) {
	svc := NewFileSystemService()

	result := svc.MoveToTrash("")

	if result.Success {
		t.Error("Expected failure for empty path")
	}
	if result.Error == "" {
		t.Error("Expected error message")
	}
}

func TestMoveToTrash_NonExistentPath(t *testing.T) {
	svc := NewFileSystemService()

	result := svc.MoveToTrash("/nonexistent/path/that/does/not/exist")

	if result.Success {
		t.Error("Expected failure for non-existent path")
	}
}

func TestGetParentDirectory(t *testing.T) {
	svc := NewFileSystemService()

	tests := []struct {
		input    string
		expected string
	}{
		{"/home/user/file.txt", "/home/user"},
		{"/home/user/", "/home/user"},
		{"/", "/"},
		{"", ""},
	}

	for _, tt := range tests {
		result := svc.GetParentDirectory(tt.input)
		if result != tt.expected {
			t.Errorf("GetParentDirectory(%q) = %q, expected %q", tt.input, result, tt.expected)
		}
	}
}

func TestListDirectory_FileSize(t *testing.T) {
	tmpDir, err := os.MkdirTemp("", "test-size-*")
	if err != nil {
		t.Fatalf("Failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(tmpDir)

	content := "hello world" // 11 bytes
	os.WriteFile(filepath.Join(tmpDir, "test.txt"), []byte(content), 0644)

	svc := NewFileSystemService()
	result := svc.ListDirectory(tmpDir)

	if result.Error != "" {
		t.Errorf("Unexpected error: %s", result.Error)
	}
	if len(result.Entries) != 1 {
		t.Fatalf("Expected 1 entry, got %d", len(result.Entries))
	}
	if result.Entries[0].Size != 11 {
		t.Errorf("Expected size 11, got %d", result.Entries[0].Size)
	}
}

func TestReadFileBase64AcceptsDotsInAName(t *testing.T) {
	path := filepath.Join(t.TempDir(), "Rev 1..2.pdf")
	if err := os.WriteFile(path, []byte("pdf"), 0o644); err != nil {
		t.Fatal(err)
	}
	service := NewFileSystemService()
	if result := service.ReadFileBase64(path); !result.Success {
		t.Errorf("the file did not open: %s", result.Error)
	}
	if result := service.ReadFileBase64("../" + filepath.Base(path)); result.Success || result.Error != "Invalid path" {
		t.Errorf("a path outside the current folder gave %+v", result)
	}
}

func TestTerminalNeverRunsAFolderName(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "R&D")
	if err := os.Mkdir(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, system := range []string{"windows", "darwin", "linux"} {
		cmd, problem := terminalCommand(system, dir)
		if problem != "" {
			t.Logf("%s: %s", system, problem)
			continue
		}
		if cmd.Dir != dir {
			t.Errorf("%s starts in %q", system, cmd.Dir)
		}
		if system == "windows" && strings.Contains(strings.Join(cmd.Args, " "), "R&D") {
			t.Errorf("the command text contains the folder: %q", cmd.Args)
		}
	}
}
