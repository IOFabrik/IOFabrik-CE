package services

import (
	"os"
	"path/filepath"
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
	service := newTestIntegrationService(t)
	if review := service.PrepareLocalMergeReview(repo, "work", ""); review.ID != "" {
		t.Fatal("blank target accepted")
	}
	review := service.PrepareLocalMergeReview(repo, "work", "destination")
	if result := service.ApplyLocalMergeReview(repo, review.ID, nil); result.State != "applied" {
		t.Fatal(result)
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
			service := newTestIntegrationService(t)
			review := service.PrepareLocalMergeReview(repo, "work", "destination")
			if review.Status.State != "ready" {
				t.Fatal(review.Status)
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
			result := service.ApplyLocalMergeReview(repo, review.ID, nil)
			// A local squash neither publishes nor follows changed default settings.
			if (result.State == "applied") != (change == "default" || change == "route") {
				t.Fatalf("unexpected result: %+v", result)
			}
			if localMergeHead(service.git, repo) != "refs/heads/work" {
				t.Fatal("review changed checkout")
			}
			if result.State == "applied" && revParse(t, repo, "destination") != result.ResultRevision {
				t.Fatal("merge was repointed")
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

func TestMergeReviewUsesBranchesWhenTagsShareTheirNames(t *testing.T) {
	repo := defaultBranchTestRepo(t, "destination", "work")
	runGitCmd(t, repo, "tag", "work")
	runGitCmd(t, repo, "checkout", "work")
	work := commitFileAt(t, repo, "work.txt", "work\n", "work")
	runGitCmd(t, repo, "tag", "destination", "refs/heads/destination")
	service := newTestIntegrationService(t)
	review := service.PrepareLocalMergeReview(repo, "work", "destination")
	if result := service.ApplyLocalMergeReview(repo, review.ID, nil); result.State != "applied" {
		t.Fatal(result)
	}
	if revParse(t, repo, "refs/heads/destination^{tree}") != revParse(t, repo, work+"^{tree}") ||
		revParse(t, repo, "refs/tags/destination") != review.TargetRevision {
		t.Fatal("merged a same-named tag instead of the reviewed branch")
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
