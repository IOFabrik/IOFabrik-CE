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

// ReadWorkingCopyACDPreviewXMLProperties returns the selected entity's supported
// property envelope. Declaration values and unrelated owner bodies remain in
// the capture, whose exact original can be opened separately.
func (f *FileSystemService) ReadWorkingCopyACDPreviewXMLProperties(ctx context.Context, projectPath, acdPath, snapshotID, path, kind string, maxBytes int64) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	data, ok := f.acdPreviews.file(acdPreviewScope{filepath.Clean(projectPath), acdPath}, snapshotID, path)
	if !ok || maxBytes <= 0 || maxBytes > 8<<20 {
		return "", errors.New("the requested project properties are unavailable")
	}
	root, paths := acdPropertyPaths(kind)
	if root == "" {
		return "", errors.New("the requested project property kind is unavailable")
	}
	selected, err := projectACDProperties(ctx, data, root, paths, maxBytes)
	if err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(selected), nil
}

// A true value retains the complete textual property subtree. False retains
// only the element's attributes and explicitly listed child paths.
func acdPropertyPaths(kind string) (string, map[string]bool) {
	switch kind {
	case "controller":
		return "RSLogix5000Content", map[string]bool{"Controller": false, "Controller/Description": true}
	case "program":
		return "Program", map[string]bool{"Description": true}
	case "aoi":
		return "AddOnInstructionDefinition", map[string]bool{"Description": true, "RevisionNote": true, "AdditionalHelpText": true}
	case "task":
		return "Task", map[string]bool{"Description": true, "EventInfo": false, "ScheduledPrograms": false, "ScheduledPrograms/ScheduledProgram": false}
	case "module":
		return "Module", map[string]bool{
			"Description": true, "EKey": false, "Ports": false, "Ports/Port": false, "Ports/Port/Bus": false,
			"Communications": false, "Communications/ConfigTag": false, "Communications/Connections": false, "Communications/Connections/Connection": false,
			"Communications/Connections/Connection/InputTag": false, "Communications/Connections/Connection/OutputTag": false,
		}
	}
	return "", nil
}

type acdPropertyFrame struct {
	name     xml.Name
	path     string
	keep     bool
	full     bool
	filtered bool
}

func opaqueACDPropertyElement(name string) bool {
	return name == "EncodedData" || name == "EncryptedData" || name == "ExternalContent"
}

