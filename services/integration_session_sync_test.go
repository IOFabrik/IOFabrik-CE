package services

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"iofabrik/internal/acdpair"
)

type defaultSyncFixture struct {
	local  string
	peer   string
	remote string
}

func newDefaultSyncFixture(t *testing.T, knownDefault bool) defaultSyncFixture {
	t.Helper()
	root := t.TempDir()
	remote := filepath.Join(root, "company.git")
	runGitCmd(t, root, "init", "--bare", "-b", "release", remote)

	local := createTestRepo(t)
	t.Cleanup(func() { os.RemoveAll(local) })
	runGitCmd(t, local, "config", "core.autocrlf", "false")
	commitFileAt(t, local, ".gitignore", ".iofabrik/local.json\n.iofabrik/personal-*.tmp\n", "ignore personal settings")
	commitFileAt(t, local, "shared.txt", "base\n", "base")
	runGitCmd(t, local, "branch", "-M", "release")
	runGitCmd(t, local, "remote", "add", "company", remote)
	runGitCmd(t, local, "push", "-u", "company", "HEAD:release")
	runGitCmd(t, local, "config", "push.default", "upstream")
	if knownDefault {
		if result := NewRepositorySettingsService().recordInitializedDefaultBranch(local, "release"); !result.Success {
			t.Fatal(result.Error)
		}
	}
	runGitCmd(t, local, "symbolic-ref", "refs/remotes/company/HEAD", "refs/remotes/company/release")

	peer := filepath.Join(root, "peer")
	runGitCmd(t, root, "clone", "-c", "core.autocrlf=false", remote, peer)
	runGitCmd(t, peer, "config", "user.name", "Peer User")
	runGitCmd(t, peer, "config", "user.email", "peer@example.com")

	return defaultSyncFixture{local: local, peer: peer, remote: remote}
}

func (f defaultSyncFixture) createConflict(t *testing.T) (localOID string, remoteOID string) {
	t.Helper()
	localOID = commitFileAt(t, f.local, "shared.txt", "current\n", "local change")
	remoteOID = commitFileAt(t, f.peer, "shared.txt", "incoming\n", "remote change")
	runGitCmd(t, f.peer, "push", "origin", "release")
	return localOID, remoteOID
}

func TestSyncReviewRequiresDecisions(t *testing.T) {
	for _, knownDefault := range []bool{false, true} {
		testProgressDefaultBranchSyncReturnsStructuredDecisionOutcome(t, knownDefault)
	}
}

func testProgressDefaultBranchSyncReturnsStructuredDecisionOutcome(t *testing.T, knownDefault bool) {
	service := newTestIntegrationService(t)
	fixture := newDefaultSyncFixture(t, knownDefault)
	_, remoteOID := fixture.createConflict(t)
	progress := NewProgressService(service)
	progress.SetRepoEventBus(NewRepoEventBus())

	result := progress.syncCurrentBranch(fixture.local, "default-sync-conflict")
	if result.Success || result.Outcome != syncOutcomeNeedsDecisions {
		t.Fatalf("expected structured needs-decisions outcome, got %+v", result)
	}
	sessions := service.ListSessions(fixture.local)
	if len(sessions) != 1 || sessions[0].State != integrationStateNeedsDecisions {
		t.Fatalf("expected one persisted conflict session, got %+v", sessions)
	}
	if got := strings.TrimSpace(runGitOutput(t, fixture.remote, "rev-parse", "refs/heads/release")); got != remoteOID {
		t.Fatalf("ProgressService pushed after conflict: remote=%s want=%s", got, remoteOID)
	}
}

func TestSyncWorkBranchConfirmation(t *testing.T) {
	s := newTestIntegrationService(t)
	f := newDefaultSyncFixture(t, true)
	runGitCmd(t, f.local, "checkout", "-b", "feature")
	preview := s.PrepareSync(f.local)
	if !preview.FirstPublish || !preview.RequiresConfirmation || preview.Branch != "feature" || preview.Destination != "company/feature" {
		t.Fatal(preview)
	}
	progress := NewProgressService(s)
	if progress.SyncWithProgress(f.local, "decline", preview.Revision, false).Success || runGitOutput(t, f.remote, "for-each-ref", "refs/heads/feature") != "" {
		t.Fatal("created a branch without confirmation")
	}
	if r := progress.SyncWithProgress(f.local, "confirm", preview.Revision, true); !r.Success {
		t.Fatal(r)
	}
	if preview := s.PrepareSync(f.local); preview.Error != "" || preview.RequiresConfirmation || preview.FirstPublish {
		t.Fatal(preview)
	}
}

func TestSyncConfirmationPinsDestination(t *testing.T) {
	s := newTestIntegrationService(t)
	f := newDefaultSyncFixture(t, true)
	other := filepath.Join(t.TempDir(), "other.git")
	runGitCmd(t, f.local, "clone", "--bare", f.remote, other)
	before := revParse(t, f.remote, "release")
	commitFileAt(t, f.local, "private.txt", "work", "local save")
	preview := s.PrepareSync(f.local)
	if preview.Error != "" || !preview.RequiresConfirmation {
		t.Fatal(preview)
	}
	runGitCmd(t, f.local, "remote", "set-url", "company", other)
	r := s.syncProject(f.local, preview.Revision, true, func(target syncTarget, args ...string) CommandResult {
		t.Fatalf("started transfer to a changed destination: %v", args)
		return CommandResult{}
	})
	if r.Success || revParse(t, f.remote, "release") != before || revParse(t, other, "release") != before {
		t.Fatal(r)
	}
}

func TestSyncConfirmationUsesProjectIdentity(t *testing.T) {
	service := newTestIntegrationService(t)
	fixture := newDefaultSyncFixture(t, false)
	settings := NewRepositorySettingsService()
	if !requiresSyncConfirmation(service.git, fixture.local, strings.TrimSpace(runGitOutput(t, fixture.local, "branch", "--show-current"))) {
		t.Fatal("unknown identity must require confirmation")
	}
	runGitCmd(t, fixture.local, "remote", "add", "origin", "https://github.com/factory/project.git")
	fakeProjectDefault(t, "factory/project", "release")
	assertProjectDefault(t, settings.RefreshProjectDefaultBranch(fixture.local), "release", ProjectDefaultSourceGitHub)
	// The upstream's HEAD is irrelevant to project identity.
	runGitCmd(t, fixture.local, "symbolic-ref", "--delete", "refs/remotes/company/HEAD")
	if !requiresSyncConfirmation(service.git, fixture.local, strings.TrimSpace(runGitOutput(t, fixture.local, "branch", "--show-current"))) {
		t.Fatal("GitHub default without remote HEAD must require confirmation")
	}
	fakeProjectDefaultUnavailable(t)
	settings.RefreshProjectDefaultBranch(fixture.local)
	if !requiresSyncConfirmation(service.git, fixture.local, strings.TrimSpace(runGitOutput(t, fixture.local, "branch", "--show-current"))) {
		t.Fatal("cached GitHub default must retain confirmation offline")
	}
	fakeProjectDefault(t, "factory/project", "Release/2026")
	settings.RefreshProjectDefaultBranch(fixture.local)
	if requiresSyncConfirmation(service.git, fixture.local, strings.TrimSpace(runGitOutput(t, fixture.local, "branch", "--show-current"))) {
		t.Fatal("known work branch must not be classified by its upstream's default")
	}
	// An identified default with no fetched commits is still known.
	runGitCmd(t, fixture.local, "branch", "-m", "Release/2026")
	if !requiresSyncConfirmation(service.git, fixture.local, strings.TrimSpace(runGitOutput(t, fixture.local, "branch", "--show-current"))) {
		t.Fatal("exact authoritative name must require confirmation")
	}
	runGitCmd(t, fixture.local, "branch", "-m", "release/2026")
	if requiresSyncConfirmation(service.git, fixture.local, strings.TrimSpace(runGitOutput(t, fixture.local, "branch", "--show-current"))) {
		t.Fatal("classification must preserve branch case")
	}
}

func TestSyncRejectsUnsupportedRoutes(t *testing.T) {
	for _, scenario := range []string{"split-remote", "push-url", "mapping", "relative", "mirror", "ambiguous-first", "extra-url", "matching", "untracked-mapping"} {
		t.Run(scenario, func(t *testing.T) {
			f := newDefaultSyncFixture(t, true)
			before := revParse(t, f.remote, "release")
			local := commitFileAt(t, f.local, "local", "mine", "work")
			other := filepath.Join(t.TempDir(), "other.git")
			runGitCmd(t, f.local, "clone", "--bare", f.remote, other)
			switch scenario {
			case "split-remote":
				runGitCmd(t, f.local, "remote", "add", "publish", other)
				runGitCmd(t, f.local, "config", "branch.release.pushRemote", "publish")
			case "push-url":
				runGitCmd(t, f.local, "remote", "set-url", "--push", "company", other)
			case "mapping", "untracked-mapping":
				if scenario == "untracked-mapping" {
					runGitCmd(t, f.local, "checkout", "-b", "new")
				}
				runGitCmd(t, f.local, "config", "remote.company.push", "refs/heads/release:refs/heads/release")
			case "relative":
				relative, err := filepath.Rel(f.local, f.remote)
				if err != nil {
					t.Fatal(err)
				}
				runGitCmd(t, f.local, "remote", "set-url", "company", relative)
			case "mirror":
				runGitCmd(t, f.local, "config", "remote.company.mirror", "true")
			case "ambiguous-first":
				runGitCmd(t, f.local, "remote", "add", "origin", other)
				runGitCmd(t, f.local, "checkout", "-b", "new")
			case "extra-url":
				runGitCmd(t, f.local, "remote", "set-url", "--add", "company", other)
			case "matching":
				runGitCmd(t, f.local, "config", "push.default", "matching")
			}
			s := newTestIntegrationService(t)
			if preview := s.PrepareSync(f.local); preview.Error == "" || preview.Revision != "" {
				t.Fatal(preview)
			}
			if r := NewProgressService(s).SyncWithProgress(f.local, "refuse", "", true); r.Success || revParse(t, f.local, "HEAD") != local ||
				revParse(t, f.remote, "release") != before || revParse(t, other, "release") != before || runGitOutput(t, f.remote, "for-each-ref", "refs/heads/new") != "" {
				t.Fatal(r)
			}
		})
	}
}

func TestSyncRefusesRewrittenHistory(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	before := revParse(t, f.local, "HEAD")
	runGitCmd(t, f.remote, "update-ref", "refs/heads/release", "release^")
	rewound := revParse(t, f.remote, "release")
	progress := NewProgressService(newTestIntegrationService(t))
	for range 2 {
		if r := progress.syncCurrentBranch(f.local, "rewrite"); r.Success || revParse(t, f.remote, "release") != rewound || revParse(t, f.local, "company/release") != before || revParse(t, f.local, "HEAD") != before {
			t.Fatal("rewritten branch accepted", r)
		}
	}
}

