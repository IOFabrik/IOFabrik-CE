package services

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func selectTestDefault(t *testing.T, repo, branch string) {
	t.Helper()
	// Personal settings initialize ignore entries. Keep fixture bookkeeping out
	// of the unsaved-project scenarios exercised by these tests.
	exclude := trimOutput(NewCommandRunner().RunGit(repo, "rev-parse", "--git-path", "info/exclude").Stdout)
	if !filepath.IsAbs(exclude) {
		exclude = filepath.Join(repo, exclude)
	}
	file, err := os.OpenFile(exclude, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0600)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := file.WriteString("\n.gitignore\n"); err != nil {
		t.Fatal(err)
	}
	file.Close()
	settings := NewRepositorySettingsService()
	if result := settings.SetProjectDefaultBranch(repo, branch, testProjectDefaultOrigin(repo)); !result.Success {
		t.Fatalf("select default: %s", result.Error)
	}
}

func TestMergeDefaultSuggestionDoesNotInferNamesOrUpstream(t *testing.T) {
	repo := defaultBranchTestRepo(t, "release/2026", "master", "develop", "work")
	runGitCmd(t, repo, "checkout", "work")
	runGitCmd(t, repo, "config", "branch.work.merge", "refs/heads/master")
	git := NewGitService()
	if result := git.GetParentBranch(repo); result.Success || result.ParentBranch != "" {
		t.Fatalf("guessed default: %+v", result)
	}
	selectTestDefault(t, repo, "release/2026")
	if result := git.GetParentBranch(repo); !result.Success || result.ParentBranch != "release/2026" {
		t.Fatalf("wrong suggestion: %+v", result)
	}
	runGitCmd(t, repo, "checkout", "main")
	if branch, _, ok := git.mergeTargetRef(repo); !ok || branch != "release/2026" {
		t.Fatalf("conventional decoy was treated as default: %s %v", branch, ok)
	}
	runGitCmd(t, repo, "checkout", "release/2026")
	if result := git.GetParentBranch(repo); result.Success {
		t.Fatal("suggested self-merge")
	}
}

func TestUnknownDefaultAllowsExplicitMerge(t *testing.T) {
	repo := defaultBranchTestRepo(t, "destination", "work")
	runGitCmd(t, repo, "checkout", "work")
	commitFileAt(t, repo, "work.txt", "work\n", "work")
	git := NewGitService()
	if result := git.CheckBranchConflicts(repo, ""); result.Success {
		t.Fatal("blank target accepted")
	}
	if result := git.CheckBranchConflicts(repo, "destination"); !result.Success {
		t.Fatal(result.Error)
	}
	if result := git.StartMergeWithOptions(repo, "destination", "work", MergeOptions{Squash: true}); !result.Success {
		t.Fatal(result.Error)
	}
	if result := git.CompleteMerge(repo, "merge work"); !result.Success {
		t.Fatal(result.Error)
	}
	assertProjectDefault(t, NewRepositorySettingsService().GetProjectDefaultBranch(repo), "", ProjectDefaultSourceNone)
}

