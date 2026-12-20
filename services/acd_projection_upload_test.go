package services

import (
	"context"
	"encoding/base64"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

func TestCapturedACDXMLProjectionChunks(t *testing.T) {
	service := NewGitService()
	request := ACDPreviewXMLProjectionRequest{Kind: "header", MaxBytes: 4096}
	source := base64.StdEncoding.EncodeToString([]byte(`<Program Name="Captured"><Tags/></Program>`))
	start := func() string {
		t.Helper()
		id, err := service.ProjectCapturedACDPreviewXMLChunk(t.Context(), "", 0, source[:8], false, request)
		if err != nil || id == "" {
			t.Fatalf("start = %q, %v", id, err)
		}
		return id
	}
	id, other := start(), start()
	if id == other {
		t.Fatal("two uploads share a token")
	}
	if _, err := service.ProjectCapturedACDPreviewXMLChunk(t.Context(), "", 0, source[:8], false, request); err == nil {
		t.Fatal("unbounded concurrent uploads")
	}
	if got, err := service.ProjectCapturedACDPreviewXMLChunk(t.Context(), other, 0, "", false, request); got != "" || err != nil {
		t.Fatalf("abandon = %q, %v", got, err)
	}
	if got, err := service.ProjectCapturedACDPreviewXMLChunk(t.Context(), id, 8, source[8:16], false, request); got != id || err != nil {
		t.Fatalf("continuation = %q, %v", got, err)
	}
	got, err := service.ProjectCapturedACDPreviewXMLChunk(t.Context(), id, 16, source[16:], true, request)
	if err != nil || got != base64.StdEncoding.EncodeToString([]byte(`<Program Name="Captured">`)) {
		t.Fatalf("projection = %q, %v", got, err)
	}
	for _, used := range []string{id, other} {
		if _, err := service.ProjectCapturedACDPreviewXMLChunk(t.Context(), used, 8, source[8:], true, request); err == nil {
			t.Fatal("consumed upload reused")
		}
	}
	cancelled, cancel := context.WithCancel(t.Context())
	cancel()
	for _, tc := range []struct {
		ctx    context.Context
		offset int
		chunk  string
		final  bool
		code   string
	}{
		{t.Context(), 4, source[8:], true, "INVALID_XML"},
		{t.Context(), 8, "!!!!", true, "INVALID_XML"},
		{t.Context(), 8, "YQ==", false, "INVALID_XML"},
		{t.Context(), 8, "YQ", false, "INVALID_XML"},
		{t.Context(), 8, source[8:16], true, "INVALID_XML"},
		{t.Context(), 8, strings.Repeat("A", maxACDProjectionChunk+4), false, "SOURCE_BYTE_LIMIT_EXCEEDED"},
		{cancelled, 8, source[8:], true, "PARSE_CANCELLED"},
	} {
		id := start()
		got, err := service.ProjectCapturedACDPreviewXMLChunk(tc.ctx, id, tc.offset, tc.chunk, tc.final, request)
		if got != "" || err == nil || !strings.Contains(err.Error(), tc.code) {
			t.Fatalf("expected %s, got %q, %v", tc.code, got, err)
		}
		if _, err := service.ProjectCapturedACDPreviewXMLChunk(t.Context(), id, 8, source[8:], true, request); err == nil {
			t.Fatal("failed upload reused")
		}
	}
}

func TestCapturedACDXMLProjectionChunkExpiry(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		service := NewGitService()
		request := ACDPreviewXMLProjectionRequest{Kind: "header", MaxBytes: 4096}
		id, err := service.ProjectCapturedACDPreviewXMLChunk(t.Context(), "", 0, "PFBy", false, request)
		if err != nil {
			t.Fatal(err)
		}
		time.Sleep(acdProjectionIdle + time.Second)
		synctest.Wait()
		if _, err := service.ProjectCapturedACDPreviewXMLChunk(t.Context(), id, 4, "b2dy", false, request); err == nil {
			t.Fatal("idle upload retained")
		}
	})
}

func TestCapturedACDXMLProjectionChunkQualification(t *testing.T) {
	requireViewerQualification(t)
	service := NewGitService()
	request := ACDPreviewXMLProjectionRequest{Kind: "header", MaxBytes: 4096}
	encode := func(text string) string { return base64.StdEncoding.EncodeToString([]byte(text)) }
	// Reuse a 3 MB block of short XML comments to stay below the token guard.
	block := encode(strings.Repeat("<!--"+strings.Repeat("A", 2993)+"-->", 1000))
	for _, extra := range []int{0, 1} {
		id := ""
		offset := 0
		send := func(chunk string) {
			t.Helper()
			var err error
			id, err = service.ProjectCapturedACDPreviewXMLChunk(t.Context(), id, offset, chunk, false, request)
			if err != nil {
				t.Fatal(err)
			}
			offset += len(chunk)
		}
		header := encode("<Program>")
		send(header)
		for offset+len(block) < base64.StdEncoding.EncodedLen(maxViewerBytes) {
			send(block)
		}
		end := "</Program>"
		tail := strings.Repeat(" ", maxViewerBytes+extra-base64.StdEncoding.DecodedLen(offset)-len(end)) + end
		got, err := service.ProjectCapturedACDPreviewXMLChunk(t.Context(), id, offset, encode(tail), true, request)
		if extra == 0 && (err != nil || got != header) {
			t.Fatalf("exact limit = %q, %v", got, err)
		}
		if extra != 0 && (err == nil || !strings.Contains(err.Error(), "SOURCE_BYTE_LIMIT_EXCEEDED") || got != "") {
			t.Fatalf("over limit = %q, %v", got, err)
		}
	}
}