func TestUnknownSyncBlocksChangedRoutesAcrossDefaultChangeAndRestart(t *testing.T) {
	service := newTestIntegrationService(t)
	fixture := newDefaultSyncFixture(t, false)
	runGitCmd(t, fixture.local, "config", "remote.company.fetch", "+refs/heads/main:refs/remotes/company/main")
	_, remoteOID := fixture.createConflict(t)
	result := NewProgressService(service).syncCurrentBranch(fixture.local, "unknown-conflict")
	if result.Outcome != syncOutcomeNeedsDecisions {
		t.Fatalf("expected conflict review: %+v", result)
	}
	session := service.ListSessions(fixture.local)[0]
	if session.TargetBranch != "release" || session.Upstream != "company/release" {
		t.Fatalf("wrong pull branch %q, upstream %q", session.TargetBranch, session.Upstream)
	}
	sessionID := session.SessionID
	// Establish another default and change the live routing configuration while
	// reviewing. Neither may redirect the captured operation.
	runGitCmd(t, fixture.local, "branch", "main")
	if result := NewRepositorySettingsService().SetProjectDefaultBranch(fixture.local, "main", testProjectDefaultOrigin(fixture.local)); !result.Success {
		t.Fatal(result.Error)
	}
	runGitCmd(t, fixture.local, "config", "branch.release.merge", "refs/heads/decoy")
	runGitCmd(t, fixture.local, "config", "remote.company.push", "refs/heads/release:refs/heads/decoy")
	if result := service.RecoverSessions(); !result.Success {
		t.Fatal(result.Error)
	}
	if result := chooseAndFinishReview(t, service, sessionID, "shared.txt", "current"); !result.Success {
		t.Fatal(result.Error)
	}
	if got := revParse(t, fixture.remote, "release"); got != remoteOID {
		t.Fatal("resolution shared without confirmation")
	}
	for _, configuredUpstream := range []bool{true, false} {
		if !configuredUpstream {
			runGitCmd(t, fixture.local, "branch", "--unset-upstream")
		}
		if result := NewProgressService(service).syncCurrentBranch(fixture.local, "existing-review"); result.Success {
			t.Fatal("new Sync bypassed the pending explicit share after default/routing changed")
		}
		snap := service.GetProjectSession(fixture.local)
		if snap.CanShare || snap.CancelAction != "saved" || !strings.Contains(snap.Error, "Keep local") {
			t.Fatalf("offered sharing after the destination changed: %+v", snap)
		}
	}
	if result := service.ShareSession(sessionID); result.Success || !strings.Contains(result.Error, "Keep local") {
		t.Fatalf("shared with changed settings: %+v", result)
	}
	if got := revParse(t, fixture.remote, "release"); got != remoteOID {
		t.Fatal("changed settings moved the captured destination")
	}
	if service.git.RunGit(fixture.remote, "show-ref", "--verify", "refs/heads/decoy").Success {
		t.Fatal("share followed changed settings")
	}
}

func TestUnknownSyncPushFailureRetainsConflictFreeResult(t *testing.T) {
	service := newTestIntegrationService(t)
	fixture := newDefaultSyncFixture(t, false)
	commitFileAt(t, fixture.local, "local.txt", "local\n", "local change")
	commitFileAt(t, fixture.peer, "remote.txt", "remote\n", "remote change")
	runGitCmd(t, fixture.peer, "push", "origin", "release")
	plantFailingHooks(t, fixture.local, t.TempDir(), "pre-push")
	result := NewProgressService(service).syncCurrentBranch(fixture.local, "failed-push")
	if result.Success {
		t.Fatal("expected connection failure")
	}
	sessions := service.ListSessions(fixture.local)
	if len(sessions) != 1 || sessions[0].State != integrationStateUpdated {
		t.Fatalf("lost completed pull: %+v", sessions)
	}
	if result := service.RecoverSessions(); !result.Success {
		t.Fatal(result.Error)
	}
	if err := os.Remove(filepath.Join(fixture.local, ".git", "hooks", "pre-push")); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, fixture.local, "tag", "-a", "only-here", "-m", "private version")
	runGitCmd(t, fixture.local, "config", "push.followTags", "true")
	if result := service.ShareSession(sessions[0].SessionID); !result.Success {
		t.Fatal(result.Error)
	}
	if got := runGitOutput(t, fixture.remote, "tag", "--list"); got != "" {
		t.Fatalf("sharing the saved branch also published tags: %q", got)
	}
}

func TestUnknownSyncWithoutUpstreamPublishesSameBranch(t *testing.T) {
	service := newTestIntegrationService(t)
	fixture := newDefaultSyncFixture(t, false)
	release := revParse(t, fixture.remote, "refs/heads/release")
	runGitCmd(t, fixture.local, "checkout", "-b", "feature/new")
	commitFileAt(t, fixture.local, "new.txt", "new\n", "new branch")
	result := NewProgressService(service).syncCurrentBranch(fixture.local, "first-publication")
	if !result.Success {
		t.Fatalf("publication failed: %+v", result)
	}
	if got := revParse(t, fixture.remote, "refs/heads/feature/new"); got != revParse(t, fixture.local, "HEAD") {
		t.Fatal("no-upstream publication changed destination")
	}
	if revParse(t, fixture.remote, "refs/heads/release") != release {
		t.Fatal("first publication updated release")
	}
	if got := strings.TrimSpace(runGitOutput(t, fixture.local, "config", "--get", "branch.feature/new.merge")); got != "refs/heads/feature/new" {
		t.Fatalf("first publication set the wrong upstream: %q", got)
	}
	if len(service.ListSessions(fixture.local)) != 0 {
		t.Fatal("publication without pull left a recovery session")
	}
}

func TestSyncPublishedBranchInShallowClone(t *testing.T) {
	fixture := newDefaultSyncFixture(t, true)
	local := filepath.Join(t.TempDir(), "shallow")
	runGitCmd(t, filepath.Dir(local), "clone", "--no-local", "--depth=1", fixture.remote, local)
	runGitCmd(t, local, "config", "user.name", "Local User")
	runGitCmd(t, local, "config", "user.email", "local@example.com")
	runGitCmd(t, local, "config", "push.default", "simple")
	selectTestDefault(t, local, "release")
	main := revParse(t, local, "HEAD")
	runGitCmd(t, local, "checkout", "-b", "feature/pump")
	published := commitFileAt(t, local, "local.txt", "local\n", "local change")
	progress := NewProgressService(newTestIntegrationService(t))
	if result := progress.syncCurrentBranch(local, "publish"); !result.Success {
		t.Fatalf("first Sync failed: %+v", result)
	}
	if got := revParse(t, fixture.remote, "refs/heads/feature/pump"); got != published {
		t.Fatalf("published %s, want %s", got, published)
	}

	// Git push does not update a remote-tracking ref outside a narrow clone mapping.
	for _, step := range []string{"new", "updated"} {
		if step == "updated" {
			published = commitFileAt(t, local, "next.txt", "next", "update")
			if r := progress.syncCurrentBranch(local, "update"); !r.Success {
				t.Fatal(r)
			}
		}
		if revParse(t, local, "refs/remotes/origin/feature/pump") != published {
			t.Fatal("lost published tip", step)
		}
		before := revParse(t, local, "HEAD^")
		runGitCmd(t, fixture.remote, "update-ref", "refs/heads/feature/pump", before, published)
		if r := progress.syncCurrentBranch(local, "rewind"); r.Success || revParse(t, fixture.remote, "refs/heads/feature/pump") != before {
			t.Fatal("silently republished a rewound branch", step, r)
		}
		runGitCmd(t, fixture.remote, "update-ref", "refs/heads/feature/pump", published, before)
	}

	peer := fixture.peer
	runGitCmd(t, peer, "fetch", "origin")
	runGitCmd(t, peer, "checkout", "-b", "feature/pump", "origin/feature/pump")
	incoming := commitFileAt(t, peer, "incoming.txt", "incoming\n", "peer change")
	runGitCmd(t, peer, "push", "origin", "feature/pump")
	if result := progress.syncCurrentBranch(local, "pull-incoming"); !result.Success {
		t.Fatalf("second Sync failed: %+v", result)
	}
	if got := revParse(t, local, "HEAD"); got != incoming {
		t.Fatalf("second Sync left HEAD at %s, want %s", got, incoming)
	}
	if got := revParse(t, fixture.remote, "refs/heads/release"); got != main {
		t.Fatal("Sync changed release")
	}
	if got := strings.TrimSpace(runGitOutput(t, local, "config", "--get-all", "remote.origin.fetch")); got != "+refs/heads/release:refs/remotes/origin/release" {
		t.Fatalf("Sync changed the shallow clone's fetch mapping: %q", got)
	}
}

func TestSyncRejectsEmptySecondUpstreamBeforePublishing(t *testing.T) {
	fixture := newDefaultSyncFixture(t, false)
	origin := filepath.Join(t.TempDir(), "origin.git")
	runGitCmd(t, fixture.local, "init", "--bare", origin)
	runGitCmd(t, fixture.local, "remote", "add", "origin", origin)
	runGitCmd(t, fixture.local, "config", "remote.company.fetch", "+refs/heads/main:refs/remotes/company/main")
	runGitCmd(t, fixture.local, "config", "--add", "branch.release.merge", "")

	result := NewProgressService(newTestIntegrationService(t)).syncCurrentBranch(fixture.local, "invalid-upstream")
	if result.Success || strings.TrimSpace(runGitOutput(t, origin, "for-each-ref", "refs/heads/")) != "" {
		t.Fatalf("malformed upstream allowed first publication: %+v", result)
	}
}

func TestSyncPreservesAnotherBranchTrackingRef(t *testing.T) {
	fixture := newDefaultSyncFixture(t, false)
	runGitCmd(t, fixture.local, "config", "push.default", "simple")
	runGitCmd(t, fixture.local, "config", "remote.company.fetch", "+refs/heads/other:refs/remotes/company/release")
	runGitCmd(t, fixture.peer, "push", "origin", "HEAD:refs/heads/other")
	runGitCmd(t, fixture.local, "fetch", "company")
	other := revParse(t, fixture.remote, "refs/heads/other")
	commitFileAt(t, fixture.peer, "incoming.txt", "incoming\n", "peer change")
	runGitCmd(t, fixture.peer, "push", "origin", "release")

	result := NewProgressService(newTestIntegrationService(t)).syncCurrentBranch(fixture.local, "remapped")
	if result.Success || revParse(t, fixture.local, "HEAD") != other {
		t.Fatalf("accepted a remapped connection: %+v", result)
	}
	if got := revParse(t, fixture.local, "refs/remotes/company/release"); got != other {
		t.Fatalf("Sync overwrote the tracking ref for other: got %s, want %s", got, other)
	}
}

func TestUnknownSyncRefusesUnsavedFilesAndUnresolvedRoutes(t *testing.T) {
	for _, problem := range []string{"unsaved", "simple-name-mismatch", "narrow-name-mismatch", "multiple-upstreams", "push-nothing"} {
		t.Run(problem, func(t *testing.T) {
			service := newTestIntegrationService(t)
			fixture := newDefaultSyncFixture(t, false)
			before := revParse(t, fixture.local, "HEAD")
			commitFileAt(t, fixture.peer, "remote.txt", "incoming\n", "remote change")
			runGitCmd(t, fixture.peer, "push", "origin", "release")
			switch problem {
			case "unsaved":
				if err := os.WriteFile(filepath.Join(fixture.local, "shared.txt"), []byte("unsaved\n"), 0644); err != nil {
					t.Fatal(err)
				}
			case "simple-name-mismatch":
				runGitCmd(t, fixture.local, "branch", "-m", "other")
				runGitCmd(t, fixture.local, "config", "push.default", "simple")
			case "narrow-name-mismatch":
				runGitCmd(t, fixture.local, "branch", "-m", "other")
				runGitCmd(t, fixture.local, "config", "remote.company.fetch", "+refs/heads/main:refs/remotes/company/main")
				runGitCmd(t, fixture.local, "config", "push.default", "simple")
				runGitCmd(t, fixture.local, "config", "push.autoSetupRemote", "true")
			case "multiple-upstreams":
				runGitCmd(t, fixture.local, "config", "--add", "branch.release.merge", "refs/heads/release")
			case "push-nothing":
				runGitCmd(t, fixture.local, "config", "push.default", "nothing")
			}
			result := NewProgressService(service).syncCurrentBranch(fixture.local, "blocked-sync")
			if result.Success || revParse(t, fixture.local, "HEAD") != before {
				t.Fatalf("unsafe Sync changed local work: %+v", result)
			}
		})
	}
}

