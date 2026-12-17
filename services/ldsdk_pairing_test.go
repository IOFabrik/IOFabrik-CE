package services

import (
	"bytes"
	"fmt"
	"iofabrik/internal/acdpair"
	"iofabrik/internal/acdpairtest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/zalando/go-keyring"
)

func TestMain(m *testing.M) {
	if len(os.Args) > 1 && os.Args[1] == gitHubCredentialCommand && os.Getenv("IOFABRIK_TEST_GITHUB_CREDENTIAL_HELPER") == "1" {
		keyring.MockInit()
		fixture := gitHubCredentialFixtureToken
		if defaultGitHubAppSession.oauthApp {
			fixture = gitHubOAuthCredentialFixtureToken
		}
		if err := defaultGitHubAppSession.saveToken(githubAppToken{AccessToken: fixture}); err != nil {
			os.Exit(1)
		}
		_, code := RunGitHubCredentialCommand(os.Args[1:], os.Stdin, os.Stdout)
		os.Exit(code)
	}
	acdpairtest.Install()
	if handled, code := RunSaveHookCommand(os.Args[1:], os.Stdin, os.Stdout, os.Stderr); handled {
		os.Exit(code)
	}
	state, err := os.MkdirTemp("", "iofabrik-ldsdk-test-*")
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	// Tests must not share the installed app's SDK locks.
	previewStateDirectory = func() string { return state }
	code := m.Run()
	os.RemoveAll(state)
	os.Exit(code)
}

func pairedSaveFixture(t *testing.T) (*GitService, *PreviewGenerationService, string) {
	t.Helper()
	preview, repo, source := previewTestService(t)
	runGitCmd(t, repo, "checkout", "-b", "feat/pairing")
	writeActionFile(t, repo, "README.txt", []byte("base"))
	runGitCmd(t, repo, "add", "README.txt")
	runGitCmd(t, repo, "commit", "-m", "base")
	requirePreviewSuccess(t, generateTestPreview(t, preview, repo, source))
	return NewGitService(), preview, repo
}

func TestLicenseProviderCanDisableGeneration(t *testing.T) {
	SetLDSDKLicenseProvider(func() bool { return false })
	t.Cleanup(func() { SetLDSDKLicenseProvider(nil) })
	svc := NewPreviewGenerationService()
	svc.platformReady = func() error { t.Fatal("disabled SDK probe"); return nil }
	if svc.GeneratePreview("missing", "Controller.ACD", newPreviewOperationID()).Success {
		t.Fatal("enabled despite provider denial")
	}
	if (&SettingsService{}).GetFeatures().LDSDK.Enabled {
		t.Fatal("provider denial did not disable features")
	}

}

func TestPreviewVerifierIsDiagnosticAndIndependentOfLicense(t *testing.T) {
	_, _, repo := pairedSaveFixture(t)
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "generated preview")
	SetLDSDKLicenseProvider(func() bool { return false })
	t.Cleanup(func() { SetLDSDKLicenseProvider(nil) })
	var out, errout bytes.Buffer
	if handled, code := RunLDSDKCommand([]string{"--ldsdk-verify", "--repo", repo, "--commit", "HEAD"}, strings.NewReader(""), &out, &errout); !handled || code != 0 {
		t.Fatal(errout.String())
	}
	writeActionFile(t, repo, "Controller.preview/"+acdpair.ManifestName, []byte("{}"))
	runGitCmd(t, repo, "add", ".")
	if _, code := RunLDSDKCommand([]string{"--ldsdk-verify", "--repo", repo, "--staged"}, strings.NewReader(""), &out, &errout); code == 0 {
		t.Fatal("accepted invalid manifest")
	}
}

