package services

import (
	"bytes"
	"context"
	"crypto/sha1"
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

func TestGitPullKeepsNetworkContext(t *testing.T) {
	repo := newFeatureBranchRepo(t)
	remote := t.TempDir()
	runGitCmd(t, remote, "init", "--bare")
	runGitCmd(t, repo, "remote", "add", "origin", remote)
	runGitCmd(t, repo, "push", "-u", "origin", "feature")
	upload := filepath.Join(t.TempDir(), "slow-upload-pack")
	if err := os.WriteFile(upload, []byte("#!/bin/sh\necho fetch-progress >&2\nsleep 1\nexec git-upload-pack \"$@\"\n"), 0700); err != nil {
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
	result := p.runGitWithProgress(p.runner, repo, "pull", []string{"pull", "--no-rebase", "--progress"})
	if !result.Success || !strings.Contains(result.Stderr, "fetch-progress") {
		t.Fatalf("Update lost its network allowance or progress: %+v", result)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	begin := time.Now()
	canceled := p.runner.RunWithContext(ctx, repo, GitPath(), "pull", "--no-rebase")
	if canceled.Success || canceled.Error != context.Canceled.Error() || time.Since(begin) >= time.Second {
		t.Fatalf("cancelled Update started a fetch: %+v", canceled)
	}
}

func TestPreviewDiagnosticUsesBoundedGitProcesses(t *testing.T) {
	svc, _, repo := pairedSaveFixture(t)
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
	trace := filepath.Join(t.TempDir(), "git-trace.jsonl")
	t.Setenv("GIT_TRACE2_EVENT", trace)
	begin := time.Now()
	if err := verifyACDRevision(svc.runner, repo, "HEAD"); err != nil {
		t.Fatal(err)
	}
	data, err = os.ReadFile(trace)
	if err != nil {
		t.Fatal(err)
	}
	starts := strings.Count(string(data), `"event":"start"`)
	t.Logf("inventory=%d elapsed=%s Git process starts=%d", len(manifest.Files), time.Since(begin), starts)
	if starts == 0 || starts > 20 {
		t.Fatalf("expected bounded Git invocations, got %d (limit 20)", starts)
	}
}

func TestACDBlobBatchRejectsIncompleteOutput(t *testing.T) {
	for _, body := range []string{"", "abc missing\n", "abc tree 3\nabc\n", "abc blob 4\nabc\n", "abc blob 3\nab", "abc blob 3\nabc!", "abc blob 3\nabc\nextra"} {
		if err := readACDBlobBatch(strings.NewReader(body), []string{"abc"}, map[string]int64{"abc": 3}, map[string]acdpair.Digest{}, nil); err == nil {
			t.Fatalf("accepted invalid output %q", body)
		}
	}
	content := []byte{0, '\n', 255}
	oid := fmt.Sprintf("%x", sha1.Sum(append([]byte("blob 3\x00"), content...)))
	body := append([]byte(oid+" blob 3\n"), content...)
	body = append(body, '\n')
	digests := map[string]acdpair.Digest{}
	if err := readACDBlobBatch(bytes.NewReader(body), []string{oid}, map[string]int64{oid: 3}, digests, nil); err != nil || digests[oid] != acdpair.HashBytes(content) {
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
	snapshot, err := readACDTree(t.Context(), NewCommandRunner(), repo, tree)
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
	if _, err := snapshot.hashBlobs(ctx, map[string]int64{snapshot.objects["Controller.ACD"]: int64(len(content))}, nil); err == nil {
		t.Fatal("cancelled blob read succeeded")
	}
}
