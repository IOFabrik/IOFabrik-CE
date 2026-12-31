package services

import (
	"os"
	"path/filepath"
	"testing"
)

func TestBehindGitLauncher(t *testing.T) {
	root := t.TempDir()
	file := func(parts ...string) string {
		path := filepath.Join(append([]string{root}, parts...)...)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, nil, 0o755); err != nil {
			t.Fatal(err)
		}
		return path
	}
	intel := file("Git", "mingw64", "bin", "git.exe")
	arm := file("GitArm", "clangarm64", "bin", "git.exe")
	shim := file("scoop", "shims", "git.exe")
	plain := file("Other", "bin", "git.exe")
	for launcher, want := range map[string]string{
		file("Git", "cmd", "git.exe"):    intel,
		file("Git", "bin", "git.exe"):    intel,
		intel:                            intel,
		file("GitArm", "cmd", "git.exe"): arm,
		shim:                             shim,
		plain:                            plain,
		"git":                            "git",
		"":                               "",
	} {
		if got := behindGitLauncher(launcher); got != want {
			t.Errorf("behindGitLauncher(%q) = %q, want %q", launcher, got, want)
		}
	}
}