func TestOptionalPreviewUpdateAndSync(t *testing.T) {
	for _, sync := range []bool{false, true} {
		for _, invalid := range []bool{false, true} {
			t.Run(fmt.Sprintf("sync=%v/invalid=%v", sync, invalid), func(t *testing.T) {
				SetLDSDKLicenseProvider(func() bool { return false })
				t.Cleanup(func() { SetLDSDKLicenseProvider(nil) })
				repo := newFeatureBranchRepo(t)
				remote := t.TempDir()
				runGitCmd(t, remote, "init", "--bare")
				runGitCmd(t, repo, "remote", "add", "origin", remote)
				runGitCmd(t, repo, "push", "-u", "origin", "feature")
				incoming := createTestRepo(t)
				t.Cleanup(func() { cleanupTestRepo(t, incoming) })
				runGitCmd(t, incoming, "fetch", repo, "feature")
				runGitCmd(t, incoming, "checkout", "-b", "feature", "FETCH_HEAD")
				name := "incoming.txt"
				if invalid {
					name = "Controller.ACD"
				}
				commitFileAt(t, incoming, name, "new content", "incoming change")
				runGitCmd(t, incoming, "push", remote, "feature")
				want := actionGit(t, incoming, "rev-parse", "HEAD")
				SetLDSDKLicenseProvider(func() bool { return true })
				progress := NewProgressService()
				var success bool
				if sync {
					result := progress.SyncWithProgress(repo, "paired-sync", true, true)
					success = result.Success
				} else {
					success = progress.PullWithProgress(repo, "paired-update").Success
				}
				if !success {
					t.Fatalf("success=%v, invalid=%v", success, invalid)
				}
				if got := actionGit(t, repo, "rev-parse", "HEAD"); got != want {
					t.Fatal("wrong accepted destination", got, want)
				}
			})
		}
	}
}

