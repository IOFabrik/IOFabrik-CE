//go:build windows

package services

import (
	"errors"
	"path/filepath"
	"testing"
	"unsafe"

	"golang.org/x/sys/windows"
)

func TestWindowsClipboardTextIsLiteral(t *testing.T) {
	const text = "Pump & Valve (ファイル) 100% 'A'\r\nSecond line"
	var got string
	set := func(value string) error { got = value; return nil }
	if err := setClipboardText(text, set); err != nil || got != text {
		t.Fatalf("copied %q, err %v", got, err)
	}
	if err := setClipboardText("before\x00after", set); err == nil || got != text {
		t.Fatal("invalid text must leave the clipboard alone")
	}
}

func TestWindowsOpenUsesFileAssociation(t *testing.T) {
	path := filepath.Join(t.TempDir(), "Pump & Valve (日本語) 100%.txt")
	want := errors.New("no file association")
	err := openShellFile(path, func(_ windows.Handle, verb, file, args, dir *uint16, _ int32) error {
		if verb != nil || windows.UTF16PtrToString(file) != path || args != nil || dir != nil {
			t.Fatal("expected the default action, a single unmodified filename and no command arguments")
		}
		return want
	})
	if !errors.Is(err, want) {
		t.Fatalf("launcher failure lost: %v", err)
	}
}

func TestWindowsRecycleSingleItem(t *testing.T) {
	path := filepath.Join(t.TempDir(), "Pump & Valve (日本語) 100% 'A'.txt")
	units, err := windows.UTF16FromString(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name  string
		code  uintptr
		abort int32
	}{
		{"success", 0, 0}, {"cancelled", 0, 1}, {"error", 5, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			called := false
			err := recycleItem(path, func(op *shellFileOperation) uintptr {
				called = true
				required := uint16(fofAllowUndo | fofWantNukeWarning | fofNoConnectedElements)
				if op.action != foDelete || op.flags&required != required || op.to != nil {
					t.Fatalf("unexpected recycle operation: %+v", op)
				}
				source := unsafe.Slice(op.from, len(units)+1)
				if windows.UTF16ToString(source) != path || source[len(units)] != 0 {
					t.Fatal("expected exactly one double-NUL-terminated source path")
				}
				op.aborted = tc.abort
				return tc.code
			})
			if !called || (err != nil) != (tc.code != 0 || tc.abort != 0) {
				t.Fatalf("called=%v err=%v", called, err)
			}
		})
	}
	for _, invalid := range []string{"", "folder\\*.txt", "bad\x00name", filepath.VolumeName(path) + "\\"} {
		if err := recycleItem(invalid, func(*shellFileOperation) uintptr {
			t.Fatal("invalid input reached the shell")
			return 0
		}); err == nil {
			t.Fatal("accepted invalid path")
		}
	}
}
