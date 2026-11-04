package services

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"iofabrik/internal/acdpair"
	"iofabrik/internal/acdpairtest"
	"iofabrik/internal/ldsdkprotocol"
)

func previewTestService(t *testing.T) (*PreviewGenerationService, string, string) {
	t.Helper()
	SetLDSDKLicenseProvider(func() bool { return true })
	t.Cleanup(func() { SetLDSDKLicenseProvider(nil) })
	data := t.TempDir()
	previousStateDirectory := previewStateDirectory
	previewStateDirectory = func() string { return filepath.Join(data, "IOFabrik", "LDSDK") }
	t.Cleanup(func() { previewStateDirectory = previousStateDirectory })
	t.Setenv("XDG_CACHE_HOME", data)
	if os.PathSeparator == '\\' {
		t.Setenv("LOCALAPPDATA", data)
	}
	root := createTestRepo(t)
	t.Cleanup(func() { cleanupTestRepo(t, root) })
	source := filepath.Join(root, "Controller.ACD")
	if err := os.WriteFile(source, []byte("original ACD bytes"), 0600); err != nil {
		t.Fatal(err)
	}
	s := NewPreviewGenerationService()
	s.platformReady = func() error { return nil }
	s.resolveHelper = func() (string, error) { return "test-helper", nil }
	s.runHelper = previewFakeHelper(t, nil)
	return s, root, source
}

func writePreviewFixture(t *testing.T, output, content string) {
	t.Helper()
	dir := filepath.Join(output, "RSLogix5000Content")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	for name, data := range map[string]string{
		"RSLogix5000Content.xml": "\xef\xbb\xbf<?xml version=\"1.0\" encoding=\"utf-8\"?><RSLogix5000Content><Controller Name=\"Test\"/></RSLogix5000Content>",
		"export-options.yaml":    "schema_version: 2\nserialization_format: Xml\nxml_attribute_per_line: false\nomit_export_date: true\nunsafe_skip_dependency_check: false\n",
		"Routine.xml":            content,
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(output, ".gitattributes"), []byte(acdpair.Attributes), 0600); err != nil {
		t.Fatal(err)
	}
}

func previewFakeHelper(t *testing.T, before func(ldsdkprotocol.Request)) func(context.Context, string, io.Writer, io.Writer, string, ...string) CommandResult {
	t.Helper()
	return func(_ context.Context, work string, stdout, _ io.Writer, _ string, args ...string) CommandResult {
		data, err := os.ReadFile(args[1])
		if err != nil {
			t.Error(err)
			return CommandResult{}
		}
		var request ldsdkprotocol.Request
		if err := json.Unmarshal(data, &request); err != nil {
			t.Error(err)
			return CommandResult{}
		}
		sourceBytes, _ := os.ReadFile(request.SourceACDPath)
		sourceDigest := acdpair.HashBytes(sourceBytes)
		if before != nil {
			before(request)
		}
		for _, stage := range []string{"copy", "export", "explode"} {
			line, _ := json.Marshal(ldsdkprotocol.Progress{ProtocolVersion: ldsdkprotocol.Version, OperationID: request.OperationID, Stage: stage})
			_, _ = stdout.Write(append(line, '\n'))
		}
		output := filepath.Join(work, "output")
		writePreviewFixture(t, output, "vendor\r\nbytes\n$Id$\r\n")
		manifest := acdpair.Manifest{SchemaVersion: acdpair.SchemaVersion, Source: acdpair.File{Digest: sourceDigest},
			Generator: acdpair.Generator{HelperVersion: ldsdkprotocol.HelperVersion, VendorRevision: ldsdkprotocol.VendorRevision, FormatVersion: 2}, Files: previewFixtureInventory(t, output)}
		for _, f := range manifest.Files {
			if f.Path == acdpair.OptionsPath {
				manifest.Generator.ConfigurationSHA256 = f.SHA256
			}
		}
		acdpairtest.Sign(&manifest)
		result := ldsdkprotocol.Result{ProtocolVersion: ldsdkprotocol.Version, OperationID: request.OperationID, Success: true, OutputRoot: output,
			SDKCleanupConfirmed: true, Manifest: &manifest}
		if err := previewWriteJSON(filepath.Join(work, "result.json"), result); err != nil {
			t.Error(err)
			return CommandResult{}
		}
		return CommandResult{Success: true}
	}
}

