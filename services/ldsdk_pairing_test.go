package services

import (
	"bytes"
	"fmt"
	"iofabrik/internal/acdpair"
	"iofabrik/internal/acdpairtest"
	"iofabrik/internal/ldsdkprotocol"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Scoped hooks re-enter the executable before starting the GUI (or tests).
func TestMain(m *testing.M) {
	acdpairtest.Install()
	if handled, code := RunLDSDKCommand(os.Args[1:], os.Stdin, os.Stdout, os.Stderr); handled {
		os.Exit(code)
	}
	state, err := os.MkdirTemp("", "iofabrik-ldsdk-test-*")
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	// Default-enabled operations must not share the installed app's SDK locks.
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
	return NewGitService(preview), preview, repo
}

func TestPairedSavePreservesUnrelatedIndex(t *testing.T) {
	svc, preview, repo := pairedSaveFixture(t)
	preview.runHelper = nil // Reuse must work without another SDK call.
	writeActionFile(t, repo, "other.txt", []byte("staged"))
	runGitCmd(t, repo, "add", "other.txt")
	writeActionFile(t, repo, "other.txt", []byte("working"))
	result := svc.CommitFiles(repo, "paired", []string{"Controller.ACD"})
	if !result.Success {
		t.Fatal(result.Error)
	}
	if err := verifyACDRevision(svc.runner, repo, "HEAD"); err != nil {
		t.Fatal(err)
	}
	if got := actionGit(t, repo, "show", ":other.txt"); got != "staged" {
		t.Fatal(got)
	}
	if svc.runner.RunGit(repo, "cat-file", "-e", "HEAD:other.txt").Success {
		t.Fatal("committed unrelated staging")
	}
}

func TestPairedSaveRejectsHookMutation(t *testing.T) {
	for _, hook := range []string{"pre-commit", "commit-msg"} {
		t.Run(hook, func(t *testing.T) {
			svc, _, repo := pairedSaveFixture(t)
			before := actionGit(t, repo, "rev-parse", "HEAD")
			writeActionFile(t, repo, "other.txt", []byte("staged"))
			runGitCmd(t, repo, "add", "other.txt")
			index, _ := gitAdminPath(svc.runner, repo, "index")
			beforeIndex, _ := os.ReadFile(index)
			hooks := filepath.Join(repo, "custom hooks")
			if err := os.Mkdir(hooks, 0700); err != nil {
				t.Fatal(err)
			}
			runGitCmd(t, repo, "config", "core.hooksPath", "custom hooks")
			script := "#!/bin/sh\nprintf tampered > Controller.ACD\ngit add -- Controller.ACD\n"
			if err := os.WriteFile(filepath.Join(hooks, hook), []byte(script), 0700); err != nil {
				t.Fatal(err)
			}
			result := svc.CommitFiles(repo, "hook mutation", []string{"Controller.ACD"})
			if hook == "commit-msg" && result.Success {
				// Git may have frozen its tree before commit-msg. Later edits must remain unsaved.
				if err := verifyACDRevision(svc.runner, repo, "HEAD"); err != nil {
					t.Fatal(err)
				}
				if got := actionGit(t, repo, "show", ":Controller.ACD"); got == "tampered" {
					t.Fatal("index no longer reflects accepted tree")
				}
				return
			}
			if result.Success {
				t.Fatal("accepted a hook-corrupted pair")
			}
			if actionGit(t, repo, "rev-parse", "HEAD") != before {
				t.Fatal("branch advanced")
			}
			afterIndex, _ := os.ReadFile(index)
			if !bytes.Equal(beforeIndex, afterIndex) {
				t.Fatal("failed Save changed real index")
			}
		})
	}
}

func TestPairedGatePreservesReferenceHookInput(t *testing.T) {
	svc, _, repo := pairedSaveFixture(t)
	hooks, _ := gitAdminPath(svc.runner, repo, "hooks")
	script := "#!/bin/sh\nif test \"$1\" = prepared; then cat >> reference-input.txt; fi\n"
	if err := os.WriteFile(filepath.Join(hooks, "reference-transaction"), []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	if result := svc.CommitFiles(repo, "paired", []string{"Controller.ACD"}); !result.Success {
		t.Fatal(result.Error)
	}
	got, _ := os.ReadFile(filepath.Join(repo, "reference-input.txt"))
	if !strings.Contains(string(got), "refs/heads/feat/pairing") {
		t.Fatalf("reference hook lost stdin: %q", got)
	}
}

func TestLDSDKDefaultsEnablePreviewAndPairedSave(t *testing.T) {
	preview, repo, source := previewTestService(t)
	SetLDSDKLicenseProvider(nil)
	if !(&SettingsService{}).GetFeatures().LDSDK.Enabled || !NewCommandRunner().ldsdkActive() {
		t.Fatal("LDSDK features must be enabled without a license provider")
	}
	requirePreviewSuccess(t, generateTestPreview(t, preview, repo, source))
	svc := NewGitService(preview)
	if result := svc.CommitFiles(repo, "Save default LDSDK pair", []string{"Controller.ACD"}); !result.Success {
		t.Fatal(result.Error)
	}
	if err := verifyACDRevision(svc.runner, repo, "HEAD"); err != nil {
		t.Fatal(err)
	}
}

func TestLicenseGateAndCapturedPolicy(t *testing.T) {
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
	disabled := NewCommandRunner().withLDSDKPolicy()
	SetLDSDKLicenseProvider(func() bool { return true })
	enabled := NewCommandRunner().withLDSDKPolicy()
	if disabled.ldsdkActive() || !enabled.ldsdkActive() || !(&SettingsService{}).GetFeatures().LDSDK.Enabled {
		t.Fatal("wrong license policy")
	}
	SetLDSDKLicenseProvider(func() bool { return false })
	if !enabled.ldsdkActive() || NewCommandRunner().withLDSDKPolicy().ldsdkActive() {
		t.Fatal("in-flight policy changed")
	}
}

func TestPairedVerifierIndependentOfLicense(t *testing.T) {
	svc, _, repo := pairedSaveFixture(t)
	if result := svc.CommitFiles(repo, "paired", []string{"Controller.ACD"}); !result.Success {
		t.Fatal(result.Error)
	}
	SetLDSDKLicenseProvider(func() bool { return false })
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

func TestPairedSaveGeneratesRepairsAndDeletes(t *testing.T) {
	svc, preview, repo := pairedSaveFixture(t)
	calls := 0
	preview.runHelper = previewFakeHelper(t, func(_ ldsdkprotocol.Request) { calls++ })
	if err := os.RemoveAll(filepath.Join(repo, "Controller.preview")); err != nil {
		t.Fatal(err)
	}
	if result := svc.CommitFiles(repo, "first automatic generation", []string{"Controller.ACD"}); !result.Success {
		t.Fatal(result.Error)
	}
	if calls != 1 {
		t.Fatalf("generations %d", calls)
	}
	// A deleted generated file enrolls the whole group and repairs from the ACD.
	path := "Controller.preview/RSLogix5000Content/Routine.xml"
	if err := os.Remove(filepath.Join(repo, path)); err != nil {
		t.Fatal(err)
	}
	// Force one valid generated difference, so repairing the deleted file still has a Save.
	writeActionFile(t, repo, "Controller.ACD", []byte("new source"))
	if result := svc.CommitFiles(repo, "repair", []string{path}); !result.Success {
		t.Fatal(result.Error)
	}
	if calls != 2 {
		t.Fatal(calls)
	}
	writeActionFile(t, repo, "Controller.preview/notes.txt", []byte("unrelated"))
	if err := os.Remove(filepath.Join(repo, "Controller.ACD")); err != nil {
		t.Fatal(err)
	}
	if result := svc.CommitFiles(repo, "delete project", []string{"Controller.ACD"}); !result.Success {
		t.Fatal(result.Error)
	}
	if _, err := os.Stat(filepath.Join(repo, "Controller.preview/notes.txt")); err != nil {
		t.Fatal("lost unrelated wrapper file")
	}
	if err := verifyACDRevision(svc.runner, repo, "HEAD"); err != nil {
		t.Fatal(err)
	}
}

func TestPairedSaveRenamesWithoutSDK(t *testing.T) {
	for _, target := range []string{"Renamed.ACD", "Controller.acd", "Moved/Renamed.ACD"} {
		t.Run(target, func(t *testing.T) {
			svc, preview, repo := pairedSaveFixture(t)
			if result := svc.CommitFiles(repo, "base", []string{"Controller.ACD"}); !result.Success {
				t.Fatal(result.Error)
			}
			preview.runHelper = nil
			readSignature := func(source string) acdpair.Signature {
				t.Helper()
				data, err := os.ReadFile(filepath.Join(repo, acdpair.Preview(source), acdpair.ManifestName))
				if err != nil {
					t.Fatal(err)
				}
				var manifest acdpair.Manifest
				if err := acdpair.Decode(data, &manifest); err != nil {
					t.Fatal(err)
				}
				return manifest.Signature
			}
			before := readSignature("Controller.ACD")
			if err := os.MkdirAll(filepath.Dir(filepath.Join(repo, target)), 0700); err != nil {
				t.Fatal(err)
			}
			runGitCmd(t, repo, "mv", "Controller.ACD", target)
			if result := svc.CommitFiles(repo, "rename", []string{target}); !result.Success {
				t.Fatal(result.Error)
			}
			if err := verifyACDRevision(svc.runner, repo, "HEAD"); err != nil {
				t.Fatal(err)
			}
			if readSignature(target) != before {
				t.Fatal("rename changed the signature")
			}
		})
	}
}

func TestPairedSaveSourceChangeAndPolicyChange(t *testing.T) {
	svc, preview, repo := pairedSaveFixture(t)
	before := actionGit(t, repo, "rev-parse", "HEAD")
	os.RemoveAll(filepath.Join(repo, "Controller.preview"))
	preview.runHelper = previewFakeHelper(t, func(_ ldsdkprotocol.Request) {
		SetLDSDKLicenseProvider(func() bool { return false })
		writeActionFile(t, repo, "Controller.ACD", []byte("later Studio save"))
	})
	result := svc.CommitFiles(repo, "racing source", []string{"Controller.ACD"})
	if result.Success || !strings.Contains(result.Error, "changed") {
		t.Fatalf("%+v", result)
	}
	if actionGit(t, repo, "rev-parse", "HEAD") != before {
		t.Fatal("branch changed")
	}
}

func TestPairedChangedRenamePreservesDestination(t *testing.T) {
	for _, collision := range []bool{false, true} {
		t.Run(fmt.Sprint(collision), func(t *testing.T) {
			svc, preview, repo := pairedSaveFixture(t)
			if result := svc.CommitFiles(repo, "base", []string{"Controller.ACD"}); !result.Success {
				t.Fatal(result.Error)
			}
			target := "Controller.acd"
			if collision {
				target = "Other.ACD"
				writeActionFile(t, repo, "Other.preview/notes.txt", []byte("keep"))
				preview.runHelper = nil // A collision must be rejected before SDK entry.
			}
			runGitCmd(t, repo, "mv", "Controller.ACD", target)
			writeActionFile(t, repo, target, []byte("changed after rename"))
			err := svc.relocateACDPreview(preview, repo, "Controller.ACD", target)
			if collision {
				if err == nil || !strings.Contains(err.Error(), "already exists") {
					t.Fatalf("expected collision: %v", err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			snapshot, err := workingACDGroup(repo, target)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := acdpair.ValidateGroup(snapshot, target); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestPairedGateUnbornBranchAndDisabledUserHooks(t *testing.T) {
	SetLDSDKLicenseProvider(func() bool { return true })
	t.Cleanup(func() { SetLDSDKLicenseProvider(nil) })
	repo := createTestRepo(t)
	t.Cleanup(func() { cleanupTestRepo(t, repo) })
	runner := NewCommandRunner().withLDSDKPolicy()
	if result := runner.RunGit(repo, "checkout", "-b", "feat/unborn"); !result.Success {
		t.Fatal(result.Stderr)
	}
	writeActionFile(t, repo, "disabled-hooks", nil)
	runGitCmd(t, repo, "config", "core.hooksPath", "disabled-hooks")
	writeActionFile(t, repo, "notes.txt", []byte("ordinary initial save"))
	runGitCmd(t, repo, "add", "notes.txt")
	if result := runner.RunGit(repo, "commit", "-m", "initial"); !result.Success {
		t.Fatal(result.Stderr)
	}
}

func TestPairedIncomingAndDisabledBehavior(t *testing.T) {
	svc, _, repo := pairedSaveFixture(t)
	before := actionGit(t, repo, "rev-parse", "HEAD")
	SetLDSDKLicenseProvider(func() bool { return false })
	runGitCmd(t, repo, "checkout", "-b", "external")
	runGitCmd(t, repo, "add", "Controller.ACD")
	runGitCmd(t, repo, "commit", "-m", "invalid external snapshot")
	runGitCmd(t, repo, "checkout", "feat/pairing")
	SetLDSDKLicenseProvider(func() bool { return true })
	for _, args := range [][]string{{"checkout", "external"}, {"merge", "--ff-only", "external"}} {
		if result := svc.runner.RunGit(repo, args...); result.Success {
			t.Fatalf("accepted %v", args)
		}
		if actionGit(t, repo, "rev-parse", "HEAD") != before {
			t.Fatal("advanced branch")
		}
	}
	// Fetch/history and ordinary Git remain accessible with the gate disabled.
	SetLDSDKLicenseProvider(func() bool { return false })
	if result := svc.runner.RunGit(repo, "checkout", "external"); !result.Success {
		t.Fatal(result.Stderr)
	}
}

func TestPairedLFSRequiresLocalPayload(t *testing.T) {
	svc, _, repo := pairedSaveFixture(t)
	runGitCmd(t, repo, "lfs", "install", "--local")
	writeActionFile(t, repo, ".gitattributes", []byte("*.ACD filter=lfs diff=lfs merge=lfs -text\n"))
	runGitCmd(t, repo, "add", "Controller.ACD", ".gitattributes", "Controller.preview")
	tree := strings.TrimSpace(actionGit(t, repo, "write-tree"))
	if err := verifyACDLocalPayloads(svc.runner, repo, tree); err != nil {
		t.Fatal(err)
	}
	if result := svc.CommitFiles(repo, "LFS pair", []string{"Controller.ACD", ".gitattributes"}); !result.Success {
		t.Fatal(result.Error)
	}
	stored := actionGit(t, repo, "show", "HEAD:Controller.ACD")
	digest, pointer, err := acdpair.LFSPointer([]byte(stored))
	if err != nil || !pointer {
		t.Fatalf("not an LFS pointer: %v", err)
	}
	media := ""
	for _, line := range strings.Split(actionGit(t, repo, "lfs", "env"), "\n") {
		if value, ok := strings.CutPrefix(strings.TrimSuffix(line, "\r"), "LocalMediaDir="); ok {
			media = value
		}
	}
	location := filepath.Join(media, digest.SHA256[:2], digest.SHA256[2:4], digest.SHA256)
	writeActionFile(t, repo, "Controller.ACD", []byte(stored))
	if err := os.Remove(location); err != nil {
		t.Fatal(err)
	}
	if err := verifyACDRevision(svc.runner, repo, "HEAD"); err != nil {
		t.Fatalf("SDK-free pointer verification: %v", err)
	}
	writeActionFile(t, repo, "new.txt", []byte("new"))
	before := actionGit(t, repo, "rev-parse", "HEAD")
	if result := svc.CommitFiles(repo, "missing payload", []string{"new.txt"}); result.Success || !strings.Contains(result.Error, "LFS") {
		t.Fatalf("%+v", result)
	}
	if actionGit(t, repo, "rev-parse", "HEAD") != before {
		t.Fatal("advanced without payload")
	}
	// A pointer-only working file must never be sent to the SDK or reused as binary data.
	writeActionFile(t, repo, "Controller.ACD", []byte(stored))
	if err := os.Remove(filepath.Join(repo, "Controller.preview/manifest.json")); err != nil {
		t.Fatal(err)
	}
	if result := svc.CommitFiles(repo, "missing source", []string{"Controller.preview/manifest.json"}); result.Success || !strings.Contains(result.Error, "Download") {
		t.Fatalf("%+v", result)
	}
}

func TestPairedSaveRejectsUnselectedHookEdits(t *testing.T) {
	svc, _, repo := pairedSaveFixture(t)
	hooks, _ := gitAdminPath(svc.runner, repo, "hooks")
	if err := os.WriteFile(filepath.Join(hooks, "pre-commit"), []byte("#!/bin/sh\nprintf hook > README.txt\ngit add -- README.txt\n"), 0700); err != nil {
		t.Fatal(err)
	}
	before := actionGit(t, repo, "rev-parse", "HEAD")
	if result := svc.CommitFiles(repo, "must refuse", []string{"Controller.ACD"}); result.Success {
		t.Fatal("hook enrolled an unselected file")
	}
	if actionGit(t, repo, "rev-parse", "HEAD") != before {
		t.Fatal("branch advanced")
	}
}

func TestPairedGateRejectsInvalidPush(t *testing.T) {
	svc, _, repo := pairedSaveFixture(t)
	SetLDSDKLicenseProvider(func() bool { return false })
	runGitCmd(t, repo, "add", "Controller.ACD")
	runGitCmd(t, repo, "commit", "-m", "invalid")
	remote := t.TempDir()
	runGitCmd(t, remote, "init", "--bare")
	SetLDSDKLicenseProvider(func() bool { return true })
	if result := svc.runner.RunGit(repo, "push", remote, "HEAD:refs/heads/external"); result.Success {
		t.Fatal("published invalid snapshot")
	}
	if svc.runner.RunGit(remote, "rev-parse", "--verify", "refs/heads/external").Success {
		t.Fatal("remote branch advanced")
	}
	runGitCmd(t, repo, "remote", "add", "origin", remote)
	runGitCmd(t, repo, "config", "branch.feat/pairing.remote", "origin")
	runGitCmd(t, repo, "config", "branch.feat/pairing.merge", "refs/heads/feat/pairing")
	result := NewProgressService().PushWithProgress(repo, "invalid-pair")
	if result.Success || strings.Contains(result.Error, "IOFABRIK_ACD_GATE:") || !strings.Contains(result.Error, acdPairMessage) {
		t.Fatalf("pairing failure needs translated recovery guidance: %+v", result)
	}
	_, _, message := parseGitProgress("IOFABRIK_ACD_GATE: refs/heads/work: Controller.ACD: stale hash")
	if message != acdPairMessage {
		t.Fatal("progress exposed internal gate diagnostics", message)
	}
}

func TestPairedGateSurvivesLicenseLossDuringGeneration(t *testing.T) {
	svc, preview, repo := pairedSaveFixture(t)
	if err := os.RemoveAll(filepath.Join(repo, "Controller.preview")); err != nil {
		t.Fatal(err)
	}
	preview.runHelper = previewFakeHelper(t, func(_ ldsdkprotocol.Request) { SetLDSDKLicenseProvider(func() bool { return false }) })
	hooks, _ := gitAdminPath(svc.runner, repo, "hooks")
	if err := os.WriteFile(filepath.Join(hooks, "pre-commit"), []byte("#!/bin/sh\nprintf later > Controller.ACD\ngit add -- Controller.ACD\n"), 0700); err != nil {
		t.Fatal(err)
	}
	before := actionGit(t, repo, "rev-parse", "HEAD")
	if result := svc.CommitFiles(repo, "must stay gated", []string{"Controller.ACD"}); result.Success {
		t.Fatal("license loss skipped final gate")
	}
	if actionGit(t, repo, "rev-parse", "HEAD") != before {
		t.Fatal("branch advanced")
	}
}

func TestPairedSaveDoesNotEnrollUnselectedACD(t *testing.T) {
	svc, _, repo := pairedSaveFixture(t)
	writeActionFile(t, repo, "Unselected.ACD", []byte("unselected source"))
	if result := svc.CommitFiles(repo, "selected pair", []string{"Controller.ACD"}); !result.Success {
		t.Fatal(result.Error)
	}
	if svc.runner.RunGit(repo, "cat-file", "-e", "HEAD:Unselected.ACD").Success {
		t.Fatal("enrolled unselected source")
	}
	if _, err := os.Stat(filepath.Join(repo, "Unselected.preview")); !os.IsNotExist(err) {
		t.Fatal("generated unselected output")
	}
}

func TestPairedSaveMultipleSourcesAbortTogether(t *testing.T) {
	svc, preview, repo := pairedSaveFixture(t)
	if err := os.RemoveAll(filepath.Join(repo, "Controller.preview")); err != nil {
		t.Fatal(err)
	}
	writeActionFile(t, repo, "Second.ACD", []byte("second source"))
	calls := 0
	preview.runHelper = previewFakeHelper(t, func(request ldsdkprotocol.Request) {
		calls++
		if strings.HasSuffix(request.SourceACDPath, "Second.ACD") {
			writeActionFile(t, repo, "Second.ACD", []byte("later save"))
		}
	})
	before := actionGit(t, repo, "rev-parse", "HEAD")
	if result := svc.CommitFiles(repo, "all or nothing", []string{"Controller.ACD", "Second.ACD"}); result.Success {
		t.Fatal("partially saved the request")
	}
	if calls != 2 || actionGit(t, repo, "rev-parse", "HEAD") != before {
		t.Fatal("wrong multi-project outcome")
	}
	snapshot, err := workingACDGroup(repo, "Controller.ACD")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := acdpair.ValidateGroup(snapshot, "Controller.ACD"); err != nil {
		t.Fatalf("first complete output was lost: %v", err)
	}
}

func TestPairedSavePreservesNestedSourceBeforeDeletion(t *testing.T) {
	svc, preview, repo := pairedSaveFixture(t)
	if result := svc.CommitFiles(repo, "base", []string{"Controller.ACD"}); !result.Success {
		t.Fatal(result.Error)
	}
	nested := "Controller.preview/RSLogix5000Content/Nested.ACD"
	writeActionFile(t, repo, nested, []byte("authoritative nested source"))
	if err := os.Remove(filepath.Join(repo, "Controller.ACD")); err != nil {
		t.Fatal(err)
	}
	preview.runHelper = nil
	before := actionGit(t, repo, "rev-parse", "HEAD")
	if result := svc.CommitFiles(repo, "delete parent", []string{"Controller.ACD"}); result.Success {
		t.Fatal("accepted overlapping ownership")
	}
	data, err := os.ReadFile(filepath.Join(repo, nested))
	if err != nil || string(data) != "authoritative nested source" {
		t.Fatal("deleted an unselected authoritative source", err)
	}
	if actionGit(t, repo, "rev-parse", "HEAD") != before {
		t.Fatal("advanced branch after ownership rejection")
	}
}

func TestPairedProgressUpdateAndSync(t *testing.T) {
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
				before := actionGit(t, repo, "rev-parse", "HEAD")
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
				if success == invalid {
					t.Fatalf("success=%v, invalid=%v", success, invalid)
				}
				if invalid {
					want = before
				}
				if got := actionGit(t, repo, "rev-parse", "HEAD"); got != want {
					t.Fatal("wrong accepted destination", got, want)
				}
			})
		}
	}
}

func TestPairedFinishCapturesLicenseBeforeCheckingSession(t *testing.T) {
	SetLDSDKLicenseProvider(func() bool { return false })
	t.Cleanup(func() { SetLDSDKLicenseProvider(nil) })
	service := newTestIntegrationService(t)
	repo := newFeatureBranchRepo(t)
	commitFileAt(t, repo, "Controller.ACD", "external unpaired source", "external snapshot")
	snapshot := service.prepareReadinessLegacy(repo, false)
	if snapshot.State != integrationStateReady {
		t.Fatal(snapshot.State, snapshot.Error)
	}
	before := actionGit(t, repo, "rev-parse", "refs/heads/main")
	calls := 0
	SetLDSDKLicenseProvider(func() bool { calls++; return calls == 1 })
	if result := service.FinishSession(snapshot.SessionID); result.Success {
		t.Fatal("license loss during Finish bypassed validation")
	}
	if actionGit(t, repo, "rev-parse", "refs/heads/main") != before {
		t.Fatal("advanced destination with an invalid pair")
	}
}

func TestPairedPushPreservesLongRunningUserHook(t *testing.T) {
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
