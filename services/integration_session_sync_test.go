package services

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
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
	runGitCmd(t, local, "branch", "-M", "local-main")
	runGitCmd(t, local, "remote", "add", "company", remote)
	runGitCmd(t, local, "push", "-u", "company", "HEAD:release")
	runGitCmd(t, local, "config", "push.default", "upstream")
	if knownDefault {
		if result := NewRepositorySettingsService().recordInitializedDefaultBranch(local, "local-main"); !result.Success {
			t.Fatal(result.Error)
		}
	}
	runGitCmd(t, local, "symbolic-ref", "refs/remotes/company/HEAD", "refs/remotes/company/release")

	peer := filepath.Join(root, "peer")
	runGitCmd(t, root, "clone", remote, peer)
	runGitCmd(t, peer, "config", "user.name", "Peer User")
	runGitCmd(t, peer, "config", "user.email", "peer@example.com")
	runGitCmd(t, peer, "config", "core.autocrlf", "false")

	return defaultSyncFixture{local: local, peer: peer, remote: remote}
}

func beginTestSync(t *testing.T, service *IntegrationSessionService, repo string) (string, bool, error) {
	t.Helper()
	target, err := resolveSyncTarget(service.git, repo)
	if err != nil {
		return "", false, err
	}
	session, err := service.newSync(repo, target)
	if err != nil || target.pullRef == "" {
		return "", false, err
	}
	session.State = integrationStateStarting
	session.RemoteDestinationOID, _ = service.revision(repo, target.remoteTrackingRef)
	session.DestinationOID = session.RemoteDestinationOID
	return session.SessionID, true, service.store.save(session)
}

func (f defaultSyncFixture) createConflict(t *testing.T) (localOID string, remoteOID string) {
	t.Helper()
	localOID = commitFileAt(t, f.local, "shared.txt", "current\n", "local change")
	remoteOID = commitFileAt(t, f.peer, "shared.txt", "incoming\n", "remote change")
	runGitCmd(t, f.peer, "push", "origin", "release")
	return localOID, remoteOID
}

func pullExpectingConflict(t *testing.T, repo string) {
	t.Helper()
	if output, err := runGitAllowFail(t, repo, "pull", "--no-rebase"); err == nil {
		t.Fatalf("expected pull conflict, got success:\n%s", output)
	}
}

func TestCautiousSyncLifecycle(t *testing.T) {
	for _, identity := range []string{"known", "unknown"} {
		t.Run(identity, func(t *testing.T) {
			for _, check := range []struct {
				name string
				run  func(*testing.T, bool)
			}{
				{"DefaultBranchSyncAdoptsConflictAndSharesExplicitRef", testDefaultBranchSyncAdoptsConflictAndSharesExplicitRef},
				{"ProgressDefaultBranchSyncReturnsStructuredDecisionOutcome", testProgressDefaultBranchSyncReturnsStructuredDecisionOutcome},
				{"DefaultBranchSyncShareFailurePreservesResultForRetry", testDefaultBranchSyncShareFailurePreservesResultForRetry},
				{"DefaultBranchSyncCancelRestoresCapturedRevision", testDefaultBranchSyncCancelRestoresCapturedRevision},
				{"DefaultBranchSyncShareUsesResolvedPushRemote", testDefaultBranchSyncShareUsesResolvedPushRemote},
				{"DefaultBranchSyncRestartReconcilesCapturedConflict", testDefaultBranchSyncRestartReconcilesCapturedConflict},
				{"DefaultBranchSyncRestartResumesAfterConflictFreePull", testDefaultBranchSyncRestartResumesAfterConflictFreePull},
			} {
				t.Run(check.name, func(t *testing.T) { check.run(t, identity == "known") })
			}
		})
	}
}

func testDefaultBranchSyncAdoptsConflictAndSharesExplicitRef(t *testing.T, knownDefault bool) {
	service := newTestIntegrationService(t)
	fixture := newDefaultSyncFixture(t, knownDefault)
	localOID, remoteOID := fixture.createConflict(t)

	if !service.RequiresSyncConfirmation(fixture.local) {
		t.Fatal("expected local-main tracking company/release to be eligible")
	}
	sessionID, eligible, err := beginTestSync(t, service, fixture.local)
	if err != nil || !eligible || sessionID == "" {
		t.Fatalf("begin default sync: id=%q eligible=%v err=%v", sessionID, eligible, err)
	}
	pullExpectingConflict(t, fixture.local)
	if !service.RecoverSessions().Success {
		t.Fatal("could not reopen legacy merge")
	}

	snapshot := service.GetSessionState(sessionID)
	if snapshot.State != integrationStateNeedsDecisions || snapshot.UpdateKind != integrationUpdateKindDefaultSync {
		t.Fatalf("unexpected adopted session: %+v", snapshot)
	}
	if snapshot.SourceBranch != "local-main" || snapshot.TargetBranch != "release" {
		t.Fatalf("expected custom branch mapping, got source=%q target=%q", snapshot.SourceBranch, snapshot.TargetBranch)
	}
	if got := strings.TrimSpace(runGitOutput(t, fixture.remote, "rev-parse", "refs/heads/release")); got != remoteOID {
		t.Fatalf("conflicted Sync pushed automatically: remote=%s want=%s", got, remoteOID)
	}

	if result := chooseAndFinishReview(t, service, sessionID, "shared.txt", "incoming"); !result.Success {
		t.Fatalf("resolve incoming: %s", result.Error)
	}
	updated := service.GetSessionState(sessionID)
	if updated.State != integrationStateUpdated {
		t.Fatalf("expected updated after final decision, got %+v", updated)
	}
	resultOID := revParse(t, fixture.local, "HEAD")
	parents := parentsOf(t, fixture.local, resultOID)
	if len(parents) != 2 || parents[0] != localOID || parents[1] != remoteOID {
		t.Fatalf("unexpected default Sync topology: %v", parents)
	}
	if got := strings.TrimSpace(runGitOutput(t, fixture.remote, "rev-parse", "refs/heads/release")); got != remoteOID {
		t.Fatalf("resolution pushed automatically: remote=%s want=%s", got, remoteOID)
	}

	if result := service.ShareSession(sessionID); !result.Success {
		t.Fatalf("explicit share failed: %s", result.Error)
	}
	if got := strings.TrimSpace(runGitOutput(t, fixture.remote, "rev-parse", "refs/heads/release")); got != resultOID {
		t.Fatalf("ShareSession did not update company/release: got=%s want=%s", got, resultOID)
	}
}