func generateTestPreview(t *testing.T, s *PreviewGenerationService, root, source string) OperationResult {
	t.Helper()
	return s.GeneratePreview(root, source, newPreviewOperationID())
}

func requirePreviewSuccess(t *testing.T, result OperationResult) {
	t.Helper()
	if !result.Success {
		t.Fatalf("generation failed: %+v", result)
	}
}

func TestPreviewGenerationPreservesSourceAndUnrelatedStaging(t *testing.T) {
	s, root, source := previewTestService(t)
	if err := os.WriteFile(filepath.Join(root, "unrelated.txt"), []byte("staged"), 0600); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, root, "add", "unrelated.txt")
	index, _ := gitAdminPath(s.runner, root, "index")
	before, _ := previewHashFile(index)
	stages := []string{}
	s.onProgress = func(p ProgressUpdate) {
		stages = append(stages, p.Phase)
		if p.Percent != -1 {
			t.Error("invented a percentage")
		}
	}
	requirePreviewSuccess(t, generateTestPreview(t, s, root, source))
	after, _ := previewHashFile(index)
	if before != after {
		t.Fatal("generation changed unrelated staging")
	}
	data, _ := os.ReadFile(source)
	if string(data) != "original ACD bytes" {
		t.Fatal("source was changed")
	}
	if strings.Join(stages, ",") != "starting,copy,export,explode,publish" {
		t.Fatalf("unexpected stages %v", stages)
	}
	if _, err := os.Stat(filepath.Join(root, "Controller.preview", "RSLogix5000Content", "Routine.xml")); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(s.stateDir, "app-inflight.json")); !os.IsNotExist(err) {
		t.Fatal("settled SDK state was retained")
	}
	entries, _ := os.ReadDir(filepath.Join(s.stateDir, "operations"))
	if len(entries) != 0 {
		t.Fatal("successful private work was retained")
	}
}

func TestPreviewEligibilityAndContainment(t *testing.T) {
	s, root, _ := previewTestService(t)
	for _, name := range []string{"Controller.ACD", "Controller.acd", "Controller.AcD", "Controller.BAK042.ACD", "Controller.something.acd", "Controller.acd.something", "Controller.txt", "Controller", ".ACD"} {
		t.Run(name, func(t *testing.T) {
			dir := filepath.Join(root, "Line.1")
			_ = os.MkdirAll(dir, 0700)
			path := filepath.Join(dir, name)
			_ = os.WriteFile(path, []byte("source"), 0600)
			result := generateTestPreview(t, s, root, path)
			if result.Success != eligiblePreviewName(name) {
				t.Fatalf("wrong eligibility %+v", result)
			}
		})
	}
	outside := filepath.Join(t.TempDir(), "Outside.ACD")
	_ = os.WriteFile(outside, []byte("private"), 0600)
	if generateTestPreview(t, s, root, outside).Success {
		t.Fatal("accepted external source")
	}
	if generateTestPreview(t, s, root, filepath.Join(root, ".git", "Data.ACD")).Success {
		t.Fatal("accepted administrative source")
	}
	dir := filepath.Join(root, "Directory.ACD")
	_ = os.Mkdir(dir, 0700)
	if generateTestPreview(t, s, root, dir).Success {
		t.Fatal("accepted directory")
	}
	link := filepath.Join(root, "Link.ACD")
	if os.Symlink(outside, link) == nil && generateTestPreview(t, s, root, link).Success {
		t.Fatal("accepted linked source")
	}
	for _, folder := range []string{"Other.preview", "Other.PREVIEW/nested", "Other.preview/RSLogix5000Content"} {
		path := filepath.Join(root, filepath.FromSlash(folder), "Nested.ACD")
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("nested source"), 0600); err != nil {
			t.Fatal(err)
		}
		if generateTestPreview(t, s, root, path).Success {
			t.Fatalf("accepted source inside disposable preview: %s", folder)
		}
	}
}

