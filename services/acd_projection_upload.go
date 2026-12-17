package services

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"strings"
	"sync"
	"time"
)

const (
	maxACDProjectionChunk   = 16 << 20 // Encoded bytes, below Wails' 64 MiB request limit.
	maxACDProjectionUploads = 2        // At most two full viewer files in flight per service.
	acdProjectionIdle       = 30 * time.Second
)

type acdProjectionUploads struct {
	mu      sync.Mutex
	pending map[string]*acdProjectionUpload
}

type acdProjectionUpload struct {
	data  []byte
	timer *time.Timer
}

// ProjectCapturedACDPreviewXMLChunk accepts complete base64 groups in order.
// The first call returns an opaque ID. An empty chunk abandons that ID. Only
// the final call projects the assembled original, using the supplied request.
func (g *GitService) ProjectCapturedACDPreviewXMLChunk(ctx context.Context, id string, offset int, chunk string, final bool, request ACDPreviewXMLProjectionRequest) (string, error) {
	if g.projectionUploads == nil {
		return "", capturedACDProjectionError("PREVIEW_PROJECTION_UNAVAILABLE")
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	id, data, err := g.projectionUploads.appendChunk(ctx, id, offset, chunk, final)
	if err != nil || data == nil {
		return id, err
	}
	defer g.projectionUploads.remove(id, nil)
	if err := validateCapturedACDProjectionRequest(request); err != nil {
		return "", err
	}
	return projectCapturedACDXML(ctx, data, request)
}

func (u *acdProjectionUploads) remove(id string, expected *acdProjectionUpload) {
	u.mu.Lock()
	defer u.mu.Unlock()
	// A timer that already fired must not evict the next chunk.
	if u.pending[id] == expected {
		delete(u.pending, id)
	}
}

func (u *acdProjectionUploads) appendChunk(ctx context.Context, id string, offset int, chunk string, final bool) (string, []byte, error) {
	u.mu.Lock()
	defer u.mu.Unlock()
	var data []byte
	if id == "" {
		if final || len(u.pending) >= maxACDProjectionUploads {
			return "", nil, capturedACDProjectionError("PREVIEW_PROJECTION_UNAVAILABLE")
		}
		id = rand.Text()
	} else {
		current := u.pending[id]
		if current == nil {
			return "", nil, capturedACDProjectionError("PREVIEW_PROJECTION_UNAVAILABLE")
		}
		current.timer.Stop()
		delete(u.pending, id)
		if chunk == "" {
			return "", nil, nil
		}
		data = current.data
	}
	if err := capturedACDProjectionContext(ctx); err != nil {
		return "", nil, err
	}
	if offset != base64.StdEncoding.EncodedLen(len(data)) || len(chunk) == 0 || len(chunk)%4 != 0 || (!final && strings.HasSuffix(chunk, "=")) {
		return "", nil, capturedACDProjectionError("INVALID_XML")
	}
	if len(chunk) > maxACDProjectionChunk {
		return "", nil, capturedACDProjectionError("SOURCE_BYTE_LIMIT_EXCEEDED")
	}
	data, err := decodeCapturedACDXML(data, chunk)
	if err != nil {
		return "", nil, err
	}
	if err := capturedACDProjectionContext(ctx); err != nil {
		return "", nil, err
	}
	if final {
		// Hold the slot while projecting, but never accept further writes.
		u.pending[id] = nil
		return id, data, nil
	}
	next := &acdProjectionUpload{data: data}
	next.timer = time.AfterFunc(acdProjectionIdle, func() { u.remove(id, next) })
	u.pending[id] = next
	return id, nil, nil
}
