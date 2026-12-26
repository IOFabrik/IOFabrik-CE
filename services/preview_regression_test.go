package services

import (
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"iofabrik/internal/ldsdkprotocol"
)

func TestPreviewLinkedCacheAllowsOrdinaryMutations(t *testing.T) {
	s, root, source := previewTestService(t)
	branch := strings.TrimSpace(runGitOutput(t, root, "symbolic-ref", "--short", "HEAD"))
	if result := NewRepositorySettingsService().SetProjectDefaultBranch(root, branch, testProjectDefaultOrigin(root)); !result.Success {
		t.Fatal(result)
	}
	cache := t.TempDir()
	link := filepath.Join(t.TempDir(), "cache")
	if err := os.Symlink(cache, link); err != nil {
		t.Skipf("symlink unavailable: %v", err)
	}
	previewStateDirectory = func() string { return filepath.Join(link, "IOFabrik", "LDSDK") }
	requirePreviewSuccess(t, generateTestPreview(t, s, root, source))
	if result := NewGitService().CommitAll(root, "Save with linked cache"); !result.Success {
		t.Fatalf("ordinary save blocked: %+v", result)
	}
	if result := NewGitService().CheckoutNewBranch(root, "linked-cache"); !result.Success {
		t.Fatalf("ordinary checkout blocked: %+v", result)
	}

}

func TestPreviewPublicationWithReadOnlyProjectParent(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("requires POSIX directory permissions")
	}
	s, originalRoot, _ := previewTestService(t)
	parent := t.TempDir()
	root := filepath.Join(parent, "project")
	if err := os.Rename(originalRoot, root); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(parent, 0500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(parent, 0700) })
	if err := os.Mkdir(filepath.Join(parent, "probe"), 0700); err == nil {
		t.Skip("directory permissions not enforced")
	}
	requirePreviewSuccess(t, generateTestPreview(t, s, root, filepath.Join(root, "Controller.ACD")))
}

func TestPreviewReadQueriesDuringGeneration(t *testing.T) {
	s, root, source := previewTestService(t)
	runGitCmd(t, root, "add", ".")
	runGitCmd(t, root, "commit", "-m", "Initial project")
	runGitCmd(t, root, "branch", "-M", "main")
	runGitCmd(t, root, "remote", "add", "origin", root)
	runGitCmd(t, root, "update-ref", "refs/remotes/origin/main", "HEAD")
	runGitCmd(t, root, "branch", "--set-upstream-to=origin/main", "main")
	settings := NewRepositorySettingsService()
	if result := settings.SetProjectDefaultBranch(root, "main", testProjectDefaultOrigin(root)); !result.Success {
		t.Fatal(result)
	}
	s.runHelper = previewFakeHelper(t, func(_ ldsdkprotocol.Request) {
		g := NewGitService()
		if status := g.Status(root); status.HasError || !status.HasUpstream {
			t.Errorf("status lost upstream: %+v", status)
		}
		if branches := g.Branches(root); branches.HasError || len(branches.Local) == 0 {
			t.Errorf("branches unavailable: %+v", branches)
		}
		if result := settings.GetProjectDefaultBranch(root); result.Identity == ProjectDefaultUnknown {
			t.Errorf("default branch lost: %+v", result)
		}
		for _, args := range [][]string{
			{"remote"}, {"remote", "-v"}, {"remote", "get-url", "origin"},
			{"branch", "-vv"}, {"branch", "-r"}, {"branch", "-a", "--format=%(refname:short)|%(objectname)"},
			{"show-ref", "--verify", "--quiet", "refs/heads/main"},
			{"symbolic-ref", "--quiet", "HEAD"},
			{"config", "--local", "--get", "remote.origin.url"}, {"config", "--local", "--list"}, {"config", "user.name"},
			{"stash", "list", "--pretty=format:%gd|%gs"}, {"clean", "-fdn"},
			{"reflog", "--format=%h|%gd|%gs|%ci", "-n", "20"},
			{"lfs", "locks", "--json"}, {"lfs", "locks", "--verify", "--json"}, {"lfs", "status", "--porcelain"}, {"lfs", "env"},
			{"-c", "color.ui=false", "branch", "-vv"},
		} {
			if result := NewCommandRunner().RunGit(root, args...); !result.Success {
				t.Errorf("query %v blocked: %+v", args, result)
			}
		}

	})
	requirePreviewSuccess(t, generateTestPreview(t, s, root, source))
}

