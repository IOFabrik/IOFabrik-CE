package services

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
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

func TestMergePublicationWithNarrowFetchMapping(t *testing.T) {
	for _, squash := range []bool{false, true} {
		t.Run(fmt.Sprint(squash), func(t *testing.T) {
			fixture := newPivotIntegrationFixture(t)
			repo := fixture.openProject
			runGitCmd(t, repo, "branch", "destination", "main")
			runGitCmd(t, repo, "push", "origin", "destination")
			runGitCmd(t, repo, "config", "remote.origin.fetch", "+refs/heads/main:refs/remotes/origin/main")
			runGitCmd(t, repo, "config", "push.default", "current")
			commitFileAt(t, repo, "feature.txt", "feature\n", "feature")
			git := NewGitService()
			if checked := git.CheckBranchConflicts(repo, "destination"); !checked.Success {
				t.Fatal(checked.Error)
			}
			if started := git.StartMergeWithOptions(repo, "destination", "feature", MergeOptions{Squash: squash}); !started.Success {
				t.Fatal(started.Error)
			}
			if completed := git.CompleteMerge(repo, "merge reviewed work"); !completed.Success {
				t.Fatal(completed.Error)
			}
			if revParse(t, fixture.remotePath, "refs/heads/destination") != revParse(t, repo, "HEAD") {
				t.Fatal("merge skipped a valid push destination outside the fetch mapping")
			}
		})
	}
}

func TestBranchPublicationIsIndependentOfFetchMapping(t *testing.T) {
	for _, tc := range []struct {
		name, fetch, push, mode, destination string
		upstream                             bool
	}{
		{"narrow", "+refs/heads/main:refs/remotes/origin/main", "", "current", "feature", true},
		{"narrow simple", "+refs/heads/main:refs/remotes/origin/main", "", "simple", "feature", true},
		{"narrow upstream", "+refs/heads/main:refs/remotes/origin/main", "", "upstream", "feature", true},
		{"unpublished simple", "+refs/heads/main:refs/remotes/origin/main", "", "simple", "", false},
		{"remapped", "+refs/heads/*:refs/remotes/origin/cache/*", "", "simple", "feature", true},
		{"explicit", "+refs/heads/main:refs/remotes/origin/main", "refs/heads/feature:refs/heads/published-work", "nothing", "published-work", true},
		{"unpublished explicit", "+refs/heads/main:refs/remotes/origin/main", "refs/heads/feature:refs/heads/published-work", "nothing", "published-work", false},
		{"unmatched", "+refs/heads/main:refs/remotes/origin/main", "refs/heads/main:refs/heads/main", "current", "", true},
		{"unpublished matching", "+refs/heads/main:refs/remotes/origin/main", "", "matching", "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fixture := newPivotIntegrationFixture(t)
			repo := fixture.openProject
			commitFileAt(t, repo, "feature.txt", "feature\n", "feature")
			runGitCmd(t, repo, "config", "remote.origin.fetch", tc.fetch)
			runGitCmd(t, repo, "config", "push.default", tc.mode)
			if tc.push != "" {
				runGitCmd(t, repo, "config", "remote.origin.push", tc.push)
			}
			if tc.upstream {
				runGitCmd(t, repo, "config", "branch.feature.remote", "origin")
				runGitCmd(t, repo, "config", "branch.feature.merge", "refs/heads/feature")
			}
			service := newTestIntegrationService(t)
			remote, ref := resolveBranchPushTarget(service.git, repo, "refs/heads/feature")
			if tc.destination == "" {
				if remote != "" || ref != "" {
					t.Fatal("invented a publication destination")
				}
				return
			}
			if remote != "origin" || ref != "refs/heads/"+tc.destination {
				t.Fatalf("wrong publication destination: %q %q", remote, ref)
			}
			shared := service.git.RunGit(repo, "push", remote, "refs/heads/feature:"+ref)
			if !shared.Success || revParse(t, fixture.remotePath, ref) != revParse(t, repo, "feature") {
				t.Fatalf("did not honor the publication destination: %+v", shared)
			}
		})
	}
}

func TestMergeReviewRejectsChangedAutomaticPublication(t *testing.T) {
	fixture := newPivotIntegrationFixture(t)
	repo := fixture.openProject
	runGitCmd(t, repo, "branch", "destination", "main")
	commitFileAt(t, repo, "feature.txt", "feature\n", "feature")
	git := NewGitService()
	if checked := git.CheckBranchConflicts(repo, "destination"); !checked.Success {
		t.Fatal(checked.Error)
	}
	runGitCmd(t, repo, "config", "push.autoSetupRemote", "true")
	if started := git.StartMerge(repo, "destination", "feature"); started.Success {
		t.Fatal("review accepted a changed automatic publication policy")
	}
	if git.DetectRepo(repo).Branch != "feature" {
		t.Fatal("publication policy change moved the checkout")
	}
}

func TestMatchingPublicationUsesPushURL(t *testing.T) {
	fixture := newPivotIntegrationFixture(t)
	repo := fixture.openProject
	commitFileAt(t, repo, "feature.txt", "feature\n", "feature")
	fixture.advanceDestination(t, "incoming.txt", "incoming\n")
	fork := filepath.Join(t.TempDir(), "publish.git")
	runGitCmd(t, repo, "init", "--bare", fork)
	runGitCmd(t, repo, "push", fork, "feature")
	commitFileAt(t, repo, "next.txt", "next saved work\n", "next saved work")
	runGitCmd(t, repo, "remote", "set-url", "--push", "origin", fork)
	runGitCmd(t, repo, "config", "branch.feature.remote", "origin")
	runGitCmd(t, repo, "config", "branch.feature.merge", "refs/heads/feature")
	runGitCmd(t, repo, "config", "push.default", "matching")
	service := newTestIntegrationService(t)
	remote, ref := resolveBranchPushTarget(service.git, repo, "refs/heads/feature")
	if remote != "origin" || ref != "refs/heads/feature" {
		t.Fatalf("matching publication was checked against the fetch URL: %q %q", remote, ref)
	}
	if shared := service.git.RunGit(repo, "push", remote, "refs/heads/feature:"+ref); !shared.Success {
		t.Fatal(shared.Error)
	}
	if revParse(t, fork, "refs/heads/feature") != revParse(t, repo, "feature") {
		t.Fatal("push URL did not receive the updated work")
	}
	if _, err := runGitAllowFail(t, fixture.remotePath, "show-ref", "--verify", "refs/heads/feature"); err == nil {
		t.Fatal("published to the fetch URL")
	}
}

func TestMergeReviewIgnoresSupersededBackendAnalysis(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the delayed Git fixture uses a POSIX shell")
	}
	for _, command := range []string{"fetch", "rev-parse"} {
		t.Run(command, func(t *testing.T) {
			fixture := newPivotIntegrationFixture(t)
			repo := fixture.openProject
			runGitCmd(t, repo, "branch", "selected", "main")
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
