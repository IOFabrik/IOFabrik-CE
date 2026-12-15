package services

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"iofabrik/internal/acdpair"
)

func TestComparisonDiscoveryBatchesLFSPointerReads(t *testing.T) {
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	payloads := map[string][]byte{}
	for i := 0; i < 4; i++ {
		name := fmt.Sprintf("Project%d.ACD", i)
		data := bytes.Repeat([]byte(fmt.Sprintf("project %d\n", i)), 512)
		payloads[name] = data
		digest := acdpair.HashBytes(data)
		writeComparisonFile(t, repo, name, fmt.Sprintf("version https://git-lfs.github.com/spec/v1\noid sha256:%s\nsize %d\n", digest.SHA256, digest.SizeBytes))
	}
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Stored pointers")
	for name, data := range payloads {
		writeComparisonFile(t, repo, name, string(data))
	}
	old := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	trace := filepath.Join(t.TempDir(), "git-trace")
	t.Setenv("GIT_TRACE", trace)
	files, err := NewGitService().comparisonFiles(t.Context(), repo, old, "")
	if err != nil || len(files) != 0 {
		t.Fatalf("hydrated pointer identity changed: files=%v err=%v", files, err)
	}
	data, err := os.ReadFile(trace)
	if err != nil {
		t.Fatal(err)
	}
	commands := string(data)
	if strings.Contains(commands, "cat-file -s ") || strings.Contains(commands, "cat-file blob ") {
		t.Fatal("pointer lookup still launches individual object queries")
	}
	if strings.Count(commands, "cat-file --batch-check") != 1 || strings.Count(commands, "cat-file --batch\n") != 1 {
		t.Fatalf("expected one metadata batch and one pointer payload batch: %s", commands)
	}
}

func TestCaptureACDComparisonBatchesRawPatches(t *testing.T) {
	repo, preview := acdComparisonFixture(t)
	updateACDComparisonFixture(t, repo, preview, "B")
	trace := filepath.Join(t.TempDir(), "git-trace")
	t.Setenv("GIT_TRACE", trace)
	svc := NewGitService()
	got := svc.CaptureACDComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: browseACD})
	if got.HasError || len(got.FileDiffs) < 2 {
		t.Fatal("fixture did not capture multiple changed originals")
	}
	data, err := os.ReadFile(trace)
	if err != nil {
		t.Fatal(err)
	}
	if count := strings.Count(string(data), "diff --no-index"); count != 1 {
		t.Fatalf("expected one Raw batch, got %d Git diff processes", count)
	}
	t.Setenv("GIT_TRACE", "")
	for _, file := range got.FileDiffs {
		if file.FileDiff.Binary {
			continue
		}
		control := svc.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: file.File.Path})
		if control.HasError || file.FileDiff.HasError || file.FileDiff.RawDiff != control.FileDiff.RawDiff {
			t.Fatalf("Raw batch changed captured patch for %q", file.File.Path)
		}
	}
}

func TestCapturedTextPatchesPreserveRawFormat(t *testing.T) {
	revision := func(path, state, content string) ComparisonRevision {
		return ComparisonRevision{Path: path, State: state, Content: content, Revision: "snapshot"}
	}
	cases := []struct {
		name           string
		input          capturedPatchInput
		want           string
		binary, failed bool
	}{
		{name: "modified", input: capturedPatchInput{old: revision("routine.xml", "present", "A\n"), current: revision("routine.xml", "present", "B\n"), status: "modified"}, want: "diff --git a/routine.xml b/routine.xml\n--- a/routine.xml\n+++ b/routine.xml\n@@ -1 +1 @@\n-A\n+B\n"},
		{name: "added", input: capturedPatchInput{old: revision("new.xml", "absent", ""), current: revision("new.xml", "present", "new\n"), status: "added"}, want: "diff --git a/new.xml b/new.xml\nnew file mode 100644\n--- /dev/null\n+++ b/new.xml\n@@ -0,0 +1 @@\n+new\n"},
		{name: "deleted", input: capturedPatchInput{old: revision("old.xml", "present", "old\n"), current: revision("old.xml", "absent", ""), status: "deleted"}, want: "diff --git a/old.xml b/old.xml\ndeleted file mode 100644\n--- a/old.xml\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n"},
		{name: "rename", input: capturedPatchInput{old: revision("old name.xml", "present", "same\n"), current: revision("new name.xml", "present", "same\n"), status: "renamed"}, want: "diff --git a/old name.xml b/new name.xml\nrename from old name.xml\nrename to new name.xml\n--- a/old name.xml\n+++ b/new name.xml\n"},
		{name: "copy", input: capturedPatchInput{old: revision("source.xml", "present", "same\n"), current: revision("copy.xml", "present", "same\n"), status: "copied"}, want: "diff --git a/source.xml b/copy.xml\ncopy from source.xml\ncopy to copy.xml\n--- a/source.xml\n+++ b/copy.xml\n"},
		{name: "missing newline", input: capturedPatchInput{old: revision("text.st", "present", "A"), current: revision("text.st", "present", "B"), status: "modified"}, want: "diff --git a/text.st b/text.st\n--- a/text.st\n+++ b/text.st\n@@ -1 +1 @@\n-A\n\\ No newline at end of file\n+B\n\\ No newline at end of file\n"},
		{name: "empty addition", input: capturedPatchInput{old: revision("empty.xml", "absent", ""), current: revision("empty.xml", "present", ""), status: "added"}, want: "diff --git a/empty.xml b/empty.xml\nnew file mode 100644\n--- /dev/null\n+++ b/empty.xml\n"},
		{name: "unchanged", input: capturedPatchInput{old: revision("empty.xml", "present", ""), current: revision("empty.xml", "present", ""), status: "modified"}},
		{name: "binary", input: capturedPatchInput{old: revision("binary.xml", "present", "A\x00"), current: revision("binary.xml", "present", "B\x00"), status: "modified"}, binary: true},
		{name: "unavailable", input: capturedPatchInput{old: revision("bad.xml", "unavailable", ""), current: revision("bad.xml", "present", "B"), status: "modified"}, failed: true},
	}
	inputs := make([]capturedPatchInput, len(cases))
	for i, test := range cases {
		inputs[i] = test.input
	}
	results := NewGitService().capturedTextPatches(t.Context(), inputs)
	for i, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			got := results[i]
			if got.RawDiff != test.want || got.Binary != test.binary || got.HasError != test.failed {
				t.Fatalf("Raw result changed: got %#v; want patch %q", got, test.want)
			}
		})
	}
}

