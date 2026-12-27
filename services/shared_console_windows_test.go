//go:build windows

package services

import (
	"context"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// leaveConsole puts the test in the position of the app, which starts without a console.
func leaveConsole(t *testing.T) {
	t.Helper()
	_, _, _ = freeConsole.Call()
	sharedConsole.unavailable = false
	if hasConsole() {
		t.Fatal("the test still has a console")
	}
}

func consolePrograms(t *testing.T) []uint32 {
	t.Helper()
	ids := make([]uint32, 256)
	count, _, err := getConsoleProcessList.Call(uintptr(unsafe.Pointer(&ids[0])), uintptr(len(ids)))
	if count == 0 || int(count) > len(ids) {
		t.Fatal(count, err)
	}
	return ids[:count]
}

func visibleWindows() map[windows.HWND]bool {
	found := map[windows.HWND]bool{}
	_ = windows.EnumWindows(syscall.NewCallback(func(window windows.HWND, _ uintptr) uintptr {
		if windows.IsWindowVisible(window) {
			found[window] = true
		}
		return 1
	}), nil)
	return found
}

// Hooks and filters are console programs too. They must neither start a console
// host nor show a window.
func TestGitAndItsProgramsShareOneHiddenConsole(t *testing.T) {
	leaveConsole(t)
	windowsBefore := visibleWindows()
	repo, runner := t.TempDir(), NewCommandRunner()
	for range 2 {
		ctx, cancel := context.WithCancel(context.Background())
		cmd, cleanup := runner.prepare(ctx, repo, GitPath(), []string{"-c", "alias.hold=!cmd //c 'echo ready> ready& ping -n 60 127.0.0.1'", "hold"})
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		waitForFile(t, filepath.Join(repo, "ready"))
		root := uint32(cmd.Process.Pid)
		first, err := openTreeProcess(root)
		if err != nil {
			t.Fatal(err)
		}
		tree := map[uint32]treeProcess{root: first}
		for {
			children, err := openChildren(tree)
			if err != nil {
				t.Fatal(err)
			}
			if len(children) == 0 {
				break
			}
		}
		if len(tree) < 3 {
			t.Errorf("found only %d programs of the alias", len(tree))
		}
		for id, process := range tree {
			waitForConsole(t, id, process.handle)
			_ = windows.CloseHandle(process.handle)
		}
		for window := range visibleWindows() {
			if !windowsBefore[window] {
				var owner uint32
				_, _ = windows.GetWindowThreadProcessId(window, &owner)
				if _, ours := tree[owner]; ours {
					t.Errorf("program %d shows a window", owner)
				}
			}
		}
		cancel()
		_ = cmd.Wait()
		cleanup()
		if left := consolePrograms(t); len(left) != 1 {
			t.Errorf("programs %v still use the console after Git was cancelled", left)
		}
		if err := removeReady(repo); err != nil {
			t.Fatal(err)
		}
	}
}

// waitForConsole checks that a running program uses the console of this test. A
// new program joins its console only after Windows has loaded it.
func waitForConsole(t *testing.T, id uint32, process windows.Handle) {
	t.Helper()
	for deadline := time.Now().Add(10 * time.Second); !slices.Contains(consolePrograms(t), id); time.Sleep(5 * time.Millisecond) {
		if ended, _ := windows.WaitForSingleObject(process, 0); ended == windows.WAIT_OBJECT_0 {
			return
		}
		if time.Now().After(deadline) {
			t.Errorf("%s has a console of its own", programName(process))
			return
		}
	}
}

func programName(process windows.Handle) string {
	name := make([]uint16, windows.MAX_PATH)
	size := uint32(len(name))
	if err := windows.QueryFullProcessImageName(process, 0, &name[0], &size); err != nil {
		return err.Error()
	}
	return windows.UTF16ToString(name[:size])
}

func removeReady(repo string) error {
	name, err := windows.UTF16PtrFromString(filepath.Join(repo, "ready"))
	if err != nil {
		return err
	}
	return windows.DeleteFile(name)
}

func TestGitStillRunsAfterItsConsoleHostEnds(t *testing.T) {
	leaveConsole(t)
	runner := NewCommandRunner()
	for _, step := range []string{"with a new console", "after the host ended"} {
		if result := runner.Run("", GitPath(), "--version"); !result.Success {
			t.Fatalf("%s: %+v", step, result)
		}
		var host uintptr
		const processConsoleHostProcess = 49
		if err := windows.NtQueryInformationProcess(windows.CurrentProcess(), processConsoleHostProcess, unsafe.Pointer(&host), uint32(unsafe.Sizeof(host)), nil); err != nil {
			t.Fatal(err)
		}
		process, err := windows.OpenProcess(windows.PROCESS_TERMINATE|windows.SYNCHRONIZE, false, uint32(host&^3))
		if err != nil {
			t.Fatal(err)
		}
		_ = windows.TerminateProcess(process, 1)
		_, _ = windows.WaitForSingleObject(process, 10_000)
		_ = windows.CloseHandle(process)
	}
	if result := runner.Run("", GitPath(), "--version"); !result.Success {
		t.Fatalf("after the second host ended: %+v", result)
	}
}

func TestInterruptFromAHookDoesNotReachTheApp(t *testing.T) {
	leaveConsole(t)
	received := make(chan os.Signal, 2)
	signal.Notify(received, os.Interrupt) // As Wails does.
	defer signal.Stop(received)
	if result := NewCommandRunner().Run("", GitPath(), "--version"); !result.Success {
		t.Fatal(result)
	}
	const everyProgramOfTheConsole = 0
	for _, event := range []uint32{windows.CTRL_C_EVENT, windows.CTRL_BREAK_EVENT} {
		if err := windows.GenerateConsoleCtrlEvent(event, everyProgramOfTheConsole); err != nil {
			t.Fatal(err)
		}
	}
	select {
	case got := <-received:
		t.Fatal("the app received", got)
	case <-time.After(2 * time.Second):
	}
}

// The launcher prepares PATH and a few variables. Programs that Git starts must find the same.
func TestDirectGitGivesProgramsTheLauncherEnvironment(t *testing.T) {
	direct := GitPath()
	root := filepath.Dir(filepath.Dir(filepath.Dir(direct)))
	launcher := filepath.Join(root, "cmd", "git.exe")
	if !isGitSystemDir(filepath.Dir(filepath.Dir(direct))) || !fileExists(launcher) {
		t.Skip("this Git has no launcher:", direct)
	}
	read := func(git string) map[string]string {
		t.Helper()
		previous := resolvedGit
		resolvedGit = git
		defer func() { resolvedGit = previous }()
		result := NewCommandRunner().Run(t.TempDir(), git, "-c", "alias.print-environment=!env", "print-environment")
		if !result.Success {
			t.Fatal(result)
		}
		values := map[string]string{}
		for line := range strings.Lines(result.Stdout) {
			name, value, _ := strings.Cut(strings.TrimRight(line, "\r\n"), "=")
			values[name] = value
		}
		return values
	}
	want, got := read(launcher), read(direct)
	folders := func(path string) []string {
		var list []string
		for folder := range strings.SplitSeq(path, ":") {
			// Without the launcher, Git puts the user's own bin folder first.
			if !slices.Contains(list, folder) && folder != "/cmd" && folder != want["HOME"]+"/bin" {
				list = append(list, folder)
			}
		}
		return list
	}
	if a, b := folders(want["PATH"]), folders(got["PATH"]); !slices.Equal(a, b) {
		t.Errorf("PATH differs\nlauncher %v\ndirect   %v", a, b)
	}
	for _, name := range []string{"PATH", "PWD", "OLDPWD", "_", "GIT_PREFIX"} {
		delete(want, name)
		delete(got, name)
	}
	for name, value := range want {
		if got[name] != value {
			t.Errorf("%s = %q, the launcher gives %q", name, got[name], value)
		}
	}
	for name, value := range got {
		if _, known := want[name]; !known {
			t.Errorf("only the direct start sets %s=%q", name, value)
		}
	}
}

// BenchmarkGitStart shows the cost of one short command.
func BenchmarkGitStart(b *testing.B) {
	runner := NewCommandRunner()
	for b.Loop() {
		if result := runner.Run("", GitPath(), "--version"); !result.Success {
			b.Fatal(result)
		}
	}
}
