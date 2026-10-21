package services

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"iofabrik/internal/acdpair"
	"iofabrik/internal/ldsdkprotocol"
)

func TestPreviewPrivateBuildFailuresPreservePreviousFolder(t *testing.T) {
	for _, failure := range []string{"sdk-failure", "invalid-result", "invalid-artifacts"} {
		t.Run(failure, func(t *testing.T) {
			s, root, source := previewTestService(t)
			previous := map[string]string{
				"notes.txt":                              "previous notes",
				"nested/Other.ACD":                       "previous ordinary file",
				acdpair.ManifestName:                     "invalid old manifest",
				".gitattributes":                         "* text\n",
				"RSLogix5000Content/export-options.yaml": "custom old options\n",
			}
			for path, data := range previous {
				writeActionFile(t, root, "Controller.preview/"+path, []byte(data))
			}
			build := previewFakeHelper(t, nil)
			s.runHelper = func(ctx context.Context, work string, stdout, stderr io.Writer, helper string, args ...string) CommandResult {
				result := build(ctx, work, stdout, stderr, helper, args...)
				switch failure {
				case "sdk-failure":
					data, err := os.ReadFile(filepath.Join(work, "request.json"))
					if err != nil {
						t.Fatal(err)
					}
					var request ldsdkprotocol.Request
					if err := acdpair.Decode(data, &request); err != nil {
						t.Fatal(err)
					}
					if err := previewWriteJSON(filepath.Join(work, "result.json"), ldsdkprotocol.Result{
						ProtocolVersion: ldsdkprotocol.Version, OperationID: request.OperationID,
						FailureCode: "exportFailed", SDKCleanupConfirmed: true,
					}); err != nil {
						t.Fatal(err)
					}
					result = CommandResult{ExitCode: 1}
				case "invalid-result":
					if err := os.WriteFile(filepath.Join(work, "result.json"), []byte("incomplete result"), 0600); err != nil {
						t.Fatal(err)
					}
				case "invalid-artifacts":
					if err := os.WriteFile(filepath.Join(work, "output", acdpair.ContentRoot, "Routine.xml"), []byte("partial output"), 0600); err != nil {
						t.Fatal(err)
					}
				}
				return result
			}
			if generateTestPreview(t, s, root, source).Success {
				t.Fatal("private build failure reported success")
			}
			for path, want := range previous {
				data, err := os.ReadFile(filepath.Join(root, "Controller.preview", filepath.FromSlash(path)))
				if err != nil || string(data) != want {
					t.Fatalf("private build failure changed previous content: %s (%v)", path, err)
				}
			}
			if _, err := os.Stat(filepath.Join(root, "Controller.preview", acdpair.ContentRoot, "Routine.xml")); !os.IsNotExist(err) {
				t.Fatal("private build failure published generated output")
			}
			if _, err := os.Stat(previewJournalPath(s.stateDir, root)); !os.IsNotExist(err) {
				t.Fatal("private build failure started publication")
			}
		})
	}
}

func TestPreviewPublicationRechecksDestinationLinks(t *testing.T) {
	s, root, source := previewTestService(t)
	writeActionFile(t, root, "Controller.preview/notes.txt", []byte("previous notes"))
	external := filepath.Join(t.TempDir(), "external.txt")
	if err := os.WriteFile(external, []byte("external bytes"), 0600); err != nil {
		t.Fatal(err)
	}
	s.runHelper = previewFakeHelper(t, func(ldsdkprotocol.Request) {
		if err := os.Symlink(external, filepath.Join(root, "Controller.preview", "linked.txt")); err != nil {
			t.Skip("symlink privilege unavailable")
		}
	})
	if generateTestPreview(t, s, root, source).Success {
		t.Fatal("replaced destination that acquired a link during generation")
	}
	for path, want := range map[string]string{
		filepath.Join(root, "Controller.preview", "notes.txt"): "previous notes",
		external: "external bytes",
	} {
		data, err := os.ReadFile(path)
		if err != nil || string(data) != want {
			t.Fatalf("publication changed protected content: %s (%v)", path, err)
		}
	}
}

