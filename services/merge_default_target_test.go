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

func TestUnknownDefaultAllowsExplicitMergeButBlocksUpdate(t *testing.T) {
	repo := defaultBranchTestRepo(t, "destination", "work")
	runGitCmd(t, repo, "checkout", "work")
	commitFileAt(t, repo, "work.txt", "work\n", "work")
	git := NewGitService()
	if result := git.CheckBranchConflicts(repo, ""); result.Success {
		t.Fatal("blank target accepted")
	}
	service := newTestIntegrationService(t)
	if result := service.UpdateFeatureFromDestination(repo); result.Success || !strings.Contains(result.Error, "Repository Settings") {
		t.Fatalf("unknown update not blocked: %+v", result)
	}
	if sessions := service.ListSessions(repo); len(sessions) != 0 {
		t.Fatal("unknown default created a Save-blocking update")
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

func TestUpdateUsesLocalFallbackAndNextDefault(t *testing.T) {
	repo := newFeatureBranchRepo(t)
	runGitCmd(t, repo, "branch", "next")
	runGitCmd(t, repo, "checkout", "main")
	firstOID := commitFileAt(t, repo, "first.txt", "first\n", "first")
	runGitCmd(t, repo, "checkout", "next")
	nextOID := commitFileAt(t, repo, "next.txt", "next\n", "next")
	runGitCmd(t, repo, "checkout", "feature")
	service := newTestIntegrationService(t)
	result, first := runFeatureUpdate(t, service, repo)
	if !result.Success || first.DestinationOID != firstOID {
		t.Fatalf("first update: %+v %+v", result, first)
	}
	selectTestDefault(t, repo, "next")
	if got := service.GetSessionState(first.SessionID); got.TargetBranch != "main" || got.DestinationOID != firstOID {
		t.Fatalf("captured source changed: %+v", got)
	}
	result = service.UpdateFeatureFromDestination(repo)
	var second IntegrationSessionSnapshot
	for _, snapshot := range service.ListSessions(repo) {
		if snapshot.SessionID != first.SessionID {
			second = snapshot
		}
	}
	if !result.Success || second.TargetBranch != "next" || second.DestinationOID != nextOID {
		t.Fatalf("next update: %+v %+v", result, second)
	}
	if result := service.ShareSession(second.SessionID); result.Success {
		t.Fatal("local update published itself")
	}
}

func TestKnownGitHubDefaultCanBeFetchedBeforeLocalCommitsExist(t *testing.T) {
	fixture := newPivotIntegrationFixture(t)
	runGitCmd(t, fixture.sharedClone, "checkout", "-b", "release/2026")
	defaultOID := commitFileAt(t, fixture.sharedClone, "release.txt", "release\n", "release")
	runGitCmd(t, fixture.sharedClone, "push", "origin", "release/2026")
	repo := fixture.openProject
	runGitCmd(t, repo, "remote", "set-url", "origin", "https://github.com/factory/project.git")
	runGitCmd(t, repo, "config", "url."+fixture.remotePath+".insteadOf", "https://github.com/factory/project.git")
	fakeProjectDefault(t, "factory/project", "release/2026")
	identity := NewRepositorySettingsService().RefreshProjectDefaultBranch(repo)
	if identity.Identity != ProjectDefaultKnown || identity.HasLocalRef {
		t.Fatalf("identity: %+v", identity)
	}
	if suggested := NewGitService().GetParentBranch(repo); suggested.ParentBranch != "release/2026" {
		t.Fatalf("suggestion: %+v", suggested)
	}
	service := newTestIntegrationService(t)
	result, snapshot := runFeatureUpdate(t, service, repo)
	if !result.Success || snapshot.TargetBranch != "release/2026" || snapshot.DestinationOID != defaultOID {
		t.Fatalf("fetch/update: %+v %+v", result, snapshot)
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

func TestUpdateConflictKeepsCapturedSourceAndSharingRoute(t *testing.T) {
	fixture := newPivotIntegrationFixture(t)
	repo := fixture.openProject
	commitFileAt(t, repo, "shared.txt", "feature\n", "feature")
	fixture.advanceDestination(t, "shared.txt", "incoming\n")
	runGitCmd(t, repo, "branch", "next")
	// Publication goes to a differently named branch; origin's default remains
	// the incoming Update source, independently of that route.
	fork := filepath.Join(t.TempDir(), "fork.git")
	runGitCmd(t, repo, "init", "--bare", fork)
	runGitCmd(t, repo, "remote", "add", "fork", fork)
	runGitCmd(t, repo, "push", "fork", "feature:published-work")
	runGitCmd(t, repo, "config", "branch.feature.remote", "fork")
	runGitCmd(t, repo, "config", "branch.feature.merge", "refs/heads/published-work")
	runGitCmd(t, repo, "config", "push.default", "upstream")
	service := newTestIntegrationService(t)
	result, first := runFeatureUpdate(t, service, repo)
	if !result.Success || first.State != integrationStateNeedsDecisions {
		t.Fatalf("start: %+v %+v", result, first)
	}
	selectTestDefault(t, repo, "next")
	runGitCmd(t, repo, "config", "branch.feature.merge", "refs/heads/other")
	if result := service.UpdateFeatureFromDestination(repo); !result.Success {
		t.Fatal(result.Error)
	}
	if current := service.GetSessionState(first.SessionID); current.TargetBranch != "main" {
		t.Fatalf("repointed: %+v", current)
	}
	if result := service.ResolveSessionConflictWithSide(first.SessionID, "shared.txt", integrationSideTheirs); !result.Success {
		t.Fatal(result.Error)
	}
	if result := service.ShareSession(first.SessionID); !result.Success {
		t.Fatal(result.Error)
	}
	if revParse(t, fork, "refs/heads/published-work") != revParse(t, repo, "HEAD") {
		t.Fatal("shared to the default instead of the captured destination")
	}
}

func TestUpdateOnlySharesToAResolvedPublicationRoute(t *testing.T) {
	for _, mode := range []string{"simple", "nothing", "upstream", "current", "local"} {
		t.Run(mode, func(t *testing.T) {
			fixture := newPivotIntegrationFixture(t)
			repo := fixture.openProject
			commitFileAt(t, repo, "feature.txt", "feature\n", "feature")
			before := revParse(t, fixture.remotePath, "refs/heads/main")
			runGitCmd(t, repo, "config", "branch.feature.remote", "origin")
			runGitCmd(t, repo, "config", "branch.feature.merge", "refs/heads/main")
			if mode == "local" {
				runGitCmd(t, repo, "config", "branch.feature.remote", ".")
				runGitCmd(t, repo, "config", "push.default", "upstream")
			} else {
				runGitCmd(t, repo, "config", "push.default", mode)
			}
			service := newTestIntegrationService(t)
			result, snapshot := runFeatureUpdate(t, service, repo)
			if !result.Success {
				t.Fatal(result.Error)
			}
			share := service.ShareSession(snapshot.SessionID)
			if mode == "upstream" || mode == "current" {
				if !share.Success {
					t.Fatal(share.Error)
				}
				branch := "main"
				if mode == "current" {
					branch = "feature"
				}
				if revParse(t, fixture.remotePath, "refs/heads/"+branch) != revParse(t, repo, "feature") {
					t.Fatal("did not share to the configured publication destination")
				}
			} else if share.Success || revParse(t, fixture.remotePath, "refs/heads/main") != before || revParse(t, repo, "main") != before {
				t.Fatal("sharing used the upstream despite an unavailable publication route")
			}
		})
	}
}

func TestLocalUpdateCompletesWithoutLeavingASharingSession(t *testing.T) {
	for _, conflicts := range []bool{false, true} {
		t.Run(fmt.Sprint(conflicts), func(t *testing.T) {
			repo := newFeatureBranchRepo(t)
			if conflicts {
				commitFileAt(t, repo, "shared.txt", "feature\n", "feature")
			}
			runGitCmd(t, repo, "checkout", "main")
			incoming := commitFileAt(t, repo, "shared.txt", "incoming\n", "incoming")
			runGitCmd(t, repo, "checkout", "feature")
			service := newTestIntegrationService(t)
			result, snapshot := runFeatureUpdate(t, service, repo)
			if !result.Success {
				t.Fatal(result.Error)
			}
			if conflicts {
				if result := service.ResolveSessionConflictWithSide(snapshot.SessionID, "shared.txt", integrationSideTheirs); !result.Success {
					t.Fatal(result.Error)
				}
			}
			completed := service.GetSessionState(snapshot.SessionID)
			if completed.State != integrationStateCompleted || completed.Active {
				t.Fatalf("local update left an unusable sharing dialog: %+v", completed)
			}
			if _, active := service.currentSession(repositoryLockKey(service.git, repo)); active {
				t.Fatal("completed local update still blocks later operations")
			}
			if revParse(t, repo, "main") != incoming {
				t.Fatal("local update moved its incoming branch")
			}
		})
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

func TestUnpublishedUpdateHonorsExplicitPushRemote(t *testing.T) {
	fixture := newPivotIntegrationFixture(t)
	repo := fixture.openProject
	commitFileAt(t, repo, "feature.txt", "feature\n", "feature")
	fork := filepath.Join(t.TempDir(), "fork.git")
	runGitCmd(t, repo, "init", "--bare", fork)
	runGitCmd(t, repo, "remote", "add", "fork", fork)
	runGitCmd(t, repo, "config", "branch.feature.pushRemote", "fork")
	service := newTestIntegrationService(t)
	result, snapshot := runFeatureUpdate(t, service, repo)
	if !result.Success {
		t.Fatal(result.Error)
	}
	if result := service.ShareSession(snapshot.SessionID); !result.Success {
		t.Fatal(result.Error)
	}
	if revParse(t, fork, "refs/heads/feature") != revParse(t, repo, "feature") {
		t.Fatal("ignored the configured publication remote")
	}
	if _, err := runGitAllowFail(t, fixture.remotePath, "show-ref", "--verify", "refs/heads/feature"); err == nil {
		t.Fatal("published to the Update source instead of the selected remote")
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

func TestUpdatePublicationIsIndependentOfFetchMapping(t *testing.T) {
	for _, tc := range []struct {
		name, fetch, push, mode, destination string
		upstream                             bool
	}{
		{"narrow", "+refs/heads/main:refs/remotes/origin/main", "", "current", "feature", true},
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
			result, snapshot := runFeatureUpdate(t, service, repo)
			if !result.Success {
				t.Fatal(result.Error)
			}
			shared := service.ShareSession(snapshot.SessionID)
			if tc.destination == "" {
				if shared.Success || snapshot.State != integrationStateCompleted {
					t.Fatal("update invented a publication destination")
				}
			} else if !shared.Success || revParse(t, fixture.remotePath, "refs/heads/"+tc.destination) != revParse(t, repo, "feature") {
				t.Fatalf("update did not honor its publication destination: %+v", shared)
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

func TestUpdateMatchingPublicationUsesPushURL(t *testing.T) {
	fixture := newPivotIntegrationFixture(t)
	repo := fixture.openProject
	commitFileAt(t, repo, "feature.txt", "feature\n", "feature")
	fixture.advanceDestination(t, "incoming.txt", "incoming\n")
	fork := filepath.Join(t.TempDir(), "publish.git")
	runGitCmd(t, repo, "init", "--bare", fork)
	runGitCmd(t, repo, "push", fork, "feature")
	runGitCmd(t, repo, "remote", "set-url", "--push", "origin", fork)
	runGitCmd(t, repo, "config", "branch.feature.remote", "origin")
	runGitCmd(t, repo, "config", "branch.feature.merge", "refs/heads/feature")
	runGitCmd(t, repo, "config", "push.default", "matching")
	service := newTestIntegrationService(t)
	result, snapshot := runFeatureUpdate(t, service, repo)
	if !result.Success {
		t.Fatal(result.Error)
	}
	if shared := service.ShareSession(snapshot.SessionID); !shared.Success {
		t.Fatalf("matching publication was checked against the fetch URL: %s", shared.Error)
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
