package services

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"iofabrik/internal/acdpair"
	"iofabrik/internal/acdpairtest"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"
)

func TestPairedMissingManifestRegeneration(t *testing.T) {
	for _, action := range []string{"save", "generate", "custom-attributes"} {
		t.Run(action, func(t *testing.T) {
			svc, preview, repo := pairedSaveFixture(t)
			attrs := acdpair.Attributes
			if action == "custom-attributes" {
				attrs += "*.xml filter=custom\n"
			}
			writeActionFile(t, repo, "Controller.preview/.gitattributes", []byte(attrs))
			if err := os.Remove(filepath.Join(repo, "Controller.preview/manifest.json")); err != nil {
				t.Fatal(err)
			}
			writeActionFile(t, repo, "Controller.preview/notes.txt", []byte("keep these notes"))
			var result OperationResult
			if action == "generate" {
				result = generateTestPreview(t, preview, repo, filepath.Join(repo, "Controller.ACD"))
			} else {
				result = svc.CommitFiles(repo, "regeneration existing preview", []string{"Controller.ACD"})
			}
			if action == "custom-attributes" {
				if result.Success {
					t.Fatal("overwrote custom attributes")
				}
				data, _ := os.ReadFile(filepath.Join(repo, "Controller.preview/.gitattributes"))
				if string(data) != attrs {
					t.Fatal("failed regeneration changed custom attributes")
				}
				return
			}
			if !result.Success {
				t.Fatal(result.Error)
			}
			snapshot, err := workingACDGroup(repo, "Controller.ACD")
			if err != nil {
				t.Fatal(err)
			}
			if _, err := acdpair.ValidateGroup(snapshot, "Controller.ACD"); err != nil {
				t.Fatalf("regeneration did not produce a valid current group: %v", err)
			}
			notes, _ := os.ReadFile(filepath.Join(repo, "Controller.preview/notes.txt"))
			if string(notes) != "keep these notes" {
				t.Fatal("regeneration lost unrelated content")
			}
		})
	}
}