func projectACDProperties(ctx context.Context, data []byte, root string, paths map[string]bool, limit int64) ([]byte, error) {
	source := bytes.TrimPrefix(data, []byte("\xef\xbb\xbf"))
	decoder := xml.NewDecoder(previewContextReader{ctx, bytes.NewReader(source)})
	var output bytes.Buffer
	var stack []acdPropertyFrame
	closed, declarationSeen := false, false
	controllers := 0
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
			return nil, errors.New("the project property XML could not be read")
		}
		var part []byte
		switch token := token.(type) {
		case xml.StartElement:
			depth := len(stack)
			if closed || depth >= maxACDPreviewXMLDepth {
				return nil, errors.New("the project property XML has an invalid root or depth")
			}
			attributes := make(map[xml.Name]bool, len(token.Attr))
			for _, attr := range token.Attr {
				if attributes[attr.Name] {
					return nil, errors.New("the project property XML has duplicate attributes")
				}
				attributes[attr.Name] = true
			}
			frame := acdPropertyFrame{name: token.Name}
			if depth == 0 {
				if token.Name.Space != "" || token.Name.Local != root || decoder.InputOffset() > maxACDPreviewHeaderBytes {
					return nil, errors.New("the project property XML has an unsupported root")
				}
				frame.keep = true
			} else {
				parent := stack[depth-1]
				frame.path = token.Name.Local
				if parent.path != "" {
					frame.path = parent.path + "/" + frame.path
				}
				full, allowed := paths[frame.path]
				if parent.keep && !parent.full {
					// Losing an unsupported supported field would turn unavailable
					// evidence into a valid-looking missing field or empty collection.
					if allowed && token.Name.Space != "" || !parent.filtered && opaqueACDPropertyElement(token.Name.Local) {
						return nil, errors.New("the selected project properties contain unsupported content")
					}
					expected := ""
					switch parent.path {
					case "ScheduledPrograms":
						expected = "ScheduledProgram"
					case "Ports":
						expected = "Port"
					case "Communications/Connections":
						expected = "Connection"
					}
					if expected != "" && (token.Name.Space != "" || token.Name.Local != expected) {
						return nil, errors.New("the selected project property collection is unavailable")
					}
				}
				frame.keep = parent.keep && (parent.full || token.Name.Space == "" && allowed)
				frame.full = frame.keep && (parent.full || full)
				if root == "RSLogix5000Content" && depth == 1 && token.Name.Space == "" && token.Name.Local == "Controller" {
					controllers++
					if controllers != 1 {
						return nil, errors.New("the selected controller properties are ambiguous")
					}
				}
				frame.filtered = frame.keep && !parent.full && (frame.path == "Communications/Connections/Connection/InputTag" || frame.path == "Communications/Connections/Connection/OutputTag")
			}
			if frame.keep {
				part = source[offset:decoder.InputOffset()]
				if frame.filtered {
					start := xml.StartElement{Name: xml.Name{Local: token.Name.Local}}
					for _, attr := range token.Attr {
						if attr.Name.Local == "DataType" && attr.Name.Space != "" {
							return nil, errors.New("the selected connection data type is unavailable")
						}
						if attr.Name.Space == "" && attr.Name.Local == "DataType" {
							start.Attr = append(start.Attr, attr)
						}
					}
					var header bytes.Buffer
					encoder := xml.NewEncoder(&header)
					if err := encoder.EncodeToken(start); err != nil {
						return nil, err
					}
					if err := encoder.Flush(); err != nil {
						return nil, err
					}
					part = header.Bytes()
				}
			}
			stack = append(stack, frame)
		case xml.EndElement:
			last := len(stack) - 1
			if last < 0 {
				return nil, errors.New("the project property XML has an invalid closing tag")
			}
			frame := stack[last]
			if frame.keep {
				part = source[offset:decoder.InputOffset()]
				if frame.filtered {
					part = []byte("</" + frame.name.Local + ">")
				}
			}
			stack = stack[:last]
			closed = len(stack) == 0
		case xml.Directive:
			return nil, errors.New("the project property XML contains a directive")
		case xml.CharData:
			if len(stack) == 0 && strings.Trim(string(token), " \t\r\n") != "" {
				return nil, errors.New("the project property XML contains text outside its root")
			}
			if len(stack) > 0 && stack[len(stack)-1].full {
				part = source[offset:decoder.InputOffset()]
			} else if len(stack) > 0 {
				frame := stack[len(stack)-1]
				if frame.keep && !frame.filtered && strings.Trim(string(token), " \t\r\n") != "" {
					return nil, errors.New("the selected project properties contain unavailable text")
				}
			}
		case xml.Comment:
			if len(stack) > 0 && stack[len(stack)-1].full {
				part = source[offset:decoder.InputOffset()]
			}
		case xml.ProcInst:
			if strings.EqualFold(token.Target, "xml") {
				if token.Target != "xml" || offset != 0 || declarationSeen || !acdPreviewSchemaDeclaration(token.Inst) {
					return nil, errors.New("the project property XML contains an invalid declaration")
				}
				declarationSeen = true
			} else if len(stack) > 0 && stack[len(stack)-1].full {
				part = source[offset:decoder.InputOffset()]
			}
		}
		if int64(len(part)) > limit-int64(output.Len()) {
			return nil, errors.New("the project properties exceed the requested size limit")
		}
		output.Write(part)
	}
	if !closed || len(stack) != 0 || root == "RSLogix5000Content" && controllers != 1 {
		return nil, errors.New("the selected project properties are unavailable")
	}
	return output.Bytes(), nil
}
