//go:build windows

package services

import (
	"context"
	"errors"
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
	waitForFile(t, filepath.Join(repo, "ready"))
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

// Git can finish while IOFabrik prepares to stop it. Its result then counts.
func TestFinishedGitIsNotReportedAsStopped(t *testing.T) {
	runner := NewCommandRunner()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	cmd, cleanup := runner.prepare(ctx, t.TempDir(), GitPath(), []string{"--version"})
	defer cleanup()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	process, err := openTreeProcess(uint32(cmd.Process.Pid))
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(process.handle)
	if event, err := windows.WaitForSingleObject(process.handle, 30_000); event != windows.WAIT_OBJECT_0 {
		t.Fatalf("Git did not finish: %d, %v", event, err)
	}
	if err := cmd.Cancel(); !errors.Is(err, os.ErrProcessDone) {
		t.Errorf("a finished command was stopped: %v", err)
	}
	if err := cmd.Wait(); err != nil {
		t.Errorf("a finished command failed: %v", err)
	}
}

func waitForFile(t *testing.T, path string) {
	t.Helper()
	for deadline := time.Now().Add(30 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		if _, err := os.Stat(path); err == nil {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("Git did not start")
		}
	}
}

// stopCheckout switches to the feature branch and stops Git when it is ready.
func stopCheckout(t *testing.T, repo string, ready func()) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan CommandResult, 1)
	go func() { done <- NewCommandRunner().RunWithContext(ctx, repo, GitPath(), "checkout", "feature") }()
	waitForFile(t, filepath.Join(repo, ".git", "ready"))
	ready()
	cancel()
	if result := <-done; result.Success {
		t.Fatal("the cancelled command succeeded")
	}
}

// Git cannot remove its own lock when it is stopped. A lock that stays blocks
// every later write to the project.
func TestStoppedGitLeavesTheProjectUnlocked(t *testing.T) {
	repo := newFeatureBranchRepo(t)
	lock := filepath.Join(repo, ".git", "index.lock")
	runGitCmd(t, repo, "switch", "feature")
	commitFileAt(t, repo, ".gitattributes", "*.slow filter=slow\n", "attributes")
	commitFileAt(t, repo, "Line.slow", "feature", "slow file")
	runGitCmd(t, repo, "switch", "main")
	runGitCmd(t, repo, "config", "filter.slow.smudge", "echo ready > .git/ready; sleep 60; cat")
	stopCheckout(t, repo, func() {
		if !fileInUse(lock) {
			t.Fatal("Git does not hold its lock while it replaces files")
		}
	})
	if _, err := os.Stat(lock); !os.IsNotExist(err) {
		t.Fatalf("the stopped Git left the project locked: %v", err)
	}
	runGitCmd(t, repo, "config", "--unset", "filter.slow.smudge")
	if result := NewCommandRunner().RunGit(repo, "checkout", "--force", "feature"); !result.Success {
		t.Fatalf("the project cannot be used after a stopped command: %+v", result)
	}
}

// A hook still runs after Git released its lock, so another program can own the
// lock when IOFabrik stops Git.
func TestStoppedGitKeepsALockOfAnotherProgram(t *testing.T) {
	for _, open := range []bool{false, true} {
		t.Run(map[bool]string{false: "closed", true: "open"}[open], func(t *testing.T) {
			repo := newFeatureBranchRepo(t)
			hooks := filepath.Join(repo, ".git", "hooks")
			if err := os.MkdirAll(hooks, 0700); err != nil {
				t.Fatal(err)
			}
			runGitCmd(t, repo, "switch", "main")
			if err := os.WriteFile(filepath.Join(hooks, "post-checkout"), []byte("#!/bin/sh\necho ready > .git/ready\nsleep 60\n"), 0700); err != nil {
				t.Fatal(err)
			}
			lock := filepath.Join(repo, ".git", "index.lock")
			stopCheckout(t, repo, func() {
				file, err := os.OpenFile(lock, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
				if err != nil {
					t.Fatal(err)
				}
				if open {
					t.Cleanup(func() { _ = file.Close() })
				} else if err := file.Close(); err != nil {
					t.Fatal(err)
				}
			})
			if _, err := os.Stat(lock); err != nil {
				t.Fatalf("the lock of another program was removed: %v", err)
			}
		})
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
