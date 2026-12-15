package services

import (
	"os"
	"path/filepath"
	"testing"
)

func recoveryGit(t *testing.T) *GitService {
	t.Helper()
	s := newTestIntegrationService(t)
	s.GuardProjectWrites(NewFileSystemService(), NewPreviewGenerationService(), NewLFSService(), NewRepositorySettingsService())
	return s.target
}

func TestLocalRecoveryReopensExactChoices(t *testing.T) {
	for _, tc := range []struct {
		kind, side string
		cancel     bool
	}{
		{"merge", "incoming", false}, {"squash", "incoming", true}, {"restore", "incoming", false}, {"restore", "current", false}, {"squash", "current", false}, {"restore", "incoming", true},
	} {
		t.Run(tc.kind+"-"+tc.side, func(t *testing.T) {
			repo := newFeatureBranchRepo(t)
			g := recoveryGit(t)
			var before, incoming string
			restore := tc.kind == "restore"
			if restore {
				incoming = commitFileAt(t, repo, "shared.txt", "middle\n", "middle")
				before = commitFileAt(t, repo, "shared.txt", "latest\n", "latest")
				if result := g.RevertCommit(repo, incoming); result.Success {
					t.Fatal(result)
				}
			} else {
				incoming = commitFileAt(t, repo, "shared.txt", "incoming\n", "incoming")
				runGitCmd(t, repo, "checkout", "main")
				before = commitFileAt(t, repo, "shared.txt", "latest\n", "latest")
				runGitCmd(t, repo, "checkout", "feature")
				if result := g.StartMergeWithOptions(repo, "main", "feature", MergeOptions{Squash: tc.kind == "squash"}); !result.Success {
					t.Fatal(result)
				}
			}
			g = recoveryGit(t)
			review := g.GetLocalRecovery(repo)
			if review.Error != "" || review.Restore != restore || len(review.Files) != 1 || review.Files[0].Current.Ref != before || review.Files[0].Incoming.State != "present" || review.Files[0].Base.State != "present" || review.Files[0].Merged != nil {
				t.Fatalf("invalid review: %+v", review)
			}
			if g.FinishLocalRecovery(repo, review.Token, review.Revision).Success {
				t.Fatal("finished before resolving")
			}
			if r := g.ResolveRecoveryFile(repo, review.Token, review.Revision, "shared.txt", tc.side); !r.Success {
				t.Fatal(r)
			}
			g = recoveryGit(t)
			next := g.GetLocalRecovery(repo)
			if next.Error != "" || len(next.Files) != 1 || next.Files[0].Choice != tc.side || next.Token != review.Token || next.Revision == review.Revision || g.CancelLocalRecovery(repo, review.Token, review.Revision).Success {
				t.Fatalf("staging was not preserved: %+v", next)
			}
			var result OperationResult
			if tc.cancel {
				result = g.CancelLocalRecovery(repo, next.Token, next.Revision)
			} else {
				result = g.FinishLocalRecovery(repo, next.Token, next.Revision)
			}
			if !result.Success || !g.GetLocalRecovery(repo).Ended || g.FinishLocalRecovery(repo, next.Token, next.Revision).Success {
				t.Fatalf("did not end exactly once: %+v, %+v", result, g.GetMergeState(repo))
			}
			want := "latest\n"
			if !tc.cancel && tc.side == "incoming" {
				want = "incoming\n"
				if restore {
					want = "base\n"
				}
				if revParse(t, repo, "HEAD^") != before {
					t.Fatal("unexpected parent")
				}
				if tc.kind == "merge" && revParse(t, repo, "HEAD^2") != incoming {
					t.Fatal("unexpected second parent")
				}
			} else if revParse(t, repo, "HEAD") != before {
				t.Fatal("changed the branch without a change to save")
			}
			if data, err := os.ReadFile(filepath.Join(repo, "shared.txt")); err != nil || string(data) != want {
				t.Fatalf("got %q, want %q (%v)", data, want, err)
			}
		})
	}
}

func TestLocalMergeCannotApplyDuringLinkedSync(t *testing.T) {
	s, f, session := pausedSync(t)
	linked := filepath.Join(t.TempDir(), "other")
	runGitCmd(t, f.local, "worktree", "add", "-b", "other", linked, "HEAD")
	runGitCmd(t, linked, "branch", "destination", "HEAD^")
	before, remote := revParse(t, linked, "destination"), revParse(t, f.remote, "release")
	review := s.PrepareLocalMergeReview(linked, "other", "destination")
	if review.Status.State != "ready" {
		t.Fatal(review.Status)
	}
	if r := s.ApplyLocalMergeReview(linked, review.ID, nil); r.Success || r.Reason != "operation_in_progress" || revParse(t, linked, "destination") != before {
		t.Fatal(r)
	}
	if r := s.CancelSession(session.SessionID, "draft"); !r.Success {
		t.Fatal(r)
	}
	if r := s.ApplyLocalMergeReview(linked, review.ID, nil); !r.Success || revParse(t, linked, "destination^") != before || revParse(t, f.remote, "release") != remote {
		t.Fatal(r)
	}
}

func TestLocalRecoveryProtectsChangesAcrossRestart(t *testing.T) {
	for _, change := range []string{"edit", "staged", "partial-choice"} {
		t.Run(change, func(t *testing.T) {
			repo := newFeatureBranchRepo(t)
			middle := commitFileAt(t, repo, "shared.txt", "middle\n", "middle")
			before := commitFileAt(t, repo, "shared.txt", "latest\n", "latest")
			g := recoveryGit(t)
			if g.RevertCommit(repo, middle).Success {
				t.Fatal("expected a restore conflict")
			}
			old := g.GetLocalRecovery(repo)
			if old.Error != "" {
				t.Fatal(old)
			}
			file, content := "shared.txt", "outside edit\n"
			if change == "staged" {
				file = "other.txt"
			}
			if change == "partial-choice" {
				content = "base\n"
			}
			if err := os.WriteFile(filepath.Join(repo, file), []byte(content), 0644); err != nil {
				t.Fatal(err)
			}
			if change == "staged" {
				runGitCmd(t, repo, "add", file)
			}
			g = recoveryGit(t)
			if g.CancelLocalRecovery(repo, old.Token, old.Revision).Success {
				t.Fatal("accepted a stale cancellation")
			}
			review := g.GetLocalRecovery(repo)
			if change == "partial-choice" {
				if review.Error != "" || !g.ResolveRecoveryFile(repo, review.Token, review.Revision, file, "incoming").Success {
					t.Fatal("could not resume between file replacement and staging", review)
				}
				return
			}
			if review.Error == "" || review.Ended || revParse(t, repo, "HEAD") != before || runGitOutput(t, repo, "ls-files", "-u") == "" {
				t.Fatal("adopted external edits", review)
			}
			if data, err := os.ReadFile(filepath.Join(repo, file)); err != nil || string(data) != content {
				t.Fatalf("outside edit changed: %q, %v", data, err)
			}
		})
	}
}
