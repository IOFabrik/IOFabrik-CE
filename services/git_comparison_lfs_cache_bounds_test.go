package services

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"iofabrik/internal/acdpair"
)

func TestCaptureFileComparisonLocalLFSOriginalHonorsTextLimit(t *testing.T) {
	fixture := cachedComparisonLFSFixture(t, "default")
	body := bytes.Repeat([]byte("x"), maxTextViewerSize+1)
	digest := acdpair.HashBytes(body)
	objects := filepath.Dir(filepath.Dir(filepath.Dir(fixture.objects[fixture.oldRef])))
	object := filepath.Join(objects, digest.SHA256[:2], digest.SHA256[2:4], digest.SHA256)
	if err := os.MkdirAll(filepath.Dir(object), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(object, body, 0600); err != nil {
		t.Fatal(err)
	}
	pointer := fmt.Sprintf("version https://git-lfs.github.com/spec/v1\noid sha256:%s\nsize %d\n", digest.SHA256, digest.SizeBytes)
	writeComparisonFile(t, fixture.repo, "Controller.L5X", pointer)
	runGitCmd(t, fixture.repo, "add", "Controller.L5X")
	runGitCmd(t, fixture.repo, "commit", "-m", "Controlled oversized locally cached original")
	revision := strings.TrimSpace(actionGit(t, fixture.repo, "rev-parse", "HEAD"))
	trace := filepath.Join(t.TempDir(), "trace")
	t.Setenv("GIT_TRACE", trace)
	got := NewGitService().CaptureFileComparison(t.Context(), fixture.repo, FileComparisonRequest{Kind: "refs", Path: "Controller.L5X", OldRef: revision, NewRef: revision})
	if got.HasError || got.OldRevision.State != "unavailable" || got.NewRevision.State != "unavailable" || got.OldRevision.Content != "" || got.NewRevision.Content != "" || !got.FileDiff.HasError || got.FileDiff.RawDiff != "" {
		t.Fatal("oversized cached payload escaped the text viewer bound")
	}
	if !strings.Contains(got.OldRevision.Error, "10 MB") || !strings.Contains(got.NewRevision.Error, "10 MB") {
		t.Fatal("cached payload limit lost its recovery guidance")
	}
	assertComparisonNoTransfer(t, trace)
}

func TestComparisonLocalLFSPayloadCanceledBeforeRead(t *testing.T) {
	fixture := cachedComparisonLFSFixture(t, "default")
	digest := acdpair.HashBytes(fixture.oldBody)
	trace := filepath.Join(t.TempDir(), "trace")
	t.Setenv("GIT_TRACE", trace)
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	data, err := NewGitService().comparisonLocalLFSPayload(ctx, fixture.repo, digest)
	if err == nil || len(data) != 0 {
		t.Fatal("canceled local cache read delivered an original")
	}
	if data, err := os.ReadFile(trace); err == nil && len(data) > 0 {
		t.Fatal("pre-canceled local read started a subprocess")
	} else if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
}