func TestOptionalPreviewIntegrationFinishIgnoresPreviewPairing(t *testing.T) {
	SetLDSDKLicenseProvider(func() bool { return false })
	t.Cleanup(func() { SetLDSDKLicenseProvider(nil) })
	service := newTestIntegrationService(t)
	repo := newFeatureBranchRepo(t)
	commitFileAt(t, repo, "Controller.ACD", "external unpaired source", "external snapshot")
	snapshot := service.prepareReadinessLegacy(repo, false)
	if snapshot.State != integrationStateReady {
		t.Fatal(snapshot.State, snapshot.Error)
	}
	session, err := service.store.load(snapshot.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	SetLDSDKLicenseProvider(func() bool { return true })
	if result := service.FinishSession(snapshot.SessionID); !result.Success {
		t.Fatal(result.Error)
	}
	if got := strings.TrimSpace(actionGit(t, repo, "rev-parse", "refs/heads/main")); got != session.ResultOID {
		t.Fatal("destination did not accept the prepared result", got, session.ResultOID)
	}
	if got := actionGit(t, repo, "show", "main:Controller.ACD"); got != "external unpaired source" {
		t.Fatal("the prepared result lost the source", got)
	}
}

func TestOptionalPreviewPushPreservesLongRunningUserHook(t *testing.T) {
	if testing.Short() {
		t.Skip("exercises a pre-push hook exceeding the ordinary 30-second command timeout")
	}
	SetLDSDKLicenseProvider(func() bool { return true })
	t.Cleanup(func() { SetLDSDKLicenseProvider(nil) })
	repo := newFeatureBranchRepo(t)
	remote := t.TempDir()
	runGitCmd(t, remote, "init", "--bare")
	runGitCmd(t, repo, "remote", "add", "origin", remote)
	runGitCmd(t, repo, "push", "-u", "origin", "feature")
	commitFileAt(t, repo, "next.txt", "new work", "next save")
	hooks, err := gitAdminPath(NewCommandRunner(), repo, "hooks")
	if err != nil {
		t.Fatal(err)
	}
	// Real LFS pre-push hooks can spend more than 30 seconds uploading ACDs.
	if err := os.WriteFile(filepath.Join(hooks, "pre-push"), []byte("#!/bin/sh\nsleep 31\n"), 0700); err != nil {
		t.Fatal(err)
	}
	if result := NewProgressService().PushWithProgress(repo, "slow-user-hook"); !result.Success {
		t.Fatal(result.Error)
	}
	if actionGit(t, remote, "rev-parse", "refs/heads/feature") != actionGit(t, repo, "rev-parse", "HEAD") {
		t.Fatal("the valid snapshot was not published")
	}
}

func TestLDSDKDefaultsEnableExplicitPreviewGeneration(t *testing.T) {
	preview, repo, source := previewTestService(t)
	SetLDSDKLicenseProvider(nil)
	if !(&SettingsService{}).GetFeatures().LDSDK.Enabled {
		t.Fatal("LDSDK features must be enabled without a license provider")
	}
	requirePreviewSuccess(t, generateTestPreview(t, preview, repo, source))
}

func TestOptionalPreviewGitDestinations(t *testing.T) {
	for _, state := range []string{"missing", "stale", "edited", "unsigned", "malformed", "incomplete", "orphaned"} {
		for _, operation := range []string{"checkout", "switch", "merge", "reset", "branch", "reference"} {
			t.Run(state+"/"+operation, func(t *testing.T) {
				svc, _, repo := pairedSaveFixture(t)
				runGitCmd(t, repo, "checkout", "-b", "incoming")
				switch state {
				case "missing":
					if err := os.RemoveAll(filepath.Join(repo, "Controller.preview")); err != nil {
						t.Fatal(err)
					}
				case "stale":
					writeActionFile(t, repo, "Controller.ACD", []byte("later source"))
				case "edited":
					writeActionFile(t, repo, "Controller.preview/RSLogix5000Content/Routine.xml", []byte("manual edit"))
				case "unsigned":
					writeActionFile(t, repo, "Controller.preview/manifest.json", []byte("{}"))
				case "malformed":
					writeActionFile(t, repo, "Controller.preview/manifest.json", []byte("{"))
				case "incomplete":
					if err := os.Remove(filepath.Join(repo, "Controller.preview/RSLogix5000Content/Routine.xml")); err != nil {
						t.Fatal(err)
					}
				case "orphaned":
					if err := os.Remove(filepath.Join(repo, "Controller.ACD")); err != nil {
						t.Fatal(err)
					}
				}
				runGitCmd(t, repo, "add", ".")
				runGitCmd(t, repo, "commit", "-m", "ordinary preview snapshot")
				want := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
				runGitCmd(t, repo, "checkout", "feat/pairing")
				SetLDSDKLicenseProvider(func() bool { return true })
				t.Cleanup(func() { SetLDSDKLicenseProvider(nil) })
				args := map[string][]string{
					"checkout":  {"checkout", "incoming"},
					"switch":    {"switch", "incoming"},
					"merge":     {"merge", "--ff-only", "incoming"},
					"reset":     {"reset", "--hard", "incoming"},
					"branch":    {"branch", "accepted", "incoming"},
					"reference": {"update-ref", "refs/heads/accepted", "incoming"},
				}[operation]
				if result := svc.runner.RunGit(repo, args...); !result.Success {
					t.Fatalf("preview %s blocked %s: %+v", state, operation, result)
				}
				ref := "HEAD"
				if operation == "branch" || operation == "reference" {
					ref = "refs/heads/accepted"
				}
				if got := strings.TrimSpace(actionGit(t, repo, "rev-parse", ref)); got != want {
					t.Fatal("destination did not accept the snapshot", got, want)
				}
			})
		}
	}
}

func TestOptionalPreviewMergeContinuationAndRestore(t *testing.T) {
	repo := newFeatureBranchRepo(t)
	commitFileAt(t, repo, "Controller.ACD", "source without preview", "source")
	runGitCmd(t, repo, "checkout", "-b", "incoming")
	commitFileAt(t, repo, "Controller.preview/manifest.json", "malformed", "preview")
	commitFileAt(t, repo, "Controller.ACD", "later source", "source edit")
	incoming := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	runGitCmd(t, repo, "checkout", "feature")
	commitFileAt(t, repo, "other.txt", "unrelated", "unrelated work")
	svc := NewGitService()
	if result := svc.runner.RunGit(repo, "merge", "--no-ff", "--no-commit", "incoming"); !result.Success {
		t.Fatal(result.Stderr)
	}
	if !svc.GetMergeState(repo).InMerge {
		t.Fatal("expected unfinished merge")
	}
	if result := svc.CompleteMerge(repo, "merge ordinary previews"); !result.Success {
		t.Fatal(result.Error)
	}
	commitFileAt(t, repo, "Controller.ACD", "newer source", "newer source edit")
	if result := svc.RestoreFileAtCommit(repo, incoming, "Controller.ACD"); !result.Success {
		t.Fatal(result.Error)
	}
	data, err := os.ReadFile(filepath.Join(repo, "Controller.ACD"))
	if err != nil || string(data) != "later source" {
		t.Fatal("source was not restored", err)
	}
	manifest, err := os.ReadFile(filepath.Join(repo, "Controller.preview/manifest.json"))
	if err != nil || string(manifest) != "malformed" {
		t.Fatal("restore changed the preview", err)
	}
}

func TestOptionalPreviewPushPreservesUserHooks(t *testing.T) {
	for _, refuse := range []bool{false, true} {
		t.Run(fmt.Sprint(refuse), func(t *testing.T) {
			repo := newFeatureBranchRepo(t)
			commitFileAt(t, repo, "Controller.ACD", "source without preview", "unpaired source")
			remote := t.TempDir()
			runGitCmd(t, remote, "init", "--bare")
			runGitCmd(t, repo, "remote", "add", "origin", remote)
			runGitCmd(t, repo, "config", "branch.feature.remote", "origin")
			runGitCmd(t, repo, "config", "branch.feature.merge", "refs/heads/feature")
			hooks := filepath.Join(t.TempDir(), "custom hooks")
			if err := os.Mkdir(hooks, 0700); err != nil {
				t.Fatal(err)
			}
			runGitCmd(t, repo, "config", "core.hooksPath", hooks)
			record := filepath.Join(t.TempDir(), "push-input")
			t.Setenv("IOFABRIK_TEST_HOOK_INPUT", filepath.ToSlash(record))
			script := "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$IOFABRIK_TEST_HOOK_INPUT\"\ncat >> \"$IOFABRIK_TEST_HOOK_INPUT\"\n"
			if refuse {
				script += "exit 1\n"
			}
			if err := os.WriteFile(filepath.Join(hooks, "pre-push"), []byte(script), 0700); err != nil {
				t.Fatal(err)
			}
			if result := NewProgressService().PushWithProgress(repo, "optional-preview"); result.Success == refuse {
				t.Fatalf("user hook refusal=%v, result=%+v", refuse, result)
			}
			data, err := os.ReadFile(record)
			if err != nil || !strings.Contains(string(data), "origin\n") || !strings.Contains(string(data), "refs/heads/feature ") {
				t.Fatalf("pre-push hook lost its arguments or input: %q, %v", data, err)
			}
			accepted := NewCommandRunner().RunGit(remote, "rev-parse", "--verify", "refs/heads/feature")
			if accepted.Success == refuse {
				t.Fatal("remote did not retain the user hook's decision")
			}
		})
	}
}

func TestOptionalPreviewPreservesReferenceHooks(t *testing.T) {
	for _, refuse := range []bool{false, true} {
		t.Run(fmt.Sprint(refuse), func(t *testing.T) {
			repo := newFeatureBranchRepo(t)
			commitFileAt(t, repo, "Controller.ACD", "source without preview", "unpaired source")
			hooks, err := gitAdminPath(NewCommandRunner(), repo, "hooks")
			if err != nil {
				t.Fatal(err)
			}
			record := filepath.Join(t.TempDir(), "reference-input")
			t.Setenv("IOFABRIK_TEST_HOOK_INPUT", filepath.ToSlash(record))
			script := "#!/bin/sh\nif test \"$1\" = prepared; then cat >> \"$IOFABRIK_TEST_HOOK_INPUT\"; "
			if refuse {
				script += "exit 1; "
			}
			script += "fi\n"
			if err := os.WriteFile(filepath.Join(hooks, "reference-transaction"), []byte(script), 0700); err != nil {
				t.Fatal(err)
			}
			result := NewCommandRunner().RunGit(repo, "branch", "accepted")
			if result.Success == refuse {
				t.Fatalf("user hook refusal=%v, result=%+v", refuse, result)
			}
			data, err := os.ReadFile(record)
			if err != nil || !strings.Contains(string(data), "refs/heads/accepted") {
				t.Fatalf("reference hook lost its input: %q, %v", data, err)
			}
			if NewCommandRunner().RunGit(repo, "show-ref", "--verify", "refs/heads/accepted").Success == refuse {
				t.Fatal("reference did not retain the user hook's decision")
			}
		})
	}
}

func TestSelectedSaveHooksPreserveSelection(t *testing.T) {
	for _, action := range []string{"selected", "unselected", "refuse", "switch", "detach"} {
		t.Run(action, func(t *testing.T) {
			repo := newFeatureBranchRepo(t)
			commitFileAt(t, repo, "Controller.preview/notes.txt", "base", "preview without source")
			writeActionFile(t, repo, "Controller.preview/notes.txt", []byte("selected edit"))
			writeActionFile(t, repo, "other.txt", []byte("staged"))
			runGitCmd(t, repo, "add", "other.txt")
			writeActionFile(t, repo, "other.txt", []byte("working"))
			before := actionGit(t, repo, "rev-parse", "refs/heads/feature")
			hooks := filepath.Join(t.TempDir(), "custom hooks")
			if err := os.Mkdir(hooks, 0700); err != nil {
				t.Fatal(err)
			}
			runGitCmd(t, repo, "config", "core.hooksPath", hooks)
			script := "#!/bin/sh\n"
			switch action {
			case "selected":
				script += "printf hook > Controller.preview/notes.txt\ngit add -- Controller.preview/notes.txt\n"
			case "unselected":
				script += "printf hook > other.txt\ngit add -- other.txt\n"
			case "refuse":
				script += "exit 1\n"
			case "switch":
				runGitCmd(t, repo, "branch", "other")
				script += "git symbolic-ref HEAD refs/heads/other\n"
			case "detach":
				script += "git checkout --detach\n"
			}
			if err := os.WriteFile(filepath.Join(hooks, "pre-commit"), []byte(script), 0700); err != nil {
				t.Fatal(err)
			}
			index, err := gitAdminPath(NewCommandRunner(), repo, "index")
			if err != nil {
				t.Fatal(err)
			}
			original, err := os.ReadFile(index)
			if err != nil {
				t.Fatal(err)
			}
			result := NewGitService().CommitFiles(repo, "save preview information", []string{"Controller.preview/notes.txt"})
			if result.Success != (action == "selected") {
				t.Fatalf("action=%s result=%+v", action, result)
			}
			if action == "selected" {
				if got := actionGit(t, repo, "show", "HEAD:Controller.preview/notes.txt"); got != "hook" {
					t.Fatal("selected hook edits were not saved", got)
				}
				if got := actionGit(t, repo, "show", ":other.txt"); got != "staged" {
					t.Fatal("unrelated staged content changed", got)
				}
			} else {
				if got := actionGit(t, repo, "rev-parse", "refs/heads/feature"); got != before {
					t.Fatal("a refused Save advanced the captured branch")
				}
				if action == "switch" && actionGit(t, repo, "rev-parse", "refs/heads/other") != before {
					t.Fatal("Save advanced a different branch after a hook switched HEAD")
				}
				after, err := os.ReadFile(index)
				if err != nil || !bytes.Equal(original, after) {
					t.Fatal("a refused Save changed the real index", err)
				}
			}
		})
	}
}

func TestSelectedSaveUnbornBranchWithDisabledHooks(t *testing.T) {
	repo := createSaveTestRepo(t)
	t.Cleanup(func() { cleanupTestRepo(t, repo) })
	writeActionFile(t, repo, "disabled-hooks", nil)
	runGitCmd(t, repo, "config", "core.hooksPath", "disabled-hooks")
	writeActionFile(t, repo, "Controller.ACD", []byte("source without preview"))
	if result := NewGitService().CommitFiles(repo, "initial source", []string{"Controller.ACD"}); !result.Success {
		t.Fatal(result.Error)
	}
	if got := actionGit(t, repo, "show", "HEAD:Controller.ACD"); got != "source without preview" {
		t.Fatal("initial selected Save did not save the source", got)
	}
}
