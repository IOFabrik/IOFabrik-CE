package services

import (
	"os"
	"path/filepath"
	"testing"
)

func TestReviewWorkflowsRestartAndResolveOnlyConflictingFiles(t *testing.T) {
	const controller = "Pump.ACD"
	const a = "Pump.preview/RSLogix5000Content/A.xml"
	const b = "Pump.preview/RSLogix5000Content/B.xml"
	const middle = "\n2\n3\n4\n5\n6\n7\n8\n"
	const edited = "edited in Studio 5000\n"
	// Both sides conflict on the controller and A. They change opposite ends of B.
	save := func(t *testing.T, repo, side, clean string) string {
		t.Helper()
		writeComparisonFile(t, repo, a, side)
		writeComparisonFile(t, repo, b, clean)
		runGitCmd(t, repo, "add", "--", a, b)
		return commitFileAt(t, repo, controller, side, side)
	}
	for _, workflow := range []string{"local merge", "sync", "restore"} {
		t.Run(workflow, func(t *testing.T) {
			s := newTestIntegrationService(t)
			const base = "base" + middle + "base\n"
			const current = "current" + middle + "base\n"
			const incoming = "base" + middle + "incoming\n"
			var repo, selected string
			target := "HEAD"
			switch workflow {
			case "local merge":
				repo, target = newFeatureBranchRepo(t), "main"
				save(t, repo, "base", base)
				runGitCmd(t, repo, "branch", "-f", target, "HEAD")
				runGitCmd(t, repo, "switch", target)
				save(t, repo, "current", current)
				runGitCmd(t, repo, "switch", "feature")
				save(t, repo, "incoming", incoming)
			case "sync":
				f := newDefaultSyncFixture(t, true)
				repo = f.local
				save(t, repo, "base", base)
				runGitCmd(t, repo, "push", "company", "release")
				runGitCmd(t, f.peer, "pull", "--ff-only")
				save(t, repo, "current", current)
				save(t, f.peer, "incoming", incoming)
				runGitCmd(t, f.peer, "push", "origin", "release")
			case "restore":
				// Undoing the selected save uses its parent as the incoming side.
				repo = newFeatureBranchRepo(t)
				save(t, repo, "incoming", incoming)
				selected = save(t, repo, "base", base)
				save(t, repo, "current", current)
			}

			choices := []LocalMergeChoice{{Path: controller, Side: "current"}, {Path: a, Side: "incoming"}}
			start := func() string {
				t.Helper()
				if workflow == "local merge" {
					review := s.PrepareLocalMergeReview(repo, "feature", target)
					if review.Status.State != "ready" || s.ApplyLocalMergeReview(repo, review.ID, nil).Reason != "choices_invalid" {
						t.Fatal("expected a fresh merge requiring choices", review.Status)
					}
					// Local Merge keeps the choices in the viewer until Apply.
					return review.ID
				}
				if workflow == "sync" {
					if r := NewProgressService(s).syncCurrentBranch(repo, "review"); r.Outcome != syncOutcomeNeedsDecisions {
						t.Fatal(r)
					}
				} else if r := s.StartRestore(repo, selected); !r.Success {
					t.Fatal(r)
				}
				snap := s.GetProjectSession(repo)
				if snap.Review == nil || snap.Outstanding != len(choices) || snap.CanFinish {
					t.Fatal("expected a fresh review with both choices cleared", snap)
				}
				for _, c := range choices {
					if r := s.SaveSessionChoice(snap.SessionID, snap.Review.Revision, c.Path, c.Side, ""); !r.Success {
						t.Fatal(r)
					}
				}
				return snap.SessionID
			}

			before, tip := revParse(t, repo, "HEAD"), revParse(t, repo, target)
			old := start()
			writeWorkingFile(t, repo, controller, edited)
			if workflow == "local merge" {
				if status := s.GetLocalMergeReviewStatus(repo, old); status.State != "stale" || status.Reason != "dirty" {
					t.Fatal("expected stale merge after edit", status)
				}
			} else if snap := s.GetProjectSession(repo); snap.SessionID != "" || snap.Error != "" || snap.BlocksSave || snap.Message != errDraftCleared.Error() {
				t.Fatal("edited draft did not release Save", snap)
			}
			if data, err := os.ReadFile(filepath.Join(repo, controller)); err != nil || string(data) != edited ||
				revParse(t, repo, "HEAD") != before || revParse(t, repo, target) != tip {
				t.Fatal("retiring the old review changed the project", err)
			}
			runGitCmd(t, repo, "commit", "-m", "save controller edit", "--", controller)
			wantController := revParse(t, repo, target+":"+controller)
			id := start()
			if id == old {
				t.Fatal("reused the retired review")
			}
			if workflow == "local merge" {
				if r := s.ApplyLocalMergeReview(repo, id, choices); r.State != "applied" {
					t.Fatal(r)
				}
			} else if r := s.FinishSession(id, "current", "incoming"); !r.Success {
				t.Fatal(r)
			}
			if revParse(t, repo, target+":"+controller) != wantController ||
				runGitOutput(t, repo, "show", target+":"+a) != "incoming" ||
				runGitOutput(t, repo, "show", target+":"+b) != "current"+middle+"incoming\n" {
				t.Fatal("choices changed the wrong file or lost part of Git's clean merge")
			}
		})
	}
}
