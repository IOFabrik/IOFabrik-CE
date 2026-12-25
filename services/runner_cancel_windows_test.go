//go:build windows

package services

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

// A git.exe that outlives its cancelled launcher can still change the project
// after the caller reported a failure.
func TestCancelledGitLeavesNoProcessRunning(t *testing.T) {
	repo, runner := t.TempDir(), NewCommandRunner()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	cmd, cleanup := runner.prepare(ctx, repo, GitPath(), []string{"-c", "alias.hold=!echo ready > ready; sleep 60", "hold"})
	defer cleanup()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	for deadline := time.Now().Add(30 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		if _, err := os.Stat(filepath.Join(repo, "ready")); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("Git did not start")
		}
	}
	root := uint32(cmd.Process.Pid)
	first, err := openTreeProcess(root)
	if err != nil {
		t.Fatal(err)
	}
	tree := map[uint32]treeProcess{root: first}
	defer func() {
		for _, process := range tree {
			_ = windows.CloseHandle(process.handle)
		}
	}()
	for {
		children, err := openChildren(tree)
		if err != nil {
			t.Fatal(err)
		}
		if len(children) == 0 {
			break
		}
	}
	if len(tree) < 2 {
		t.Fatal("found no process below Git")
	}
	cancel()
	if err := cmd.Wait(); err == nil {
		t.Fatal("the cancelled command succeeded")
	}
	for id, process := range tree {
		if event, err := windows.WaitForSingleObject(process.handle, 0); event != windows.WAIT_OBJECT_0 {
			t.Errorf("process %d still runs after the cancelled command returned: %d, %v", id, event, err)
		}
	}
}

// Windows can give the ID of an ended process to Git. A program that the ended
// process had started is then listed as a child of Git, and must stay.
func TestOnlyLaterProcessesAreChildren(t *testing.T) {
	own, err := openTreeProcess(uint32(os.Getpid()))
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(own.handle)
	if own.parent != uint32(os.Getppid()) {
		t.Fatalf("read parent %d, want %d", own.parent, os.Getppid())
	}
	for _, test := range []struct {
		name  string
		order uint64
		child bool
	}{{"started before", own.order - 1, true}, {"started after", own.order + 1, false}} {
		children, err := openChildren(map[uint32]treeProcess{own.parent: {order: test.order}})
		if err != nil {
			t.Fatal(err)
		}
		found := false
		for _, child := range children {
			found = found || child.order == own.order
			_ = windows.CloseHandle(child.handle)
		}
		if found != test.child {
			t.Errorf("parent that %s the process: child is %t, want %t", test.name, found, test.child)
		}
	}
	// A clock correction must not change the order.
	var created, exited, kernel, user windows.Filetime
	if err := windows.GetProcessTimes(own.handle, &created, &exited, &kernel, &user); err != nil {
		t.Fatal(err)
	}
	if own.order == uint64(created.Nanoseconds()) {
		t.Error("this Windows version orders processes by their creation time")
	}
}
