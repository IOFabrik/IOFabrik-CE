package services

import (
	"context"
	"errors"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

// Share one string across the inventory to test the actual wire threshold
// without allocating a separate large body for each side.
func acdTransferFixture() ACDComparisonCapture {
	var capture ACDComparisonCapture
	block := strings.Repeat("A", 1<<20)
	for range 32 {
		capture.OldRevision.Files = append(capture.OldRevision.Files, ACDComparisonFile{ContentBase64: block})
		capture.NewRevision.Files = append(capture.NewRevision.Files, ACDComparisonFile{ContentBase64: block})
	}
	return capture
}

func TestACDComparisonTransfer(t *testing.T) {
	service := NewGitService()
	capture := acdTransferFixture()
	if !service.comparisonTransfers.prepare(&capture) || capture.TransferID != "" || capture.TransferFields != nil || capture.OldRevision.Files[0].ContentBase64 == "" {
		t.Fatal("the 64 MiB boundary must stay inline")
	}
	before, after := strings.Repeat("B", 1024), strings.Repeat("C", 1024)
	diff := ACDComparisonFileDiff{
		OldContentBase64: before, NewContentBase64: after,
		OldRevision: ComparisonRevision{Content: "\uFEFF" + before},
		NewRevision: ComparisonRevision{Content: "!" + after},
		FileDiff:    RawDiffResult{RawDiff: before + "\r\n" + after},
	}
	short := strings.Repeat("x", 1023)
	capture.FileDiffs = []ACDComparisonFileDiff{{NewContentBase64: short}, diff}
	if !service.comparisonTransfers.prepare(&capture) || capture.TransferID == "" || len(capture.TransferFields) != 69 {
		t.Fatal("missing comparison transfer")
	}
	if capture.OldRevision.Files[0].ContentBase64 != "" || capture.NewRevision.Files[0].ContentBase64 != "" ||
		capture.FileDiffs[0].NewContentBase64 != short || capture.FileDiffs[1] != (ACDComparisonFileDiff{}) {
		t.Fatal("incorrect fields retained inline")
	}
	want := []string{before, after, "!\uFEFF" + before, "!!" + after, diff.FileDiff.RawDiff}
	for i, field := range capture.TransferFields {
		next := i
		if i >= 64 {
			next += 5 // The first file diff is entirely inline.
		}
		got, err := service.ReadACDComparisonField(t.Context(), capture.TransferID, field)
		if err != nil || field != next || (i < 64 && len(got) != 1<<20) || (i >= 64 && got != want[i-64]) {
			t.Fatalf("incorrect comparison field at %d, index %d, error %v", i, field, err)
		}
	}
	if _, err := service.ReadACDComparisonField(t.Context(), capture.TransferID, 0); err == nil {
		t.Fatal("completed transfer remained readable")
	}
}

func TestACDComparisonTransferLifetime(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		service := NewGitService()
		start := func() string {
			t.Helper()
			capture := acdTransferFixture()
			capture.FileDiffs = []ACDComparisonFileDiff{{FileDiff: RawDiffResult{RawDiff: "+"}}}
			if !service.comparisonTransfers.prepare(&capture) {
				return ""
			}
			return capture.TransferID
		}
		first, second := start(), start()
		if first == "" || second == "" || first == second || start() != "" {
			t.Fatal("expected exactly two independent transfers")
		}
		read := service.ReadACDComparisonField
		if got, err := read(t.Context(), first, 1); err == nil || got != "" {
			t.Fatal("out-of-order read succeeded")
		}
		if _, err := read(t.Context(), first, 0); err == nil {
			t.Fatal("failed transfer remained readable")
		}
		ctx, cancel := context.WithCancel(t.Context())
		cancel()
		if _, err := read(ctx, second, 0); !errors.Is(err, context.Canceled) {
			t.Fatalf("cancelled field read = %v", err)
		}
		first, second = start(), start()
		if first == "" || second == "" {
			t.Fatal("failed or cancelled transfer retained its slot")
		}
		if got, err := read(t.Context(), first, -1); err != nil || got != "" {
			t.Fatalf("abandon = %q, %v", got, err)
		}
		if _, err := read(t.Context(), first, 0); err == nil {
			t.Fatal("abandoned transfer remained readable")
		}
		for i := range 2 {
			time.Sleep(acdComparisonTransferIdle - time.Second)
			if _, err := read(t.Context(), second, i); err != nil {
				t.Fatalf("active transfer expired: %v", err)
			}
		}
		time.Sleep(acdComparisonTransferIdle + time.Second)
		synctest.Wait()
		if _, err := read(t.Context(), second, 2); err == nil {
			t.Fatal("idle transfer remained readable")
		}
	})
}
