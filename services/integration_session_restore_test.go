package services

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRestoreUsesOneIsolatedReview(t *testing.T) {
	for _, action := range []string{"cancel", "current", "incoming"} {
		t.Run(action, func(t *testing.T) {
			s, repo := newTestIntegrationService(t), newFeatureBranchRepo(t)
			parent := revParse(t, repo, "HEAD")
			selected := commitFileAt(t, repo, "shared.txt", "selected\n", "selected")
			tip := commitFileAt(t, repo, "shared.txt", "later\n", "later")
			if result := s.StartRestore(repo, selected); !result.Success {
				t.Fatal(result)
			}
			snap := s.GetProjectSession(repo)
			if snap.UpdateKind != "restore" || snap.RestoreOID != selected || !snap.BlocksSave || !snap.CanChoose || snap.CanFinish || snap.CanShare || snap.Outstanding != 1 || snap.CancelAction != "draft" || snap.Review == nil || len(snap.Review.Files) != 1 {
				t.Fatalf("invalid restore: %+v", snap)
			}
			f := snap.Review.Files[0]
			if f.Base.Ref != selected || f.Current.Ref != tip || f.Incoming.Ref != parent || f.Path != "shared.txt" {
				t.Fatalf("wrong versions: %+v", f)
			}
			if s.StartRestore(repo, selected).Success || s.ShareSession(snap.SessionID).Success || s.FinishSession(snap.SessionID, "").Success {
				t.Fatal("bypassed active review")
			}
			choice := action
			if action == "cancel" {
				choice = "incoming"
			}
			if r := s.SaveSessionChoice(snap.SessionID, snap.Review.Revision, f.Path, choice, ""); !r.Success {
				t.Fatal(r)
			}
			restarted := NewIntegrationSessionService(NewGitService())
			restarted.store = s.store
			if r := restarted.RecoverSessions(); !r.Success {
				t.Fatal(r)
			}
			s = restarted
			snap = s.GetProjectSession(repo)
			if !snap.CanFinish || !snap.CanChoose || snap.Outstanding != 0 || snap.Review.Files[0].Choice != choice || snap.CanShare || revParse(t, repo, "HEAD") != tip || runGitOutput(t, repo, "status", "--porcelain") != "" || externalOperationInProgress(s.git, repo) {
				t.Fatalf("draft changed checkout or choices: %+v", snap)
			}
			if s.FinishSession(snap.SessionID, "").Success || s.CancelSession(snap.SessionID, "draft", "").Success {
				t.Fatal("stale confirmation succeeded")
			}
			if action == "cancel" {
				if r := s.CancelSession(snap.SessionID, "draft", choice); !r.Success {
					t.Fatal(r)
				}
			} else if r := s.FinishSession(snap.SessionID, choice); !r.Success {
				t.Fatal(r)
			}
			if s.GetProjectSession(repo).SessionID != "" || s.FinishSession(snap.SessionID, choice).Success || runGitOutput(t, repo, "status", "--porcelain") != "" {
				t.Fatal("review still active or duplicate save")
			}
			if action == "incoming" {
				if revParse(t, repo, "HEAD^") != tip || revParse(t, repo, "HEAD^{tree}") != revParse(t, repo, parent+"^{tree}") || len(strings.Fields(runGitOutput(t, repo, "show", "-s", "--format=%P", "HEAD"))) != 1 {
					t.Fatal("wrong restored save")
				}
			} else if revParse(t, repo, "HEAD") != tip {
				t.Fatal("created an unnecessary save")
			}
		})
	}
}