func TestMergeReviewSurvivesDefaultChangeAndRejectsStaleRefs(t *testing.T) {
	for _, change := range []string{"default", "source", "destination", "deleted", "route"} {
		t.Run(change, func(t *testing.T) {
			repo := defaultBranchTestRepo(t, "destination", "alternative", "work")
			runGitCmd(t, repo, "checkout", "work")
			commitFileAt(t, repo, "work.txt", "work\n", "work")
			selectTestDefault(t, repo, "destination")
			git := NewGitService()
			if result := git.CheckBranchConflicts(repo, "destination"); !result.Success {
				t.Fatal(result.Error)
			}
			switch change {
			case "default":
				selectTestDefault(t, repo, "alternative")
			case "source":
				commitFileAt(t, repo, "later.txt", "later\n", "later")
			case "destination":
				runGitCmd(t, repo, "branch", "-f", "destination", "work")
			case "deleted":
				runGitCmd(t, repo, "branch", "-D", "destination")
			case "route":
				runGitCmd(t, repo, "config", "branch.destination.pushRemote", "another")
			}
			result := git.StartMergeWithOptions(repo, "destination", "work", MergeOptions{Squash: true})
			if result.Success != (change == "default" || change == "route") {
				t.Fatalf("unexpected result: %+v", result)
			}
			if change == "default" || change == "route" {
				if result := git.CompleteMerge(repo, "reviewed work"); !result.Success {
					t.Fatal(result.Error)
				}
				if git.DetectRepo(repo).Branch != "destination" {
					t.Fatal("merge was repointed")
				}
			} else if git.DetectRepo(repo).Branch != "work" {
				t.Fatal("stale review changed checkout")
			}
		})
	}
}

func TestMergeReviewUsesBranchesWhenTagsShareTheirNames(t *testing.T) {
	repo := defaultBranchTestRepo(t, "destination", "work")
	runGitCmd(t, repo, "tag", "work")
	runGitCmd(t, repo, "checkout", "work")
	work := commitFileAt(t, repo, "work.txt", "work\n", "work")
	runGitCmd(t, repo, "tag", "destination")
	git := NewGitService()
	if checked := git.CheckBranchConflicts(repo, "destination", "work"); !checked.Success {
		t.Fatal(checked.Error)
	}
	if started := git.StartMerge(repo, "destination", "work"); !started.Success {
		t.Fatal(started.Error)
	}
	if completed := git.CompleteMerge(repo, "merge reviewed work"); !completed.Success {
		t.Fatal(completed.Error)
	}
	if revParse(t, repo, "HEAD^2") != work {
		t.Fatal("merged the same-named tag instead of the reviewed branch")
	}
}

func TestLocalMergeNeverPublishesThroughPushRemote(t *testing.T) {
	for _, squash := range []bool{false, true} {
		t.Run(fmt.Sprint(squash), func(t *testing.T) {
			repo := defaultBranchTestRepo(t, "destination", "work")
			runGitCmd(t, repo, "checkout", "work")
			commitFileAt(t, repo, "work.txt", "work\n", "work")
			origin := filepath.Join(t.TempDir(), "origin.git")
			fork := filepath.Join(t.TempDir(), "fork.git")
			runGitCmd(t, repo, "init", "--bare", origin)
			runGitCmd(t, repo, "init", "--bare", fork)
			runGitCmd(t, repo, "remote", "add", "origin", origin)
			runGitCmd(t, repo, "remote", "add", "fork", fork)
			runGitCmd(t, repo, "config", "branch.destination.pushRemote", "fork")
			runGitCmd(t, repo, "config", "push.default", "current")
			git := NewGitService()
			if checked := git.CheckBranchConflicts(repo, "destination"); !checked.Success {
				t.Fatal(checked.Error)
			}
			if started := git.StartMergeWithOptions(repo, "destination", "work", MergeOptions{Squash: squash}); !started.Success {
				t.Fatal(started.Error)
			}
			if completed := git.CompleteMerge(repo, "merge reviewed work"); !completed.Success {
				t.Fatal(completed.Error)
			}
			if revParse(t, repo, "destination") == revParse(t, repo, "main") || runGitOutput(t, repo, "show", "HEAD:work.txt") != "work\n" {
				t.Fatal("merge did not keep the saved work on the local destination")
			}
			for _, remote := range []string{origin, fork} {
				if runGitOutput(t, remote, "for-each-ref", "refs/heads") != "" {
					t.Fatal("merge published a local branch")
				}
			}
		})
	}
}

