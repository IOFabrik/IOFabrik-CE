//go:build !windows

package services

import (
	"context"
	"io"
	"os/exec"
	"runtime"
	"strings"
)

func openAssociatedFile(path string) error {
	name := "xdg-open"
	if runtime.GOOS == "darwin" {
		name = "open"
	}
	return NewCommandRunner().startDesktopApp(name, path)
}

// A viewer can outlive IOFabrik. Reap the launcher without timing out the app.
func (r *CommandRunner) startDesktopApp(name, path string) error {
	cmd, cleanup := r.prepare(context.Background(), "", name, []string{path})
	defer cleanup()
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

func copyClipboardText(text string) error {
	runner := NewCommandRunner()
	input := strings.NewReader(text)
	if runtime.GOOS == "darwin" {
		return runner.runDesktopTool(input, "pbcopy")
	}
	if _, err := exec.LookPath("xclip"); err == nil {
		return runner.runDesktopTool(input, "xclip", "-selection", "clipboard")
	}
	return runner.runDesktopTool(input, "xsel", "--clipboard", "--input")
}

func moveItemToTrash(path string) error {
	runner := NewCommandRunner()
	if runtime.GOOS == "darwin" {
		return runner.runDesktopTool(nil, "osascript",
			"-e", "on run argv",
			"-e", "set p to POSIX file (item 1 of argv) as alias",
			"-e", "tell application \"Finder\" to delete p",
			"-e", "end run", path)
	}
	if _, err := exec.LookPath("gio"); err == nil {
		return runner.runDesktopTool(nil, "gio", "trash", path)
	}
	return runner.runDesktopTool(nil, "xdg-trash", path)
}

// Keep clipboard contents and selected paths out of command logs.
func (r *CommandRunner) runDesktopTool(input io.Reader, name string, args ...string) error {
	ctx, cancel := context.WithTimeout(context.Background(), r.Timeout)
	defer cancel()
	// Keep the typed lookup error so callers can distinguish a missing tool
	// from one that started but could not perform the requested action.
	cmd, cleanup := r.prepare(ctx, "", name, args)
	defer cleanup()
	cmd.Stdin = input
	return cmd.Run()
}
