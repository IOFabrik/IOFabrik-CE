package services

import (
	"bytes"
	"container/list"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/xml"
	"errors"
	"io"
	"path/filepath"
	"strings"
	"sync"
)

const (
	maxCachedACDPreviewBytes   = 2 * maxPreviewGroupBytes
	maxCachedACDPreviews       = 128
	maxACDPreviewHeaderBytes   = 16 << 10
	maxACDPreviewMetadataBytes = 256 << 10
	maxACDPreviewXMLDepth      = 256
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
	return projectACDPreviewXMLHeader(data, maxBytes)
}

func projectACDPreviewXMLHeader(data []byte, maxBytes int64) (string, error) {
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

// ReadWorkingCopyACDPreviewXMLMetadata returns the root and requested element
// attributes from a capture. Original text, values, and unrelated children stay in Go.
func (f *FileSystemService) ReadWorkingCopyACDPreviewXMLMetadata(ctx context.Context, projectPath, acdPath, snapshotID, path string, selectedPaths []string, maxBytes int64) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	scope := acdPreviewScope{filepath.Clean(projectPath), acdPath}
	data, ok := f.acdPreviews.file(scope, snapshotID, path)
	if !ok || maxBytes <= 0 || maxBytes > maxACDPreviewMetadataBytes {
		return "", errors.New("the requested preview metadata is unavailable")
	}
	return projectACDPreviewXMLMetadata(ctx, data, selectedPaths, maxBytes)
}