func TestPreviewPublicationRetainsJournalUntilStageRemoved(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("requires POSIX directory permissions")
	}
	s, root, source := previewTestService(t)
	id := newPreviewOperationID()
	stage := previewStagePath(filepath.Join(root, "Controller.preview"), id)
	s.publicationFault = func(phase string) error {
		if phase == "installed" {
			if err := os.Chmod(stage, 0500); err != nil {
				t.Fatal(err)
			}
		}
		return nil
	}
	t.Cleanup(func() { _ = os.Chmod(stage, 0700) })
	if result := s.GeneratePreview(root, source, id); !result.Success {
		t.Error("completed publication reported failure", result)
	}
	if _, err := os.Stat(previewJournalPath(s.stateDir, root)); err != nil {
		t.Error("journal discarded before staging cleanup", err)
	}
	configurePreviewSave(t, root)
	if result := NewGitService().CommitAll(root, "Save after completed publication"); !result.Success {
		t.Error("private cleanup blocked Save", result)
	}
	if files := runGitOutput(t, root, "ls-files"); strings.Contains(files, ".iofabrik-preview-") {
		t.Fatal("private staging entered Save")
	}
	if err := os.Chmod(stage, 0700); err != nil {
		t.Fatal(err)
	}
	if err := recoverPreviewPublication(s.stateDir, root); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(stage); !os.IsNotExist(err) {
		t.Fatal("staging survived recovery")
	}
}

func TestPreviewRecoveryRemovesAbandonedWork(t *testing.T) {
	s, root, source := previewTestService(t)
	var abandoned string
	s.runHelper = func(_ context.Context, work string, _, _ io.Writer, _ string, _ ...string) CommandResult {
		abandoned = work
		if err := os.WriteFile(filepath.Join(work, "private.ACD"), []byte("private source copy"), 0600); err != nil {
			t.Fatal(err)
		}
		return CommandResult{Error: "interrupted"}
	}
	if generateTestPreview(t, s, root, source).Success {
		t.Fatal("interruption accepted")
	}
	if _, err := os.Stat(abandoned); err != nil {
		t.Fatal("failure diagnostics were discarded before retry", err)
	}
	s.runHelper = previewFakeHelper(t, nil)
	requirePreviewSuccess(t, generateTestPreview(t, s, root, source))
	if _, err := os.Stat(abandoned); !os.IsNotExist(err) {
		t.Fatal("private source copy retained after confirmed recovery")
	}
}

func TestPreviewCanStopBackgroundTasksDuringGeneration(t *testing.T) {
	s, root, source := previewTestService(t)
	settings := NewRepositorySettingsService()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	settings.taskContexts[root] = ctx
	settings.taskCancels[root] = cancel
	settings.activeRepo = root
	s.runHelper = previewFakeHelper(t, func(_ ldsdkprotocol.Request) {
		if result := settings.StopBackgroundTasks(root); !result.Success {
			t.Error(result)
		}
		if ctx.Err() == nil {
			t.Error("background tasks remain active after project close")
		}
	})
	requirePreviewSuccess(t, generateTestPreview(t, s, root, source))
}

func TestPreviewInterruptedPrivateStagingDoesNotBlockSave(t *testing.T) {
	s, root, source := previewTestService(t)
	id := newPreviewOperationID()
	stage := previewStagePath(filepath.Join(root, "Controller.preview"), id)
	s.publicationFault = func(phase string) error {
		if phase == "prepared" {
			panic("process lost while preparing output")
		}
		return nil
	}
	func() {
		defer func() {
			if recover() == nil {
				t.Error("crash not injected")
			}
		}()
		s.GeneratePreview(root, source, id)
	}()
	if _, err := os.Stat(previewJournalPath(s.stateDir, root)); err != nil {
		t.Fatal("staging was not journaled", err)
	}
	configurePreviewSave(t, root)
	if result := NewGitService().CommitAll(root, "Save during preview recovery"); !result.Success {
		t.Fatal("interrupted preview blocked Save", result)
	}
	if files := runGitOutput(t, root, "ls-files"); strings.Contains(files, ".iofabrik-preview-") {
		t.Fatal("private staging entered Save")
	}
	if err := recoverPreviewPublication(s.stateDir, root); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(stage); !os.IsNotExist(err) {
		t.Fatal("staging survived recovery")
	}
}

