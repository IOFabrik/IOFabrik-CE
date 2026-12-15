package services

import (
	"os"
	"path/filepath"
	"testing"
)

func TestRetiredFeatureUpdateMigratesWithoutChangingProject(t *testing.T) {
	for _, tc := range []struct {
		name, kind, remote string
		conflicted         bool
	}{
		{"conflicting", "feature-update", "origin", true},
		{"local", "feature-update", "", true},
		{"older-record", "", "origin", true},
		{"saved", "feature-update", "origin", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			service := newTestIntegrationService(t)
			repo := newFeatureBranchRepo(t)
			commitFileAt(t, repo, "shared.txt", "saved work\n", "saved work")
			runGitCmd(t, repo, "checkout", "main")
			incoming := commitFileAt(t, repo, "shared.txt", "incoming work\n", "incoming work")
			runGitCmd(t, repo, "checkout", "feature")
			state := integrationStateUpdated
			if tc.conflicted {
				if _, err := runGitAllowFail(t, repo, "merge", "main"); err == nil {
					t.Fatal("expected a conflict in the old Update fixture")
				}
				state = integrationStateNeedsDecisions
			} else {
				runGitCmd(t, repo, "merge", "-s", "ours", "main", "-m", "saved resolution")
			}
			head := revParse(t, repo, "HEAD")
			index := runGitOutput(t, repo, "ls-files", "--stage")
			status := runGitOutput(t, repo, "status", "--porcelain")
			content, err := os.ReadFile(filepath.Join(repo, "shared.txt"))
			if err != nil {
				t.Fatal(err)
			}
			id, err := newIntegrationSessionID()
			if err != nil {
				t.Fatal(err)
			}
			old := integrationSession{
				SessionID: id, RepositoryCommonDir: repositoryLockKey(service.git, repo),
				OpenProjectPath: repo, UpdateKind: tc.kind, RemoteName: tc.remote,
				SourceRef: "refs/heads/feature", SourceOID: head, FeatureOIDBeforeMerge: head,
				FeatureOIDAfterMerge: head, DestinationOID: incoming, RemoteDestinationOID: incoming,
				DestinationRef: "refs/heads/main", State: state,
			}
			if err := service.store.save(old); err != nil {
				t.Fatal(err)
			}
			if sessions := service.ListSessions(repo); len(sessions) != 0 {
				t.Fatalf("removed Update is still visible: %+v", sessions)
			}
			sibling := filepath.Join(t.TempDir(), "sibling")
			runGitCmd(t, repo, "worktree", "add", "-b", "sibling", sibling)
			if blocked := service.checkProjectWrite(sibling) != nil; blocked != tc.conflicted {
				t.Fatalf("wrong reservation before migration: blocked=%t", blocked)
			}
			if service.GetSessionState(id).SessionID != "" || service.ShareSession(id).Success ||
				service.CancelSession(id, "restore").Success || service.FinishSession(id).Success ||
				service.ResolveSessionConflictWithSide(id, "shared.txt", integrationSideTheirs).Success {
				t.Fatal("removed Update can still be acted on")
			}
			if result := service.RecoverSessions(); !result.Success {
				t.Fatal(result.Error)
			}
			if blocked := service.checkProjectWrite(sibling) != nil; blocked != tc.conflicted {
				t.Fatalf("wrong reservation after migration: blocked=%t", blocked)
			}
			path, _ := service.store.sessionPath(id)
			if tc.conflicted {
				recovered := service.GetSessionState(id)
				if recovered.UpdateKind != integrationKindMergeRecovery || recovered.State != integrationStateNeedsDecisions {
					t.Fatalf("unfinished merge was not migrated: %+v", recovered)
				}
			} else if _, err := os.Stat(path); !os.IsNotExist(err) {
				t.Fatalf("completed bookkeeping was not removed: %v", err)
			}
			after, err := os.ReadFile(filepath.Join(repo, "shared.txt"))
			if err != nil || string(after) != string(content) || revParse(t, repo, "HEAD") != head ||
				runGitOutput(t, repo, "ls-files", "--stage") != index ||
				runGitOutput(t, repo, "status", "--porcelain") != status {
				t.Fatal("retiring Update changed saved work, conflict decisions, or project files")
			}
			if state := NewGitService().GetMergeState(repo); state.InMerge != tc.conflicted {
				t.Fatal("the ordinary recovery controls lost the unfinished merge")
			}
		})
	}
}