func TestPreviewRecoveryPreservesLaterUserActions(t *testing.T) {
	for _, action := range []string{"save", "save-unrelated", "clean", "edit-preview", "delete-preview", "edit-source", "switch-away-and-back"} {
		t.Run(action, func(t *testing.T) {
			s, root, source := previewTestService(t)
			branch := strings.TrimSpace(runGitOutput(t, root, "symbolic-ref", "--short", "HEAD"))
			if result := NewRepositorySettingsService().SetProjectDefaultBranch(root, branch, testProjectDefaultOrigin(root)); !result.Success {
				t.Fatal(result)
			}
			requirePreviewSuccess(t, generateTestPreview(t, s, root, source))
			if result := NewGitService().CommitAll(root, "Initial preview"); !result.Success {
				t.Fatal(result)
			}
			if err := os.WriteFile(source, []byte("next source version"), 0600); err != nil {
				t.Fatal(err)
			}
			destination := filepath.Join(root, "Controller.preview")
			routine := filepath.Join(destination, acdpair.ContentRoot, "Routine.xml")
			if err := os.WriteFile(routine, []byte("previous output"), 0600); err != nil {
				t.Fatal(err)
			}
			writeActionFile(t, root, "Controller.preview/old-notes.txt", []byte("previous notes"))
			s.publicationFault = func(phase string) error {
				if phase == "installed" {
					panic("process lost after installing output")
				}
				return nil
			}
			func() {
				defer func() {
					if recover() == nil {
						t.Error("crash not injected")
					}
				}()
				generateTestPreview(t, s, root, source)
			}()
			want := "vendor\r\nbytes\n$Id$\r\n"
			switch action {
			case "save":
				if result := NewGitService().CommitAll(root, "Save after interrupted preview"); !result.Success {
					t.Fatal("Save was blocked by preview recovery", result)
				}
			case "save-unrelated":
				writeActionFile(t, root, "notes.txt", []byte("later unrelated notes"))
				if result := NewGitService().CommitFiles(root, "Save unrelated notes", []string{"notes.txt"}); !result.Success {
					t.Fatal("selected Save was blocked by preview recovery", result)
				}
			case "clean":
				if result := NewGitService().Clean(root); !result.Success {
					t.Fatal(result)
				}
			case "edit-preview":
				want = "later user edit"
				if err := os.WriteFile(routine, []byte(want), 0600); err != nil {
					t.Fatal(err)
				}
			case "delete-preview":
				if err := os.RemoveAll(destination); err != nil {
					t.Fatal(err)
				}
			case "edit-source":
				if err := os.WriteFile(source, []byte("later source edit"), 0600); err != nil {
					t.Fatal(err)
				}
			case "switch-away-and-back":
				for _, args := range [][]string{{"checkout", "-b", "temporary"}, {"checkout", branch}} {
					if result := NewCommandRunner().RunGit(root, args...); !result.Success {
						t.Fatal(result)
					}
				}
			}
			NewPreviewGenerationService().SetApp(nil)
			if action == "delete-preview" {
				if _, err := os.Stat(destination); !os.IsNotExist(err) {
					t.Fatal("recovery resurrected a deleted preview")
				}
			} else if data, err := os.ReadFile(routine); err != nil || string(data) != want {
				t.Fatalf("recovery changed later user state: %q (%v)", data, err)
			}
			if _, err := os.Stat(filepath.Join(destination, "old-notes.txt")); !os.IsNotExist(err) {
				t.Fatal("recovery resurrected old wrapper content")
			}
			data, err := os.ReadFile(previewJournalPath(s.stateDir, root))
			if err != nil {
				t.Fatal("recovery discarded the record of the prior folder", err)
			}
			var record previewTransaction
			if err := acdpair.Decode(data, &record); err != nil {
				t.Fatal(err)
			}
			previous := filepath.Join(previewStagePath(destination, record.OperationID), "previous")
			if data, err := os.ReadFile(filepath.Join(previous, "old-notes.txt")); err != nil || string(data) != "previous notes" {
				t.Fatal("recovery discarded prior wrapper content", err)
			}
			if data, err := os.ReadFile(filepath.Join(previous, acdpair.ContentRoot, "Routine.xml")); err != nil || string(data) != "previous output" {
				t.Fatal("recovery discarded prior generated content", err)
			}
		})
	}
}