func TestPreviewRecoveryAcceptsLegacyAndAlreadyCleanedStages(t *testing.T) {
	for _, layout := range []string{"legacy", "git-dir", "already-cleaned"} {
		t.Run(layout, func(t *testing.T) {
			s, root, source := previewTestService(t)
			id := newPreviewOperationID()
			s.publicationFault = func(phase string) error {
				if phase == "installed" {
					panic("process lost")
				}
				return nil
			}
			func() {
				defer func() {
					if recover() == nil {
						t.Error("crash not injected")
					}
				}()
				s.GeneratePreview(root, source, id)
			}()
			journal := previewJournalPath(s.stateDir, root)
			data, err := os.ReadFile(journal)
			if err != nil {
				t.Fatal(err)
			}
			var record previewTransaction
			if err := json.Unmarshal(data, &record); err != nil {
				t.Fatal(err)
			}
			stage := previewStagePath(filepath.Join(root, "Controller.preview"), id)
			if layout == "legacy" {
				if err := os.Rename(stage, previewStagePath(root, id)); err != nil {
					t.Fatal(err)
				}
				record.StageInProject = false
				record.StageInGitDir = false
			} else if layout == "git-dir" {
				oldStage := previewPrivateStagePath(record.GitDir, id)
				if err := os.MkdirAll(filepath.Dir(oldStage), 0700); err != nil {
					t.Fatal(err)
				}
				if err := os.Rename(stage, oldStage); err != nil {
					t.Fatal(err)
				}
				record.StageInProject = false
				record.StageInGitDir = true
			} else {
				record.Committed = true
				if err := os.RemoveAll(stage); err != nil {
					t.Fatal(err)
				}
			}
			if err := previewWriteJSON(journal, record); err != nil {
				t.Fatal(err)
			}
			if err := recoverPreviewPublication(s.stateDir, root); err != nil {
				t.Fatal(err)
			}
			if _, err := os.Stat(journal); !os.IsNotExist(err) {
				t.Fatal("journal survived recovery")
			}
		})
	}
}

func configurePreviewSave(t *testing.T, root string) {
	t.Helper()
	branch := strings.TrimSpace(runGitOutput(t, root, "symbolic-ref", "--short", "HEAD"))
	if result := NewRepositorySettingsService().SetProjectDefaultBranch(root, branch, testProjectDefaultOrigin(root)); !result.Success {
		t.Fatal(result)
	}
}

// Background upkeep only repacks Git storage. A preview must start and publish
// while it runs, because nothing in the project has changed.
func TestPreviewGeneratesDuringUpkeep(t *testing.T) {
	s, root, source := previewTestService(t)
	runGitCmd(t, root, "commit", "--allow-empty", "-m", "Base")
	settings := NewRepositorySettingsService()
	newTestIntegrationService(t).GuardProjectWrites(NewFileSystemService(), s, NewLFSService(), settings)

	// Hold upkeep inside its own Git command until both previews are done.
	hooks := t.TempDir()
	entered, resume := filepath.Join(hooks, "entered"), filepath.Join(hooks, "resume")
	hook := "#!/bin/sh\n: > '" + filepath.ToSlash(entered) + "'\nwhile [ ! -e '" + filepath.ToSlash(resume) + "' ]; do sleep 0.1; done\n"
	writeActionFile(t, hooks, "reference-transaction", []byte(hook))
	if err := os.Chmod(filepath.Join(hooks, "reference-transaction"), 0755); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, root, "config", "core.hooksPath", filepath.ToSlash(hooks))

	upkeep := make(chan OperationResult, 1)
	s.runHelper = previewFakeHelper(t, func(ldsdkprotocol.Request) {
		go func() {
			upkeep <- settings.runMaintenance(root, MaintenanceSettings{CommitGraph: true, PackRefs: true, LooseObjects: true})
		}()
		for deadline := time.Now().Add(20 * time.Second); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
			if _, err := os.Stat(entered); err == nil {
				return
			}
		}
		t.Error("upkeep did not start")
	})
	during := generateTestPreview(t, s, root, source)
	s.runHelper = previewFakeHelper(t, nil)
	next := generateTestPreview(t, s, root, source)
	writeActionFile(t, hooks, "resume", nil)
	if result := <-upkeep; !result.Success {
		t.Error("upkeep failed", result)
	}
	if !during.Success {
		t.Error("upkeep discarded a running preview:", during.Error)
	}
	if !next.Success {
		t.Error("upkeep refused a new preview:", next.Error)
	}
}

