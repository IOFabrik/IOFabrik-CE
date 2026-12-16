package services

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"iofabrik/internal/acdpair"
)

func recoveryGit(t *testing.T) *GitService {
	t.Helper()
	s := newTestIntegrationService(t)
	s.GuardProjectWrites(NewFileSystemService(), NewPreviewGenerationService(), NewLFSService(), NewRepositorySettingsService())
	return s.target
}

func startLocalRecoveryConflict(t *testing.T, kind string) (string, string, string) {
	t.Helper()
	repo := newFeatureBranchRepo(t)
	g := recoveryGit(t)
	var before, incoming string
	restore := kind == "restore"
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
		if result := g.StartMergeWithOptions(repo, "main", "feature", MergeOptions{Squash: kind == "squash"}); !result.Success {
			t.Fatal(result)
		}
	}
	return repo, before, incoming
}

func TestLocalRecoveryRejectsHookChangingChosenTree(t *testing.T) {
	for _, kind := range []string{"merge", "squash", "restore"} {
		t.Run(kind, func(t *testing.T) {
			repo, before, _ := startLocalRecoveryConflict(t, kind)
			g := recoveryGit(t)
			review := g.GetLocalRecovery(repo)
			if r := g.ResolveRecoveryFile(repo, review.Token, review.Revision, "shared.txt", "incoming"); !r.Success {
				t.Fatal(r)
			}
			review = g.GetLocalRecovery(repo)
			hook := filepath.Join(repo, ".git", "hooks", "pre-commit")
			if err := os.WriteFile(hook, []byte("#!/bin/sh\necho 'changed by hook' > shared.txt\ngit add shared.txt\n"), 0755); err != nil {
				t.Fatal(err)
			}
			result := g.FinishLocalRecovery(repo, review.Token, review.Revision)
			if result.Success || revParse(t, repo, "HEAD") != before || !g.GetMergeState(repo).AppOperation {
				t.Fatalf("hook changed the reviewed save: %+v", result)
			}
			if data, err := os.ReadFile(filepath.Join(repo, "shared.txt")); err != nil || string(data) != "changed by hook\n" {
				t.Fatalf("hook did not run or its edits were lost: %q, %v", data, err)
			}
		})
	}
}

func TestLocalRecoveryPreservesRestoreAfterHookRefusal(t *testing.T) {
	repo, before, _ := startLocalRecoveryConflict(t, "restore")
	g := recoveryGit(t)
	review := g.GetLocalRecovery(repo)
	if r := g.ResolveRecoveryFile(repo, review.Token, review.Revision, "shared.txt", "incoming"); !r.Success {
		t.Fatal(r)
	}
	review = g.GetLocalRecovery(repo)
	hook := filepath.Join(repo, ".git", "hooks", "pre-commit")
	if err := os.WriteFile(hook, []byte("#!/bin/sh\necho 'No changes allowed' >&2\nexit 1\n"), 0755); err != nil {
		t.Fatal(err)
	}
	result := g.FinishLocalRecovery(repo, review.Token, review.Revision)
	after := g.GetLocalRecovery(repo)
	if result.Success || revParse(t, repo, "HEAD") != before || after.Token != review.Token || after.Revision != review.Revision {
		t.Fatalf("hook refusal discarded the restore: %+v, %+v", result, after)
	}
}