func TestRestorePreservesLaterWorkAndRequiresSavedFiles(t *testing.T) {
	s, repo := newTestIntegrationService(t), newFeatureBranchRepo(t)
	selected := commitFileAt(t, repo, "older.txt", "undo\n", "selected")
	tip := commitFileAt(t, repo, "later.txt", "keep\n", "later")
	writeWorkingFile(t, repo, "later.txt", "pending\n")
	if s.StartRestore(repo, selected).Success {
		t.Fatal("allowed unsaved work")
	}
	writeWorkingFile(t, repo, "later.txt", "keep\n")
	if r := s.StartRestore(repo, selected); !r.Success {
		t.Fatal(r)
	}
	snap := s.GetProjectSession(repo)
	if !snap.CanFinish || snap.CanShare || snap.CancelAction != "draft" || revParse(t, repo, "HEAD") != tip {
		t.Fatal(snap)
	}
	writeWorkingFile(t, repo, "later.txt", "pending\n")
	if r := s.FinishSession(snap.SessionID); r.Success || r.Error != errDraftCleared.Error() || s.GetProjectSession(repo).BlocksSave {
		t.Fatalf("did not release an edited draft: %+v", r)
	}
	writeWorkingFile(t, repo, "later.txt", "keep\n")
	if s.FinishSession(snap.SessionID).Success || !s.StartRestore(repo, selected).Success {
		t.Fatal("expected a fresh review after an edit")
	}
	if r := s.FinishSession(s.GetProjectSession(repo).SessionID); !r.Success {
		t.Fatal(r)
	}
	if _, err := os.Stat(filepath.Join(repo, "older.txt")); !os.IsNotExist(err) || revParse(t, repo, "HEAD^") != tip || revParse(t, repo, "HEAD:later.txt") != revParse(t, repo, tip+":later.txt") {
		t.Fatal("lost unrelated work")
	}
	if r := s.StartRestore(repo, selected); !r.Success || s.GetProjectSession(repo).SessionID != "" {
		t.Fatal("already undone", r)
	}
}

func TestRestoreInterruptedCaseRename(t *testing.T) {
	for _, action := range []string{"finish", "cancel", "external edit"} {
		t.Run(action, func(t *testing.T) {
			s, repo := newTestIntegrationService(t), newFeatureBranchRepo(t)
			runGitCmd(t, repo, "config", "core.ignorecase", "true")
			runGitCmd(t, repo, "mv", "shared.txt", "temp.txt")
			runGitCmd(t, repo, "mv", "temp.txt", "Shared.txt")
			tip := commitFileAt(t, repo, "Shared.txt", "updated\n", "rename and edit")
			if r := s.StartRestore(repo, tip); !r.Success {
				t.Fatal(r)
			}
			session, err := s.store.load(s.GetProjectSession(repo).SessionID)
			if err != nil {
				t.Fatal(err)
			}
			if err := s.checkpointCheckout(&session, session.Plan.Tree); err != nil {
				t.Fatal(err)
			}
			// On Windows both names resolved to the original bytes at checkout.
			// Simulate that checkpoint on a case-sensitive test host too.
			session.PreparedFiles["shared.txt"] = session.PreparedFiles["Shared.txt"]
			if err := s.store.save(session); err != nil {
				t.Fatal(err)
			}
			if err := os.Rename(filepath.Join(repo, "Shared.txt"), filepath.Join(repo, "shared.txt")); err != nil {
				t.Fatal(err)
			}
			writeWorkingFile(t, repo, "shared.txt", "base\n")
			if action == "external edit" {
				writeWorkingFile(t, repo, "shared.txt", "outside\n")
				if s.FinishSession(session.SessionID).Success || s.CancelSession(session.SessionID, "restore").Success {
					t.Fatal("accepted edits made after the checkout")
				}
				return
			}
			if !s.RecoverSessions().Success {
				t.Fatal("failed to resume restore")
			}
			if action == "finish" {
				if r := s.FinishSession(session.SessionID); !r.Success || revParse(t, repo, "HEAD^{tree}") != session.Plan.Tree {
					t.Fatal(r)
				}
			} else if r := s.CancelSession(session.SessionID, "restore"); !r.Success || revParse(t, repo, "HEAD") != tip {
				t.Fatal(r)
			}
			if status := runGitOutput(t, repo, "status", "--porcelain"); status != "" {
				t.Fatal(status)
			}
		})
	}
}