func TestUnknownSyncPullFailureLeavesNoRecoveryIntent(t *testing.T) {
	service := newTestIntegrationService(t)
	fixture := newDefaultSyncFixture(t, false)
	before := revParse(t, fixture.local, "HEAD")
	runGitCmd(t, fixture.local, "remote", "set-url", "company", filepath.Join(t.TempDir(), "unavailable.git"))
	result := NewProgressService(service).syncCurrentBranch(fixture.local, "failed-pull")
	if result.Success || revParse(t, fixture.local, "HEAD") != before {
		t.Fatalf("failed pull changed saved work: %+v", result)
	}
	if len(service.ListSessions(fixture.local)) != 0 {
		t.Fatal("failed pull became an explicit-share checkpoint")
	}
}

func TestUnknownSyncCanCloseCompletedReviewAndSyncAgain(t *testing.T) {
	service := newTestIntegrationService(t)
	fixture := newDefaultSyncFixture(t, false)
	commitFileAt(t, fixture.local, "local.txt", "local\n", "local change")
	commitFileAt(t, fixture.peer, "remote.txt", "remote\n", "remote change")
	runGitCmd(t, fixture.peer, "push", "origin", "release")
	plantFailingHooks(t, fixture.local, t.TempDir(), "pre-push")
	if result := NewProgressService(service).syncCurrentBranch(fixture.local, "failed-push"); result.Success {
		t.Fatal("expected sharing failure")
	}
	sessions := service.ListSessions(fixture.local)
	if len(sessions) != 1 || sessions[0].State != integrationStateUpdated {
		t.Fatalf("expected completed pull checkpoint: %+v", sessions)
	}
	resultOID := revParse(t, fixture.local, "HEAD")
	// The remote can advance while a failed push is waiting for a retry. A
	// push-only retry cannot include this work, so the review must be closable
	// without undoing the completed pull before an ordinary Sync can run again.
	remoteOID := commitFileAt(t, fixture.peer, "later.txt", "later\n", "later remote change")
	runGitCmd(t, fixture.peer, "push", "origin", "release")
	if err := os.Remove(filepath.Join(fixture.local, ".git", "hooks", "pre-push")); err != nil {
		t.Fatal(err)
	}
	if result := service.ShareSession(sessions[0].SessionID); result.Success {
		t.Fatal("push-only retry must refuse to overwrite new remote work")
	}
	if result := service.CancelSession(sessions[0].SessionID, "saved"); !result.Success {
		t.Fatalf("close completed review: %s", result.Error)
	}
	if revParse(t, fixture.local, "HEAD") != resultOID || revParse(t, fixture.remote, "release") != remoteOID {
		t.Fatal("closing the review moved local or remote saved work")
	}
	if len(service.ListSessions(fixture.local)) != 0 {
		t.Fatal("closing the review left Sync blocked")
	}
	if result := NewProgressService(service).syncCurrentBranch(fixture.local, "retry-sync"); !result.Success {
		t.Fatalf("fresh Sync after closing review: %+v", result)
	}
	if !service.git.RunGit(fixture.local, "merge-base", "--is-ancestor", remoteOID, "HEAD").Success ||
		revParse(t, fixture.remote, "release") != revParse(t, fixture.local, "HEAD") {
		t.Fatal("fresh Sync did not include and share the latest remote work")
	}
}

type beforeSyncLockRunner struct {
	gitAdminPathRunner
	beforeLock func()
}

func (r *beforeSyncLockRunner) RunGit(repoPath string, args ...string) CommandResult {
	if beforeLock := r.beforeLock; beforeLock != nil {
		r.beforeLock = nil
		beforeLock()
	}
	return r.gitAdminPathRunner.RunGit(repoPath, args...)
}

func TestSyncShareCannotReopenClosedReview(t *testing.T) {
	service := newTestIntegrationService(t)
	fixture := newDefaultSyncFixture(t, false)
	beforeRemote := revParse(t, fixture.remote, "release")
	commitFileAt(t, fixture.local, "local.txt", "local\n", "local change")
	plantFailingHooks(t, fixture.local, t.TempDir(), "pre-push")
	if r := NewProgressService(service).syncCurrentBranch(fixture.local, "failed"); r.Success {
		t.Fatal(r)
	}
	sessionID := service.ListSessions(fixture.local)[0].SessionID
	if result := service.RecoverSessions(); !result.Success {
		t.Fatal(result.Error)
	}
	// Arrange the same interleaving as a queued Continue Sync action: it has
	// read the review, but Close review wins the repository lock first.
	originalRunner := repositoryCoordinatorRunner
	closed := false
	repositoryCoordinatorRunner = &beforeSyncLockRunner{
		gitAdminPathRunner: originalRunner,
		beforeLock: func() {
			if result := service.CancelSession(sessionID, "saved"); !result.Success {
				t.Fatalf("close review: %s", result.Error)
			}
			closed = true
		},
	}
	t.Cleanup(func() { repositoryCoordinatorRunner = originalRunner })
	result := service.ShareSession(sessionID)
	if !closed {
		t.Fatal("test did not close the review before sharing acquired the lock")
	}
	if result.Success {
		t.Fatal("queued sharing reopened and published a closed review")
	}
	if revParse(t, fixture.remote, "release") != beforeRemote || len(service.ListSessions(fixture.local)) != 0 {
		t.Fatal("queued sharing moved the remote or recreated the closed review")
	}
}

func TestSyncReportsWhetherProjectFilesChanged(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	progress := NewProgressService(newTestIntegrationService(t))
	commitFileAt(t, f.local, "local.txt", "local\n", "outgoing")
	if r := progress.syncCurrentBranch(f.local, "share"); !r.Success || r.Updated {
		t.Fatal("sharing saves was reported as a change of the project files", r)
	}
	runGitCmd(t, f.peer, "pull", "origin", "release")
	commitFileAt(t, f.peer, "remote.txt", "remote\n", "incoming")
	runGitCmd(t, f.peer, "push", "origin", "release")
	if r := progress.syncCurrentBranch(f.local, "update"); !r.Success || !r.Updated {
		t.Fatal("shared changes were not reported", r)
	}
	commitFileAt(t, f.peer, "remote.txt", "newer\n", "incoming again")
	runGitCmd(t, f.peer, "push", "origin", "release")
	commitFileAt(t, f.local, "local.txt", "newer\n", "outgoing again")
	if r := progress.syncCurrentBranch(f.local, "both"); !r.Success || !r.Updated {
		t.Fatal("a merge of both sides was not reported", r)
	}
}

func TestSyncRejectsExtraCommitAfterPull(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	service := newTestIntegrationService(t)
	commitFileAt(t, f.peer, "remote.txt", "remote\n", "incoming")
	runGitCmd(t, f.peer, "push", "origin", "release")
	want := revParse(t, f.remote, "release")
	hook := filepath.Join(f.local, ".git", "hooks", "post-merge")
	if err := os.WriteFile(hook, []byte("#!/bin/sh\ngit commit --allow-empty -m external\n"), 0755); err != nil {
		t.Fatal(err)
	}
	if r := NewProgressService(service).syncCurrentBranch(f.local, "external"); r.Success ||
		revParse(t, f.remote, "release") != want || revParse(t, f.local, "HEAD") == want {
		t.Fatal("an extra commit after update was accepted as the Sync result")
	}
	if !service.RecoverSessions().Success {
		t.Fatal("restart failed")
	}
	for _, session := range service.ListSessions(f.local) {
		if service.ShareSession(session.SessionID).Success {
			t.Fatal("adopted external commit on restart")
		}
	}

}

func TestSyncOwnsStagedMergeBeforeCommit(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	service := newTestIntegrationService(t)
	commitFileAt(t, f.local, "local.txt", "local\n", "local change")
	remote := commitFileAt(t, f.peer, "remote.txt", "incoming\n", "remote change")
	runGitCmd(t, f.peer, "push", "origin", "release")
	runGitCmd(t, f.local, "config", "branch.release.mergeOptions", "--no-commit")
	result := NewProgressService(service).syncCurrentBranch(f.local, "staged")
	sessions := service.ListSessions(f.local)
	if result.Outcome != syncOutcomeNeedsDecisions || len(sessions) != 1 || sessions[0].State != integrationStateReady || !strings.Contains(sessions[0].Message, "Resume Sync") {
		t.Fatalf("staged merge not retained: %+v %+v", result, sessions)
	}
	if result := service.FinishSession(sessions[0].SessionID); !result.Success || revParse(t, f.remote, "release") != remote {
		t.Fatalf("explicit finish must save locally: %+v", result)
	}
}

func TestSyncNamesOwningWorktreeWhenReviewBlocksWrites(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	service := newTestIntegrationService(t)
	linked := filepath.Join(t.TempDir(), "linked")
	runGitCmd(t, f.local, "worktree", "add", "-b", "linked", linked)
	f.createConflict(t)
	progress := NewProgressService(service)
	if progress.syncCurrentBranch(f.local, "conflict").Outcome != syncOutcomeNeedsDecisions {
		t.Fatal("expected a conflict")
	}
	if len(service.ListSessions(linked)) != 0 {
		t.Fatal("another worktree exposed the review")
	}
	if err := service.checkProjectWrite(linked); err == nil || !strings.Contains(err.Error(), f.local) {
		t.Fatalf("missing owning worktree: %v", err)
	}
	if result := progress.syncCurrentBranch(linked, "other"); result.Success || !strings.Contains(result.Error, f.local) {
		t.Fatalf("Sync must identify the owning worktree: %+v", result)
	}
}

func TestReviewCheckoutAllowsOnlyOneCaseRenameEntry(t *testing.T) {
	repo, service := newFeatureBranchRepo(t), newTestIntegrationService(t)
	const old, next = "Pump.ACD", "pump.ACD"
	commitFileAt(t, repo, old, "saved", "controller")
	runGitCmd(t, repo, "mv", old, "temp.ACD")
	runGitCmd(t, repo, "mv", "temp.ACD", next)
	runGitCmd(t, repo, "commit", "-m", "change file case")
	tree := revParse(t, repo, "HEAD^{tree}")
	runGitCmd(t, repo, "switch", "--detach", "HEAD^")
	if err := checkReviewCheckout(service.git, repo, tree); err != nil {
		t.Fatal("blocked a single case rename", err)
	}
	// Pass the same entry an insensitive lookup would return on Windows.
	info, err := os.Lstat(filepath.Join(repo, old))
	if err != nil || !replacesCaseAlias(repo, next, info, map[string]bool{old: true}) ||
		replacesCaseAlias(repo, next, info, nil) {
		t.Fatal("expected only the tracked entry scheduled for removal", err)
	}
	if err := os.Link(filepath.Join(repo, old), filepath.Join(repo, next)); os.IsExist(err) {
		return // This filesystem already treats the two spellings as one.
	} else if err != nil {
		t.Fatal(err)
	}
	if err := checkReviewCheckout(service.git, repo, tree); err == nil {
		t.Fatal("mistook a second directory entry for a case rename")
	}
}