func testProgressDefaultBranchSyncReturnsStructuredDecisionOutcome(t *testing.T, knownDefault bool) {
	service := newTestIntegrationService(t)
	fixture := newDefaultSyncFixture(t, knownDefault)
	_, remoteOID := fixture.createConflict(t)
	progress := NewProgressService(service)
	progress.SetRepoEventBus(NewRepoEventBus())

	result := progress.syncCurrentBranch(fixture.local, "default-sync-conflict", false, false)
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

func testDefaultBranchSyncShareFailurePreservesResultForRetry(t *testing.T, knownDefault bool) {
	service := newTestIntegrationService(t)
	fixture := newDefaultSyncFixture(t, knownDefault)
	_, remoteOID := fixture.createConflict(t)
	sessionID, eligible, err := beginTestSync(t, service, fixture.local)
	if err != nil || !eligible {
		t.Fatalf("begin default sync: eligible=%v err=%v", eligible, err)
	}
	pullExpectingConflict(t, fixture.local)
	if !service.RecoverSessions().Success || service.GetSessionState(sessionID).State != integrationStateNeedsDecisions {
		t.Fatal("could not reopen legacy merge")
	}
	if result := chooseAndFinishReview(t, service, sessionID, "shared.txt", "incoming"); !result.Success {
		t.Fatal(result.Error)
	}
	resultOID := revParse(t, fixture.local, "HEAD")
	runGitCmd(t, fixture.local, "remote", "set-url", "--push", "company", filepath.Join(t.TempDir(), "unavailable.git"))
	if result := service.ShareSession(sessionID); result.Success || !strings.Contains(result.Error, "Keep local") {
		t.Fatalf("expected retry guidance: %+v", result)
	}
	if result := service.RecoverSessions(); !result.Success {
		t.Fatal(result.Error)
	}
	if snapshot := service.GetSessionState(sessionID); snapshot.State != integrationStateUpdated ||
		revParse(t, fixture.local, "HEAD") != resultOID || revParse(t, fixture.remote, "refs/heads/release") != remoteOID {
		t.Fatalf("failed sharing lost or published the saved result: %+v", snapshot)
	}
	runGitCmd(t, fixture.local, "config", "--unset", "remote.company.pushurl")
	if result := service.ShareSession(sessionID); !result.Success {
		t.Fatal(result.Error)
	}
	if revParse(t, fixture.remote, "refs/heads/release") != resultOID {
		t.Fatal("retry did not publish the original resolved result")
	}
}

func testDefaultBranchSyncCancelRestoresCapturedRevision(t *testing.T, knownDefault bool) {
	service := newTestIntegrationService(t)
	fixture := newDefaultSyncFixture(t, knownDefault)
	localOID, _ := fixture.createConflict(t)

	sessionID, eligible, err := beginTestSync(t, service, fixture.local)
	if err != nil || !eligible {
		t.Fatalf("begin default sync: eligible=%v err=%v", eligible, err)
	}
	pullExpectingConflict(t, fixture.local)
	if !service.RecoverSessions().Success || service.GetSessionState(sessionID).State != integrationStateNeedsDecisions {
		t.Fatal("could not reopen legacy merge")
	}
	if result := service.CancelSession(sessionID, "restore"); !result.Success {
		t.Fatalf("cancel default Sync: %s", result.Error)
	}
	if got := revParse(t, fixture.local, "HEAD"); got != localOID {
		t.Fatalf("cancel restored %s, want %s", got, localOID)
	}
	if status := strings.TrimSpace(runGitOutput(t, fixture.local, "status", "--porcelain")); status != "" {
		t.Fatalf("cancel left project dirty:\n%s", status)
	}
}

func testDefaultBranchSyncShareUsesResolvedPushRemote(t *testing.T, knownDefault bool) {
	service := newTestIntegrationService(t)
	fixture := newDefaultSyncFixture(t, knownDefault)
	_, upstreamOID := fixture.createConflict(t)
	publishRemote := filepath.Join(t.TempDir(), "publish.git")
	runGitCmd(t, filepath.Dir(publishRemote), "init", "--bare", publishRemote)
	runGitCmd(t, fixture.local, "remote", "add", "publish", publishRemote)
	runGitCmd(t, fixture.local, "config", "branch.local-main.pushRemote", "publish")
	runGitCmd(t, fixture.local, "config", "push.default", "current")

	sessionID, eligible, err := beginTestSync(t, service, fixture.local)
	if err != nil || !eligible {
		t.Fatalf("begin default sync: eligible=%v err=%v", eligible, err)
	}
	persisted, err := service.store.load(sessionID)
	if err != nil {
		t.Fatal(err)
	}
	if persisted.RemoteName != "publish" || persisted.ShareRef != "refs/heads/local-main" {
		t.Fatalf("unexpected resolved push target: remote=%q ref=%q", persisted.RemoteName, persisted.ShareRef)
	}
	pullExpectingConflict(t, fixture.local)
	if !service.RecoverSessions().Success || service.GetSessionState(sessionID).State != integrationStateNeedsDecisions {
		t.Fatal("could not reopen legacy merge")
	}
	if result := chooseAndFinishReview(t, service, sessionID, "shared.txt", "incoming"); !result.Success {
		t.Fatalf("resolve incoming: %s", result.Error)
	}
	if result := service.ShareSession(sessionID); !result.Success {
		t.Fatalf("share to pushRemote: %s", result.Error)
	}
	resultOID := revParse(t, fixture.local, "HEAD")
	if got := strings.TrimSpace(runGitOutput(t, publishRemote, "rev-parse", "refs/heads/local-main")); got != resultOID {
		t.Fatalf("pushRemote received %s, want %s", got, resultOID)
	}
	if got := strings.TrimSpace(runGitOutput(t, fixture.remote, "rev-parse", "refs/heads/release")); got != upstreamOID {
		t.Fatalf("explicit share unexpectedly updated pull remote: got=%s want=%s", got, upstreamOID)
	}
}

func testDefaultBranchSyncRestartReconcilesCapturedConflict(t *testing.T, knownDefault bool) {
	service := newTestIntegrationService(t)
	fixture := newDefaultSyncFixture(t, knownDefault)
	fixture.createConflict(t)

	sessionID, eligible, err := beginTestSync(t, service, fixture.local)
	if err != nil || !eligible {
		t.Fatalf("begin default sync: eligible=%v err=%v", eligible, err)
	}
	pullExpectingConflict(t, fixture.local)

	restarted := &IntegrationSessionService{
		git:       NewCommandRunner(),
		target:    NewGitService(),
		store:     service.store,
		preparing: map[string]bool{},
		scheduled: map[string]*time.Timer{},
	}
	if result := restarted.RecoverSessions(); !result.Success {
		t.Fatalf("recover sessions: %s", result.Error)
	}
	if snapshot := restarted.GetSessionState(sessionID); snapshot.State != integrationStateNeedsDecisions {
		t.Fatalf("restart did not adopt captured conflict: %+v", snapshot)
	}
}

func testDefaultBranchSyncRestartResumesAfterConflictFreePull(t *testing.T, knownDefault bool) {
	service := newTestIntegrationService(t)
	fixture := newDefaultSyncFixture(t, knownDefault)
	commitFileAt(t, fixture.local, "local.txt", "local\n", "local change")
	upstreamOID := commitFileAt(t, fixture.peer, "remote.txt", "remote\n", "remote change")
	runGitCmd(t, fixture.peer, "push", "origin", "release")

	sessionID, eligible, err := beginTestSync(t, service, fixture.local)
	if err != nil || !eligible {
		t.Fatalf("begin default sync: eligible=%v err=%v", eligible, err)
	}
	runGitCmd(t, fixture.local, "pull", "--no-rebase")
	resultOID := revParse(t, fixture.local, "HEAD")
	if got := strings.TrimSpace(runGitOutput(t, fixture.remote, "rev-parse", "refs/heads/release")); got != upstreamOID {
		t.Fatalf("test setup pushed local merge unexpectedly: got=%s want=%s", got, upstreamOID)
	}

	checkpointLegacyShare(t, service, sessionID)
	if result := service.RecoverSessions(); !result.Success {
		t.Fatalf("recover sessions: %s", result.Error)
	}
	if snapshot := service.GetSessionState(sessionID); snapshot.State != integrationStateUpdated {
		t.Fatalf("restart did not preserve conflict-free pull for explicit share: %+v", snapshot)
	}
	if result := service.ShareSession(sessionID); !result.Success {
		t.Fatalf("share resumed Sync: %s", result.Error)
	}
	if got := strings.TrimSpace(runGitOutput(t, fixture.remote, "rev-parse", "refs/heads/release")); got != resultOID {
		t.Fatalf("resumed share pushed %s, want %s", got, resultOID)
	}
}

func TestFeatureBranchSyncRecordsSessionWithoutDefaultConfirmation(t *testing.T) {
	service := newTestIntegrationService(t)
	fixture := newDefaultSyncFixture(t, true)
	runGitCmd(t, fixture.local, "checkout", "-b", "feature")
	runGitCmd(t, fixture.local, "push", "-u", "company", "feature")

	if service.RequiresSyncConfirmation(fixture.local) {
		t.Fatal("feature branch must not be eligible for default Sync adoption")
	}
	sessionID, eligible, err := beginTestSync(t, service, fixture.local)
	if err != nil || !eligible || sessionID == "" {
		t.Fatalf("feature branch has no recovery record: id=%q eligible=%v err=%v", sessionID, eligible, err)
	}
}

func TestSyncConfirmationUsesProjectIdentity(t *testing.T) {
	service := newTestIntegrationService(t)
	fixture := newDefaultSyncFixture(t, false)
	settings := NewRepositorySettingsService()
	if !service.RequiresSyncConfirmation(fixture.local) {
		t.Fatal("unknown identity must require confirmation")
	}
	runGitCmd(t, fixture.local, "remote", "add", "origin", "https://github.com/factory/project.git")
	fakeProjectDefault(t, "factory/project", "local-main")
	assertProjectDefault(t, settings.RefreshProjectDefaultBranch(fixture.local), "local-main", ProjectDefaultSourceGitHub)
	// The upstream's HEAD is irrelevant to project identity.
	runGitCmd(t, fixture.local, "symbolic-ref", "--delete", "refs/remotes/company/HEAD")
	if !service.RequiresSyncConfirmation(fixture.local) {
		t.Fatal("GitHub default without remote HEAD must require confirmation")
	}
	installFakeGh(t, "#!/bin/sh\nexit 1\n")
	settings.RefreshProjectDefaultBranch(fixture.local)
	if !service.RequiresSyncConfirmation(fixture.local) {
		t.Fatal("cached GitHub default must retain confirmation offline")
	}
	fakeProjectDefault(t, "factory/project", "Release/2026")
	settings.RefreshProjectDefaultBranch(fixture.local)
	if service.RequiresSyncConfirmation(fixture.local) {
		t.Fatal("known work branch must not be classified by its upstream's default")
	}
	// An identified default with no fetched commits is still known.
	runGitCmd(t, fixture.local, "branch", "-m", "Release/2026")
	if !service.RequiresSyncConfirmation(fixture.local) {
		t.Fatal("exact authoritative name must require confirmation")
	}
	runGitCmd(t, fixture.local, "branch", "-m", "release/2026")
	if service.RequiresSyncConfirmation(fixture.local) {
		t.Fatal("classification must preserve branch case")
	}
}

func TestSyncCapturesConfiguredRoutes(t *testing.T) {
	for _, mapping := range []string{"ordinary", "renamed", "narrow"} {
		t.Run(mapping, func(t *testing.T) {
			service := newTestIntegrationService(t)
			fixture := newDefaultSyncFixture(t, false)
			runGitCmd(t, fixture.local, "branch", "-m", "feature/pump")
			remoteOID := commitFileAt(t, fixture.peer, "remote.txt", "incoming\n", "remote change")
			runGitCmd(t, fixture.peer, "push", "origin", "release")
			commitFileAt(t, fixture.local, "local.txt", "local\n", "local change")
			publishRemote := filepath.Join(t.TempDir(), "publish.git")
			runGitCmd(t, filepath.Dir(publishRemote), "init", "--bare", publishRemote)
			runGitCmd(t, fixture.local, "remote", "add", "publish", publishRemote)
			runGitCmd(t, fixture.local, "config", "branch.feature/pump.pushRemote", "publish")
			runGitCmd(t, fixture.local, "config", "remote.publish.push", "refs/heads/feature/pump:refs/heads/review/pump")
			switch mapping {
			case "renamed":
				runGitCmd(t, fixture.local, "config", "remote.company.fetch", "+refs/heads/*:refs/remotes/company/mirror/*")
			case "narrow":
				runGitCmd(t, fixture.local, "config", "remote.company.fetch", "+refs/heads/unrelated:refs/remotes/company/unrelated")
			}
			result := NewProgressService(service).syncCurrentBranch(fixture.local, "routed-sync", false, false)
			if !result.Success {
				t.Fatalf("Sync failed: %+v", result)
			}
			resultOID := revParse(t, fixture.local, "HEAD")
			if got := revParse(t, publishRemote, "refs/heads/review/pump"); got != resultOID {
				t.Fatalf("wrong publication result: %s want %s", got, resultOID)
			}
			if got := revParse(t, fixture.remote, "refs/heads/release"); got != remoteOID {
				t.Fatal("Sync redirected publication to the pull remote")
			}
			if !service.git.RunGit(fixture.local, "merge-base", "--is-ancestor", remoteOID, "HEAD").Success {
				t.Fatal("Sync omitted upstream work")
			}
		})
	}
}

func TestUnknownSyncBlocksChangedRoutesAcrossDefaultChangeAndRestart(t *testing.T) {
	service := newTestIntegrationService(t)
	fixture := newDefaultSyncFixture(t, false)
	runGitCmd(t, fixture.local, "config", "remote.company.fetch", "+refs/heads/main:refs/remotes/company/main")
	_, remoteOID := fixture.createConflict(t)
	result := NewProgressService(service).syncCurrentBranch(fixture.local, "unknown-conflict", false, false)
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
	runGitCmd(t, fixture.local, "config", "branch.local-main.merge", "refs/heads/decoy")
	runGitCmd(t, fixture.local, "config", "remote.company.push", "refs/heads/local-main:refs/heads/decoy")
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
		if result := NewProgressService(service).syncCurrentBranch(fixture.local, "existing-review", false, false); result.Success {
			t.Fatal("new Sync bypassed the pending explicit share after default/routing changed")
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
	result := NewProgressService(service).syncCurrentBranch(fixture.local, "failed-push", false, false)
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
	runGitCmd(t, fixture.local, "config", "remote.company.push", "refs/heads/feature/new:refs/heads/release")
	runGitCmd(t, fixture.local, "checkout", "-b", "feature/new")
	commitFileAt(t, fixture.local, "new.txt", "new\n", "new branch")
	result := NewProgressService(service).syncCurrentBranch(fixture.local, "first-publication", false, false)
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
	fixture := newPivotIntegrationFixture(t)
	local := filepath.Join(t.TempDir(), "shallow")
	runGitCmd(t, filepath.Dir(local), "clone", "--no-local", "--depth=1", fixture.remotePath, local)
	runGitCmd(t, local, "config", "user.name", "Local User")
	runGitCmd(t, local, "config", "user.email", "local@example.com")
	runGitCmd(t, local, "config", "push.default", "simple")
	selectTestDefault(t, local, "main")
	main := revParse(t, local, "HEAD")
	runGitCmd(t, local, "checkout", "-b", "feature/pump")
	published := commitFileAt(t, local, "local.txt", "local\n", "local change")
	progress := NewProgressService(newTestIntegrationService(t))
	if result := progress.syncCurrentBranch(local, "publish", false, false); !result.Success {
		t.Fatalf("first Sync failed: %+v", result)
	}
	if got := revParse(t, fixture.remotePath, "refs/heads/feature/pump"); got != published {
		t.Fatalf("published %s, want %s", got, published)
	}

	peer := fixture.sharedClone
	runGitCmd(t, peer, "fetch", "origin")
	runGitCmd(t, peer, "checkout", "-b", "feature/pump", "origin/feature/pump")
	incoming := commitFileAt(t, peer, "incoming.txt", "incoming\n", "peer change")
	runGitCmd(t, peer, "push", "origin", "feature/pump")
	if result := progress.syncCurrentBranch(local, "pull-incoming", false, false); !result.Success {
		t.Fatalf("second Sync failed: %+v", result)
	}
	if got := revParse(t, local, "HEAD"); got != incoming {
		t.Fatalf("second Sync left HEAD at %s, want %s", got, incoming)
	}
	if got := revParse(t, fixture.remotePath, "refs/heads/main"); got != main {
		t.Fatal("Sync changed main")
	}
	if got := strings.TrimSpace(runGitOutput(t, local, "config", "--get-all", "remote.origin.fetch")); got != "+refs/heads/main:refs/remotes/origin/main" {
		t.Fatalf("Sync changed the shallow clone's fetch mapping: %q", got)
	}
}

func TestSyncRejectsEmptySecondUpstreamBeforePublishing(t *testing.T) {
	fixture := newDefaultSyncFixture(t, false)
	origin := filepath.Join(t.TempDir(), "origin.git")
	runGitCmd(t, fixture.local, "init", "--bare", origin)
	runGitCmd(t, fixture.local, "remote", "add", "origin", origin)
	runGitCmd(t, fixture.local, "config", "remote.company.fetch", "+refs/heads/main:refs/remotes/company/main")
	runGitCmd(t, fixture.local, "config", "--add", "branch.local-main.merge", "")

	result := NewProgressService(newTestIntegrationService(t)).syncCurrentBranch(fixture.local, "invalid-upstream", false, false)
	if result.Success || strings.TrimSpace(runGitOutput(t, origin, "for-each-ref", "refs/heads/")) != "" {
		t.Fatalf("malformed upstream allowed first publication: %+v", result)
	}
}

func TestSyncPreservesAnotherBranchTrackingRef(t *testing.T) {
	fixture := newDefaultSyncFixture(t, false)
	runGitCmd(t, fixture.local, "branch", "-m", "release")
	runGitCmd(t, fixture.local, "config", "push.default", "simple")
	runGitCmd(t, fixture.local, "config", "remote.company.fetch", "+refs/heads/other:refs/remotes/company/release")
	runGitCmd(t, fixture.peer, "push", "origin", "HEAD:refs/heads/other")
	runGitCmd(t, fixture.local, "fetch", "company")
	other := revParse(t, fixture.remote, "refs/heads/other")
	incoming := commitFileAt(t, fixture.peer, "incoming.txt", "incoming\n", "peer change")
	runGitCmd(t, fixture.peer, "push", "origin", "release")

	result := NewProgressService(newTestIntegrationService(t)).syncCurrentBranch(fixture.local, "remapped", false, false)
	if !result.Success || revParse(t, fixture.local, "HEAD") != incoming {
		t.Fatalf("did not pull release: %+v", result)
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
				runGitCmd(t, fixture.local, "config", "push.default", "simple")
			case "narrow-name-mismatch":
				runGitCmd(t, fixture.local, "config", "remote.company.fetch", "+refs/heads/main:refs/remotes/company/main")
				runGitCmd(t, fixture.local, "config", "push.default", "simple")
				runGitCmd(t, fixture.local, "config", "push.autoSetupRemote", "true")
			case "multiple-upstreams":
				runGitCmd(t, fixture.local, "config", "--add", "branch.local-main.merge", "refs/heads/release")
			case "push-nothing":
				runGitCmd(t, fixture.local, "config", "push.default", "nothing")
			}
			result := NewProgressService(service).syncCurrentBranch(fixture.local, "blocked-sync", false, false)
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
	result := NewProgressService(service).syncCurrentBranch(fixture.local, "failed-pull", false, false)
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
	runGitCmd(t, fixture.local, "remote", "set-url", "--push", "company", filepath.Join(t.TempDir(), "unavailable.git"))
	if result := NewProgressService(service).syncCurrentBranch(fixture.local, "failed-push", false, false); result.Success {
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
	runGitCmd(t, fixture.local, "config", "--unset", "remote.company.pushurl")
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
	if result := NewProgressService(service).syncCurrentBranch(fixture.local, "retry-sync", false, false); !result.Success {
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
	sessionID, _, err := beginTestSync(t, service, fixture.local)
	if err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, fixture.local, "pull", "--no-rebase")
	checkpointLegacyShare(t, service, sessionID)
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

func TestSyncStartingWithoutCheckpointNeverAdoptsExternalCommit(t *testing.T) {
	service := newTestIntegrationService(t)
	f := newDefaultSyncFixture(t, true)
	remote := revParse(t, f.remote, "release")
	id, _, err := beginTestSync(t, service, f.local)
	if err != nil {
		t.Fatal(err)
	}
	head := commitFileAt(t, f.local, "after.txt", "outside\n", "external save")
	if !service.RecoverSessions().Success || service.ShareSession(id).Success || service.GetSessionState(id).Active {
		t.Fatal("startup adopted an unverified external revision")
	}
	if revParse(t, f.local, "HEAD") != head || revParse(t, f.remote, "release") != remote {
		t.Fatal("startup changed a branch")
	}
}

func TestSyncFirstPublishChecksOneDestination(t *testing.T) {
	for _, ambiguous := range []bool{false, true} {
		f := newDefaultSyncFixture(t, true)
		runGitCmd(t, f.local, "checkout", "-b", "publish")
		other := filepath.Join(t.TempDir(), "other.git")
		runGitCmd(t, f.local, "init", "--bare", other)
		runGitCmd(t, f.local, "remote", "add", "origin", other)
		runGitCmd(t, f.local, "config", "branch.publish.pushRemote", "company")
		if ambiguous {
			runGitCmd(t, f.local, "remote", "set-url", "--add", "--push", "company", f.remote)
			runGitCmd(t, f.local, "remote", "set-url", "--add", "--push", "company", other)
		}
		result := NewProgressService(newTestIntegrationService(t)).syncCurrentBranch(f.local, "first", false, false)
		if result.Success == ambiguous {
			t.Fatalf("multiple destinations=%v: %+v", ambiguous, result)
		}
		if _, err := runGitAllowFail(t, other, "rev-parse", "--verify", "refs/heads/publish"); err == nil {
			t.Fatal("first publish used an unintended destination")
		}
		if ambiguous {
			if _, err := runGitAllowFail(t, f.remote, "rev-parse", "--verify", "refs/heads/publish"); err == nil {
				t.Fatal("ambiguous destination was used")
			}
		} else if revParse(t, f.local, "@{upstream}") != revParse(t, f.remote, "refs/heads/publish") || strings.TrimSpace(runGitOutput(t, f.local, "config", "branch.publish.remote")) != "company" {
			t.Fatal("first publish did not set the intended upstream")
		}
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
	if r := NewProgressService(service).syncCurrentBranch(f.local, "external", false, false); r.Success ||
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
	runGitCmd(t, f.local, "config", "branch.local-main.mergeOptions", "--no-commit")
	result := NewProgressService(service).syncCurrentBranch(f.local, "staged", false, false)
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
	if progress.syncCurrentBranch(f.local, "conflict", false, false).Outcome != syncOutcomeNeedsDecisions {
		t.Fatal("expected a conflict")
	}
	if len(service.ListSessions(linked)) != 0 {
		t.Fatal("another worktree exposed the review")
	}
	if err := service.checkProjectWrite(linked); err == nil || !strings.Contains(err.Error(), f.local) {
		t.Fatalf("missing owning worktree: %v", err)
	}
	if result := progress.syncCurrentBranch(linked, "other", false, false); result.Success || !strings.Contains(result.Error, f.local) {
		t.Fatalf("Sync must identify the owning worktree: %+v", result)
	}
}

func TestSyncRestartDoesNotAdoptEditsBeforeFirstReview(t *testing.T) {
	for _, stage := range []bool{false, true} {
		f := newDefaultSyncFixture(t, true)
		service := newTestIntegrationService(t)
		f.createConflict(t)
		id, _, err := beginTestSync(t, service, f.local)
		if err != nil {
			t.Fatal(err)
		}
		pullExpectingConflict(t, f.local)
		file := filepath.Join(f.local, "shared.txt")
		if err := os.WriteFile(file, []byte("edited while the app was closed\n"), 0644); err != nil {
			t.Fatal(err)
		}
		if stage {
			runGitCmd(t, f.local, "add", "shared.txt")
		}
		index := runGitOutput(t, f.local, "ls-files", "--stage")
		for range 2 {
			if !service.RecoverSessions().Success || service.GetSessionReview(id).Error == "" || service.CancelSession(id, "restore").Success || service.FinishSession(id).Success {
				t.Fatalf("adopted external edits before the first review, staged=%t", stage)
			}
		}
		if data, err := os.ReadFile(file); err != nil || string(data) != "edited while the app was closed\n" || runGitOutput(t, f.local, "ls-files", "--stage") != index {
			t.Fatal("startup changed outside work")
		}
	}
}

// Model a previous build crashing after its clean pull and before sharing.
func checkpointLegacyShare(t *testing.T, service *IntegrationSessionService, id string) {
	t.Helper()
	session, err := service.store.load(id)
	if err != nil {
		t.Fatal(err)
	}
	head := revParse(t, session.OpenProjectPath, "HEAD")
	// The initial tracking ref predates Pull. A resumable checkpoint
	// records the upstream revision actually included in the local save.
	session.RemoteDestinationOID = revParse(t, session.OpenProjectPath, session.RemoteDestinationRef)
	session.DestinationOID = session.RemoteDestinationOID
	session.FeatureOIDAfterMerge, session.ResultOID = head, head
	session.State = integrationStateSharing
	if err := service.store.save(session); err != nil {
		t.Fatal(err)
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
			result := NewProgressService(service).syncCurrentBranch(f.local, scenario, false, false)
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
			runGitCmd(t, f.local, "config", "branch.local-main.mergeOptions", "--squash --strategy=ort")
			remote := commitFileAt(t, f.peer, "incoming.txt", "peer\n", "incoming")
			runGitCmd(t, f.peer, "push", "origin", "release")
			var local string
			if step == "merge" {
				local = commitFileAt(t, f.local, "mine.txt", "mine\n", "local")
			}
			if got := NewProgressService(service).syncCurrentBranch(f.local, step, false, false); !got.Success {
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
	if got := NewProgressService(service).syncCurrentBranch(f.local, "hook", false, false); got.Success {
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
	for _, kind := range []string{"sync", "recovery"} {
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
				if r := NewProgressService(service).syncCurrentBranch(repo, "cancel", false, false); r.Success {
					t.Fatal("expected a pending merge")
				}
				id = service.ListSessions(repo)[0].SessionID
			} else {
				s, old, _ := newRetiredMergeFixture(t)
				service, repo, id = s, old.OpenProjectPath, old.SessionID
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
			if result := service.RecoverSessions(); !result.Success || service.GetSessionReview(id).Error != "" {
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
			if r := service.CancelSession(id, "restore"); !r.Success || runGitOutput(t, repo, "status", "--porcelain") != "" {
				t.Fatalf("safe retry failed: %+v", r)
			}
		})
	}
}

func TestSyncRemovedReviewOwner(t *testing.T) {
	for _, step := range []string{"draft", "saved", "applying", "recovery"} {
		t.Run(step, func(t *testing.T) {
			f := newDefaultSyncFixture(t, true)
			service := newTestIntegrationService(t)
			linked := filepath.Join(t.TempDir(), "linked")
			f.createConflict(t)
			runGitCmd(t, f.local, "worktree", "add", "-b", "linked", linked)
			runGitCmd(t, linked, "branch", "--set-upstream-to=company/release", "linked")
			if result := NewProgressService(service).syncCurrentBranch(linked, "linked", false, false); result.Outcome != syncOutcomeNeedsDecisions {
				t.Fatal(result)
			}
			id := service.ListSessions(linked)[0].SessionID
			if step == "saved" {
				if result := chooseAndFinishReview(t, service, id, "shared.txt", "incoming"); !result.Success {
					t.Fatal(result)
				}
			}
			if step == "applying" || step == "recovery" {
				session, err := service.store.load(id)
				if err != nil {
					t.Fatal(err)
				}
				if step == "applying" {
					session.State = integrationStateApplying
				} else {
					session.UpdateKind, session.Plan = integrationKindMergeRecovery, nil
				}
				if err := service.store.save(session); err != nil {
					t.Fatal(err)
				}
			}
			local, remote := revParse(t, f.local, "linked"), revParse(t, f.remote, "release")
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
			if !service.RecoverSessions().Success || len(service.ListSessions(f.local)) != 1 || !service.GetSessionReview(id).Ended {
				t.Fatal("removed worktree left no way to close the review")
			}
			if service.ShareSession(id).Success || service.FinishSession(id, "incoming").Success ||
				!service.CancelSession(id, "ended").Success || service.checkProjectWrite(f.local) != nil ||
				revParse(t, f.local, "linked") != local || revParse(t, f.remote, "release") != remote {
				t.Fatal("closing a removed review changed a branch or left a write guard")
			}
		})
	}
}

func TestSyncGuardsStandaloneProgressOperations(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	service := newTestIntegrationService(t)
	progress := NewProgressService(service)
	before, remote := f.createConflict(t)
	if r := progress.syncCurrentBranch(f.local, "draft", false, false); r.Outcome != syncOutcomeNeedsDecisions {
		t.Fatal(r)
	}
	id := service.ListSessions(f.local)[0].SessionID
	if r := progress.PullWithProgress(f.local, "pull"); r.Success || !strings.Contains(r.Error, "review") ||
		mergeInProgress(service.git, f.local) || revParse(t, f.local, "HEAD") != before {
		t.Fatal("a standalone update bypassed the draft")
	}
	if r := chooseAndFinishReview(t, service, id, "shared.txt", "incoming"); !r.Success {
		t.Fatal(r)
	}
	if r := progress.PushWithProgress(f.local, "push"); r.Success || !strings.Contains(r.Error, "review") || revParse(t, f.remote, "release") != remote {
		t.Fatal("a standalone share bypassed the session")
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
			result := NewProgressService(service).syncCurrentBranch(f.local, scenario, false, false)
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
	if r := NewProgressService(newTestIntegrationService(t)).syncCurrentBranch(local, "shallow", false, false); !r.Success {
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
	runGitCmd(t, f.local, "checkout", "local-main")
	if r := NewProgressService(newTestIntegrationService(t)).syncCurrentBranch(f.local, "exact", false, false); !r.Success {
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
	if r := progress.syncCurrentBranch(f.local, "blocked", false, false); r.Success || revParse(t, f.local, "HEAD") != before {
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
	if r := progress.syncCurrentBranch(f.local, "retry", false, false); !r.Success || revParse(t, f.local, "HEAD") != after {
		t.Fatalf("retry failed: %+v", r)
	}
}

func TestSyncRejectsMappingsThatUpdateLocalBranches(t *testing.T) {
	for _, step := range []string{"fetch", "publish", "first", "startup", "progress", "alias", "private-alias", "dangling-alias", "first-alias", "push-alias", "startup-alias"} {
		t.Run(step, func(t *testing.T) {
			f := newDefaultSyncFixture(t, true)
			progress := NewProgressService(newTestIntegrationService(t))
			runGitCmd(t, f.local, "checkout", "-b", "unrelated")
			private := commitFileAt(t, f.local, "private.txt", "unshared\n", "other work")
			runGitCmd(t, f.local, "checkout", "local-main")
			remote := commitFileAt(t, f.peer, "peer.txt", "shared\n", "peer work")
			runGitCmd(t, f.peer, "push", "origin", "release")
			switch step {
			case "alias":
				runGitCmd(t, f.local, "symbolic-ref", "refs/remotes/company/release", "refs/heads/unrelated")
			case "private-alias":
				runGitCmd(t, f.local, "config", "remote.company.fetch", "+refs/heads/other:refs/remotes/company/other")
				target, err := resolveSyncTarget(progress.runner, f.local)
				if err != nil || !strings.HasPrefix(target.remoteTrackingRef, "refs/iofabrik/sync/") {
					t.Fatalf("missing private tracking ref: %+v %v", target, err)
				}
				runGitCmd(t, f.local, "symbolic-ref", target.remoteTrackingRef, "refs/heads/unrelated")
			case "dangling-alias", "startup-alias":
				runGitCmd(t, f.local, "symbolic-ref", "refs/remotes/company/release", "refs/heads/unborn")
			case "first-alias":
				runGitCmd(t, f.local, "checkout", "-b", "new")
				runGitCmd(t, f.local, "symbolic-ref", "refs/remotes/company/new", "refs/heads/unborn")
			case "push-alias":
				runGitCmd(t, f.local, "remote", "add", "publish", f.remote)
				runGitCmd(t, f.local, "config", "branch.local-main.pushRemote", "publish")
				runGitCmd(t, f.local, "config", "remote.publish.push", "refs/heads/local-main:refs/heads/review")
				runGitCmd(t, f.local, "config", "remote.publish.fetch", "+refs/heads/*:refs/remotes/publish/mirror/*")
				runGitCmd(t, f.local, "symbolic-ref", "refs/remotes/publish/mirror/review", "refs/heads/unborn")
			case "publish":
				runGitCmd(t, f.local, "remote", "add", "publish", f.remote)
				runGitCmd(t, f.local, "config", "branch.local-main.pushRemote", "publish")
				runGitCmd(t, f.local, "config", "remote.publish.push", "refs/heads/local-main:refs/heads/review")
				runGitCmd(t, f.local, "config", "remote.publish.fetch", "+refs/heads/review:refs/heads/unrelated")
			case "first":
				runGitCmd(t, f.local, "checkout", "-b", "new")
				runGitCmd(t, f.local, "config", "remote.company.fetch", "+refs/heads/new:refs/heads/unrelated")
			default:
				runGitCmd(t, f.local, "config", "--add", "remote.company.fetch", "+refs/heads/release:refs/heads/unrelated")
			}
			before := revParse(t, f.local, "HEAD")
			var success bool
			switch step {
			case "startup", "startup-alias":
				success = NewGitService().Pull(f.local).Success
			case "progress":
				success = progress.PullWithProgress(f.local, step).Success
			default:
				success = progress.syncCurrentBranch(f.local, step, false, false).Success
			}
			if success || revParse(t, f.local, "unrelated") != private || revParse(t, f.local, "HEAD") != before ||
				revParse(t, f.remote, "release") != remote || runGitOutput(t, f.remote, "for-each-ref", "refs/heads/new", "refs/heads/review") != "" ||
				runGitOutput(t, f.local, "for-each-ref", "refs/heads/unborn") != "" {
				t.Fatalf("unsafe %s mapping accepted or changed a branch", step)
			}
		})
	}
}

func TestSyncEndpointIdentityPreservesPathSpaces(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	git := newTestIntegrationService(t).git
	before := syncEndpointIdentity(git, f.local, "company", true)
	runGitCmd(t, f.local, "remote", "set-url", "--push", "company", f.remote+" ")
	after := syncEndpointIdentity(git, f.local, "company", true)
	if before == "" || after == "" || before == after {
		t.Fatal("distinct local path names have the same sharing destination")
	}
}

func TestSyncMovedRelativeRemote(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	s := newTestIntegrationService(t)
	_, incoming := f.createConflict(t)
	linked := filepath.Join(filepath.Dir(f.remote), "linked")
	moved := filepath.Join(t.TempDir(), "moved")
	other := filepath.Join(filepath.Dir(moved), "company.git")
	runGitCmd(t, f.local, "clone", "--bare", f.remote, other)
	runGitCmd(t, f.local, "worktree", "add", "-b", "linked", linked)
	runGitCmd(t, linked, "branch", "--set-upstream-to=company/release", "linked")
	runGitCmd(t, linked, "remote", "set-url", "company", "../company.git")
	if r := NewProgressService(s).syncCurrentBranch(linked, "linked", false, false); r.Outcome != syncOutcomeNeedsDecisions {
		t.Fatal(r)
	}
	id := s.ListSessions(linked)[0].SessionID
	if r := chooseAndFinishReview(t, s, id, "shared.txt", "incoming"); !r.Success {
		t.Fatal(r)
	}
	saved := revParse(t, linked, "HEAD")
	runGitCmd(t, f.local, "worktree", "move", linked, moved)
	if !s.RecoverSessions().Success || len(s.ListSessions(moved)) != 1 {
		t.Fatal("lost the saved result after moving its working copy")
	}
	if r := s.ShareSession(id); r.Success || !strings.Contains(r.Error, "Keep local") ||
		revParse(t, other, "release") != incoming || revParse(t, f.remote, "release") != incoming ||
		!s.CancelSession(id, "saved").Success || revParse(t, moved, "HEAD") != saved {
		t.Fatal("relative remote changed beneath a saved Sync", r)
	}
}

func TestSyncHonorsTagSetting(t *testing.T) {
	for _, tags := range []bool{false, true} {
		f := newDefaultSyncFixture(t, true)
		tip := commitFileAt(t, f.peer, "new", "next", "advance release")
		runGitCmd(t, f.peer, "tag", "release-tag")
		runGitCmd(t, f.peer, "tag", "alias")
		runGitCmd(t, f.peer, "push", "--tags", "origin", "release")
		if !tags {
			runGitCmd(t, f.local, "symbolic-ref", "refs/tags/alias", "refs/heads/unrelated")
		}
		if r := NewProgressService(newTestIntegrationService(t)).syncCurrentBranch(f.local, "tags", true, tags); !r.Success ||
			revParse(t, f.local, "HEAD") != tip || runGitOutput(t, f.local, "for-each-ref", "refs/heads/unrelated") != "" ||
			(runGitOutput(t, f.local, "for-each-ref", "refs/tags/release-tag") != "") != tags {
			t.Fatalf("fetch tags = %t changed unrelated refs or ignored the setting: %+v", tags, r)
		}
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
			runGitCmd(t, f.local, "worktree", "add", "-b", "linked", linked)
			runGitCmd(t, linked, "branch", "--set-upstream-to=company/release", "linked")
			if result := NewProgressService(service).syncCurrentBranch(linked, "linked", false, false); result.Outcome != syncOutcomeNeedsDecisions {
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
				if len(service.ListSessions(f.local)) != 1 || !service.GetSessionReview(id).Ended || !service.CancelSession(id, "ended").Success {
					t.Fatal("an unrelated folder at the old location hid the removed review")
				}
				return
			}
			if step == "live" {
				session, err := service.store.load(id)
				if err != nil {
					t.Fatal(err)
				}
				session.PreparedTree, err = service.prepareReviewTree(session)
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
					session.State, session.FeatureOIDAfterMerge, session.ResultOID = integrationStateApplying, "", ""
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
	if r := NewProgressService(service).syncCurrentBranch(f.local, "draft", false, false); r.Outcome != syncOutcomeNeedsDecisions {
		t.Fatal(r)
	}
	id := service.ListSessions(f.local)[0].SessionID
	original := repositoryCoordinatorRunner
	t.Cleanup(func() { repositoryCoordinatorRunner = original })
	repositoryCoordinatorRunner = &beforeSyncLockRunner{gitAdminPathRunner: original, beforeLock: func() {
		if r := service.CancelSession(id, "draft"); !r.Success {
			t.Fatal(r)
		}
	}}
	if r := service.RecoverSessions(); !r.Success || len(service.ListSessions(f.local)) != 0 {
		t.Fatalf("closing a draft interrupted startup: %+v", r)
	}
}

func TestSyncOlderResultNeedsFreshConnection(t *testing.T) {
	service := newTestIntegrationService(t)
	f := newDefaultSyncFixture(t, true)
	f.createConflict(t)
	id := openLegacyConflict(t, service, f.local)
	session, err := service.store.load(id)
	if err != nil {
		t.Fatal(err)
	}
	session.PushIdentity, session.UpstreamRemote = "", ""
	if err := service.store.save(session); err != nil {
		t.Fatal(err)
	}
	if r := chooseAndFinishReview(t, service, id, "shared.txt", "incoming"); !r.Success || !strings.Contains(r.Message, "Keep local") {
		t.Fatalf("missing local-only guidance: %+v", r)
	}
	if !service.RecoverSessions().Success || service.GetSessionState(id).ShareDestination != "" || service.ShareSession(id).Success || !service.CancelSession(id, "saved").Success {
		t.Fatal("old result offered to share with an unverified destination")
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
				result = s.shareLocked(current, func(args ...string) CommandResult {
					runGitCmd(t, f.remote, "update-ref", "-d", ref)
					before = ""
					return s.git.RunGit(f.local, args...)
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
		r := NewProgressService(newTestIntegrationService(t)).syncCurrentBranch(f.local, "new", false, false)
		if r.Success || revParse(t, f.remote, "new") != before {
			t.Fatal("first publication adopted or advanced an existing branch", r)
		}
		if _, err := runGitAllowFail(t, f.local, "config", "--get", "branch.new.merge"); err == nil {
			t.Fatal("set tracking without creating the branch")
		}
	}
}

func TestSyncFailedPushDoesNotConsultAnUnrelatedFetchServer(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	s := newTestIntegrationService(t)
	f.createConflict(t)
	publish := filepath.Join(t.TempDir(), "push.git")
	runGitCmd(t, f.local, "init", "--bare", publish)
	runGitCmd(t, f.local, "remote", "set-url", "--push", "company", publish)
	if r := NewProgressService(s).syncCurrentBranch(f.local, "review", false, false); r.Outcome != syncOutcomeNeedsDecisions {
		t.Fatal(r)
	}
	id := s.ListSessions(f.local)[0].SessionID
	if r := chooseAndFinishReview(t, s, id, "shared.txt", "incoming"); !r.Success {
		t.Fatal(r)
	}
	// The fetch server has this exact result. The push server has no branch.
	runGitCmd(t, f.local, "push", f.remote, "HEAD:refs/heads/release")
	plantFailingHooks(t, f.local, t.TempDir(), "pre-push")
	if r := s.ShareSession(id); r.Success || strings.Contains(r.Error, "Keep local") || len(s.ListSessions(f.local)) != 1 ||
		runGitOutput(t, publish, "for-each-ref", "refs/heads") != "" {
		t.Fatal("a response from the wrong server determined the outcome", r)
	}
}

func TestSyncCannotRepublishOlderSaveWithoutPullIdentity(t *testing.T) {
	s, f, session := pausedSync(t)
	id := session.SessionID
	if r := chooseAndFinishReview(t, s, id, "shared.txt", "incoming"); !r.Success {
		t.Fatal(r)
	}
	old, err := s.store.load(id)
	if err != nil {
		t.Fatal(err)
	}
	old.PullIdentity = ""
	if err := s.store.save(old); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, f.remote, "update-ref", "-d", "refs/heads/release")
	if !s.RecoverSessions().Success || s.GetSessionState(id).ShareDestination != "" || s.ShareSession(id).Success ||
		!s.CancelSession(id, "saved").Success || runGitOutput(t, f.remote, "for-each-ref", "refs/heads/release") != "" {
		t.Fatal("an older result recreated a deleted branch")
	}
}

func TestStartupPullFetchesOnlyTheConfiguredBranch(t *testing.T) {
	for _, path := range []string{"startup", "progress"} {
		t.Run(path, func(t *testing.T) {
			f := newDefaultSyncFixture(t, true)
			release := commitFileAt(t, f.peer, "release.txt", "incoming", "release")
			runGitCmd(t, f.peer, "push", "origin", "release")
			commitFileAt(t, f.peer, "extra.txt", "unrelated", "extra")
			runGitCmd(t, f.peer, "push", "origin", "HEAD:refs/heads/extra")
			// Git skips a symbolic destination under a wildcard mapping,
			// but follows it when that branch has an explicit mapping too.
			runGitCmd(t, f.local, "config", "--add", "remote.company.fetch", "+refs/heads/extra:refs/remotes/company/extra")
			runGitCmd(t, f.local, "symbolic-ref", "refs/remotes/company/extra", "refs/heads/unborn")
			var result OperationResult
			if path == "progress" {
				result = NewProgressService(newTestIntegrationService(t)).PullWithProgress(f.local, path)
			} else {
				result = NewGitService().Pull(f.local)
			}
			if !result.Success || revParse(t, f.local, "HEAD") != release ||
				runGitOutput(t, f.local, "for-each-ref", "refs/heads/unborn") != "" {
				t.Fatal("pull did not isolate the selected upstream", result)
			}
		})
	}
}