func TestPreviewRegenerationReplacesWholeFolder(t *testing.T) {
	s, root, source := previewTestService(t)
	requirePreviewSuccess(t, generateTestPreview(t, s, root, source))
	dest := filepath.Join(root, "Controller.preview")
	for _, path := range []string{"notes.txt", "Nested.ACD", "nested/notes.txt", "RSLogix5000Content/deleted.xml"} {
		writeActionFile(t, root, "Controller.preview/"+path, []byte("disposable old content"))
	}
	requirePreviewSuccess(t, generateTestPreview(t, s, root, source))
	for _, path := range []string{"notes.txt", "Nested.ACD", "nested", "RSLogix5000Content/deleted.xml"} {
		if _, err := os.Stat(filepath.Join(dest, filepath.FromSlash(path))); !os.IsNotExist(err) {
			t.Fatalf("obsolete preview content survived: %s", path)
		}
	}
	if _, err := os.Stat(filepath.Join(dest, "RSLogix5000Content", "Routine.xml")); err != nil {
		t.Fatal("replacement output is missing", err)
	}
}

func TestPreviewReplacesIncompleteOrCustomDestinations(t *testing.T) {
	for _, kind := range []string{"ordinary-folder", "missing-manifest", "invalid-manifest", "custom-options", "custom-attributes"} {
		t.Run(kind, func(t *testing.T) {
			s, root, source := previewTestService(t)
			dest := filepath.Join(root, "Controller.preview")
			if kind == "ordinary-folder" {
				_ = os.Mkdir(dest, 0700)
			} else {
				writePreviewFixture(t, dest, "old")
				switch kind {
				case "invalid-manifest":
					_ = os.WriteFile(filepath.Join(dest, acdpair.ManifestName), []byte("invalid manifest"), 0600)
				case "custom-options":
					_ = os.WriteFile(filepath.Join(dest, "RSLogix5000Content", "export-options.yaml"), []byte("schema_version: 3\n"), 0600)
				case "custom-attributes":
					_ = os.WriteFile(filepath.Join(dest, ".gitattributes"), []byte("* text\n"), 0600)
				}
			}
			_ = os.WriteFile(filepath.Join(dest, "notes.txt"), []byte("old notes"), 0600)
			requirePreviewSuccess(t, generateTestPreview(t, s, root, source))
			if _, err := os.Stat(filepath.Join(dest, "notes.txt")); !os.IsNotExist(err) {
				t.Fatal("old folder content survived")
			}
			data, err := os.ReadFile(filepath.Join(dest, acdpair.ManifestName))
			var manifest acdpair.Manifest
			if err != nil || acdpair.Decode(data, &manifest) != nil {
				t.Fatal("replacement manifest is invalid", err)
			}
			if err := ldsdkprotocol.ValidateArtifacts(dest, manifest); err != nil {
				t.Fatal("replacement output is invalid", err)
			}
		})
	}
}

func TestPreviewRefusesUnsafeDestinations(t *testing.T) {
	for _, kind := range []string{"file", "linked-folder", "linked-content"} {
		t.Run(kind, func(t *testing.T) {
			s, root, source := previewTestService(t)
			dest := filepath.Join(root, "Controller.preview")
			external := filepath.Join(t.TempDir(), "external.txt")
			if err := os.WriteFile(external, []byte("keep external bytes"), 0600); err != nil {
				t.Fatal(err)
			}
			switch kind {
			case "file":
				if err := os.WriteFile(dest, []byte("keep file"), 0600); err != nil {
					t.Fatal(err)
				}
			case "linked-folder":
				if err := os.Symlink(filepath.Dir(external), dest); err != nil {
					t.Skip("symlink privilege unavailable")
				}
			case "linked-content":
				if err := os.Mkdir(dest, 0700); err != nil {
					t.Fatal(err)
				}
				if err := os.Symlink(external, filepath.Join(dest, "linked.txt")); err != nil {
					t.Skip("symlink privilege unavailable")
				}
			}
			s.runHelper = func(context.Context, string, io.Writer, io.Writer, string, ...string) CommandResult {
				t.Fatal("helper ran for unsafe destination")
				return CommandResult{}
			}
			if generateTestPreview(t, s, root, source).Success {
				t.Fatal("replaced unsafe destination")
			}
			if data, err := os.ReadFile(external); err != nil || string(data) != "keep external bytes" {
				t.Fatal("external content changed", err)
			}
		})
	}
}

