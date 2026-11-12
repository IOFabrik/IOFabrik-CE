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

// ReadWorkingCopyACDPreviewXMLDeclaration returns one selected declaration,
// including its supported values and its owner envelope. Other declarations'
// value bodies remain in the immutable Go capture. Git captures use this same
// scoped cache, and the complete original remains available separately.
func (f *FileSystemService) ReadWorkingCopyACDPreviewXMLDeclaration(ctx context.Context, projectPath, acdPath, snapshotID, path, kind, name string, maxBytes int64) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	data, ok := f.acdPreviews.file(acdPreviewScope{filepath.Clean(projectPath), acdPath}, snapshotID, path)
	if !ok || maxBytes <= 0 || maxBytes > maxWorkingPreviewBytes || name == "" {
		return "", errors.New("the requested declaration is unavailable")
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
	selected, err := projectACDDeclaration(ctx, data, element, wrapper, name, maxBytes)
	if err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(selected), nil
}

// Validate the complete captured XML before publishing any selected bytes. Raw
// token offsets preserve CDATA, comments, unmodeled attributes and value forms.
func projectACDDeclaration(ctx context.Context, data []byte, element, wrapper, name string, limit int64) ([]byte, error) {
	source := bytes.TrimPrefix(data, []byte("\xef\xbb\xbf"))
	decoder := xml.NewDecoder(previewContextReader{ctx, bytes.NewReader(source)})
	var stack []xml.StartElement
	var rootHeader, wrapperHeader []byte
	rootName := ""
	selectedStart, selectedEnd, selectedDepth := int64(-1), int64(0), -1
	matches, wrappers := 0, 0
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
			return nil, errors.New("the declaration XML could not be read")
		}
		switch token := token.(type) {
		case xml.StartElement:
			depth := len(stack)
			if closed || depth >= maxACDPreviewXMLDepth {
				return nil, errors.New("the declaration XML has an invalid root or depth")
			}
			attributes := make(map[xml.Name]bool, len(token.Attr))
			for _, attr := range token.Attr {
				if attributes[attr.Name] {
					return nil, errors.New("the declaration XML has duplicate attributes")
				}
				attributes[attr.Name] = true
			}
			if depth == 0 {
				rootName = token.Name.Local
				if token.Name.Space != "" || decoder.InputOffset() > maxACDPreviewHeaderBytes {
					return nil, errors.New("the declaration XML has an unsupported root")
				}
				owner = rootName == "Program" || rootName == "AddOnInstructionDefinition"
				if !owner && rootName != element {
					return nil, errors.New("the declaration XML has an unsupported root")
				}
				rootHeader = source[offset:decoder.InputOffset()]
			}
			if owner && depth == 1 && token.Name.Space == "" && token.Name.Local == wrapper {
				wrappers++
				if wrappers != 1 {
					return nil, errors.New("the declaration collection is ambiguous")
				}
				wrapperHeader = source[offset:decoder.InputOffset()]
			}
			candidate := !owner && depth == 0 || owner && depth == 2 && stack[1].Name.Space == "" && stack[1].Name.Local == wrapper
			if candidate && token.Name.Space == "" && token.Name.Local == element {
				for _, attr := range token.Attr {
					if attr.Name.Space == "" && attr.Name.Local == "Name" && strings.EqualFold(attr.Value, name) {
						matches++
						if matches != 1 {
							return nil, errors.New("the selected declaration is ambiguous")
						}
						selectedStart, selectedDepth = offset, depth
					}
				}
			}
			stack = append(stack, token)
		case xml.EndElement:
			last := len(stack) - 1
			if last < 0 {
				return nil, errors.New("the declaration XML has an invalid closing tag")
			}
			if last == selectedDepth {
				selectedEnd, selectedDepth = decoder.InputOffset(), -1
			}
			stack = stack[:last]
			closed = len(stack) == 0
		case xml.Directive:
			return nil, errors.New("the declaration XML contains a directive")
		case xml.CharData:
			if len(stack) == 0 && strings.Trim(string(token), " \t\r\n") != "" {
				return nil, errors.New("the declaration XML contains text outside its root")
			}
		case xml.ProcInst:
			if strings.EqualFold(token.Target, "xml") {
				if token.Target != "xml" || offset != 0 || declarationSeen || !acdPreviewSchemaDeclaration(token.Inst) {
					return nil, errors.New("the declaration XML contains an invalid declaration")
				}
				declarationSeen = true
			}
		}
	}
	if !closed || len(stack) != 0 || matches != 1 || selectedStart < 0 || selectedEnd <= selectedStart {
		return nil, errors.New("the selected declaration is unavailable")
	}
	selected := source[selectedStart:selectedEnd]
	var prefix, suffix []byte
	if owner {
		prefix = append(append([]byte{}, rootHeader...), wrapperHeader...)
		suffix = []byte("</" + wrapper + "></" + rootName + ">")
	}
	if int64(len(prefix)+len(selected)+len(suffix)) > limit {
		return nil, errors.New("the selected declaration exceeds the requested size limit")
	}
	result := make([]byte, 0, len(prefix)+len(selected)+len(suffix))
	result = append(result, prefix...)
	result = append(result, selected...)
	return append(result, suffix...), nil
}
