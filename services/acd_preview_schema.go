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

// ReadWorkingCopyACDPreviewXMLSchema returns module I/O declarations from an
// immutable capture. Values and all unrelated XML remain outside the WebView.
func (f *FileSystemService) ReadWorkingCopyACDPreviewXMLSchema(ctx context.Context, projectPath, acdPath, snapshotID, path string, maxBytes int64) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	scope := acdPreviewScope{filepath.Clean(projectPath), acdPath}
	data, ok := f.acdPreviews.file(scope, snapshotID, path)
	if !ok || maxBytes <= 0 || maxBytes > maxACDPreviewMetadataBytes {
		return "", errors.New("the requested preview schema is unavailable")
	}
	return projectACDModuleSchema(ctx, data, maxBytes)
}

func projectACDModuleSchema(ctx context.Context, data []byte, maxBytes int64) (string, error) {
	xmlData := bytes.TrimPrefix(data, []byte("\xef\xbb\xbf"))
	decoder := xml.NewDecoder(previewContextReader{ctx, bytes.NewReader(xmlData)})
	output := acdPreviewSchemaWriter{limit: maxBytes}
	encoder := xml.NewEncoder(&output)
	var stack []acdPreviewSchemaFrame
	rootClosed := false
	declarationSeen := false
	for {
		offset := decoder.InputOffset()
		token, err := decoder.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return "", errors.New("the preview schema XML could not be read")
		}
		switch token := token.(type) {
		case xml.StartElement:
			if rootClosed || len(stack) >= maxACDPreviewXMLDepth {
				return "", errors.New("the preview schema XML has an invalid root or depth")
			}
			attributes := make(map[xml.Name]bool, len(token.Attr))
			for _, attr := range token.Attr {
				if attributes[attr.Name] {
					return "", errors.New("the preview schema XML has duplicate attributes")
				}
				attributes[attr.Name] = true
			}
			frame := acdPreviewSchemaFrame{}
			if len(stack) == 0 {
				if token.Name.Space != "" || token.Name.Local != "Module" {
					return "", errors.New("the preview schema XML has an unsupported root")
				}
				frame.keep = true
			} else {
				parent := &stack[len(stack)-1]
				// An array element is useful only when it contains a structure.
				// Delay its opening tag so scalar arrays transfer no elements.
				if parent.pending && token.Name.Space == "" && token.Name.Local == "Structure" {
					if err := encoder.EncodeToken(parent.start); err != nil {
						return "", err
					}
					parent.keep, parent.pending = true, false
					stack[len(stack)-2].hasRepresentative = true
				}
				if parent.keep && token.Name.Space == "" {
					frame.keep = acdPreviewSchemaChild(parent.start.Name.Local, token)
					frame.pending = (parent.start.Name.Local == "Array" || parent.start.Name.Local == "ArrayMember") &&
						token.Name.Local == "Element" && !parent.hasRepresentative
				}
			}
			if frame.keep || frame.pending {
				frame.start = acdPreviewSchemaStart(token)
			}
			if frame.keep {
				if err := encoder.EncodeToken(frame.start); err != nil {
					return "", err
				}
			}
			stack = append(stack, frame)
		case xml.EndElement:
			last := len(stack) - 1
			if last < 0 {
				return "", errors.New("the preview schema XML has an invalid closing tag")
			}
			if stack[last].keep {
				if err := encoder.EncodeToken(stack[last].start.End()); err != nil {
					return "", err
				}
			}
			stack = stack[:last]
			rootClosed = len(stack) == 0
		case xml.Directive:
			return "", errors.New("the preview schema XML contains a directive")
		case xml.CharData:
			if len(stack) == 0 && strings.Trim(string(token), " \t\r\n") != "" {
				return "", errors.New("the preview schema XML contains text outside its root")
			}
		case xml.ProcInst:
			if strings.EqualFold(token.Target, "xml") {
				if token.Target != "xml" || offset != 0 || declarationSeen || !acdPreviewSchemaDeclaration(token.Inst) {
					return "", errors.New("the preview schema XML contains an unexpected declaration")
				}
				declarationSeen = true
			}
		}
	}
	if !rootClosed || len(stack) != 0 {
		return "", errors.New("the preview schema XML has no complete root")
	}
	if err := encoder.Flush(); err != nil {
		return "", err
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(output.buffer.Bytes()), nil
}