func TestPreviewAttributesPreserveVendorBytesAndIgnoredSource(t *testing.T) {
	s, root, source := previewTestService(t)
	_ = os.WriteFile(filepath.Join(root, ".gitignore"), []byte("*.ACD\n"), 0600)
	branch := strings.TrimSpace(runGitOutput(t, root, "symbolic-ref", "--short", "HEAD"))
	if result := NewRepositorySettingsService().SetProjectDefaultBranch(root, branch, testProjectDefaultOrigin(root)); !result.Success {
		t.Fatal(result)
	}
	_ = os.WriteFile(filepath.Join(root, ".gitattributes"), []byte("*.xml text eol=crlf filter=external working-tree-encoding=UTF-16 ident\n"), 0600)
	runGitCmd(t, root, "config", "core.autocrlf", "true")
	requirePreviewSuccess(t, generateTestPreview(t, s, root, source))
	rel := "Controller.preview/RSLogix5000Content/Routine.xml"
	before, _ := os.ReadFile(filepath.Join(root, filepath.FromSlash(rel)))
	result := NewGitService().CommitAll(root, "Save generated project files")
	if !result.Success {
		t.Fatalf("ordinary save failed: %+v", result)
	}
	stored, err := s.runner.RunGitRaw(root, "show", "HEAD:"+rel)
	if err != nil || string(stored) != string(before) {
		t.Fatalf("stored bytes changed: %q, %v", stored, err)
	}
	files := runGitOutput(t, root, "ls-files")
	if strings.Contains(files, "Controller.ACD") {
		t.Fatal("ignored ACD was tracked")
	}
	_ = os.WriteFile(filepath.Join(root, filepath.FromSlash(rel)), []byte("temporary edit"), 0600)
	runGitCmd(t, root, "checkout", "--", rel)
	restored, _ := os.ReadFile(filepath.Join(root, filepath.FromSlash(rel)))
	if string(restored) != string(before) {
		t.Fatal("restored bytes changed")
	}
	attrs := runGitOutput(t, root, "check-attr", "diff", "--", rel)
	if !strings.Contains(attrs, "set") {
		t.Fatal("text comparison disabled")
	}
}

func TestPreviewAttributeOverridePreservesPreviousOutput(t *testing.T) {
	s, root, source := previewTestService(t)
	requirePreviewSuccess(t, generateTestPreview(t, s, root, source))
	routine := filepath.Join(root, "Controller.preview", "RSLogix5000Content", "Routine.xml")
	_ = os.WriteFile(routine, []byte("old complete"), 0600)
	_ = os.WriteFile(filepath.Join(root, ".git", "info", "attributes"), []byte("*.xml text\n"), 0600)
	result := generateTestPreview(t, s, root, source)
	if result.Success || !strings.Contains(result.Error, "attributes") {
		t.Fatalf("attribute conflict not reported %+v", result)
	}
	data, _ := os.ReadFile(routine)
	if string(data) != "old complete" {
		t.Fatal("prior output changed")
	}
}

func TestPreviewPublicationFaultsRollback(t *testing.T) {
	for _, stage := range []string{"staged", "prepared", "moved-previous", "installed"} {
		t.Run(stage, func(t *testing.T) {
			s, root, source := previewTestService(t)
			previous := map[string]string{
				"notes.txt":              "previous notes",
				"nested/Other.ACD":       "previous ordinary file",
				"manifest.json":          "invalid old manifest",
				".gitattributes":         "* text\n",
				"RSLogix5000Content/old": "previous partial output",
			}
			for path, data := range previous {
				writeActionFile(t, root, "Controller.preview/"+path, []byte(data))
			}
			s.publicationFault = func(current string) error {
				if current == stage {
					return fmt.Errorf("injected rename failure")
				}
				return nil
			}
			if generateTestPreview(t, s, root, source).Success {
				t.Fatal("fault reported success")
			}
			for path, want := range previous {
				data, err := os.ReadFile(filepath.Join(root, "Controller.preview", filepath.FromSlash(path)))
				if err != nil || string(data) != want {
					t.Fatalf("previous folder content was lost: %s (%v)", path, err)
				}
			}
			if _, err := os.Stat(previewJournalPath(s.stateDir, root)); !os.IsNotExist(err) {
				t.Fatal("rollback journal not reconciled")
			}
		})
	}
}