func TestPairedPullKeepsNetworkContext(t *testing.T) {
	SetLDSDKLicenseProvider(func() bool { return false })
	t.Cleanup(func() { SetLDSDKLicenseProvider(nil) })
	repo := newFeatureBranchRepo(t)
	remote := t.TempDir()
	runGitCmd(t, remote, "init", "--bare")
	runGitCmd(t, repo, "remote", "add", "origin", remote)
	runGitCmd(t, repo, "push", "-u", "origin", "feature")
	upload := filepath.Join(t.TempDir(), "slow-upload-pack")
	if err := os.WriteFile(upload, []byte("#!/bin/sh\necho paired-fetch-progress >&2\nsleep 1\nexec git-upload-pack \"$@\"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	// Git invokes upload-pack through its shell, including Git for Windows.
	quoted := "'" + strings.ReplaceAll(filepath.ToSlash(upload), "'", "'\"'\"'") + "'"
	runGitCmd(t, repo, "config", "remote.origin.uploadpack", quoted)
	p := NewProgressService()
	p.runner.Timeout = 200 * time.Millisecond
	if result := p.PullWithProgress(repo, "ordinary"); !result.Success {
		t.Fatalf("control failed: %+v", result)
	}
	SetLDSDKLicenseProvider(func() bool { return true })
	result := p.runGitWithProgress(p.runner.withLDSDKPolicy(), repo, "paired", []string{"pull", "--no-rebase", "--progress"})
	if !result.Success || !strings.Contains(result.Stderr, "paired-fetch-progress") {
		t.Fatalf("paired Update lost its network allowance or progress: %+v", result)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	begin := time.Now()
	result = p.runner.withLDSDKPolicy().RunWithContext(ctx, repo, GitPath(), "pull", "--no-rebase")
	if result.Success || result.Error != context.Canceled.Error() || time.Since(begin) >= time.Second {
		t.Fatalf("cancelled Update started a fetch: %+v", result)
	}
}

func TestPairedMissingManifestRename(t *testing.T) {
	svc, _, repo := pairedSaveFixture(t)
	attrs := acdpair.Attributes
	writeActionFile(t, repo, "Controller.preview/.gitattributes", []byte(attrs))
	if err := os.Remove(filepath.Join(repo, "Controller.preview/manifest.json")); err != nil {
		t.Fatal(err)
	}
	SetLDSDKLicenseProvider(func() bool { return false })
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "unsigned generated preview")
	runGitCmd(t, repo, "mv", "Controller.ACD", "Renamed.ACD")
	SetLDSDKLicenseProvider(func() bool { return true })
	if result := svc.CommitFiles(repo, "rename unsigned project", []string{"Renamed.ACD"}); !result.Success {
		t.Fatal(result.Error)
	}
	if err := verifyACDRevision(svc.runner, repo, "HEAD"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(repo, "Controller.preview")); !os.IsNotExist(err) {
		t.Fatalf("old generated output remained: %v", err)
	}
}

func TestPairedVerifierUsesBoundedGitProcesses(t *testing.T) {
	svc, preview, repo := pairedSaveFixture(t)
	manifestPath := filepath.Join(repo, "Controller.preview/manifest.json")
	data, err := os.ReadFile(manifestPath)
	if err != nil {
		t.Fatal(err)
	}
	var manifest acdpair.Manifest
	if err := json.Unmarshal(data, &manifest); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 1000; i++ {
		name := fmt.Sprintf("RSLogix5000Content/Programs/Routine%05d.xml", i)
		data := []byte(fmt.Sprintf("<Routine Name=\"R%d\"/>\n", i))
		writeActionFile(t, repo, "Controller.preview/"+name, data)
		manifest.Files = append(manifest.Files, acdpair.File{Path: name, Digest: acdpair.HashBytes(data)})
	}
	sort.Slice(manifest.Files, func(i, j int) bool { return manifest.Files[i].Path < manifest.Files[j].Path })
	acdpairtest.Sign(&manifest)
	if err := previewWriteJSON(manifestPath, manifest); err != nil {
		t.Fatal(err)
	}
	SetLDSDKLicenseProvider(func() bool { return false })
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "large valid pair")
	SetLDSDKLicenseProvider(func() bool { return true })
	preview.runHelper = nil // Reuse must not call the SDK.
	trace := filepath.Join(t.TempDir(), "git-trace.jsonl")
	t.Setenv("GIT_TRACE2_EVENT", trace)
	begin := time.Now()
	if err := verifyACDRevision(svc.runner, repo, "HEAD"); err != nil {
		t.Fatal(err)
	}
	assertStarts := func(limit int) {
		t.Helper()
		data, err := os.ReadFile(trace)
		if err != nil {
			t.Fatal(err)
		}
		starts := strings.Count(string(data), `"event":"start"`)
		t.Logf("inventory=%d elapsed=%s Git process starts=%d", len(manifest.Files), time.Since(begin), starts)
		if starts == 0 || starts > limit {
			t.Fatalf("expected bounded Git invocations, got %d (limit %d)", starts, limit)
		}
		if err := os.WriteFile(trace, nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	assertStarts(20)
	writeActionFile(t, repo, "README.txt", []byte("only an unrelated text change"))
	begin = time.Now()
	if result := svc.CommitFiles(repo, "text-only Save", []string{"README.txt"}); !result.Success {
		t.Fatal(result.Error)
	}
	assertStarts(120)
}

func TestACDBlobBatchRejectsIncompleteOutput(t *testing.T) {
	for _, body := range []string{"", "abc missing\n", "abc tree 3\nabc\n", "abc blob 4\nabc\n", "abc blob 3\nab", "abc blob 3\nabc!", "abc blob 3\nabc\nextra"} {
		if err := readACDBlobBatch(strings.NewReader(body), []string{"abc"}, map[string]int64{"abc": 3}, map[string]acdpair.Digest{}); err == nil {
			t.Fatalf("accepted invalid output %q", body)
		}
	}
	content := []byte{0, '\n', 255}
	body := append([]byte("abc blob 3\n"), content...)
	body = append(body, '\n')
	digests := map[string]acdpair.Digest{}
	if err := readACDBlobBatch(bytes.NewReader(body), []string{"abc"}, map[string]int64{"abc": 3}, digests); err != nil || digests["abc"] != acdpair.HashBytes(content) {
		t.Fatalf("binary content was not hashed exactly: %v, %v", digests, err)
	}
}

func TestACDSnapshotHashesImmutableBinaryBlobs(t *testing.T) {
	repo := t.TempDir()
	runGitCmd(t, repo, "init")
	content := bytes.Repeat([]byte{0, 255, '\n', 'x'}, 1<<18)
	writeActionFile(t, repo, "Controller.ACD", content)
	writeActionFile(t, repo, "Controller.preview/RSLogix5000Content/copy.xml", content)
	runGitCmd(t, repo, "add", ".")
	tree := strings.TrimSpace(actionGit(t, repo, "write-tree"))
	snapshot, err := readACDTree(NewCommandRunner(), repo, tree)
	if err != nil {
		t.Fatal(err)
	}
	want := acdpair.HashBytes(content)
	got, err := snapshot.Digest("Controller.ACD")
	if err != nil || got != want {
		t.Fatalf("incorrect stored binary digest: %v, %v", got, err)
	}
	// Different paths containing the same object share one digest. Later
	// working/index edits cannot alter the already captured tree's evidence.
	writeActionFile(t, repo, "Controller.ACD", []byte("later working copy"))
	runGitCmd(t, repo, "add", ".")
	for _, name := range []string{"Controller.ACD", "Controller.preview/RSLogix5000Content/copy.xml"} {
		if got, err := snapshot.Digest(name); err != nil || got != want {
			t.Fatalf("snapshot followed mutable content: %v, %v", got, err)
		}
	}
	if len(snapshot.digests) != 1 {
		t.Fatal("identical objects were hashed separately")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := snapshot.hashBlobs(ctx, map[string]int64{snapshot.objects["Controller.ACD"]: int64(len(content))}); err == nil {
		t.Fatal("cancelled blob read succeeded")
	}
}