func TestPreviewUserOperationsDiscardPendingOutput(t *testing.T) {
	for _, operation := range []string{"save", "switch-back", "delete-source", "rename-source", "delete-project", "edit-source", "edit-preview", "delete-preview", "close-project"} {
		t.Run(operation, func(t *testing.T) {
			s, root, source := previewTestService(t)
			writeActionFile(t, root, "Controller.preview/notes.txt", []byte("previous preview"))
			writeActionFile(t, root, "notes.txt", []byte("base"))
			runGitCmd(t, root, "add", ".")
			runGitCmd(t, root, "commit", "-m", "Base")
			// Configuring Save can update .gitignore. Branch switches need
			// a clean project while the preview is running.
			if operation == "save" {
				configurePreviewSave(t, root)
			}
			branch := strings.TrimSpace(runGitOutput(t, root, "branch", "--show-current"))
			runGitCmd(t, root, "branch", "other")
			entered := make(chan struct{})
			resume := make(chan struct{})
			finished := make(chan OperationResult, 1)
			s.runHelper = previewFakeHelper(t, func(ldsdkprotocol.Request) { close(entered); <-resume })
			go func() { finished <- generateTestPreview(t, s, root, source) }()
			<-entered
			mutated := make(chan struct{})
			go func() {
				defer close(mutated)
				g := NewGitService()
				switch operation {
				case "save":
					writeActionFile(t, root, "notes.txt", []byte("saved during SDK export"))
					if result := g.CommitFiles(root, "Save during generation", []string{"notes.txt"}); !result.Success {
						t.Error(result)
					}
				case "switch-back":
					if result := g.Checkout(root, "other"); !result.Success {
						t.Error(result)
					}
					if result := g.Checkout(root, branch); !result.Success {
						t.Error(result)
					}
				case "delete-source":
					if err := os.Remove(source); err != nil {
						t.Error(err)
					}
				case "rename-source":
					if err := os.Rename(source, filepath.Join(root, "Renamed.ACD")); err != nil {
						t.Error(err)
					}
				case "delete-project":
					if err := os.RemoveAll(root); err != nil {
						t.Error(err)
					}
				case "edit-source":
					writeActionFile(t, root, "Controller.ACD", []byte("new source"))
				case "edit-preview":
					writeActionFile(t, root, "Controller.preview/notes.txt", []byte("later user edit"))
				case "delete-preview":
					if err := os.RemoveAll(filepath.Join(root, "Controller.preview")); err != nil {
						t.Error(err)
					}
				case "close-project":
					if result := s.DiscardPreview(root); !result.Success {
						t.Error(result)
					}
				}
			}()
			select {
			case <-mutated:
			case <-time.After(45 * time.Second):
				close(resume)
				<-mutated
				<-finished
				t.Fatal("user operation waited for SDK work")
			}
			close(resume)
			if result := <-finished; result.Success {
				t.Fatal("changed context published pending output")
			}
			if _, err := os.Stat(filepath.Join(root, "Controller.preview", "RSLogix5000Content")); !os.IsNotExist(err) {
				t.Fatal("late output appeared", err)
			}
			if operation == "delete-project" {
				if _, err := os.Stat(root); !os.IsNotExist(err) {
					t.Fatal("deleted project recreated")
				}
			} else if operation != "delete-preview" {
				want := "previous preview"
				if operation == "edit-preview" {
					want = "later user edit"
				}
				if got, err := os.ReadFile(filepath.Join(root, "Controller.preview", "notes.txt")); err != nil || string(got) != want {
					t.Fatal("later user content changed", string(got), err)
				}
			}
			requireNoPendingPreviewWork(t, s.stateDir)
		})
	}
}