func TestPreviewInterruptedPublicationRecoversWithoutLaterAction(t *testing.T) {
	s, root, source := previewTestService(t)
	requirePreviewSuccess(t, generateTestPreview(t, s, root, source))
	destination := filepath.Join(root, "Controller.preview")
	routine := filepath.Join(destination, "RSLogix5000Content", "Routine.xml")
	_ = os.WriteFile(routine, []byte("previous complete"), 0600)
	writeActionFile(t, root, "Controller.preview/nested/notes.txt", []byte("previous notes"))
	before, err := capturePreviewContext(s.runner, root, destination, source)
	if err != nil {
		t.Fatal(err)
	}
	output := t.TempDir()
	writePreviewFixture(t, output, "new complete")
	data, _ := os.ReadFile(filepath.Join(destination, acdpair.ManifestName))
	var manifest acdpair.Manifest
	if err := acdpair.Decode(data, &manifest); err != nil {
		t.Fatal(err)
	}
	manifest.Files = previewFixtureInventory(t, output)
	acdpairtest.Sign(&manifest)
	if err := previewWriteJSON(filepath.Join(output, acdpair.ManifestName), manifest); err != nil {
		t.Fatal(err)
	}
	s.publicationFault = func(stage string) error {
		if stage == "installed" {
			panic("simulated process loss")
		}
		return nil
	}
	func() {
		defer func() {
			if recover() == nil {
				t.Error("crash not injected")
			}
		}()
		_ = s.publishPreview(before, output, newPreviewOperationID())
	}()
	restarted := NewPreviewGenerationService()
	restarted.SetApp(nil)
	data, _ = os.ReadFile(routine)
	if string(data) != "previous complete" {
		t.Fatal("startup did not restore prior complete output")
	}
	if data, err := os.ReadFile(filepath.Join(destination, "nested", "notes.txt")); err != nil || string(data) != "previous notes" {
		t.Fatal("startup did not restore previous wrapper files", err)
	}
	if _, err := os.Stat(previewJournalPath(s.stateDir, root)); !os.IsNotExist(err) {
		t.Fatal("startup did not clear journal")
	}
}

func TestPreviewGenerationPrioritizesMutationsAndNormalExitWaits(t *testing.T) {
	s, root, source := previewTestService(t)
	branch := strings.TrimSpace(runGitOutput(t, root, "symbolic-ref", "--short", "HEAD"))
	if result := NewRepositorySettingsService().SetProjectDefaultBranch(root, branch, testProjectDefaultOrigin(root)); !result.Success {
		t.Fatal(result)
	}
	entered := make(chan struct{})
	release := make(chan struct{})
	t.Cleanup(func() {
		select {
		case <-release:
		default:
			close(release)
		}
	})
	finished := make(chan OperationResult, 1)
	var calls atomic.Int32
	s.runHelper = previewFakeHelper(t, func(ldsdkprotocol.Request) { calls.Add(1); close(entered); <-release })
	go func() { finished <- generateTestPreview(t, s, root, source) }()
	<-entered
	second := NewPreviewGenerationService()
	second.platformReady = func() error { return nil }
	result := generateTestPreview(t, second, root, source)
	if result.Success || !strings.Contains(result.Error, "Another preview") {
		t.Fatalf("second conversion was not refused %+v", result)
	}
	if result := NewGitService().CommitAll(root, "Save while generating preview"); !result.Success {
		t.Fatalf("save blocked by private conversion %+v", result)
	}
	if result := NewCommandRunner().RunGit(root, "add", "."); !result.Success {
		t.Fatal("direct/background mutation blocked by private conversion")
	}
	if result := NewCommandRunner().RunGit(root, "symbolic-ref", "HEAD", "refs/heads/"+branch); !result.Success {
		t.Fatal("direct reference mutation blocked by private conversion")
	}
	if result := NewCommandRunner().RunGit(root, "status", "--porcelain"); !result.Success {
		t.Fatal("read-only status was blocked")
	}
	if result := NewCommandRunner().RunGit(root, "branch", "--show-current"); !result.Success {
		t.Fatal("read-only branch query was blocked")
	}
	if result := NewGitService().CheckoutNewBranch(root, "during-generation"); !result.Success {
		t.Fatalf("branch switch blocked by private conversion %+v", result)
	}
	closed := make(chan struct{})
	go func() { _ = s.ServiceShutdown(); close(closed) }()
	select {
	case <-closed:
		t.Fatal("normal exit did not wait")
	case <-time.After(20 * time.Millisecond):
	}
	close(release)
	if result := <-finished; result.Success {
		t.Fatal("published generation after a user operation")
	}
	select {
	case <-closed:
	case <-time.After(5 * time.Second):
		t.Fatal("shutdown stayed blocked")
	}
	if calls.Load() != 1 {
		t.Fatal("second request invoked helper")
	}
	if _, err := os.Stat(filepath.Join(root, "Controller.preview")); !os.IsNotExist(err) {
		t.Fatal("late generation installed a preview")
	}
	if _, err := os.Stat(filepath.Join(s.stateDir, "app-inflight.json")); !os.IsNotExist(err) {
		t.Fatal("invalidated generation left settled SDK recovery state")
	}
}