func TestRestorePreservesLaterCaseRename(t *testing.T) {
	for _, name := range []string{"PUMP.ACD", "Pump.acd"} {
		t.Run(name, func(t *testing.T) {
			s, repo := newTestIntegrationService(t), newFeatureBranchRepo(t)
			commitFileAt(t, repo, "Pump.ACD", "source", "controller")
			selected := commitFileAt(t, repo, "notes.txt", "undo", "notes")
			runGitCmd(t, repo, "mv", "Pump.ACD", "temp.ACD")
			runGitCmd(t, repo, "mv", "temp.ACD", name)
			runGitCmd(t, repo, "commit", "-m", "change controller case")
			commitFileAt(t, repo, "PUMP.preview/rslogix5000content/Routine.xml", "unrelated", "later files")
			before := runGitOutput(t, repo, "ls-tree", "-r", "HEAD", "--", name, "PUMP.preview")
			if r := s.StartRestore(repo, selected); !r.Success {
				t.Fatal(r)
			}
			if r := s.FinishSession(s.GetProjectSession(repo).SessionID); !r.Success {
				t.Fatal(r)
			}
			if after := runGitOutput(t, repo, "ls-tree", "-r", "HEAD", "--", name, "PUMP.preview"); after != before ||
				runGitOutput(t, repo, "ls-tree", "HEAD", "--", "notes.txt") != "" {
				t.Fatal("restore changed unrelated files", after)
			}
		})
	}
}

func TestRestoreControllerAdditionPreservesLaterGeneratedPreview(t *testing.T) {
	s, repo := newTestIntegrationService(t), newFeatureBranchRepo(t)
	selected := commitFileAt(t, repo, "Pump.ACD", "source", "add controller")
	commitFileAt(t, repo, "Pump.preview/RSLogix5000Content/Routine.xml", "generated", "generate preview")
	commitFileAt(t, repo, "Pump.preview/notes.txt", "keep", "project notes")
	preview := revParse(t, repo, "HEAD:Pump.preview")
	if r := s.StartRestore(repo, selected); !r.Success {
		t.Fatal(r)
	}
	if r := s.FinishSession(s.GetProjectSession(repo).SessionID); !r.Success {
		t.Fatal(r)
	}
	if runGitOutput(t, repo, "ls-tree", "HEAD", "--", "Pump.ACD") != "" || revParse(t, repo, "HEAD:Pump.preview") != preview {
		t.Fatal("undoing the controller addition must preserve the later preview and notes")
	}
}

func TestRestoreFirstSave(t *testing.T) {
	s, repo := newTestIntegrationService(t), newFeatureBranchRepo(t)
	root := strings.TrimSpace(runGitOutput(t, repo, "rev-list", "--max-parents=0", "HEAD"))
	if r := s.StartRestore(repo, root); !r.Success {
		t.Fatal(r)
	}
	if r := s.FinishSession(s.GetProjectSession(repo).SessionID); !r.Success {
		t.Fatal(r)
	}
	if runGitOutput(t, repo, "ls-files") != "" {
		t.Fatal("first save did not restore an empty project")
	}
}