func TestPreviewRecoveryStateNeverBlocksOrdinaryGit(t *testing.T) {
	for _, state := range []string{"malformed-journal", "pending-app-work", "unwritable-storage"} {
		t.Run(state, func(t *testing.T) {
			s, root, _ := previewTestService(t)
			configurePreviewSave(t, root)
			switch state {
			case "malformed-journal":
				if err := previewWriteJSON(previewJournalPath(s.stateDir, root), "not a transaction"); err != nil {
					t.Fatal(err)
				}
			case "pending-app-work":
				if err := previewWriteJSON(filepath.Join(s.stateDir, "app-work", newPreviewOperationID()), "private-directory-id"); err != nil {
					t.Fatal(err)
				}
			case "unwritable-storage":
				storage := filepath.Join(t.TempDir(), "file")
				if err := os.WriteFile(storage, []byte("not a directory"), 0600); err != nil {
					t.Fatal(err)
				}
				previewStateDirectory = func() string { return storage }
			}
			if result := NewGitService().CommitAll(root, "Save without preview recovery"); !result.Success {
				t.Fatal(result)
			}
			if result := NewGitService().CheckoutNewBranch(root, "available"); !result.Success {
				t.Fatal(result)
			}
		})
	}
}

func TestPreviewRetryRemembersUnremovablePrivateWork(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("covered by native sharing-violation test")
	}
	s, root, source := previewTestService(t)
	id := newPreviewOperationID()
	s.runHelper = func(_ context.Context, work string, _, _ io.Writer, _ string, _ ...string) CommandResult {
		if err := os.WriteFile(filepath.Join(work, "input.ACD"), []byte("private copy"), 0600); err != nil {
			t.Fatal(err)
		}
		return CommandResult{ExitCode: -1}
	}
	if result := s.GeneratePreview(root, source, id); result.Success {
		t.Fatal("failed helper reported success")
	}
	work := filepath.Join(s.stateDir, "operations", id)
	if err := os.Chmod(work, 0500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(work, 0700) })
	if os.Geteuid() == 0 {
		t.Skip("requires enforced directory permissions")
	}
	s.runHelper = previewFakeHelper(t, nil)
	requirePreviewSuccess(t, generateTestPreview(t, s, root, source))
	if _, err := os.Stat(filepath.Join(work, "input.ACD")); err != nil {
		t.Fatal("expected first copy to remain locked", err)
	}
	if err := os.Chmod(work, 0700); err != nil {
		t.Fatal(err)
	}
	requirePreviewSuccess(t, generateTestPreview(t, s, root, source))
	if _, err := os.Stat(work); !os.IsNotExist(err) {
		t.Fatal("orphaned private ACD after writable directory was restored", err)
	}
}

func TestPreviewCleanupPreservesReplacementWorkspace(t *testing.T) {
	s, root, source := previewTestService(t)
	id := newPreviewOperationID()
	s.runHelper = func(context.Context, string, io.Writer, io.Writer, string, ...string) CommandResult {
		return CommandResult{ExitCode: -1}
	}
	if result := s.GeneratePreview(root, source, id); result.Success {
		t.Fatal("expected an unfinished attempt")
	}

	// Archive a failed attempt, then replay the same request ID in a fresh
	// directory, as permitted by the standalone helper protocol.
	work := filepath.Join(s.stateDir, "operations", id)
	if err := os.Rename(work, work+"-saved"); err != nil {
		t.Fatal(err)
	}
	writeActionFile(t, work, "result.json", []byte("standalone replay"))
	s.runHelper = previewFakeHelper(t, nil)
	requirePreviewSuccess(t, generateTestPreview(t, s, root, source))

	if data, err := os.ReadFile(filepath.Join(work, "result.json")); err != nil || string(data) != "standalone replay" {
		t.Fatalf("stale claim deleted replacement workspace: %q, %v", data, err)
	}
	if _, err := os.Stat(filepath.Join(s.stateDir, "app-work", id)); !os.IsNotExist(err) {
		t.Fatalf("stale claim remains: %v", err)
	}
}