func TestPreviewRetryAfterHelperExit(t *testing.T) {
	s, root, source := previewTestService(t)
	s.runHelper = func(context.Context, string, io.Writer, io.Writer, string, ...string) CommandResult {
		return CommandResult{ExitCode: -1, Error: "forced exit"}
	}
	first := generateTestPreview(t, s, root, source)
	if first.Success || !strings.Contains(first.Error, "stopped") {
		t.Fatalf("unexpected exit guidance: %+v", first)
	}
	s.runHelper = previewFakeHelper(t, nil)
	requirePreviewSuccess(t, generateTestPreview(t, s, root, source))
}

func TestPreviewTimeoutDiscardsLateSuccessAndAllowsRetry(t *testing.T) {
	s, root, source := previewTestService(t)
	writeActionFile(t, root, "Controller.preview/notes.txt", []byte("previous preview"))
	build := s.runHelper
	s.helperTimeout = time.Millisecond
	s.runHelper = func(ctx context.Context, work string, stdout, stderr io.Writer, helper string, args ...string) CommandResult {
		<-ctx.Done()
		return build(ctx, work, stdout, stderr, helper, args...)
	}
	if result := generateTestPreview(t, s, root, source); result.Success || !strings.Contains(result.Error, "timed out") {
		t.Fatalf("late success was not reported as a timeout: %+v", result)
	}
	if b, err := os.ReadFile(filepath.Join(root, "Controller.preview", "notes.txt")); err != nil || string(b) != "previous preview" {
		t.Fatal("timed out attempt replaced last good preview", err)
	}
	s.helperTimeout = time.Minute
	s.runHelper = build
	requirePreviewSuccess(t, generateTestPreview(t, s, root, source))
}

func TestPreviewExternalIndexChangeRefusesPublication(t *testing.T) {
	s, root, source := previewTestService(t)
	s.runHelper = previewFakeHelper(t, func(ldsdkprotocol.Request) {
		_ = os.WriteFile(filepath.Join(root, "external.txt"), []byte("external staging"), 0600)
		runGitCmd(t, root, "add", "external.txt")
	})
	if generateTestPreview(t, s, root, source).Success {
		t.Fatal("published into changed repository context")
	}
	if _, err := os.Stat(filepath.Join(root, "Controller.preview")); !os.IsNotExist(err) {
		t.Fatal("published despite external staging change")
	}
}

