package services

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"iofabrik/internal/acdpair"
)

func TestComparisonCapturePreservesLogicalInputKeys(t *testing.T) {
	for _, name := range []string{
		"pair",
		"siblings:Controller.ACD",
		"siblings:Projects/Controller.ACD",
		"siblings:Projects with spaces [305]/Cell [1]/Controller [1].ACD",
		filepath.Join(t.TempDir(), "Projects", "Controller.ACD"),
	} {
		t.Run(name, func(t *testing.T) {
			fence := &comparisonCaptureFence{inputs: map[string]string{name: "before"}}
			fence.capturedInput(name, "before")
			if fence.changed {
				t.Fatal("unchanged input was rejected after its key was normalized")
			}
			fence.capturedInput(name, "after")
			if !fence.changed {
				t.Fatal("changed input was accepted")
			}
		})
	}
	missing := &comparisonCaptureFence{inputs: map[string]string{"pair": "before"}}
	missing.capturedInput("siblings:Projects/Controller.ACD", "before")
	if !missing.changed {
		t.Fatal("an input that was not armed before capture was accepted")
	}
}

func TestComparisonWatchNestedACDWorkingCapture(t *testing.T) {
	for _, test := range []struct{ name, source string }{
		{"root", "Controller.ACD"},
		{"nested", "Projects/Controller.ACD"},
		{"spaces and brackets", "Projects with spaces [305]/Cell [1]/Controller [1].ACD"},
	} {
		t.Run(test.name, func(t *testing.T) {
			source := test.source
			repo, preview := acdComparisonFixture(t)
			if source != browseACD {
				newSource := filepath.Join(repo, filepath.FromSlash(source))
				if err := os.MkdirAll(filepath.Dir(newSource), 0700); err != nil {
					t.Fatal(err)
				}
				if err := os.Rename(filepath.Join(repo, filepath.FromSlash(browseACD)), newSource); err != nil {
					t.Fatal(err)
				}
				newPreview := filepath.Join(repo, filepath.FromSlash(acdpair.Preview(source)))
				if err := os.Rename(preview, newPreview); err != nil {
					t.Fatal(err)
				}
				preview = newPreview
				comparisonWatchResignACDFixture(t, preview, source)
				runGitCmd(t, repo, "add", "-A")
				runGitCmd(t, repo, "commit", "-m", "Relocate the signed project")
			}
			previous := acdFixtureBytes(t, preview)
			logic := acdpair.ContentRoot + "/Logic.st"
			writeActionFile(t, preview, logic, []byte("Value := 305;\r\n"))
			comparisonWatchResignACDFixture(t, preview, source)
			current := acdFixtureBytes(t, preview)
			git, watcher := comparisonWatchACDServices(t)
			request := comparisonWatchAcquireACD(t, watcher, repo, FileComparisonRequest{Kind: "working", Path: source})
			capture := git.CaptureACDComparison(t.Context(), repo, request)
			comparisonWatchAssertACDBaseline(t, watcher, capture)
			if capture.OldRevision.Status != ACDPreviewVerified || capture.NewRevision.Status != ACDPreviewVerified || capture.NewRevision.SourcePath != source {
				t.Fatal("capture lost the signed nested project pair")
			}
			encoded, err := json.Marshal(capture)
			if err != nil {
				t.Fatal(err)
			}
			var contract acdCaptureContract
			if err = json.Unmarshal(encoded, &contract); err != nil {
				t.Fatal(err)
			}
			assertACDRevisionBytes(t, contract.OldRevision, previous)
			assertACDRevisionBytes(t, contract.NewRevision, current)
			state := watcher.CheckComparisonWatch(t.Context(), request.WatchLeaseID)
			if state.State != "watching" || state.Changed {
				t.Fatal("unchanged nested capture was marked outdated", state)
			}
			writeActionFile(t, preview, logic, []byte("Value := 306;\r\n"))
			state = watcher.CheckComparisonWatch(t.Context(), request.WatchLeaseID)
			if state.State != "watching" || !state.Changed {
				t.Fatal("later nested preview edit was not marked outdated", state)
			}
			assertACDRevisionBytes(t, contract.NewRevision, current)
		})
	}
}