func TestLocalMergeRejectsMissingOrAliasedLocalBranch(t *testing.T) {
	for _, change := range []string{"source", "target", "alias", "revision", "tag"} {
		t.Run(change, func(t *testing.T) {
			repo := defaultBranchTestRepo(t, "destination", "work")
			runGitCmd(t, repo, "checkout", "work")
			commitFileAt(t, repo, "work.txt", "work\n", "work")
			runGitCmd(t, repo, "remote", "add", "origin", filepath.Join(t.TempDir(), "unreachable"))
			runGitCmd(t, repo, "update-ref", "refs/remotes/origin/absent", "HEAD")
			target, source := "destination", "work"
			switch change {
			case "source":
				source = "absent"
			case "target":
				target = "absent"
			case "alias":
				runGitCmd(t, repo, "symbolic-ref", "refs/heads/alias", "refs/heads/destination")
				target = "alias"
			case "revision":
				source = "work~1"
			case "tag":
				runGitCmd(t, repo, "tag", "refs/heads/decoy", "work")
				source = "decoy"
			}
			git := NewGitService()
			if git.CheckBranchConflicts(repo, target, source).Success ||
				NewGitService().StartMerge(repo, target, source).Success ||
				git.DetectRepo(repo).Branch != "work" || git.localBranchExists(repo, "absent") {
				t.Fatal("merge used an unselected local branch or created a branch from a remote")
			}
		})
	}
}

func TestMergeReviewIgnoresSupersededBackendAnalysis(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the delayed Git fixture uses a POSIX shell")
	}
	for _, command := range []string{"merge-tree", "rev-parse"} {
		t.Run(command, func(t *testing.T) {
			repo := defaultBranchTestRepo(t, "selected", "feature")
			runGitCmd(t, repo, "checkout", "feature")
			commitFileAt(t, repo, "feature.txt", "feature\n", "feature")
			gate := t.TempDir()
			t.Setenv("MERGE_REVIEW_GATE", gate)
			t.Setenv("MERGE_REVIEW_COMMAND", command)
			t.Setenv("MERGE_REVIEW_GIT", GitPath())
			wrapper := filepath.Join(gate, "git")
			script := `#!/bin/sh
if [ "$1" = "$MERGE_REVIEW_COMMAND" ] && mkdir "$MERGE_REVIEW_GATE/first" 2>/dev/null; then
  touch "$MERGE_REVIEW_GATE/started"
  while [ ! -f "$MERGE_REVIEW_GATE/release" ]; do sleep 0.01; done
fi
exec "$MERGE_REVIEW_GIT" "$@"
`
			if err := os.WriteFile(wrapper, []byte(script), 0700); err != nil {
				t.Fatal(err)
			}
			resolveMu.Lock()
			resolvedGit = wrapper
			resolveMu.Unlock()
			t.Cleanup(RefreshCLIPaths)
			git := NewGitService()
			git.runner = git.runner.forGitOperation(false)
			older := make(chan BranchConflictCheckResult, 1)
			go func() { older <- git.CheckBranchConflicts(repo, "main") }()
			finished := false
			defer func() {
				os.WriteFile(filepath.Join(gate, "release"), nil, 0600)
				if !finished {
					select {
					case <-older:
					case <-time.After(5 * time.Second):
						t.Error("old analysis did not finish")
					}
				}
			}()
			deadline := time.Now().Add(5 * time.Second)
			for {
				if _, err := os.Stat(filepath.Join(gate, "started")); err == nil {
					break
				}
				if time.Now().After(deadline) {
					t.Fatal("first Git query did not start")
				}
				time.Sleep(10 * time.Millisecond)
			}
			if checked := git.CheckBranchConflicts(repo, "selected"); !checked.Success {
				t.Fatal(checked.Error)
			}
			if err := os.WriteFile(filepath.Join(gate, "release"), nil, 0600); err != nil {
				t.Fatal(err)
			}
			<-older
			finished = true
			if started := git.StartMerge(repo, "selected", "feature"); !started.Success {
				t.Fatalf("superseded analysis replaced the selected review: %s", started.Error)
			}
		})
	}
}