func TestSyncProtectsIgnoredWorkDuringApply(t *testing.T) {
	for _, scenario := range []string{"clean", "conflict", "parent", "locked"} {
		t.Run(scenario, func(t *testing.T) {
			f := newDefaultSyncFixture(t, true)
			service := newTestIntegrationService(t)
			name := "private"
			if scenario == "parent" {
				name += "/incoming.txt"
			}
			commitFileAt(t, f.peer, name, "incoming\n", "peer addition")
			before := commitFileAt(t, f.local, "local.txt", "mine\n", "local work")
			if scenario == "conflict" || scenario == "locked" {
				before, _ = f.createConflict(t)
			} else {
				runGitCmd(t, f.peer, "push", "origin", "release")
			}
			remote := revParse(t, f.remote, "release")
			if err := os.WriteFile(filepath.Join(f.local, ".git", "info", "exclude"), []byte("/private\n"), 0644); err != nil {
				t.Fatal(err)
			}
			ignored := filepath.Join(f.local, "private")
			protect := func() {
				t.Helper()
				if err := os.WriteFile(ignored, []byte("my private work\n"), 0644); err != nil {
					t.Fatal(err)
				}
			}
			if scenario != "locked" {
				protect()
			}
			result := NewProgressService(service).syncCurrentBranch(f.local, scenario)
			if result.Outcome == syncOutcomeNeedsDecisions {
				id := service.ListSessions(f.local)[0].SessionID
				if scenario == "locked" {
					protect()
				}
				if got := chooseAndFinishReview(t, service, id, "shared.txt", "incoming"); got.Success {
					t.Fatal("saved over an ignored file")
				}
			} else if result.Success || scenario == "locked" {
				t.Fatalf("unexpected Sync result: %+v", result)
			}
			if data, err := os.ReadFile(ignored); err != nil || string(data) != "my private work\n" ||
				revParse(t, f.local, "HEAD") != before || revParse(t, f.remote, "release") != remote ||
				mergeInProgress(service.git, f.local) || runGitOutput(t, f.local, "status", "--porcelain") != "" {
				t.Fatal("changed the project or started a live merge despite an ignored file collision")
			}
		})
	}
}

func TestSyncMechanicalMergeIgnoresProjectStrategy(t *testing.T) {
	for _, step := range []string{"fast-forward", "merge"} {
		t.Run(step, func(t *testing.T) {
			f := newDefaultSyncFixture(t, true)
			service := newTestIntegrationService(t)
			runGitCmd(t, f.local, "config", "merge.log", "true")
			runGitCmd(t, f.local, "config", "branch.release.mergeOptions", "--squash --strategy=ort")
			remote := commitFileAt(t, f.peer, "incoming.txt", "peer\n", "incoming")
			runGitCmd(t, f.peer, "push", "origin", "release")
			var local string
			if step == "merge" {
				local = commitFileAt(t, f.local, "mine.txt", "mine\n", "local")
			}
			if got := NewProgressService(service).syncCurrentBranch(f.local, step); !got.Success {
				t.Fatal(got)
			}
			tip := revParse(t, f.local, "HEAD")
			if step == "fast-forward" && tip != remote || step == "merge" && strings.Join(parentsOf(t, f.local, "HEAD"), " ") != local+" "+remote ||
				mergeInProgress(service.git, f.local) || revParse(t, f.remote, "release") != tip {
				t.Fatal("project options changed the prepared operation")
			}
		})
	}
}

func TestSyncHonorsAutomaticMergeHook(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	service := newTestIntegrationService(t)
	before := commitFileAt(t, f.local, "local.txt", "mine\n", "local")
	remote := commitFileAt(t, f.peer, "incoming.txt", "other\n", "incoming")
	runGitCmd(t, f.peer, "push", "origin", "release")
	hook := filepath.Join(f.local, ".git", "hooks", "pre-merge-commit")
	marker := filepath.Join(f.local, ".git", "checked-merge")
	if err := os.WriteFile(hook, []byte("#!/bin/sh\ngit show :incoming.txt > .git/checked-merge\nexit 1\n"), 0755); err != nil {
		t.Fatal(err)
	}
	if got := NewProgressService(service).syncCurrentBranch(f.local, "hook"); got.Success {
		t.Fatal("shared despite a rejecting merge hook")
	}
	if data, err := os.ReadFile(marker); err != nil || string(data) != "other\n" || revParse(t, f.local, "HEAD") != before ||
		revParse(t, f.remote, "release") != remote {
		t.Fatal("the merge check did not run on the prepared result before save")
	}
	sessions := service.ListSessions(f.local)
	if len(sessions) != 1 {
		t.Fatal("lost the blocked review")
	}
	id := sessions[0].SessionID
	for _, restart := range []bool{false, true} {
		if restart && !service.RecoverSessions().Success {
			t.Fatal("could not reopen the blocked review")
		}
		if err := os.Remove(marker); err != nil {
			t.Fatal(err)
		}
		result := service.FinishSession(id)
		data, err := os.ReadFile(marker)
		if result.Success || err != nil || string(data) != "other\n" || revParse(t, f.local, "HEAD") != before || revParse(t, f.remote, "release") != remote {
			t.Fatal("retry bypassed the rejecting merge check", result, err)
		}
	}
	if !service.CancelSession(id, "restore").Success || runGitOutput(t, f.local, "status", "--porcelain") != "" {
		t.Fatal("could not restore after a rejected merge")
	}
}

func TestSessionReviewCancelProtectsIgnoredFiles(t *testing.T) {
	for _, kind := range []string{"sync", "external index edit"} {
		t.Run(kind, func(t *testing.T) {
			var service *IntegrationSessionService
			var repo, id string
			if kind == "sync" {
				f := newDefaultSyncFixture(t, true)
				repo, service = f.local, newTestIntegrationService(t)
				runGitCmd(t, f.peer, "rm", "shared.txt")
				runGitCmd(t, f.peer, "commit", "-m", "remove file")
				runGitCmd(t, f.peer, "push", "origin", "release")
				commitFileAt(t, repo, "local.txt", "local\n", "diverge")
				plantFailingHooks(t, repo, t.TempDir(), "pre-merge-commit")
				if r := NewProgressService(service).syncCurrentBranch(repo, "cancel"); r.Success {
					t.Fatal("expected a pending merge")
				}
				id = service.ListSessions(repo)[0].SessionID
			} else {
				s, _, pending := interruptedSync(t)
				service, repo, id = s, pending.OpenProjectPath, pending.SessionID
				runGitCmd(t, repo, "rm", "shared.txt")
			}
			exclude := filepath.Join(t.TempDir(), "exclude")
			runGitCmd(t, repo, "config", "core.excludesFile", exclude)
			if err := os.WriteFile(exclude, []byte("/shared.txt\n"), 0644); err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(repo, "shared.txt")
			if err := os.WriteFile(path, []byte("my unsaved work\n"), 0644); err != nil {
				t.Fatal(err)
			}
			if result := service.RecoverSessions(); !result.Success || (service.GetSessionReview(id).Error != "") != (kind == "external index edit") {
				t.Fatalf("recovery failed: %+v %s, status %q", result, service.GetSessionReview(id).Error, runGitOutput(t, repo, "status", "--porcelain"))
			}
			if service.CancelSession(id, "restore").Success || !mergeInProgress(service.git, repo) {
				t.Fatal("restored a file over ignored work")
			}
			if data, err := os.ReadFile(path); err != nil || string(data) != "my unsaved work\n" {
				t.Fatal("lost ignored work")
			}
			if err := os.Remove(path); err != nil {
				t.Fatal(err)
			}
			if kind == "external index edit" {
				// Removing the ignored file alone cannot undo a separately staged deletion.
				if service.CancelSession(id, "restore").Success || !mergeInProgress(service.git, repo) {
					t.Fatal("discarded an external index change")
				}
				return
			}
			if r := service.CancelSession(id, "restore"); !r.Success || runGitOutput(t, repo, "status", "--porcelain") != "" {
				t.Fatalf("safe retry failed: %+v", r)
			}
		})
	}
}

func TestSyncRemovedReviewOwner(t *testing.T) {
	for _, step := range []string{"draft", "saved", "applying"} {
		t.Run(step, func(t *testing.T) {
			f := newDefaultSyncFixture(t, true)
			service := newTestIntegrationService(t)
			linked := filepath.Join(t.TempDir(), "linked")
			f.createConflict(t)
			runGitCmd(t, f.local, "checkout", "-b", "other-copy")
			runGitCmd(t, f.local, "worktree", "add", linked, "release")
			if result := NewProgressService(service).syncCurrentBranch(linked, "linked"); result.Outcome != syncOutcomeNeedsDecisions {
				t.Fatal(result)
			}
			id := service.ListSessions(linked)[0].SessionID
			if step == "saved" {
				if result := chooseAndFinishReview(t, service, id, "shared.txt", "incoming"); !result.Success {
					t.Fatal(result)
				}
			}
			if step == "applying" {
				session, err := service.store.load(id)
				if err != nil {
					t.Fatal(err)
				}
				session.State = integrationStateApplying
				if err := service.store.save(session); err != nil {
					t.Fatal(err)
				}
			}
			local, remote := revParse(t, f.local, "release"), revParse(t, f.remote, "release")
			// A detached drive is still registered. Its choices must survive.
			if err := os.Rename(linked, linked+"-offline"); err != nil {
				t.Fatal(err)
			}
			if !service.RecoverSessions().Success || len(service.ListSessions(f.local)) != 0 || service.CancelSession(id, "ended").Success || service.checkProjectWrite(f.local) == nil {
				t.Fatal("an offline worktree lost its review")
			}
			if err := os.Rename(linked+"-offline", linked); err != nil {
				t.Fatal(err)
			}
			runGitCmd(t, f.local, "worktree", "remove", linked)
			if !service.RecoverSessions().Success {
				t.Fatal("could not check reviews")
			}
			if snap := service.GetProjectSession(f.local); snap.SessionID != id || snap.CancelAction != "ended" || snap.Review == nil || !snap.Review.Ended {
				t.Fatal("removed worktree left no way to close the review")
			}
			if service.ShareSession(id).Success || service.FinishSession(id, "incoming").Success ||
				!service.CancelSession(id, "ended").Success || service.checkProjectWrite(f.local) != nil ||
				revParse(t, f.local, "release") != local || revParse(t, f.remote, "release") != remote {
				t.Fatal("closing a removed review changed a branch or left a write guard")
			}
		})
	}
}

func TestSyncTrackedPathTransitions(t *testing.T) {
	for _, scenario := range []string{"file-to-directory", "directory-to-file", "ignored-child"} {
		t.Run(scenario, func(t *testing.T) {
			f := newDefaultSyncFixture(t, true)
			service := newTestIntegrationService(t)
			old, next := "data", "data/files/new.txt"
			if scenario != "file-to-directory" {
				old, next = next, old
			}
			commitFileAt(t, f.peer, old, "old\n", "tracked path")
			runGitCmd(t, f.peer, "push", "origin", "release")
			runGitCmd(t, f.local, "pull", "--ff-only")
			local := commitFileAt(t, f.local, "mine.txt", "local\n", "unrelated work")
			runGitCmd(t, f.peer, "rm", "--", old)
			incoming := commitFileAt(t, f.peer, next, "new\n", "replace tracked path")
			runGitCmd(t, f.peer, "push", "origin", "release")
			ignored := filepath.Join(f.local, "data", "files", "private.txt")
			if scenario == "ignored-child" {
				if err := os.WriteFile(filepath.Join(f.local, ".git", "info", "exclude"), []byte("private.txt\n"), 0644); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(ignored, []byte("private\n"), 0644); err != nil {
					t.Fatal(err)
				}
			}
			result := NewProgressService(service).syncCurrentBranch(f.local, scenario)
			if scenario == "ignored-child" {
				data, err := os.ReadFile(ignored)
				if result.Success || err != nil || string(data) != "private\n" || revParse(t, f.local, "HEAD") != local || mergeInProgress(service.git, f.local) {
					t.Fatalf("replaced a folder with ignored work: %+v", result)
				}
				return
			}
			if !result.Success || revParse(t, f.local, "HEAD:"+next) != revParse(t, f.local, incoming+":"+next) ||
				runGitOutput(t, f.local, "status", "--porcelain") != "" || revParse(t, f.remote, "release") != revParse(t, f.local, "HEAD") {
				t.Fatalf("failed to install the clean result: %+v", result)
			}
		})
	}
}