func projectACDPreviewXMLMetadata(ctx context.Context, data []byte, selectedPaths []string, maxBytes int64) (string, error) {
	wanted := map[string]bool{"": true}
	for _, selected := range selectedPaths {
		parts := strings.Split(selected, "/")
		for index, part := range parts {
			if part == "" || part == "." || part == ".." {
				return "", errors.New("the requested preview metadata path is invalid")
			}
			wanted[strings.Join(parts[:index+1], "/")] = true
		}
	}
	xmlData := bytes.TrimPrefix(data, []byte("\xef\xbb\xbf"))
	bomSize := int64(len(data) - len(xmlData))
	decoder := xml.NewDecoder(previewContextReader{ctx, bytes.NewReader(xmlData)})
	var stack []string
	var retained []bool
	var metadata []byte
	rootClosed := false
	// Unsupported collection structure must not become an empty declaration scope.
	// Value bodies inside known declarations remain excluded from metadata.
	declarationCollections := make(map[string]string)
	for _, collection := range []struct{ name, entry string }{{"Tags", "Tag"}, {"Parameters", "Parameter"}, {"LocalTags", "LocalTag"}} {
		if wanted[collection.name+"/"+collection.entry] {
			declarationCollections[collection.name] = collection.entry
		}
	}
	seenDeclarationCollections := make(map[string]bool)
	declarationOwner := false
	modulePortsSeen, moduleBusSeen := false, false
	for {
		start := bomSize + decoder.InputOffset()
		token, err := decoder.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			if interrupted := ctx.Err(); interrupted != nil {
				return "", interrupted
			}
			return "", errors.New("the preview metadata XML could not be read")
		}
		end := bomSize + decoder.InputOffset()
		var part []byte
		switch token := token.(type) {
		case xml.StartElement:
			if rootClosed || len(stack) >= maxACDPreviewXMLDepth {
				return "", errors.New("the preview metadata XML has an invalid root or depth")
			}
			if len(stack) == 0 {
				declarationOwner = token.Name.Space == "" && (token.Name.Local == "Program" || token.Name.Local == "AddOnInstructionDefinition") && len(declarationCollections) > 0
			}
			if declarationOwner {
				if len(stack) == 1 {
					_, requested := declarationCollections[token.Name.Local]
					if opaqueACDPropertyElement(token.Name.Local) || requested && (token.Name.Space != "" || seenDeclarationCollections[token.Name.Local]) {
						return "", errors.New("the declaration scope metadata contains unsupported content")
					}
					if requested {
						seenDeclarationCollections[token.Name.Local] = true
					}
				} else if len(stack) == 2 {
					if entry, requested := declarationCollections[stack[1]]; requested && (token.Name.Local != entry || token.Name.Space != "") {
						return "", errors.New("the declaration scope metadata contains unsupported content")
					}
				}
			}
			if len(stack) > 0 && stack[0] == "Task" && wanted["ScheduledPrograms/ScheduledProgram"] {
				parentPath := strings.Join(stack[1:], "/")
				if len(stack) == 1 && (token.Name.Local == "ScheduledPrograms" && token.Name.Space != "" || opaqueACDPropertyElement(token.Name.Local)) ||
					parentPath == "ScheduledPrograms" && (token.Name.Local != "ScheduledProgram" || token.Name.Space != "") ||
					parentPath == "ScheduledPrograms/ScheduledProgram" {
					return "", errors.New("the task schedule metadata contains unsupported content")
				}
			}
			if len(stack) > 0 && stack[0] == "Module" && wanted["Ports/Port/Bus"] {
				parentPath := strings.Join(stack[1:], "/")
				if len(stack) == 1 && (opaqueACDPropertyElement(token.Name.Local) || token.Name.Local == "Ports" && (token.Name.Space != "" || modulePortsSeen)) ||
					parentPath == "Ports" && (token.Name.Local != "Port" || token.Name.Space != "") ||
					parentPath == "Ports/Port" && (token.Name.Local != "Bus" || token.Name.Space != "" || moduleBusSeen) ||
					parentPath == "Ports/Port/Bus" {
					return "", errors.New("the module topology metadata contains unsupported content")
				}
				if len(stack) == 1 && token.Name.Local == "Ports" {
					modulePortsSeen = true
				}
				if parentPath == "Ports" {
					moduleBusSeen = false
				}
				if parentPath == "Ports/Port" {
					moduleBusSeen = true
				}
			}
			name := token.Name.Local
			if token.Name.Space != "" {
				name = "{" + token.Name.Space + "}" + name
			}
			stack = append(stack, name)
			keep := wanted[strings.Join(stack[1:], "/")]
			retained = append(retained, keep)
			if len(stack) == 1 {
				if end > maxACDPreviewHeaderBytes {
					return "", errors.New("the preview XML header exceeds the size limit")
				}
				part = data[:end]
			} else if keep {
				part = data[start:end]
			}
		case xml.EndElement:
			last := len(stack) - 1
			if last < 0 {
				return "", errors.New("the preview metadata XML has an invalid closing tag")
			}
			if retained[last] {
				// A self-closing element has a synthetic end token with no bytes.
				part = data[start:end]
			}
			stack, retained = stack[:last], retained[:last]
			rootClosed = len(stack) == 0
		case xml.Directive:
			return "", errors.New("the preview metadata XML contains a directive")
		case xml.CharData:
			if len(stack) == 0 && strings.Trim(string(token), " \t\r\n") != "" {
				return "", errors.New("the preview metadata XML contains text outside its root")
			}
			if len(stack) > 0 && stack[0] == "Task" && wanted["ScheduledPrograms/ScheduledProgram"] && strings.Trim(string(token), " \t\r\n") != "" {
				path := strings.Join(stack[1:], "/")
				if path == "" || path == "ScheduledPrograms" || path == "ScheduledPrograms/ScheduledProgram" {
					return "", errors.New("the task schedule metadata contains unavailable text")
				}
			}
			if declarationOwner && strings.Trim(string(token), " \t\r\n") != "" && (len(stack) == 1 || len(stack) == 2 && declarationCollections[stack[1]] != "") {
				return "", errors.New("the declaration scope metadata contains unavailable text")
			}
			if len(stack) > 0 && stack[0] == "Module" && wanted["Ports/Port/Bus"] && strings.Trim(string(token), " \t\r\n") != "" {
				path := strings.Join(stack[1:], "/")
				if path == "" || path == "Ports" || path == "Ports/Port" || path == "Ports/Port/Bus" {
					return "", errors.New("the module topology metadata contains unavailable text")
				}
			}
		case xml.ProcInst:
			if (len(stack) != 0 || rootClosed) && strings.EqualFold(token.Target, "xml") {
				return "", errors.New("the preview metadata XML contains an unexpected declaration")
			}
		}
		if int64(len(part)) > maxBytes-int64(len(metadata)) {
			return "", errors.New("the preview metadata exceeds the response size limit")
		}
		metadata = append(metadata, part...)
	}
	if !rootClosed || len(stack) != 0 {
		return "", errors.New("the preview metadata XML has no complete root")
	}
	return base64.StdEncoding.EncodeToString(metadata), nil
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
