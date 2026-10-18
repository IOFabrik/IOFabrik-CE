package services

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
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
			if result.Success != (change == "default") {
				t.Fatalf("unexpected result: %+v", result)
			}
			if change == "default" {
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

func TestPreparedMergeKeepsDestinationAcrossDefaultChanges(t *testing.T) {
	repo := newFeatureBranchRepo(t)
	runGitCmd(t, repo, "branch", "next")
	commitFileAt(t, repo, "work.txt", "work\n", "work")
	service := newTestIntegrationService(t)
	first := service.prepareReadinessLegacy(repo, false)
	selectTestDefault(t, repo, "next")
	second := service.prepareReadinessLegacy(repo, false)
	if first.SessionID == "" || first.SessionID != second.SessionID || second.TargetBranch != "main" {
		t.Fatalf("review repointed: %+v %+v", first, second)
	}
	if result := service.FinishSession(first.SessionID); !result.Success {
		t.Fatal(result.Error)
	}
}

func TestMergeRejectsNewRemoteCommitsAfterReview(t *testing.T) {
	fixture := newPivotIntegrationFixture(t)
	git := NewGitService()
	commitFileAt(t, fixture.openProject, "feature.txt", "feature\n", "feature")
	if checked := git.CheckBranchConflicts(fixture.openProject, "main"); !checked.Success {
		t.Fatal(checked.Error)
	}
	before := revParse(t, fixture.openProject, "main")
	fixture.advanceDestination(t, "later.txt", "later\n")
	if result := git.StartMerge(fixture.openProject, "main"); result.Success {
		t.Fatal("accepted stale remote review")
	}
	if revParse(t, fixture.openProject, "main") != before || git.DetectRepo(fixture.openProject).Branch != "feature" {
		t.Fatal("stale review moved the destination or checkout")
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

func TestMergePublishesThroughPushRemoteWithoutAnUpstream(t *testing.T) {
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
			published, err := runGitAllowFail(t, fork, "rev-parse", "--verify", "refs/heads/destination")
			if err != nil || strings.TrimSpace(published) != revParse(t, repo, "HEAD") {
				t.Fatal("merge skipped the explicit publication route because no upstream was set")
			}
			if _, err := runGitAllowFail(t, origin, "show-ref", "--verify", "refs/heads/destination"); err == nil {
				t.Fatal("merge published to the incoming remote instead")
			}
		})
	}
}