func TestSyncDivergedShallowClone(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	local := filepath.Join(t.TempDir(), "shallow")
	runGitCmd(t, filepath.Dir(local), "clone", "--no-local", "--depth=1", f.remote, local)
	runGitCmd(t, local, "config", "user.name", "Local User")
	runGitCmd(t, local, "config", "user.email", "local@example.com")
	before := commitFileAt(t, local, "mine.txt", "local\n", "local work")
	remote := commitFileAt(t, f.peer, "peer.txt", "remote\n", "shared work")
	runGitCmd(t, f.peer, "push", "origin", "release")
	if r := NewProgressService(newTestIntegrationService(t)).syncCurrentBranch(local, "shallow"); !r.Success {
		t.Fatalf("Sync failed at a shallow boundary: %+v", r)
	}
	if strings.Join(parentsOf(t, local, "HEAD"), " ") != before+" "+remote || revParse(t, f.remote, "release") != revParse(t, local, "HEAD") {
		t.Fatal("Sync did not share the expected merge")
	}
}

func TestSyncPublishesCommitEvenWithHashNamedBranch(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	saved := commitFileAt(t, f.local, "shared.txt", "safe\n", "saved work")
	runGitCmd(t, f.local, "checkout", "-b", saved)
	commitFileAt(t, f.local, "unrelated.txt", "private\n", "unrelated work")
	runGitCmd(t, f.local, "checkout", "release")
	if r := NewProgressService(newTestIntegrationService(t)).syncCurrentBranch(f.local, "exact"); !r.Success {
		t.Fatal(r)
	}
	if got := revParse(t, f.remote, "release"); got != saved {
		t.Fatalf("shared %s from a different branch instead of %s", got, saved)
	}
}

