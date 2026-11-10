package services

import (
	"bytes"
	"container/list"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/xml"
	"errors"
	"path/filepath"
	"strings"
	"sync"
)

const (
	maxCachedACDPreviewBytes = 64 << 20
	maxCachedACDPreviews     = 128
	maxACDPreviewHeaderBytes = 16 << 10
)

type acdPreviewScope struct {
	project string
	acd     string
}

type cachedACDPreview struct {
	scope    acdPreviewScope
	files    map[string][]byte
	size     int64
	inactive bool
}

// Entries own immutable bytes. The lock only protects the registry and eviction
// order, so concurrent views can encode their requested ranges independently.
type acdPreviewCache struct {
	mu        sync.Mutex
	entries   map[string]*cachedACDPreview
	inactive  list.List
	used      int64
	byteLimit int64
}

func (c *acdPreviewCache) store(scope acdPreviewScope, files map[string][]byte) string {
	var size int64
	for _, data := range files {
		size += int64(len(data))
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	limit := c.byteLimit
	if limit == 0 {
		limit = maxCachedACDPreviewBytes
	}
	if size > limit {
		return ""
	}
	for c.used+size > limit || len(c.entries) >= maxCachedACDPreviews {
		oldest := c.inactive.Front()
		if oldest == nil {
			return ""
		}
		id := c.inactive.Remove(oldest).(string)
		c.used -= c.entries[id].size
		delete(c.entries, id)
	}
	if c.entries == nil {
		c.entries = make(map[string]*cachedACDPreview)
	}
	id := rand.Text()
	c.entries[id] = &cachedACDPreview{scope: scope, files: files, size: size}
	c.used += size
	return id
}

func (c *acdPreviewCache) file(scope acdPreviewScope, snapshotID, path string) ([]byte, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	entry := c.entries[snapshotID]
	if entry == nil || entry.scope != scope {
		return nil, false
	}
	data, ok := entry.files[path]
	return data, ok
}

// ReadWorkingCopyACDPreviewFile returns the requested byte range from a capture.
// A full-file read uses offset zero and the size from the inventory.
func (f *FileSystemService) ReadWorkingCopyACDPreviewFile(ctx context.Context, projectPath, acdPath, snapshotID, path string, offset, length int64) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	scope := acdPreviewScope{filepath.Clean(projectPath), acdPath}
	data, ok := f.acdPreviews.file(scope, snapshotID, path)
	size := int64(len(data))
	if !ok || offset < 0 || offset > size || length < 0 || length > size-offset {
		return "", errors.New("the requested preview bytes are unavailable")
	}
	return base64.StdEncoding.EncodeToString(data[offset : offset+length]), nil
}

// ReadWorkingCopyACDPreviewXMLHeader returns the exact prefix through the first
// XML opening tag. This keeps tag values and routine bodies out of the WebView.
func (f *FileSystemService) ReadWorkingCopyACDPreviewXMLHeader(ctx context.Context, projectPath, acdPath, snapshotID, path string, maxBytes int64) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	scope := acdPreviewScope{filepath.Clean(projectPath), acdPath}
	data, ok := f.acdPreviews.file(scope, snapshotID, path)
	if !ok || maxBytes <= 0 || maxBytes > maxACDPreviewHeaderBytes {
		return "", errors.New("the requested preview header is unavailable")
	}
	prefix := data[:min(int64(len(data)), maxBytes)]
	xmlData := bytes.TrimPrefix(prefix, []byte("\xef\xbb\xbf"))
	bomSize := len(prefix) - len(xmlData)
	decoder := xml.NewDecoder(bytes.NewReader(xmlData))
	for {
		token, err := decoder.Token()
		if err != nil {
			return "", errors.New("the preview file has no readable XML header within the size limit")
		}
		switch token := token.(type) {
		case xml.StartElement:
			return base64.StdEncoding.EncodeToString(prefix[:int64(bomSize)+decoder.InputOffset()]), nil
		case xml.Directive:
			return "", errors.New("the preview XML header contains a directive")
		case xml.CharData:
			if strings.Trim(string(token), " \t\r\n") != "" {
				return "", errors.New("the preview XML header starts with text")
			}
		}
	}
}

// ReleaseWorkingCopyACDPreview makes a closed view's snapshot eligible for eviction.
func (f *FileSystemService) ReleaseWorkingCopyACDPreview(projectPath, acdPath, snapshotID string) {
	scope := acdPreviewScope{filepath.Clean(projectPath), acdPath}
	c := &f.acdPreviews
	c.mu.Lock()
	defer c.mu.Unlock()
	entry := c.entries[snapshotID]
	if entry != nil && entry.scope == scope && !entry.inactive {
		entry.inactive = true
		c.inactive.PushBack(snapshotID)
	}
}