func TestRestoreInterruptedApply(t *testing.T) {
	for _, stop := range []string{"before checkout", "after checkout", "external edit", "after save",
		"before cancel", "during cancel", "edit during cancel", "after cancel", "edit after cancel"} {
		t.Run(stop, func(t *testing.T) {
			s, repo := newTestIntegrationService(t), newFeatureBranchRepo(t)
			writeWorkingFile(t, repo, "added.txt", "added\n")
			runGitCmd(t, repo, "add", "--", "added.txt")
			tip := commitFileAt(t, repo, "shared.txt", "selected\n", "selected")
			if result := s.StartRestore(repo, tip); !result.Success {
				t.Fatal(result)
			}
			id := s.GetProjectSession(repo).SessionID
			record, err := s.store.load(id)
			if err != nil {
				t.Fatal(err)
			}
			record.PreparedTree = record.Plan.Tree
			record.PreparedIndex = reviewIndexDigest(s.git, repo)
			record.PreparedFiles, err = pendingReviewFiles(s.git, repo, record.PreparedTree)
			if err != nil {
				t.Fatal(err)
			}
			record.State = integrationStateApplying
			if err := s.store.save(record); err != nil {
				t.Fatal(err)
			}
			if stop != "before checkout" {
				if err := s.applyReviewTree(record, record.PreparedTree); err != nil {
					t.Fatal(err)
				}
			}
			if stop == "after save" || strings.HasSuffix(stop, "cancel") {
				record.PreparedIndex, record.PreparedFiles = "", nil
				record.Review.Revision, err = reviewRevision(s.git, repo)
				if err != nil {
					t.Fatal(err)
				}
				if strings.HasSuffix(stop, "cancel") {
					if err := s.beginCheckoutCancellation(&record); err != nil {
						t.Fatal(err)
					}
					switch stop {
					case "before cancel":
					case "during cancel", "edit during cancel":
						// The addition is back on disk but still absent from the
						// index. The other file has not been restored yet.
						writeWorkingFile(t, repo, "added.txt", "added\n")
					default:
						if err := s.applyReviewTree(record, record.SourceOID); err != nil {
							t.Fatal(err)
						}
					}
				} else if err := s.savePreparedReview(&record); err != nil {
					t.Fatal(err)
				}
			}
			if stop == "external edit" || strings.HasPrefix(stop, "edit ") {
				writeWorkingFile(t, repo, "shared.txt", "other\n")
			}
			restarted := NewIntegrationSessionService(NewGitService())
			restarted.store = s.store
			if result := restarted.RecoverSessions(); !result.Success {
				t.Fatal(result)
			}
			snap := restarted.GetProjectSession(repo)
			if stop == "after save" {
				if snap.SessionID != "" || revParse(t, repo, "HEAD^") != tip || restarted.FinishSession(id).Success {
					t.Fatal("already saved restore remained open")
				}
				return
			}
			if stop == "after cancel" {
				if snap.CancelAction != "ended" || snap.CanFinish || !restarted.CancelSession(id, "ended").Success || restarted.GetProjectSession(repo).BlocksSave {
					t.Fatal("original files still blocked after cancellation", snap)
				}
				return
			}
			if snap.CanShare || snap.CanChoose || restarted.CancelSession(id, "draft").Success || restarted.CancelSession(id, "ended").Success {
				t.Fatal("allowed dropping an interrupted checkout")
			}
			if stop == "external edit" || strings.HasPrefix(stop, "edit ") {
				if snap.CanFinish || restarted.CancelSession(id, "restore").Success || restarted.FinishSession(id).Success {
					t.Fatal("allowed saving over an outside edit")
				}
				if data, err := os.ReadFile(filepath.Join(repo, "shared.txt")); err != nil || string(data) != "other\n" {
					t.Fatal("lost edit")
				}
				return
			}
			cancelling := strings.HasSuffix(stop, "cancel")
			if snap.CanFinish == cancelling || snap.CancelAction != "restore" || snap.Review == nil || snap.Review.RestoreOnly != cancelling {
				t.Fatal(snap)
			}
			if cancelling && restarted.FinishSession(id).Success {
				t.Fatal("saved after cancellation started")
			}
			if r := restarted.CancelSession(id, "restore"); !r.Success || revParse(t, repo, "HEAD") != tip || runGitOutput(t, repo, "status", "--porcelain") != "" {
				t.Fatal("could not restore original checkout", r)
			}
		})
	}
}

func TestReviewRechecksWorkingCopyAfterReservation(t *testing.T) {
	for _, kind := range []string{"restore", "sync"} {
		t.Run(kind, func(t *testing.T) {
			var s *IntegrationSessionService
			var repo, id string
			var choices []string
			if kind == "restore" {
				s, repo = newTestIntegrationService(t), newFeatureBranchRepo(t)
				tip := commitFileAt(t, repo, "shared.txt", "selected\n", "selected")
				if result := s.StartRestore(repo, tip); !result.Success {
					t.Fatal(result)
				}
				id = s.GetProjectSession(repo).SessionID
			} else {
				service, f, session := pausedSync(t)
				s, repo, id = service, f.local, session.SessionID
				if r := s.SaveSessionChoice(id, session.Review.Revision, "shared.txt", "incoming", ""); !r.Success {
					t.Fatal(r)
				}
				choices = []string{"incoming"}
			}
			held, release, err := s.lockSession(id, false)
			if err != nil {
				t.Fatal(err)
			}
			defer release()
			original := repo + "-original"
			if err := os.Rename(repo, original); err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { os.RemoveAll(original) })
			if err := os.CopyFS(repo, os.DirFS(original)); err != nil {
				t.Fatal(err)
			}
			if result := s.finishLocked(held, choices); result.Success || result.Error != reviewChanged || revParse(t, repo, "HEAD") != held.SourceOID || runGitOutput(t, repo, "status", "--porcelain") != "" {
				t.Fatalf("replacement accepted reserved review: %+v", result)
			}
		})
	}
}
