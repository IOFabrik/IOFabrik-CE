package services

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPreviewStartingActionsInvalidateInitialContext(t *testing.T) {
	for _, action := range []string{"discard", "switch-branch", "switch-away-and-back"} {
		t.Run(action, func(t *testing.T) {
			s, root, source := previewTestService(t)
			runGitCmd(t, root, "add", ".")
			runGitCmd(t, root, "commit", "-m", "Initial project")
			branch := strings.TrimSpace(runGitOutput(t, root, "symbolic-ref", "--short", "HEAD"))
			writeActionFile(t, root, "Controller.preview/notes.txt", []byte("previous preview notes"))
			if action != "discard" { // The app switches branches only when everything is saved.
				runGitCmd(t, root, "add", ".")
				runGitCmd(t, root, "commit", "-m", "Save preview before switching")
			}
			helperRan := false
			helper := s.runHelper
			s.runHelper = func(ctx context.Context, work string, stdout, stderr io.Writer, name string, args ...string) CommandResult {
				helperRan = true
				return helper(ctx, work, stdout, stderr, name, args...)
			}
			s.onProgress = func(update ProgressUpdate) {
				if update.Phase != "starting" {
					return
				}
				if action == "discard" {
					if result := s.DiscardPreview(root); !result.Success {
						t.Fatal(result)
					}
					return
				}
				if result := NewGitService().CreateBranchAndCheckout(root, "during-validation"); !result.Success {
					t.Fatal(result)
				}
				if action == "switch-away-and-back" {
					if result := NewGitService().CheckoutBranch(root, branch); !result.Success {
						t.Fatal(result)
					}
				}
			}
			result := generateTestPreview(t, s, root, source)
			if result.Success || !strings.Contains(result.Error, "discarded") {
				t.Fatalf("starting action was adopted as the request baseline: %+v", result)
			}
			if helperRan {
				t.Fatal("invalidated initial request invoked SDK helper")
			}
			if data, err := os.ReadFile(filepath.Join(root, "Controller.preview", "notes.txt")); err != nil || string(data) != "previous preview notes" {
				t.Fatal("invalidated initial request changed the prior preview", err)
			}
			requireNoPendingPreviewWork(t, s.stateDir)
		})
	}
}

func TestPreviewNewRequestAfterPriorDiscard(t *testing.T) {
	s, root, source := previewTestService(t)
	if result := s.DiscardPreview(root); !result.Success {
		t.Fatal(result)
	}
	requirePreviewSuccess(t, generateTestPreview(t, s, root, source))
}