// encoding/xml accepts arbitrary declaration fields. Check their names, order,
// and values as well as the decoder's XML syntax and encoding checks.
func acdPreviewSchemaDeclaration(instruction []byte) bool {
	if len(instruction) > maxACDPreviewHeaderBytes {
		return false
	}
	decoder := xml.NewDecoder(io.MultiReader(strings.NewReader("<Declaration "), bytes.NewReader(instruction), strings.NewReader("/>")))
	token, err := decoder.Token()
	start, ok := token.(xml.StartElement)
	if err != nil || !ok || len(start.Attr) == 0 || start.Attr[0].Name != (xml.Name{Local: "version"}) || start.Attr[0].Value != "1.0" {
		return false
	}
	if token, err = decoder.Token(); err != nil || token != start.End() {
		return false
	}
	if _, err = decoder.Token(); err != io.EOF {
		return false
	}
	index := 1
	if index < len(start.Attr) && start.Attr[index].Name == (xml.Name{Local: "encoding"}) {
		if !strings.EqualFold(start.Attr[index].Value, "utf-8") {
			return false
		}
		index++
	}
	if index < len(start.Attr) && start.Attr[index].Name == (xml.Name{Local: "standalone"}) {
		if start.Attr[index].Value != "yes" && start.Attr[index].Value != "no" {
			return false
		}
		index++
	}
	return index == len(start.Attr)
}

type acdPreviewSchemaFrame struct {
	start             xml.StartElement
	keep              bool
	pending           bool
	hasRepresentative bool
}

// acdPreviewSchemaChild describes declarations only. Arrays handle their first
// structured Element separately, after its Structure is encountered.
func acdPreviewSchemaChild(parent string, child xml.StartElement) bool {
	name := child.Name.Local
	switch parent {
	case "Module":
		return name == "Communications"
	case "Communications":
		return name == "ConfigTag" || name == "Connections"
	case "Connections":
		return name == "Connection"
	case "Connection":
		return name == "InputTag" || name == "OutputTag"
	case "ConfigTag", "InputTag", "OutputTag":
		if name == "Data" {
			for _, attr := range child.Attr {
				if attr.Name.Space == "" && attr.Name.Local == "Format" && attr.Value == "Decorated" {
					return true
				}
			}
		}
	case "Data":
		return name == "DataValue" || name == "Structure" || name == "Array"
	case "Structure", "StructureMember":
		return name == "DataValueMember" || name == "StructureMember" || name == "ArrayMember"
	case "Element":
		return name == "Structure"
	}
	return false
}

func acdPreviewSchemaStart(original xml.StartElement) xml.StartElement {
	start := xml.StartElement{Name: original.Name}
	for _, attr := range original.Attr {
		if attr.Name.Space != "" {
			continue
		}
		switch attr.Name.Local {
		case "Name", "DataType", "Dimensions", "Radix", "ExternalAccess", "Suffix", "InputTagSuffix", "OutputTagSuffix", "Format", "Index":
			start.Attr = append(start.Attr, attr)
		}
	}
	return start
}

type acdPreviewSchemaWriter struct {
	buffer bytes.Buffer
	limit  int64
}

func (w *acdPreviewSchemaWriter) Write(data []byte) (int, error) {
	if int64(len(data)) > w.limit-int64(w.buffer.Len()) {
		return 0, errors.New("the preview schema exceeds the response size limit")
	}
	return w.buffer.Write(data)
}