func TestCapturedPatchHunksRejectsUnexpectedBatchOutput(t *testing.T) {
	pending := map[string]int{"00000000": 0}
	for _, output := range []string{"garbage\n", "diff --git a/previous/00000000 b/current/00000001\n", "diff --git a/previous/00000000 b/current/00000000\nindex x\ndiff --git a/previous/00000000 b/current/00000000\nindex x\n"} {
		if _, err := capturedPatchHunks(output, pending); err == nil {
			t.Fatal("invalid batch output was accepted")
		}
	}
}

func TestComparisonBatchesFailWithoutIndividualRetries(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("controlled shell process; batch behavior also has native Git coverage")
	}
	directory := t.TempDir()
	log := filepath.Join(directory, "attempts")
	wrapper := filepath.Join(directory, "git")
	t.Setenv("IOFABRIK_BATCH_ATTEMPTS", log)
	if err := os.WriteFile(wrapper, []byte("#!/bin/sh\nprintf 'attempt\\n' >> \"$IOFABRIK_BATCH_ATTEMPTS\"\nexit 73\n"), 0700); err != nil {
		t.Fatal(err)
	}
	resolveMu.Lock()
	resolvedGit = wrapper
	resolveMu.Unlock()
	t.Cleanup(RefreshCLIPaths)
	service := NewGitService()
	old := ComparisonRevision{Path: "one.xml", State: "present", Content: "A\n"}
	current := ComparisonRevision{Path: "one.xml", State: "present", Content: "B\n"}
	patches := []capturedPatchInput{{old: old, current: current, status: "modified"}, {old: old, current: current, status: "modified"}}
	results := service.capturedTextPatches(t.Context(), patches)
	for _, result := range results {
		if !result.HasError || result.RawDiff != "" {
			t.Fatal("failed batch published a partial patch")
		}
	}
	if _, err := service.comparisonLFSPointers(t.Context(), directory, map[string]bool{strings.Repeat("1", 40): true, strings.Repeat("2", 40): true}); err == nil {
		t.Fatal("failed metadata batch was accepted")
	}
	data, err := os.ReadFile(log)
	if err != nil || strings.Count(string(data), "attempt\n") != 2 {
		t.Fatalf("expected one attempt per batch without fallback: %q %v", data, err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	results = service.capturedTextPatches(ctx, patches)
	if !results[0].HasError {
		t.Fatal("cancelled batch succeeded")
	}
	after, _ := os.ReadFile(log)
	if !bytes.Equal(after, data) {
		t.Fatal("cancelled batch started Git")
	}
}

func TestComparisonPointerBatchesDoNotLimitOrdinaryBlobTotal(t *testing.T) {
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	for i := 0; i < maxComparisonMetadataBytes/1024+1; i++ {
		writeComparisonFile(t, repo, fmt.Sprintf("small-%05d", i), fmt.Sprintf("%01024d", i))
	}
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Many ordinary small blobs")
	objects := map[string]bool{}
	for _, record := range strings.Split(actionGit(t, repo, "ls-tree", "-r", "-z", "HEAD"), "\x00") {
		header, _, ok := strings.Cut(record, "\t")
		if fields := strings.Fields(header); ok && len(fields) == 3 {
			objects[fields[2]] = true
		}
	}
	pointers, err := NewGitService().comparisonLFSPointers(t.Context(), repo, objects)
	if err != nil || len(pointers) != 0 {
		t.Fatalf("ordinary blobs exceeded a new aggregate limit: pointers=%d err=%v", len(pointers), err)
	}
}