func TestPreviewRetryAfterMissingLogixVersion(t *testing.T) {
	s, root, source := previewTestService(t)
	writeActionFile(t, root, "Controller.preview/notes.txt", []byte("last good preview"))
	s.runHelper = func(_ context.Context, work string, _, _ io.Writer, _ string, _ ...string) CommandResult {
		id := filepath.Base(work)
		// The shipped helper retains this marker after OpenLogixProjectAsync fails.
		if err := previewWriteJSON(filepath.Join(s.stateDir, "sdk-interrupted.json"), map[string]string{"operationId": id}); err != nil {
			t.Fatal(err)
		}
		err := os.WriteFile(filepath.Join(work, "diagnostics.log"), []byte("RockwellAutomation.LogixDesigner.OperationFailedException: Required Logix Designer version: 30.2 is not installed. (private path)\n   at private stack frame"), 0600)
		if err != nil {
			t.Fatal(err)
		}
		if err := previewWriteJSON(filepath.Join(work, "result.json"), ldsdkprotocol.Result{
			ProtocolVersion: ldsdkprotocol.Version, OperationID: id, FailureCode: "exportFailed",
			DiagnosticReference: "diagnostics.log", SDKCleanupConfirmed: false,
		}); err != nil {
			t.Fatal(err)
		}
		return CommandResult{ExitCode: 1}
	}
	first := generateTestPreview(t, s, root, source)
	if first.Success || !strings.Contains(first.Error, "30.2 is not installed") || strings.Contains(first.Error, "private") {
		t.Fatalf("missing version guidance: %+v", first)
	}
	if b, err := os.ReadFile(filepath.Join(root, "Controller.preview", "notes.txt")); err != nil || string(b) != "last good preview" {
		t.Fatal("failure changed previous preview", err)
	}
	writeActionFile(t, root, "Controller.ACD", []byte("compatible saved ACD"))
	s.runHelper = previewFakeHelper(t, func(_ ldsdkprotocol.Request) {
		if _, err := os.Stat(filepath.Join(s.stateDir, "sdk-interrupted.json")); !os.IsNotExist(err) {
			t.Fatal("previous helper marker still present")
		}
	})
	requirePreviewSuccess(t, generateTestPreview(t, s, root, source))
}
func previewFixtureInventory(t *testing.T, output string) []acdpair.File {
	t.Helper()
	var files []acdpair.File
	err := filepath.WalkDir(output, func(p string, e os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if e.IsDir() {
			return nil
		}
		data, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(output, p)
		files = append(files, acdpair.File{Path: filepath.ToSlash(rel), Digest: acdpair.HashBytes(data)})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	sort.Slice(files, func(i, j int) bool { return files[i].Path < files[j].Path })
	return files
}

func TestPreviewMissingRuntimeGivesInstallAction(t *testing.T) {
	s, root, source := previewTestService(t)
	s.runHelper = func(_ context.Context, _ string, _, stderr io.Writer, _ string, _ ...string) CommandResult {
		_, _ = io.WriteString(stderr, "You must install or update .NET to run this application.\nApp: private-path\n")
		return CommandResult{ExitCode: 1}
	}
	result := generateTestPreview(t, s, root, source)
	if result.Success || !strings.Contains(result.Error, ".NET 10 x64 runtime") || strings.Contains(result.Error, "private-path") {
		t.Fatalf("unexpected guidance: %+v", result)
	}
}

func TestPreviewRetryWithUnremovableLegacyMarker(t *testing.T) {
	s, root, source := previewTestService(t)
	// Model an undeletable legacy path without changing platform-specific ACLs.
	marker := filepath.Join(s.stateDir, "sdk-interrupted.json")
	writeActionFile(t, marker, "keep", []byte("unrelated contents"))
	s.runHelper = func(_ context.Context, work string, _, _ io.Writer, _ string, _ ...string) CommandResult {
		if err := previewWriteJSON(filepath.Join(work, "result.json"), ldsdkprotocol.Result{
			ProtocolVersion: ldsdkprotocol.Version, OperationID: filepath.Base(work), FailureCode: "sdkCleanupRequired",
		}); err != nil {
			t.Fatal(err)
		}
		return CommandResult{ExitCode: 1}
	}
	first := generateTestPreview(t, s, root, source)
	if first.Success || !strings.Contains(first.Error, "installed preview helper found an old SDK record") {
		t.Fatalf("legacy helper refusal: %+v", first)
	}
	// The updated helper takes the same live lock but ignores the obsolete marker.
	s.runHelper = previewFakeHelper(t, nil)
	requirePreviewSuccess(t, generateTestPreview(t, s, root, source))
	if _, err := os.Stat(filepath.Join(marker, "keep")); err != nil {
		t.Fatal("unexpected marker contents removed", err)
	}
}
