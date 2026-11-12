package services

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/xml"
	"errors"
	"io"
	"path/filepath"
	"strings"
)

// GetGitACDPreviewRevision observes an immutable tree identity without opening
// preview bodies. Captured reads continue to use their own snapshot handles.
func (f *FileSystemService) GetGitACDPreviewRevision(ctx context.Context, projectPath, revision string) string {
	if !filepath.IsAbs(projectPath) {
		return string(ACDPreviewUnsafe)
	}
	if revision == "" || strings.ContainsRune(revision, '\x00') {
		return string(ACDPreviewUnavailable)
	}
	runner := NewCommandRunner()
	runner.previewOwner, runner.offlineGit = true, true
	ctx, cancel := context.WithTimeout(ctx, runner.Timeout)
	defer cancel()
	var output bytes.Buffer
	writer := &gitPreviewLimitedWriter{writer: &output, remaining: 256}
	if !runGitPreview(ctx, runner, projectPath, writer, "rev-parse", "--verify", "--end-of-options", revision+"^{tree}") {
		return string(ACDPreviewUnavailable)
	}
	tree := strings.TrimSpace(output.String())
	if !gitPreviewObjectID(tree) {
		return string(ACDPreviewUnavailable)
	}
	return tree
}

// ReadWorkingCopyACDPreviewXMLDeclarationSchema returns only one declaration's
// decorated type structure. Unrelated declarations and all scalar values stay
// in the immutable Go capture, including for Git snapshots.
func (f *FileSystemService) ReadWorkingCopyACDPreviewXMLDeclarationSchema(ctx context.Context, projectPath, acdPath, snapshotID, path, kind, name string, maxBytes int64) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	data, ok := f.acdPreviews.file(acdPreviewScope{filepath.Clean(projectPath), acdPath}, snapshotID, path)
	if !ok || maxBytes <= 0 || maxBytes > maxACDPreviewMetadataBytes || name == "" {
		return "", errors.New("the requested declaration schema is unavailable")
	}
	element, wrapper := "", ""
	switch kind {
	case "tag":
		element, wrapper = "Tag", "Tags"
	case "localTag":
		element, wrapper = "LocalTag", "LocalTags"
	case "parameter":
		element, wrapper = "Parameter", "Parameters"
	default:
		return "", errors.New("the requested declaration kind is unavailable")
	}
	schema, err := projectACDDeclarationSchema(ctx, data, element, wrapper, name, maxBytes)
	if err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(schema), nil
}

func projectACDDeclarationSchema(ctx context.Context, data []byte, element, wrapper, name string, limit int64) ([]byte, error) {
	decoder := xml.NewDecoder(previewContextReader{ctx, bytes.NewReader(bytes.TrimPrefix(data, []byte("\xef\xbb\xbf")))})
	output := acdPreviewSchemaWriter{limit: limit}
	encoder := xml.NewEncoder(&output)
	var stack []acdPreviewSchemaFrame
	selectedDepth, matches := -1, 0
	owner, closed, declarationSeen := false, false, false
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		offset := decoder.InputOffset()
		token, err := decoder.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, errors.New("the declaration schema XML could not be read")
		}
		switch token := token.(type) {
		case xml.StartElement:
			depth := len(stack)
			if closed || depth >= maxACDPreviewXMLDepth {
				return nil, errors.New("the declaration schema XML has an invalid root or depth")
			}
			attributes := make(map[xml.Name]bool, len(token.Attr))
			for _, attr := range token.Attr {
				if attributes[attr.Name] {
					return nil, errors.New("the declaration schema XML has duplicate attributes")
				}
				attributes[attr.Name] = true
			}
			frame := acdPreviewSchemaFrame{start: token}
			if depth == 0 {
				if token.Name.Space != "" || decoder.InputOffset() > maxACDPreviewHeaderBytes {
					return nil, errors.New("the declaration schema XML has an unsupported root")
				}
				owner = token.Name.Local == "Program" || token.Name.Local == "AddOnInstructionDefinition"
				if !owner && token.Name.Local != element {
					return nil, errors.New("the declaration schema XML has an unsupported root")
				}
				frame.keep = owner
			} else if owner && depth == 1 && token.Name.Space == "" && token.Name.Local == wrapper {
				frame.keep = true
			}
			candidate := !owner && depth == 0 || owner && depth == 2 && stack[1].keep && stack[1].start.Name.Local == wrapper
			if candidate && token.Name.Space == "" && token.Name.Local == element {
				for _, attr := range token.Attr {
					if attr.Name.Space == "" && attr.Name.Local == "Name" && strings.EqualFold(attr.Value, name) {
						matches++
						if matches != 1 {
							return nil, errors.New("the selected declaration is ambiguous")
						}
						selectedDepth, frame.keep = depth, true
					}
				}
			} else if selectedDepth >= 0 && depth > selectedDepth {
				parent := &stack[depth-1]
				if parent.pending && token.Name.Space == "" && token.Name.Local == "Structure" {
					if err := encoder.EncodeToken(parent.start); err != nil {
						return nil, err
					}
					parent.keep, parent.pending = true, false
					stack[depth-2].hasRepresentative = true
				}
				if parent.keep && token.Name.Space == "" {
					frame.keep = acdDeclarationSchemaChild(parent.start.Name.Local, token)
					frame.pending = (parent.start.Name.Local == "Array" || parent.start.Name.Local == "ArrayMember") && token.Name.Local == "Element" && !parent.hasRepresentative
				}
			}
			if frame.keep || frame.pending {
				frame.start = acdPreviewSchemaStart(token)
				if err := encoder.Flush(); err != nil {
					return nil, err
				}
			}
			if frame.keep {
				if err := encoder.EncodeToken(frame.start); err != nil {
					return nil, err
				}
			}
			stack = append(stack, frame)
		case xml.EndElement:
			last := len(stack) - 1
			if last < 0 {
				return nil, errors.New("the declaration schema XML has an invalid closing tag")
			}
			if stack[last].keep {
				if err := encoder.EncodeToken(stack[last].start.End()); err != nil {
					return nil, err
				}
			}
			if last == selectedDepth {
				selectedDepth = -1
			}
			stack = stack[:last]
			closed = len(stack) == 0
		case xml.Directive:
			return nil, errors.New("the declaration schema XML contains a directive")
		case xml.CharData:
			if len(stack) == 0 && strings.TrimSpace(string(token)) != "" {
				return nil, errors.New("the declaration schema XML contains text outside its root")
			}
		case xml.ProcInst:
			if strings.EqualFold(token.Target, "xml") {
				if token.Target != "xml" || offset != 0 || declarationSeen || !acdPreviewSchemaDeclaration(token.Inst) {
					return nil, errors.New("the declaration schema XML contains an invalid declaration")
				}
				declarationSeen = true
			}
		}
	}
	if !closed || len(stack) != 0 || matches != 1 {
		return nil, errors.New("the selected declaration is unavailable")
	}
	if err := encoder.Flush(); err != nil {
		return nil, err
	}
	return output.buffer.Bytes(), nil
}

func acdDeclarationSchemaChild(parent string, child xml.StartElement) bool {
	if parent == "Tag" || parent == "Parameter" || parent == "LocalTag" {
		if child.Name.Local != "Data" && child.Name.Local != "DefaultData" {
			return false
		}
		for _, attr := range child.Attr {
			if attr.Name.Space == "" && attr.Name.Local == "Format" && attr.Value == "Decorated" {
				return true
			}
		}
		return false
	}
	if parent == "DefaultData" {
		parent = "Data"
	}
	return acdPreviewSchemaChild(parent, child)
}