func TestLocalRecoveryReopensExactChoices(t *testing.T) {
	for _, tc := range []struct {
		kind, side string
		cancel     bool
	}{
		{"merge", "incoming", false}, {"squash", "incoming", true}, {"squash", "incoming", false}, {"restore", "incoming", false}, {"restore", "current", false}, {"squash", "current", false}, {"restore", "incoming", true},
	} {
		t.Run(tc.kind+"-"+tc.side, func(t *testing.T) {
			repo, before, incoming := startLocalRecoveryConflict(t, tc.kind)
			restore := tc.kind == "restore"
			g := recoveryGit(t)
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
	if review.ID == "" || review.Status.State != "blocked" || review.Status.Reason != "operation_in_progress" {
		t.Fatal(review.Status)
	}
	if r := s.ApplyLocalMergeReview(linked, review.ID, nil); r.Success || r.Reason != "operation_in_progress" || revParse(t, linked, "destination") != before {
		t.Fatal(r)
	}
	if r := s.CancelSession(session.SessionID, "draft", ""); !r.Success {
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

func TestLocalRecoveryPreservesChosenModeWhenGitIgnoresFileMode(t *testing.T) {
	repo := newFeatureBranchRepo(t)
	runGitCmd(t, repo, "config", "core.filemode", "false")
	commitFileAt(t, repo, "shared.txt", "incoming\n", "incoming")
	runGitCmd(t, repo, "update-index", "--chmod=+x", "shared.txt")
	runGitCmd(t, repo, "commit", "-m", "make executable")
	runGitCmd(t, repo, "checkout", "main")
	commitFileAt(t, repo, "shared.txt", "current\n", "current")
	runGitCmd(t, repo, "checkout", "feature")
	g := recoveryGit(t)
	if r := g.StartMerge(repo, "main", "feature"); !r.Success {
		t.Fatal(r)
	}
	review := g.GetLocalRecovery(repo)
	if review.Error != "" || len(review.Files) != 1 || review.Files[0].Incoming.Mode != "100755" {
		t.Fatal(review)
	}
	if r := g.ResolveRecoveryFile(repo, review.Token, review.Revision, "shared.txt", "incoming"); !r.Success {
		t.Fatal(r)
	}
	if index := runGitOutput(t, repo, "ls-files", "--stage", "shared.txt"); !strings.HasPrefix(index, "100755 "+revParse(t, repo, "feature:shared.txt")+" 0") {
		t.Fatal(index)
	}
	if next := recoveryGit(t).GetLocalRecovery(repo); next.Error != "" || next.Files[0].Choice != "incoming" {
		t.Fatal(next)
	}
}

func TestLocalRecoveryCancelsUnsupportedSymlink(t *testing.T) {
	repo := newFeatureBranchRepo(t)
	link := filepath.Join(repo, "controller")
	save := func(value string) string {
		if err := os.Symlink(value, link); err != nil {
			t.Fatal(err)
		}
		runGitCmd(t, repo, "add", "controller")
		runGitCmd(t, repo, "commit", "-m", value)
		return revParse(t, repo, "HEAD")
	}
	save("original")
	if err := os.Remove(link); err != nil {
		t.Fatal(err)
	}
	middle := save("middle")
	if err := os.Remove(link); err != nil {
		t.Fatal(err)
	}
	before := save("latest")
	g := recoveryGit(t)
	if g.RevertCommit(repo, middle).Success {
		t.Fatal("expected a conflict")
	}
	review := recoveryGit(t).GetLocalRecovery(repo)
	if review.Error != "" || len(review.Files) != 1 || review.Files[0].Current.State != "unavailable" {
		t.Fatalf("missing cancel-only review: %+v", review)
	}
	if g.ResolveRecoveryFile(repo, review.Token, review.Revision, "controller", "incoming").Success {
		t.Fatal("accepted a symlink choice")
	}
	if r := g.CancelLocalRecovery(repo, review.Token, review.Revision); !r.Success {
		t.Fatal(r)
	}
	if target, err := os.Readlink(link); err != nil || target != "latest" || revParse(t, repo, "HEAD") != before {
		t.Fatal("did not preserve the link", target, err)
	}
}

func TestLocalRecoveryChecksLFSPayloadBeforeStaging(t *testing.T) {
	if !NewLFSService().IsLFSInstalled() {
		t.Skip("requires Git LFS")
	}
	repo := newFeatureBranchRepo(t)
	runGitCmd(t, repo, "lfs", "install", "--local")
	commitFileAt(t, repo, ".gitattributes", "*.bin filter=lfs diff=lfs merge=lfs -text\n", "track files")
	runGitCmd(t, repo, "branch", "-f", "main", "HEAD")
	const name = "panel.bin"
	const payload = "incoming payload\n"
	commitFileAt(t, repo, name, payload, "incoming")
	pointer := revParse(t, repo, "HEAD:"+name)
	runGitCmd(t, repo, "checkout", "main")
	commitFileAt(t, repo, name, "local payload\n", "local")
	runGitCmd(t, repo, "checkout", "feature")
	g := recoveryGit(t)
	if r := g.StartMerge(repo, "main", "feature"); !r.Success {
		t.Fatal(r)
	}
	digest := acdpair.HashBytes([]byte(payload)).SHA256
	object := filepath.Join(repo, ".git", "lfs", "objects", digest[:2], digest[2:4], digest)
	if err := os.Rename(object, object+".away"); err != nil {
		t.Fatal(err)
	}
	current, err := os.ReadFile(filepath.Join(repo, name))
	if err != nil {
		t.Fatal(err)
	}
	review := g.GetLocalRecovery(repo)
	if review.Error != "" || len(review.Files) != 1 || review.Files[0].Incoming.State != "unavailable" {
		t.Fatalf("expected missing local payload: %+v", review)
	}
	if g.ResolveRecoveryFile(repo, review.Token, review.Revision, name, "incoming").Success {
		t.Fatal("accepted missing payload")
	}
	if content, err := os.ReadFile(filepath.Join(repo, name)); err != nil || string(content) != string(current) {
		t.Fatal("changed the file")
	}
	if err := os.Rename(object+".away", object); err != nil {
		t.Fatal(err)
	}
	review = g.GetLocalRecovery(repo)
	if r := g.ResolveRecoveryFile(repo, review.Token, review.Revision, name, "incoming"); !r.Success {
		t.Fatal(r)
	}
	if content, err := os.ReadFile(filepath.Join(repo, name)); err != nil || string(content) != payload || revParse(t, repo, ":"+name) != pointer {
		t.Fatalf("checkout or staged pointer mismatch: %q, %v", content, err)
	}
	if next := recoveryGit(t).GetLocalRecovery(repo); next.Error != "" || next.Files[0].Choice != "incoming" {
		t.Fatal(next)
	}
}

func TestLocalRecoveryRestoreFollowsRename(t *testing.T) {
	repo := newFeatureBranchRepo(t)
	body := func(value string) string {
		return "first unchanged line\nset point: " + value + "\nlast unchanged line\n"
	}
	commitFileAt(t, repo, "old.txt", body("first"), "original")
	middle := commitFileAt(t, repo, "old.txt", body("middle"), "edit")
	runGitCmd(t, repo, "mv", "old.txt", "new.txt")
	before := commitFileAt(t, repo, "new.txt", body("last"), "rename and edit")
	g := recoveryGit(t)
	if g.RevertCommit(repo, middle).Success {
		t.Fatal("expected a restore conflict")
	}
	review := recoveryGit(t).GetLocalRecovery(repo)
	if review.Error != "" || len(review.Files) != 1 {
		t.Fatal(review)
	}
	file := review.Files[0]
	if file.Path != "new.txt" || file.Current.Path != "new.txt" || file.Base.Path != "old.txt" || file.Incoming.Path != "old.txt" || file.Incoming.State != "present" || file.Base.State != "present" {
		t.Fatalf("missing original version: %+v", file)
	}
	if r := g.ResolveRecoveryFile(repo, review.Token, review.Revision, file.Path, "incoming"); !r.Success {
		t.Fatal(r)
	}
	staged := g.GetLocalRecovery(repo)
	if r := g.FinishLocalRecovery(repo, staged.Token, staged.Revision); !r.Success || revParse(t, repo, "HEAD^") != before || runGitOutput(t, repo, "show", "HEAD:new.txt") != body("first") {
		t.Fatal(r)
	}
	if _, err := os.Lstat(filepath.Join(repo, "old.txt")); !os.IsNotExist(err) {
		t.Fatal("restored the old name")
	}
}

func TestLocalRecoveryChecksCleanFilterBeforeReplacing(t *testing.T) {
	if !NewLFSService().IsLFSInstalled() {
		t.Skip("requires Git LFS")
	}
	repo := newFeatureBranchRepo(t)
	runGitCmd(t, repo, "lfs", "install", "--local")
	commitFileAt(t, repo, ".gitattributes", "*.bin filter=lfs diff=lfs merge=lfs -text\n", "track files")
	runGitCmd(t, repo, "branch", "-f", "main", "HEAD")
	const name = "panel.bin"
	commitFileAt(t, repo, name, "stored with LFS\n", "incoming")
	runGitCmd(t, repo, "checkout", "main")
	commitFileAt(t, repo, ".gitattributes", "*.bin -filter -text\n", "stop tracking new files")
	commitFileAt(t, repo, name, "local bytes\n", "local")
	runGitCmd(t, repo, "checkout", "feature")
	g := recoveryGit(t)
	if r := g.StartMerge(repo, "main", "feature"); !r.Success {
		t.Fatal(r)
	}
	review := g.GetLocalRecovery(repo)
	if review.Error != "" || len(review.Files) != 1 {
		t.Fatal(review)
	}
	original, err := os.ReadFile(filepath.Join(repo, name))
	if err != nil {
		t.Fatal(err)
	}
	if r := g.ResolveRecoveryFile(repo, review.Token, review.Revision, name, "incoming"); r.Success {
		t.Fatal("unrepresentable LFS choice was staged")
	}
	if data, err := os.ReadFile(filepath.Join(repo, name)); err != nil || string(data) != string(original) {
		t.Fatal("replaced the file before checking the clean filter")
	}
	if r := g.CancelLocalRecovery(repo, review.Token, review.Revision); !r.Success {
		t.Fatal(r)
	}
}

func TestLocalRecoveryRechecksChoiceBeforeInstall(t *testing.T) {
	for _, scenario := range []string{"worktree", "index", "temporary"} {
		t.Run(scenario, func(t *testing.T) {
			repo := newFeatureBranchRepo(t)
			middle := commitFileAt(t, repo, "shared.txt", "middle\n", "middle")
			before := commitFileAt(t, repo, "shared.txt", "latest\n", "latest")
			g := recoveryGit(t)
			if g.RevertCommit(repo, middle).Success {
				t.Fatal("expected a restore conflict")
			}
			review := g.GetLocalRecovery(repo)
			if review.Error != "" {
				t.Fatal(review)
			}
			stages := runGitOutput(t, repo, "ls-files", "-u")
			original, err := os.ReadFile(filepath.Join(repo, "shared.txt"))
			if err != nil {
				t.Fatal(err)
			}
			// Git checks the candidate's bytes after reading the chosen version.
			// Use that point to simulate another application saving the file.
			filter := "cat; git ls-files --others --exclude-standard > .git/observed"
			switch scenario {
			case "worktree":
				filter += "; printf 'outside edit' > shared.txt"
			case "index":
				filter += "; git update-index --add --cacheinfo 100644," + revParse(t, repo, "HEAD:shared.txt") + ",shared.txt"
			}
			runGitCmd(t, repo, "config", "filter.race.clean", filter)
			if err := os.WriteFile(filepath.Join(repo, ".git", "info", "attributes"), []byte("shared.txt filter=race\n"), 0600); err != nil {
				t.Fatal(err)
			}
			result := g.ResolveRecoveryFile(repo, review.Token, review.Revision, "shared.txt", "incoming")
			observed, err := os.ReadFile(filepath.Join(repo, ".git", "observed"))
			if err != nil {
				t.Fatal("candidate was not checked", err)
			}
			if scenario == "temporary" {
				if !result.Success || len(observed) != 0 {
					t.Fatalf("interrupted write would leave untracked files %q: %+v", observed, result)
				}
				return
			}
			if result.Success || revParse(t, repo, "HEAD") != before {
				t.Fatal("accepted a stale decision", result)
			}
			want := string(original)
			if scenario == "worktree" {
				want = "outside edit"
				if runGitOutput(t, repo, "ls-files", "-u") != stages {
					t.Fatal("changed the original conflict stages")
				}
			} else if revParse(t, repo, ":shared.txt") != revParse(t, repo, "HEAD:shared.txt") {
				t.Fatal("overwrote the outside index change")
			}
			if data, err := os.ReadFile(filepath.Join(repo, "shared.txt")); err != nil || string(data) != want {
				t.Fatalf("overwrote the working file: %q, %v", data, err)
			}
		})
	}
}

func TestLocalRecoveryRejectsDetachedRestoreBeforeWriting(t *testing.T) {
	repo := newFeatureBranchRepo(t)
	middle := commitFileAt(t, repo, "shared.txt", "middle\n", "middle")
	before := commitFileAt(t, repo, "shared.txt", "latest\n", "latest")
	runGitCmd(t, repo, "checkout", "--detach")
	g := recoveryGit(t)
	if r := g.RevertCommit(repo, middle); r.Success || !strings.Contains(r.Error, "branch") {
		t.Fatal("expected a request to switch to a branch", r)
	}
	if g.GetMergeState(repo).InRevert || revParse(t, repo, "HEAD") != before || runGitOutput(t, repo, "status", "--porcelain") != "" {
		t.Fatal("started a restore that recovery cannot reopen")
	}
}

func TestLocalRecoveryLinkedWorktreeOnAnotherVolume(t *testing.T) {
	other := os.Getenv("IOFABRIK_TEST_OTHER_VOLUME")
	if other == "" {
		other = "/dev/shm"
	}
	parent, err := os.MkdirTemp(other, "iofabrik-recovery-test-")
	if err != nil {
		t.Skip("requires another writable volume")
	}
	t.Cleanup(func() { _ = os.RemoveAll(parent) })
	repo := newFeatureBranchRepo(t)
	middle := commitFileAt(t, repo, "shared.txt", "middle\n", "middle")
	before := commitFileAt(t, repo, "shared.txt", "latest\n", "latest")
	linked := filepath.Join(parent, "linked")
	runGitCmd(t, repo, "worktree", "add", "-b", "other", linked, "HEAD")
	g := recoveryGit(t)
	if g.RevertCommit(linked, middle).Success {
		t.Fatal("expected a restore conflict")
	}
	review := g.GetLocalRecovery(linked)
	if r := g.ResolveRecoveryFile(linked, review.Token, review.Revision, "shared.txt", "incoming"); !r.Success {
		t.Fatal(r)
	}
	if data, err := os.ReadFile(filepath.Join(linked, "shared.txt")); err != nil || string(data) != "base\n" {
		t.Fatal("wrong file in linked worktree", string(data), err)
	}
	if revParse(t, repo, "HEAD") != before || runGitOutput(t, repo, "status", "--porcelain") != "" {
		t.Fatal("changed the original working copy")
	}
}

func TestLocalRecoveryReservesWritesUntilRestoreEnds(t *testing.T) {
	for _, action := range []string{"discard all", "discard one", "direct abort"} {
		t.Run(action, func(t *testing.T) {
			repo := newFeatureBranchRepo(t)
			g := recoveryGit(t)
			writeActionFile(t, repo, "controller.bin", []byte("saved"))
			runGitCmd(t, repo, "add", "controller.bin")
			change := commitFileAt(t, repo, "shared.txt", "middle\n", "both files")
			commitFileAt(t, repo, "shared.txt", "latest\n", "later change")
			writeActionFile(t, repo, ".git/info/exclude", []byte(".gitignore\ncontroller.bin\n"))
			if g.RevertCommit(repo, change).Success {
				t.Fatal("expected a restore conflict")
			}
			review := g.GetLocalRecovery(repo)
			if review.Error != "" || !review.Restore || runGitOutput(t, repo, "ls-files", "controller.bin") != "" {
				t.Fatal("expected a staged deletion beside the conflict", review)
			}
			writeActionFile(t, repo, "controller.bin", []byte("outside work"))
			before := runGitOutput(t, repo, "ls-files", "--stage")
			var result OperationResult
			switch action {
			case "discard all":
				result = g.ResetHardHead(repo, true)
			case "discard one":
				result = g.DiscardFile(repo, "controller.bin", true)
			case "direct abort":
				result = g.AbortRevert(repo)
			}
			data, err := os.ReadFile(filepath.Join(repo, "controller.bin"))
			if result.Success || err != nil || string(data) != "outside work" || runGitOutput(t, repo, "ls-files", "--stage") != before {
				t.Fatal("ordinary action bypassed recovery", result, string(data), err)
			}
			if g.CancelLocalRecovery(repo, review.Token, review.Revision).Success {
				t.Fatal("cancel overwrote an ignored file")
			}
			if err := os.Remove(filepath.Join(repo, "controller.bin")); err != nil {
				t.Fatal(err)
			}
			if result := g.CancelLocalRecovery(repo, review.Token, review.Revision); !result.Success {
				t.Fatal("lost the authorized recovery route", result)
			}
		})
	}
}

func TestLocalRecoveryPreservesUnverifiedGitLock(t *testing.T) {
	repo := newFeatureBranchRepo(t)
	g := recoveryGit(t)
	change := commitFileAt(t, repo, "shared.txt", "middle\n", "both files")
	commitFileAt(t, repo, "shared.txt", "latest\n", "later change")
	if g.RevertCommit(repo, change).Success {
		t.Fatal("expected a restore conflict")
	}
	review := g.GetLocalRecovery(repo)
	lock := filepath.Join(repo, ".git", "index.lock")
	writeActionFile(t, repo, ".git/index.lock", []byte("another process"))
	state := g.GetMergeState(repo)
	if !state.HasLockFile || !state.AppOperation || !state.InRevert || state.StuckType != "locked" {
		t.Fatal("lock hid recovery ownership", state)
	}
	if g.RemoveAllStaleLocks(repo, true).Success || g.CancelLocalRecovery(repo, review.Token, review.Revision).Success {
		t.Fatal("removed a Git lock of unknown ownership")
	}
	if data, err := os.ReadFile(lock); err != nil || string(data) != "another process" {
		t.Fatal("unexpected lock change", err)
	}
	if err := os.Remove(lock); err != nil {
		t.Fatal(err)
	}
	if !g.CancelLocalRecovery(repo, review.Token, review.Revision).Success {
		t.Fatal("could not resume after the lock was released")
	}
}