func TestSyncFastForwardRejectedBeforeUpdateCanRetry(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	service := newTestIntegrationService(t)
	progress := NewProgressService(service)
	before := revParse(t, f.local, "HEAD")
	after := commitFileAt(t, f.peer, "incoming.txt", "incoming\n", "incoming")
	runGitCmd(t, f.peer, "push", "origin", "release")
	if err := os.WriteFile(filepath.Join(f.local, ".git", "info", "exclude"), []byte("incoming.txt\n"), 0644); err != nil {
		t.Fatal(err)
	}
	private := filepath.Join(f.local, "incoming.txt")
	if err := os.WriteFile(private, []byte("private\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if r := progress.syncCurrentBranch(f.local, "blocked"); r.Success || revParse(t, f.local, "HEAD") != before {
		t.Fatal("ignored work lost during fast-forward")
	}
	if data, err := os.ReadFile(private); err != nil || string(data) != "private\n" {
		t.Fatal("changed private file")
	}
	if sessions := service.ListSessions(f.local); len(sessions) != 0 {
		t.Fatalf("rejected fast-forward left an empty review: %+v", sessions)
	}
	if err := os.Remove(private); err != nil {
		t.Fatal(err)
	}
	if r := progress.syncCurrentBranch(f.local, "retry"); !r.Success || revParse(t, f.local, "HEAD") != after {
		t.Fatalf("retry failed: %+v", r)
	}
}

func TestSyncRejectsMappingsThatUpdateLocalBranches(t *testing.T) {
	for _, step := range []string{"fetch", "publish", "first", "alias", "private-alias", "dangling-alias", "first-alias", "push-alias"} {
		t.Run(step, func(t *testing.T) {
			f := newDefaultSyncFixture(t, true)
			progress := NewProgressService(newTestIntegrationService(t))
			runGitCmd(t, f.local, "checkout", "-b", "unrelated")
			private := commitFileAt(t, f.local, "private.txt", "unshared\n", "other work")
			runGitCmd(t, f.local, "checkout", "release")
			remote := commitFileAt(t, f.peer, "peer.txt", "shared\n", "peer work")
			runGitCmd(t, f.peer, "push", "origin", "release")
			switch step {
			case "alias":
				runGitCmd(t, f.local, "symbolic-ref", "refs/remotes/company/release", "refs/heads/unrelated")
			case "private-alias":
				runGitCmd(t, f.local, "config", "remote.company.fetch", "+refs/heads/other:refs/remotes/company/other")
				target, err := resolveSyncTarget(progress.runner, f.local)
				if err != nil || target.remoteTrackingRef != "refs/remotes/company/release" {
					t.Fatalf("missing tracking ref: %+v %v", target, err)
				}
				runGitCmd(t, f.local, "symbolic-ref", target.remoteTrackingRef, "refs/heads/unrelated")
			case "dangling-alias":
				runGitCmd(t, f.local, "symbolic-ref", "refs/remotes/company/release", "refs/heads/unborn")
			case "first-alias":
				runGitCmd(t, f.local, "checkout", "-b", "new")
				runGitCmd(t, f.local, "symbolic-ref", "refs/remotes/company/new", "refs/heads/unborn")
			case "push-alias":
				runGitCmd(t, f.local, "remote", "add", "publish", f.remote)
				runGitCmd(t, f.local, "config", "branch.release.pushRemote", "publish")
				runGitCmd(t, f.local, "config", "remote.publish.push", "refs/heads/release:refs/heads/review")
				runGitCmd(t, f.local, "config", "remote.publish.fetch", "+refs/heads/*:refs/remotes/publish/mirror/*")
				runGitCmd(t, f.local, "symbolic-ref", "refs/remotes/publish/mirror/review", "refs/heads/unborn")
			case "publish":
				runGitCmd(t, f.local, "remote", "add", "publish", f.remote)
				runGitCmd(t, f.local, "config", "branch.release.pushRemote", "publish")
				runGitCmd(t, f.local, "config", "remote.publish.push", "refs/heads/release:refs/heads/review")
				runGitCmd(t, f.local, "config", "remote.publish.fetch", "+refs/heads/review:refs/heads/unrelated")
			case "first":
				runGitCmd(t, f.local, "checkout", "-b", "new")
				runGitCmd(t, f.local, "config", "remote.company.fetch", "+refs/heads/new:refs/heads/unrelated")
			default:
				runGitCmd(t, f.local, "config", "--add", "remote.company.fetch", "+refs/heads/release:refs/heads/unrelated")
			}
			before := revParse(t, f.local, "HEAD")
			success := progress.syncCurrentBranch(f.local, step).Success
			if success || revParse(t, f.local, "unrelated") != private || revParse(t, f.local, "HEAD") != before ||
				revParse(t, f.remote, "release") != remote || runGitOutput(t, f.remote, "for-each-ref", "refs/heads/new", "refs/heads/review") != "" ||
				runGitOutput(t, f.local, "for-each-ref", "refs/heads/unborn") != "" {
				t.Fatalf("unsafe %s mapping accepted or changed a branch", step)
			}
		})
	}
}

func TestSyncIgnoresConcurrentFetch(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	s := newTestIntegrationService(t)
	origin := revParse(t, f.local, "HEAD")
	other := commitFileAt(t, f.peer, "unrelated", "other", "another branch")
	runGitCmd(t, f.peer, "push", "origin", "HEAD:refs/heads/other")

	preview := s.PrepareSync(f.local)
	r := s.syncProject(f.local, preview.Revision, true, func(target syncTarget, args ...string) CommandResult {
		result := s.git.forSyncTarget(target).RunGit(f.local, args...)
		if args[0] == "fetch" && result.Success {
			runGitCmd(t, f.local, "fetch", "company", "refs/heads/other")
		}
		return result
	})
	if !r.Success || revParse(t, f.local, "FETCH_HEAD") != other || revParse(t, f.local, "HEAD") != origin ||
		revParse(t, f.local, "refs/remotes/company/release") != origin || runGitOutput(t, f.local, "for-each-ref", "refs/iofabrik/sync") != "" {
		t.Fatalf("concurrent fetch affected Sync: %+v", r)
	}
}

func TestSyncRechecksHiddenEditsBeforeSharing(t *testing.T) {
	for _, flag := range []string{"--assume-unchanged", "--skip-worktree"} {
		t.Run(flag, func(t *testing.T) {
			f := newDefaultSyncFixture(t, true)
			s := newTestIntegrationService(t)
			remote := revParse(t, f.remote, "release")
			commitFileAt(t, f.local, "shared.txt", "saved\n", "saved change")
			runGitCmd(t, f.local, "update-index", flag, "shared.txt")
			preview := s.PrepareSync(f.local)
			if preview.Error != "" {
				t.Fatalf("clean file blocked: %s", preview.Error)
			}
			writeWorkingFile(t, f.local, "shared.txt", "unsaved\n")
			before := localReviewBytes(t, f.local, ".git/index", "shared.txt")
			result := NewProgressService(s).SyncWithProgress(f.local, "hidden", preview.Revision, true)
			if result.Success || s.PrepareSync(f.local).Error == "" || revParse(t, f.remote, "release") != remote ||
				localReviewBytes(t, f.local, ".git/index", "shared.txt") != before {
				t.Fatalf("Sync accepted or changed a hidden edit: %+v", result)
			}
		})
	}
}

func TestSyncRefusesArtificialHistory(t *testing.T) {
	for _, kind := range []string{"replacement", "graft", "custom replacement", "custom graft"} {
		t.Run(kind, func(t *testing.T) {
			f := newDefaultSyncFixture(t, true)
			local, peer := f.createConflict(t)
			runGitCmd(t, f.local, "fetch", "company")
			switch kind {
			case "replacement", "custom replacement":
				if kind == "custom replacement" {
					t.Setenv("GIT_REPLACE_REF_BASE", "refs/custom-replace/")
				}
				runGitCmd(t, f.local, "replace", "--graft", peer, local)
			default:
				grafts := filepath.Join(f.local, ".git", "info", "grafts")
				if kind == "custom graft" {
					grafts = filepath.Join(t.TempDir(), "grafts")
					t.Setenv("GIT_GRAFT_FILE", grafts)
				}
				if err := os.WriteFile(grafts, []byte(peer+" "+local+"\n"), 0600); err != nil {
					t.Fatal(err)
				}
			}
			result := NewProgressService(newTestIntegrationService(t)).syncCurrentBranch(f.local, "artificial")
			if result.Success || revParse(t, f.local, "HEAD") != local || revParse(t, f.remote, "release") != peer {
				t.Fatalf("Sync accepted artificial history: %+v", result)
			}
		})
	}
}

func TestSyncFetchesOnlyTheCurrentBranch(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	tip := commitFileAt(t, f.peer, "next", "updated", "advance release")
	runGitCmd(t, f.peer, "tag", "new-tag")
	runGitCmd(t, f.peer, "tag", "alias")
	runGitCmd(t, f.peer, "push", "--tags", "origin", "release", "HEAD:refs/heads/other")
	runGitCmd(t, f.local, "symbolic-ref", "refs/tags/alias", "refs/heads/unrelated")
	runGitCmd(t, f.local, "config", "remote.company.tagOpt", "--tags")
	runGitCmd(t, f.local, "config", "fetch.prune", "true")
	runGitCmd(t, f.local, "update-ref", "refs/remotes/company/stale", "HEAD")
	if r := NewProgressService(newTestIntegrationService(t)).syncCurrentBranch(f.local, "scoped"); !r.Success ||
		revParse(t, f.local, "HEAD") != tip || runGitOutput(t, f.local, "for-each-ref", "refs/heads/unrelated", "refs/tags/new-tag", "refs/remotes/company/other") != "" ||
		runGitOutput(t, f.local, "for-each-ref", "refs/remotes/company/stale") == "" {
		t.Fatal(r)
	}
}

func TestSyncMovedReviewOwner(t *testing.T) {
	for _, scenario := range []string{"draft", "live", "saved", "recreated-folder", "draft-reused", "live-reused", "saved-reused", "committed-reused"} {
		t.Run(scenario, func(t *testing.T) {
			step, reused := strings.CutSuffix(scenario, "-reused")
			f := newDefaultSyncFixture(t, true)
			service := newTestIntegrationService(t)
			linked := filepath.Join(t.TempDir(), "linked")
			f.createConflict(t)
			runGitCmd(t, f.local, "checkout", "-b", "other-copy")
			runGitCmd(t, f.local, "worktree", "add", linked, "release")
			if result := NewProgressService(service).syncCurrentBranch(linked, "linked"); result.Outcome != syncOutcomeNeedsDecisions {
				t.Fatal(result)
			}
			id := service.ListSessions(linked)[0].SessionID
			if r := service.SaveSessionChoice(id, service.GetSessionReview(id).Revision, "shared.txt", "incoming", ""); !r.Success {
				t.Fatal(r)
			}
			if step == "recreated-folder" {
				runGitCmd(t, f.local, "worktree", "remove", linked)
				if err := os.Mkdir(linked, 0755); err != nil {
					t.Fatal(err)
				}
				if snap := service.GetProjectSession(f.local); snap.SessionID != id || snap.CancelAction != "ended" || snap.Review == nil || !snap.Review.Ended || !service.CancelSession(id, snap.CancelAction).Success {
					t.Fatal("an unrelated folder at the old location hid the removed review")
				}
				return
			}
			if step == "live" {
				session, err := service.store.load(id)
				if err != nil {
					t.Fatal(err)
				}
				session.PreparedTree, _, err = service.prepareReviewTree(session)
				if err != nil {
					t.Fatal(err)
				}
				session.PreparedIndex = reviewIndexDigest(service.git, linked)
				session.PreparedFiles, err = pendingReviewFiles(service.git, linked, session.PreparedTree)
				if err != nil {
					t.Fatal(err)
				}
				session.State = integrationStateApplying
				if err := service.startPreparedMerge(&session); err != nil {
					t.Fatal(err)
				}
			}
			if step == "saved" || step == "committed" {
				if r := service.FinishSession(id, "incoming"); !r.Success {
					t.Fatal(r)
				}
				if step == "committed" {
					// The merge was saved, but startup still sees the pre-commit checkpoint.
					session, err := service.store.load(id)
					if err != nil {
						t.Fatal(err)
					}
					session.State, session.FeatureOIDAfterMerge = integrationStateApplying, ""
					if err := service.store.save(session); err != nil {
						t.Fatal(err)
					}
				}
			}
			moved := linked + "-moved"
			runGitCmd(t, f.local, "worktree", "move", linked, moved)
			if reused {
				runGitCmd(t, f.local, "worktree", "add", "-b", "replacement", linked)
				if service.CancelSession(id, "ended").Success {
					t.Fatal("replacement dismissed the moved review")
				}
				if len(service.ListSessions(linked)) != 0 {
					t.Fatal("replacement claimed the moved review")
				}
				if err := service.checkProjectWrite(linked); err == nil || !strings.Contains(err.Error(), moved) {
					t.Fatalf("replacement did not direct the user to the owner: %v", err)
				}
			}
			if step == "draft" && len(service.ListSessions(moved)) != 1 {
				t.Fatal("moved draft could not reopen without restarting")
			}
			if service.CancelSession(id, "ended").Success || !service.RecoverSessions().Success ||
				len(service.ListSessions(f.local)) != 0 || len(service.ListSessions(moved)) != 1 {
				t.Fatal("moving an active worktree lost its recovery")
			}
			if step == "saved" || step == "committed" {
				if r := service.ShareSession(id); !r.Success || revParse(t, f.remote, "release") != revParse(t, moved, "HEAD") {
					t.Fatalf("moved result could not be shared: %+v", r)
				}
				return
			}
			review := service.GetSessionReview(id)
			if review.Error != "" || review.Ended || len(review.Files) == 0 || review.Files[0].Choice != "incoming" {
				t.Fatalf("moved review lost its choices: %+v", review)
			}
			if r := service.FinishSession(id, "incoming"); !r.Success || runGitOutput(t, moved, "show", "HEAD:shared.txt") != "incoming\n" {
				t.Fatalf("could not finish the moved review: %+v", r)
			}
		})
	}
}

func TestSyncRecoverySkipsConcurrentlyClosedDraft(t *testing.T) {
	service := newTestIntegrationService(t)
	f := newDefaultSyncFixture(t, true)
	f.createConflict(t)
	if r := NewProgressService(service).syncCurrentBranch(f.local, "draft"); r.Outcome != syncOutcomeNeedsDecisions {
		t.Fatal(r)
	}
	id := service.ListSessions(f.local)[0].SessionID
	original := repositoryCoordinatorRunner
	t.Cleanup(func() { repositoryCoordinatorRunner = original })
	repositoryCoordinatorRunner = &beforeSyncLockRunner{gitAdminPathRunner: original, beforeLock: func() {
		if r := service.CancelSession(id, "draft", ""); !r.Success {
			t.Fatal(r)
		}
	}}
	if r := service.RecoverSessions(); !r.Success || len(service.ListSessions(f.local)) != 0 {
		t.Fatalf("closing a draft interrupted startup: %+v", r)
	}
}

func TestSyncShareRequiresReviewedRemoteTip(t *testing.T) {
	for _, step := range []string{"deleted", "rewound", "already-shared", "deleted-during-transfer"} {
		t.Run(step, func(t *testing.T) {
			s, f, session := pausedSync(t)
			id := session.SessionID
			if r := chooseAndFinishReview(t, s, id, "shared.txt", "incoming"); !r.Success {
				t.Fatal(r)
			}
			saved := revParse(t, f.local, "HEAD")
			ref := "refs/heads/release"
			switch step {
			case "deleted":
				runGitCmd(t, f.remote, "update-ref", "-d", ref)
			case "rewound":
				runGitCmd(t, f.remote, "update-ref", ref, "release^")
			case "already-shared":
				runGitCmd(t, f.local, "push", "company", "HEAD:"+ref)
				plantFailingHooks(t, f.local, t.TempDir(), "pre-push")
			}
			if !s.RecoverSessions().Success {
				t.Fatal("restart failed")
			}
			before := runGitOutput(t, f.remote, "for-each-ref", ref)
			var result OperationResult
			if step == "deleted-during-transfer" {
				current, err := s.store.load(id)
				if err != nil {
					t.Fatal(err)
				}
				result = s.shareLocked(current, func(target syncTarget, args ...string) CommandResult {
					runGitCmd(t, f.remote, "update-ref", "-d", ref)
					before = ""
					return s.git.forSyncTarget(target).RunGit(f.local, args...)
				})
			} else {
				result = s.ShareSession(id)
			}
			if step == "already-shared" {
				if !result.Success || len(s.ListSessions(f.local)) != 0 {
					t.Fatal("could not recognize completed share", result)
				}
			} else if result.Success || len(s.ListSessions(f.local)) != 1 || !strings.Contains(result.Error, "Keep local") {
				t.Fatal("published past a changed destination or lost the local result", result)
			}
			if runGitOutput(t, f.remote, "for-each-ref", ref) != before || revParse(t, f.local, "HEAD") != saved {
				t.Fatal("retry changed reviewed work or moved the remote")
			}
		})
	}
}

func TestSyncFirstPublicationRequiresNewBranch(t *testing.T) {
	for _, same := range []bool{false, true} {
		f := newDefaultSyncFixture(t, true)
		runGitCmd(t, f.local, "checkout", "-b", "new")
		runGitCmd(t, f.local, "push", "company", "HEAD:refs/heads/new")
		before := revParse(t, f.remote, "new")
		if !same {
			commitFileAt(t, f.local, "my.txt", "private", "mine")
		}
		r := NewProgressService(newTestIntegrationService(t)).syncCurrentBranch(f.local, "new")
		if r.Success || revParse(t, f.remote, "new") != before {
			t.Fatal("first publication adopted or advanced an existing branch", r)
		}
		if _, err := runGitAllowFail(t, f.local, "config", "--get", "branch.new.merge"); err == nil {
			t.Fatal("set tracking without creating the branch")
		}
	}
}

func TestSyncDroppedPublicationReply(t *testing.T) {
	for _, step := range []string{"lost-reply", "restart", "rewound-after-restart"} {
		t.Run(step, func(t *testing.T) {
			s, f, session := pausedSync(t)
			id := session.SessionID
			if r := chooseAndFinishReview(t, s, id, "shared.txt", "incoming"); !r.Success {
				t.Fatal(r)
			}
			saved := revParse(t, f.local, "HEAD")
			record, err := s.store.load(id)
			if err != nil {
				t.Fatal(err)
			}
			var result OperationResult
			if step == "lost-reply" {
				result = s.shareLocked(record, func(target syncTarget, args ...string) CommandResult {
					if pushed := s.git.forSyncTarget(target).RunGit(f.local, args...); !pushed.Success {
						t.Fatal(pushed)
					}
					return CommandResult{ExitCode: 1} // The server accepted the update.
				})
			} else {
				// Stop after Git records a successful push, before IOFabrik
				// can close the review. A retry must only verify this result.
				runGitCmd(t, f.local, "push", "company", "HEAD:"+record.SourceRef)
				if revParse(t, f.local, record.RemoteDestinationRef) != saved {
					t.Fatal("Git did not record the successful push")
				}
				if step == "rewound-after-restart" {
					runGitCmd(t, f.remote, "update-ref", record.SourceRef, record.RemoteDestinationOID, saved)
				}
				if !s.RecoverSessions().Success {
					t.Fatal("could not reopen the saved review")
				}
				result = s.ShareSession(id)
			}
			if revParse(t, f.local, "HEAD") != saved {
				t.Fatal("repeated the local save")
			}
			if step == "rewound-after-restart" {
				if result.Success || len(s.ListSessions(f.local)) != 1 || revParse(t, f.remote, "release") != record.RemoteDestinationOID {
					t.Fatal("retry republished a rewound branch or lost the review", result)
				}
			} else if !result.Success || len(s.ListSessions(f.local)) != 0 || revParse(t, f.remote, "release") != saved {
				t.Fatal("failed to recognize the exact published result", result)
			}
		})
	}
}

// Simulate process exit after Git finishes, before the service sees its reply.
func interruptPublication(t *testing.T, run func()) {
	t.Helper()
	defer func() {
		if signal := recover(); signal != "push finished" {
			if signal != nil {
				panic(signal)
			}
			t.Fatal("expected a push")
		}
	}()
	run()
}

func TestSyncInterruptedNarrowPushCannotUndoRewind(t *testing.T) {
	s, f, session := pausedSync(t)
	if r := chooseAndFinishReview(t, s, session.SessionID, "shared.txt", "incoming"); !r.Success {
		t.Fatal(r)
	}
	runGitCmd(t, f.local, "config", "remote.company.fetch", "+refs/heads/other:refs/remotes/company/other")
	record, err := s.store.load(session.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	interruptPublication(t, func() {
		s.shareLocked(record, func(target syncTarget, args ...string) CommandResult {
			if pushed := s.git.forSyncTarget(target).RunGit(f.local, args...); !pushed.Success {
				t.Fatal(pushed)
			}
			panic("push finished")
		})
	})
	if revParse(t, f.local, record.RemoteDestinationRef) != record.RemoteDestinationOID {
		t.Fatal("expected tracking to remain unchanged in a narrow clone")
	}
	runGitCmd(t, f.remote, "update-ref", record.SourceRef, record.RemoteDestinationOID, record.FeatureOIDAfterMerge)
	if !s.RecoverSessions().Success {
		t.Fatal("could not reopen Sync")
	}
	if r := s.ShareSession(session.SessionID); r.Success || revParse(t, f.remote, record.SourceRef) != record.RemoteDestinationOID || len(s.ListSessions(f.local)) != 1 {
		t.Fatal("retry republished the rewound branch or lost the local result", r)
	}
}

func TestSyncPinsTransportThroughGitLaunch(t *testing.T) {
	for _, first := range []bool{false, true} {
		s := newTestIntegrationService(t)
		f := newDefaultSyncFixture(t, true)
		other := filepath.Join(t.TempDir(), "other.git")
		runGitCmd(t, f.local, "clone", "--bare", f.remote, other)
		if first {
			runGitCmd(t, f.local, "checkout", "-b", "new")
		}
		commitFileAt(t, f.local, "changes", "saved", "saved")
		prior := runGitOutput(t, other, "for-each-ref")
		preview := s.PrepareSync(f.local)
		attempted := false
		s.syncProject(f.local, preview.Revision, true, func(target syncTarget, args ...string) CommandResult {
			if args[0] == "push" {
				attempted = true
				runGitCmd(t, f.local, "remote", "set-url", "company", other)
			}
			return s.git.forSyncTarget(target).RunGit(f.local, args...)
		})
		if !attempted || runGitOutput(t, other, "for-each-ref") != prior {
			t.Fatalf("first=%t: shared work with an unconfirmed destination", first)
		}
		if first && runGitOutput(t, f.local, "for-each-ref", "--format=%(upstream)", "refs/heads/new") != "\n" {
			t.Fatal("connected the new branch to an unconfirmed destination")
		}
	}
}

func TestSyncInterruptedFirstPublishReopensForConfirmation(t *testing.T) {
	for _, step := range []string{"restart", "lost reply", "changed tip", "half configured", "connected"} {
		t.Run(step, func(t *testing.T) {
			s := newTestIntegrationService(t)
			f := newDefaultSyncFixture(t, true)
			runGitCmd(t, f.local, "checkout", "-b", "new")
			tip := commitFileAt(t, f.local, "file", "local", "saved")
			preview := s.PrepareSync(f.local)
			start := func() {
				s.syncProject(f.local, preview.Revision, true, func(target syncTarget, args ...string) CommandResult {
					result := s.git.forSyncTarget(target).RunGit(f.local, args...)
					if args[0] != "push" {
						return result
					}
					if !result.Success {
						t.Fatal(result)
					}
					if step == "lost reply" {
						return CommandResult{ExitCode: 1}
					}
					panic("push finished")
				})
			}
			if step == "lost reply" {
				start()
			} else {
				interruptPublication(t, start)
			}
			if revParse(t, f.remote, "new") != tip {
				t.Fatal("server did not accept the push")
			}
			switch step {
			case "changed tip":
				runGitCmd(t, f.remote, "update-ref", "refs/heads/new", "release", tip)
			case "half configured", "connected":
				runGitCmd(t, f.local, "config", "branch.new.remote", "company")
				if step == "connected" {
					runGitCmd(t, f.local, "config", "branch.new.merge", "refs/heads/new")
				}
			}
			if !s.RecoverSessions().Success {
				t.Fatal("could not reopen first publication")
			}
			sessions := s.ListSessions(f.local)
			if len(sessions) != 1 || sessions[0].ShareDestination != "company/new" {
				t.Fatal("no way to confirm the interrupted first publication", sessions)
			}
			if step != "connected" {
				if _, err := runGitAllowFail(t, f.local, "config", "--get", "branch.new.merge"); err == nil {
					t.Fatal("connected an existing branch without confirmation")
				}
			}
			before := runGitOutput(t, f.remote, "for-each-ref")
			plantFailingHooks(t, f.local, t.TempDir(), "pre-push")
			result := s.ShareSession(sessions[0].SessionID)
			if runGitOutput(t, f.remote, "for-each-ref") != before {
				t.Fatal("confirmation wrote to the remote")
			}
			if step == "changed tip" {
				if result.Success || len(s.ListSessions(f.local)) != 1 {
					t.Fatal("accepted a different tip", result)
				}
				return
			}
			if !result.Success || len(s.ListSessions(f.local)) != 0 || revParse(t, f.local, "@{upstream}") != tip {
				t.Fatal("could not reconnect to the exact published save", result)
			}
		})
	}
}

func TestSyncIgnoresLateURLRewriteWithLFS(t *testing.T) {
	if !NewLFSService().IsLFSInstalled() {
		t.Skip("requires Git LFS")
	}
	s := newTestIntegrationService(t)
	f := newDefaultSyncFixture(t, true)
	other := filepath.Join(t.TempDir(), "other.git")
	runGitCmd(t, f.local, "clone", "--bare", f.remote, other)
	prior := revParse(t, other, "release")
	runGitCmd(t, f.local, "lfs", "install", "--local")
	commitFileAt(t, f.local, ".gitattributes", "*.bin filter=lfs diff=lfs merge=lfs -text\n", "use LFS")
	const payload = "verified project bytes\n"
	tip := commitFileAt(t, f.local, "control.bin", payload, "saved")
	preview := s.PrepareSync(f.local)
	s.syncProject(f.local, preview.Revision, true, func(target syncTarget, args ...string) CommandResult {
		if args[0] == "push" {
			runGitCmd(t, f.local, "config", "url."+other+".insteadOf", f.remote)
		}
		return s.git.forSyncTarget(target).RunGit(f.local, args...)
	})
	if revParse(t, other, "release") != prior || revParse(t, f.remote, "release") != tip {
		t.Fatal("late URL rewrite changed the publication destination")
	}
	digest := acdpair.HashBytes([]byte(payload)).SHA256
	for _, remote := range []string{f.remote, other} {
		object := filepath.Join(remote, "lfs", "objects", digest[:2], digest[2:4], digest)
		content, err := os.ReadFile(object)
		if remote == other && !os.IsNotExist(err) || remote == f.remote && (err != nil || string(content) != payload) {
			t.Fatal("LFS payload did not follow the confirmed destination", remote, err)
		}
	}
}

func TestSyncNarrowLostReplyFollowedByRewind(t *testing.T) {
	s, f, session := pausedSync(t)
	if r := chooseAndFinishReview(t, s, session.SessionID, "shared.txt", "incoming"); !r.Success {
		t.Fatal(r)
	}
	runGitCmd(t, f.local, "config", "remote.company.fetch", "+refs/heads/other:refs/remotes/company/other")
	record, err := s.store.load(session.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	result := s.shareLocked(record, func(target syncTarget, args ...string) CommandResult {
		if pushed := s.git.forSyncTarget(target).RunGit(f.local, args...); !pushed.Success {
			t.Fatal(pushed)
		}
		runGitCmd(t, f.remote, "update-ref", record.SourceRef, record.RemoteDestinationOID, record.FeatureOIDAfterMerge)
		return CommandResult{ExitCode: 1}
	})
	if result.Success || s.ShareSession(session.SessionID).Success || revParse(t, f.remote, record.SourceRef) != record.RemoteDestinationOID {
		t.Fatal("lost reply republished a teammate's rewind")
	}
}

func TestSyncKeepLocalAfterInterruptedConnection(t *testing.T) {
	s := newTestIntegrationService(t)
	f := newDefaultSyncFixture(t, true)
	runGitCmd(t, f.local, "checkout", "-b", "new")
	preview := s.PrepareSync(f.local)
	interruptPublication(t, func() {
		s.syncProject(f.local, preview.Revision, true, func(target syncTarget, args ...string) CommandResult {
			result := s.git.forSyncTarget(target).RunGit(f.local, args...)
			if args[0] == "push" && result.Success {
				panic("push finished")
			}
			return result
		})
	})
	pending := s.ListSessions(f.local)
	if len(pending) != 1 {
		t.Fatal(pending)
	}
	session, err := s.store.load(pending[0].SessionID)
	if err != nil {
		t.Fatal(err)
	}
	// Reproduce a stop after the first local connection write.
	session.ConnectingBranch = true
	if err := s.store.save(session); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, f.local, "config", "branch.new.remote", "company")
	if !s.CancelSession(pending[0].SessionID, "saved").Success {
		t.Fatal("could not keep the local branch")
	}
	if next := s.PrepareSync(f.local); next.Error != "" || !next.FirstPublish {
		t.Fatalf("half-configured branch left behind: %+v", next)
	}
}

func checkInterruptedSyncCancellation(t *testing.T, s *IntegrationSessionService, f defaultSyncFixture, id string, edited bool) {
	t.Helper()
	session, err := s.store.load(id)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.beginCheckoutCancellation(&session); err != nil {
		t.Fatal(err)
	}
	// Git removed the addition but has yet to restore shared.txt or the index.
	if err := os.Remove(filepath.Join(f.local, "new.txt")); err != nil {
		t.Fatal(err)
	}
	if edited {
		writeWorkingFile(t, f.local, "shared.txt", "user edit\n")
	}
	restarted := NewIntegrationSessionService(NewGitService())
	restarted.store = s.store
	if !restarted.RecoverSessions().Success {
		t.Fatal("restart failed")
	}
	snap := restarted.GetProjectSession(f.local)
	if snap.Review == nil || !snap.Review.RestoreOnly || snap.CanFinish || snap.CanShare || restarted.FinishSession(id, "incoming").Success {
		t.Fatal("offered a save after cancellation started", snap)
	}
	result := restarted.CancelSession(id, "restore")
	if edited {
		data, err := os.ReadFile(filepath.Join(f.local, "shared.txt"))
		if snap.CancelAction != "" || result.Success || err != nil || string(data) != "user edit\n" {
			t.Fatal("outside edit not protected", snap, result)
		}
		return
	}
	if snap.CancelAction != "restore" || !result.Success || mergeInProgress(s.git, f.local) ||
		runGitOutput(t, f.local, "status", "--porcelain") != "" || revParse(t, f.local, "HEAD") != session.SourceOID ||
		revParse(t, f.remote, "release") != session.RemoteDestinationOID || restarted.GetProjectSession(f.local).BlocksSave {
		t.Fatal("cancellation did not restore the original checkout", snap, result)
	}
}

func TestSyncFastForwardRejectsChangedLinksBeforeCheckout(t *testing.T) {
	for _, path := range []string{"new-link", "shared.txt"} {
		t.Run(path, func(t *testing.T) {
			f := newDefaultSyncFixture(t, true)
			s := newTestIntegrationService(t)
			before := revParse(t, f.local, "HEAD")
			// Write the peer's tree directly so this also tests core.symlinks=false.
			runGitCmd(t, f.peer, "update-index", "--add", "--cacheinfo", "120000", revParse(t, f.peer, "HEAD:shared.txt"), path)
			runGitCmd(t, f.peer, "commit", "-m", "incoming link")
			runGitCmd(t, f.peer, "push", "origin", "release")
			result := NewProgressService(s).syncCurrentBranch(f.local, "link")
			if result.Success || !strings.Contains(result.Error, "symbolic link") || len(s.ListSessions(f.local)) != 0 ||
				revParse(t, f.local, "HEAD") != before || runGitOutput(t, f.local, "status", "--porcelain") != "" {
				t.Fatal("expected a refusal before checkout", result)
			}
		})
	}
}

func TestSyncFastForwardRejectsControllerAliases(t *testing.T) {
	for _, alias := range []string{"pump.ACD", "pump.preview/manifest.json", "Pump.preview/RSLogix5000Content/routine.xml"} {
		t.Run(alias, func(t *testing.T) {
			f := newDefaultSyncFixture(t, true)
			s := newTestIntegrationService(t)
			before := revParse(t, f.local, "HEAD")
			runGitCmd(t, f.peer, "config", "core.ignorecase", "false")
			blob := revParse(t, f.peer, "HEAD:shared.txt")
			for _, name := range []string{"Pump.ACD", "Pump.preview/RSLogix5000Content/Routine.xml", alias} {
				runGitCmd(t, f.peer, "update-index", "--add", "--cacheinfo", "100644", blob, name)
			}
			runGitCmd(t, f.peer, "commit", "-m", "ambiguous incoming files")
			runGitCmd(t, f.peer, "push", "origin", "release")
			result := NewProgressService(s).syncCurrentBranch(f.local, "alias")
			if result.Success || result.Error != syncLocations || len(s.ListSessions(f.local)) != 0 || revParse(t, f.local, "HEAD") != before ||
				runGitOutput(t, f.local, "status", "--porcelain") != "" {
				t.Fatal("expected a refusal before checkout", result)
			}
		})
	}
}

func TestSyncFastForwardLeavesUnchangedLinksAlone(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	runGitCmd(t, f.local, "update-index", "--add", "--cacheinfo", "120000", revParse(t, f.local, "HEAD:shared.txt"), "existing-link")
	runGitCmd(t, f.local, "restore", "--worktree", "--", "existing-link")
	runGitCmd(t, f.local, "commit", "-m", "existing link")
	runGitCmd(t, f.local, "push", "company", "release")
	runGitCmd(t, f.peer, "pull", "--ff-only")
	tip := commitFileAt(t, f.peer, "ordinary.txt", "incoming", "ordinary file")
	runGitCmd(t, f.peer, "push", "origin", "release")
	result := NewProgressService(newTestIntegrationService(t)).syncCurrentBranch(f.local, "unchanged link")
	if !result.Success || revParse(t, f.local, "HEAD") != tip {
		t.Fatal(result)
	}
}

func TestSyncFastForwardInterruptedBeforeRefUpdate(t *testing.T) {
	for _, step := range []string{"installed", "partial", "outside edit", "during-cancel", "edit-during-cancel"} {
		t.Run(step, func(t *testing.T) {
			f := newDefaultSyncFixture(t, true)
			s := newTestIntegrationService(t)
			before := revParse(t, f.local, "HEAD")
			commitFileAt(t, f.peer, "new.txt", "added\n", "added")
			tip := commitFileAt(t, f.peer, "shared.txt", "changed\n", "incoming")
			runGitCmd(t, f.peer, "push", "origin", "release")
			// Reject only the final local branch update. Git has already
			// installed the incoming files and index at this point.
			hook := filepath.Join(f.local, ".git", "hooks", "reference-transaction")
			script := "#!/bin/sh\nif test \"$1\" = prepared && grep -q ' refs/heads/release$'; then exit 1; fi\n"
			if err := os.WriteFile(hook, []byte(script), 0755); err != nil {
				t.Fatal(err)
			}
			preview := s.PrepareSync(f.local)
			result := s.syncProject(f.local, preview.Revision, true, func(target syncTarget, args ...string) CommandResult {
				if args[0] == "-c" && step == "partial" {
					runGitCmd(t, f.local, "restore", "--worktree", "--source="+tip, "--", "new.txt")
					return CommandResult{ExitCode: 1}
				}
				return s.git.forSyncTarget(target).RunGit(f.local, args...)
			})
			if result.Success || !s.RecoverSessions().Success {
				t.Fatal(result)
			}
			sessions := s.ListSessions(f.local)
			if len(sessions) != 1 {
				t.Fatal(sessions)
			}
			id := sessions[0].SessionID
			if review := s.GetSessionReview(id); !review.RestoreOnly || review.Error != "" || s.FinishSession(id).Success {
				t.Fatal("expected a restore-only checkpoint", review)
			}
			if s.CancelSession(id, "draft", "").Success || s.CancelSession(id, "ended").Success {
				t.Fatal("discarded the checkpoint without restoring the checkout")
			}
			if strings.HasSuffix(step, "during-cancel") {
				checkInterruptedSyncCancellation(t, s, f, id, step == "edit-during-cancel")
				return
			}
			if step == "outside edit" {
				writeActionFile(t, f.local, "shared.txt", []byte("my edit"))
				if s.CancelSession(id, "restore").Success {
					t.Fatal("accepted outside edit")
				}
				if data, err := os.ReadFile(filepath.Join(f.local, "shared.txt")); err != nil || string(data) != "my edit" {
					t.Fatal("overwrote the outside edit")
				}
				return
			}
			if r := s.CancelSession(id, "restore"); !r.Success || revParse(t, f.local, "HEAD") != before || runGitOutput(t, f.local, "status", "--porcelain") != "" || revParse(t, f.remote, "release") != tip {
				t.Fatal("failed to restore the checkout", r)
			}
		})
	}
}

func TestSyncRecoveryRebuildsComposedResult(t *testing.T) {
	s := newTestIntegrationService(t)
	f := newDefaultSyncFixture(t, true)
	commitFileAt(t, f.local, "mine", "mine", "mine")
	commitFileAt(t, f.peer, "theirs", "theirs", "theirs")
	f.createConflict(t)
	if result := NewProgressService(s).syncCurrentBranch(f.local, "review"); result.Outcome != syncOutcomeNeedsDecisions {
		t.Fatal(result)
	}
	id := s.ListSessions(f.local)[0].SessionID
	session, err := s.store.load(id)
	if err != nil {
		t.Fatal(err)
	}
	session.Review.Files[0].Choice = "incoming"
	session.PreparedTree, _, err = s.prepareReviewTree(session)
	if err != nil {
		t.Fatal(err)
	}
	session.PreparedIndex = reviewIndexDigest(s.git, f.local)
	session.PreparedFiles, err = pendingReviewFiles(s.git, f.local, session.PreparedTree)
	if err != nil {
		t.Fatal(err)
	}
	session.State = integrationStateApplying
	if err := s.store.save(session); err != nil {
		t.Fatal(err)
	}
	if err := s.startPreparedMerge(&session); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, f.local, "prune", "--expire=now")
	if !s.RecoverSessions().Success {
		t.Fatal("recovery failed")
	}
	if result := s.FinishSession(id, "incoming"); !result.Success || revParse(t, f.local, "HEAD^{tree}") != session.PreparedTree {
		t.Fatal("could not resume the confirmed tree after pruning", result)
	}
	if !s.CancelSession(id, "saved").Success {
		t.Fatal("could not keep the recovered result locally")
	}
}

func TestSyncFirstPublishWithStaleNarrowTracking(t *testing.T) {
	for _, step := range []string{"success", "restart", "other fetch"} {
		t.Run(step, func(t *testing.T) {
			s := newTestIntegrationService(t)
			f := newDefaultSyncFixture(t, true)
			runGitCmd(t, f.local, "checkout", "-b", "new")
			runGitCmd(t, f.local, "push", "company", "HEAD:refs/heads/new")
			runGitCmd(t, f.remote, "update-ref", "-d", "refs/heads/new")
			runGitCmd(t, f.local, "config", "remote.company.fetch", "+refs/heads/release:refs/remotes/company/release")
			const tracking = "refs/remotes/company/new"
			stale := revParse(t, f.local, tracking)
			other := revParse(t, f.local, "HEAD^")
			tip := commitFileAt(t, f.local, "change", "new work", "local change")
			preview := s.PrepareSync(f.local)
			if !preview.FirstPublish {
				t.Fatal(preview)
			}
			var result SyncResult
			start := func() {
				result = s.syncProject(f.local, preview.Revision, true, func(target syncTarget, args ...string) CommandResult {
					push := s.git.forSyncTarget(target).RunGit(f.local, args...)
					if args[0] != "push" || !push.Success || revParse(t, f.local, tracking) != stale {
						t.Fatal("expected a narrow push without a local tracking update", push)
					}
					switch step {
					case "restart":
						panic("push finished")
					case "other fetch":
						runGitCmd(t, f.local, "update-ref", tracking, other, stale)
					}
					return push
				})
			}
			if step == "restart" {
				interruptPublication(t, start)
				if !s.RecoverSessions().Success {
					t.Fatal("restart failed")
				}
				list := s.ListSessions(f.local)
				if len(list) != 1 || !s.ShareSession(list[0].SessionID).Success {
					t.Fatal("could not connect to the published branch", list)
				}
			} else {
				start()
				if step == "other fetch" {
					if result.Success || revParse(t, f.local, tracking) != other {
						t.Fatal("overwrote a concurrent tracking change", result)
					}
					if _, err := runGitAllowFail(t, f.local, "config", "--get", "branch.new.remote"); err == nil {
						t.Fatal("connected to an unverified tracking ref")
					}
					return
				}
				if !result.Success {
					t.Fatal(result)
				}
			}
			if revParse(t, f.remote, "new") != tip || revParse(t, f.local, tracking) != tip ||
				len(s.ListSessions(f.local)) != 0 || strings.TrimSpace(runGitOutput(t, f.local, "config", "branch.new.merge")) != "refs/heads/new" {
				t.Fatal("did not finish the exact connection")
			}
		})
	}
}

func TestSyncAndRecoveryRejectInheritedIndex(t *testing.T) {
	s, f, session := pausedSync(t)
	id := session.SessionID
	review := s.GetSessionReview(id)
	if !s.SaveSessionChoice(id, review.Revision, "shared.txt", "incoming", "").Success {
		t.Fatal("choice")
	}
	before := revParse(t, f.local, "HEAD")
	other := newDefaultSyncFixture(t, true)
	preview := s.PrepareSync(other.local)
	if preview.Error != "" {
		t.Fatal(preview.Error)
	}
	for _, repo := range []string{other.local, f.local} {
		t.Run(filepath.Base(repo), func(t *testing.T) {
			index, err := os.ReadFile(filepath.Join(repo, ".git", "index"))
			if err != nil {
				t.Fatal(err)
			}
			copy := filepath.Join(t.TempDir(), "index")
			if err := os.WriteFile(copy, index, 0600); err != nil {
				t.Fatal(err)
			}
			t.Setenv("GIT_INDEX_FILE", copy)
			if repo == other.local {
				if s.PrepareSync(repo).Error == "" {
					t.Error("Sync accepted an alternate index")
				}
				if r := s.syncProject(repo, preview.Revision, true, func(syncTarget, ...string) CommandResult {
					t.Fatal("started a transfer using the wrong index")
					return CommandResult{}
				}); r.Success {
					t.Fatal(r)
				}
			} else if s.GetSessionReview(id).Error != reviewEnvironmentError || s.FinishSession(id, "incoming").Success ||
				s.CancelSession(id, "draft", "incoming").Success || revParse(t, repo, "HEAD") != before {
				t.Fatal("accepted the review against a different index")
			}
		})
	}
	if !s.CancelSession(id, "draft", "incoming").Success {
		t.Fatal("could not resume the original draft")
	}
}
