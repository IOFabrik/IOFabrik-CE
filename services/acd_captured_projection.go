package services

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/xml"
	"errors"
	"io"
	"strings"
	"time"
	"unicode/utf8"
)

// XML scanning visits the complete original without constructing a document.
// This work budget is independent of the structured parser's element budget.
const (
	maxCapturedACDXMLTokens = 1_000_000
	maxCapturedACDXMLDepth  = 64
)

type ACDPreviewXMLProjectionRequest struct {
	Kind            string   `json:"kind"`
	SelectedPaths   []string `json:"selectedPaths"`
	DeclarationKind string   `json:"declarationKind"`
	Name            string   `json:"name"`
	PropertyKind    string   `json:"propertyKind"`
	MaxBytes        int64    `json:"maxBytes"`
}

// ProjectCapturedACDPreviewXML derives bounded selected content from the exact
// bytes already owned by a comparison. It has no filesystem, Git, SDK, cache, or
// revision lookup, so an older comparison cannot read a newer working file.
func (g *GitService) ProjectCapturedACDPreviewXML(ctx context.Context, contentBase64 string, request ACDPreviewXMLProjectionRequest) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	if err := capturedACDProjectionContext(ctx); err != nil {
		return "", err
	}
	if err := validateCapturedACDProjectionRequest(request); err != nil {
		return "", err
	}
	data, err := decodeCapturedACDXML(nil, contentBase64)
	if err != nil {
		return "", err
	}
	return projectCapturedACDXML(ctx, data, request)
}

func decodeCapturedACDXML(data []byte, contentBase64 string) ([]byte, error) {
	if len(contentBase64) > base64.StdEncoding.EncodedLen(maxViewerBytes-len(data)) {
		return nil, capturedACDProjectionError("SOURCE_BYTE_LIMIT_EXCEEDED")
	}
	// Strict decoding verifies padding bits but tolerates line breaks.
	data, err := base64.StdEncoding.Strict().AppendDecode(data, []byte(contentBase64))
	if err != nil || strings.ContainsAny(contentBase64, "\r\n") {
		return nil, capturedACDProjectionError("INVALID_XML")
	}
	if len(data) > maxViewerBytes {
		return nil, capturedACDProjectionError("SOURCE_BYTE_LIMIT_EXCEEDED")
	}
	return data, nil
}

func validateCapturedACDProjectionRequest(request ACDPreviewXMLProjectionRequest) error {
	limit := int64(maxACDPreviewMetadataBytes)
	switch request.Kind {
	case "header":
		limit = maxACDPreviewHeaderBytes
	case "metadata", "schema", "declaration-schema":
	case "declaration", "properties":
		limit = maxViewerBytes
	default:
		return capturedACDProjectionError("PREVIEW_PROJECTION_UNAVAILABLE")
	}
	if request.MaxBytes <= 0 || request.MaxBytes > limit {
		return capturedACDProjectionError("PREVIEW_PROJECTION_LIMIT_EXCEEDED")
	}
	if len(request.SelectedPaths) > 128 || len(request.Name) > maxACDPreviewHeaderBytes {
		return capturedACDProjectionError("PREVIEW_PROJECTION_LIMIT_EXCEEDED")
	}
	for _, path := range request.SelectedPaths {
		if len(path) > maxACDPreviewHeaderBytes {
			return capturedACDProjectionError("PREVIEW_PROJECTION_LIMIT_EXCEEDED")
		}
	}
	return nil
}

func projectCapturedACDXML(ctx context.Context, data []byte, request ACDPreviewXMLProjectionRequest) (string, error) {
	if err := validateCapturedACDXML(ctx, data); err != nil {
		return "", err
	}
	var projection string
	var err error
	switch request.Kind {
	case "header":
		projection, err = projectACDPreviewXMLHeader(data, request.MaxBytes)
	case "metadata":
		projection, err = projectACDPreviewXMLMetadata(ctx, data, request.SelectedPaths, request.MaxBytes)
	case "schema":
		projection, err = projectACDModuleSchema(ctx, data, request.MaxBytes)
	case "properties":
		root, paths := acdPropertyPaths(request.PropertyKind)
		if root == "" {
			return "", capturedACDProjectionError("PREVIEW_PROJECTION_UNAVAILABLE")
		}
		var selected []byte
		selected, err = projectACDProperties(ctx, data, root, paths, request.MaxBytes)
		projection = base64.StdEncoding.EncodeToString(selected)
	case "declaration", "declaration-schema":
		element, wrapper := "", ""
		switch request.DeclarationKind {
		case "tag":
			element, wrapper = "Tag", "Tags"
		case "localTag":
			element, wrapper = "LocalTag", "LocalTags"
		case "parameter":
			element, wrapper = "Parameter", "Parameters"
		default:
			return "", capturedACDProjectionError("PREVIEW_PROJECTION_UNAVAILABLE")
		}
		if request.Name == "" {
			return "", capturedACDProjectionError("PREVIEW_PROJECTION_UNAVAILABLE")
		}
		var selected []byte
		if request.Kind == "declaration" {
			selected, err = projectACDDeclaration(ctx, data, element, wrapper, request.Name, request.MaxBytes)
		} else {
			selected, err = projectACDDeclarationSchema(ctx, data, element, wrapper, request.Name, request.MaxBytes)
		}
		projection = base64.StdEncoding.EncodeToString(selected)
	}
	if contextErr := capturedACDProjectionContext(ctx); contextErr != nil {
		return "", contextErr
	}
	if err != nil {
		if strings.Contains(err.Error(), "size limit") {
			return "", capturedACDProjectionError("PREVIEW_PROJECTION_LIMIT_EXCEEDED")
		}
		return "", capturedACDProjectionError("PREVIEW_PROJECTION_UNAVAILABLE")
	}
	return projection, nil
}

func capturedACDProjectionError(code string) error {
	message := "The captured XML could not supply this structured view."
	switch code {
	case "INVALID_XML":
		message = "The captured file is not valid UTF-8 XML 1.0."
	case "XML_DEPTH_LIMIT_EXCEEDED":
		message = "The captured XML exceeds the 64-level depth limit."
	case "XML_SCAN_LIMIT_EXCEEDED":
		message = "The captured XML exceeds the streaming validation work limit."
	case "SOURCE_BYTE_LIMIT_EXCEEDED":
		message = errViewerTooLarge.Error()
	case "PREVIEW_PROJECTION_LIMIT_EXCEEDED":
		message = "The requested structure exceeds the projection size limit."
	case "PARSE_TIMEOUT":
		message = "The captured XML projection exceeded its time limit."
	case "PARSE_CANCELLED":
		message = "The captured XML projection was cancelled."
	}
	return errors.New(code + ": " + message + " Use Raw to inspect its original bytes.")
}

func capturedACDProjectionContext(ctx context.Context) error {
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return capturedACDProjectionError("PARSE_TIMEOUT")
	}
	if ctx.Err() != nil {
		return capturedACDProjectionError("PARSE_CANCELLED")
	}
	return nil
}

// A readable prefix cannot establish a safe whole file. Scan to EOF before any
// projection, including headers, while retaining only the current XML token.
func validateCapturedACDXML(ctx context.Context, data []byte) error {
	// encoding/xml checks character data but accepts forbidden characters in
	// comments and processing instructions. XML 1.0 applies to the entire source.
	for offset, nextCheck := 0, 0; offset < len(data); {
		if offset >= nextCheck {
			if err := capturedACDProjectionContext(ctx); err != nil {
				return err
			}
			nextCheck = offset + 4096
		}
		character, size := utf8.DecodeRune(data[offset:])
		if character == utf8.RuneError && size == 1 || character < 0x20 && character != '\t' && character != '\n' && character != '\r' || character == 0xfffe || character == 0xffff {
			return capturedACDProjectionError("INVALID_XML")
		}
		offset += size
	}
	source := bytes.TrimPrefix(data, []byte("\xef\xbb\xbf"))
	decoder := xml.NewDecoder(previewContextReader{ctx, bytes.NewReader(source)})
	depth, tokens := 0, 0
	closed, declarationSeen := false, false
	for {
		if err := capturedACDProjectionContext(ctx); err != nil {
			return err
		}
		offset := decoder.InputOffset()
		token, err := decoder.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return capturedACDProjectionError("INVALID_XML")
		}
		tokens++
		if tokens > maxCapturedACDXMLTokens {
			return capturedACDProjectionError("XML_SCAN_LIMIT_EXCEEDED")
		}
		switch token := token.(type) {
		case xml.StartElement:
			if closed {
				return capturedACDProjectionError("INVALID_XML")
			}
			depth++
			if depth > maxCapturedACDXMLDepth {
				return capturedACDProjectionError("XML_DEPTH_LIMIT_EXCEEDED")
			}
			attributes := make(map[xml.Name]bool, len(token.Attr))
			for _, attr := range token.Attr {
				if attributes[attr.Name] {
					return capturedACDProjectionError("INVALID_XML")
				}
				attributes[attr.Name] = true
			}
		case xml.EndElement:
			depth--
			if depth == 0 {
				closed = true
			}
		case xml.CharData:
			if depth == 0 && strings.Trim(string(token), " \t\r\n") != "" {
				return capturedACDProjectionError("INVALID_XML")
			}
		case xml.Directive:
			return capturedACDProjectionError("INVALID_XML")
		case xml.ProcInst:
			if strings.EqualFold(token.Target, "xml") {
				if token.Target != "xml" || offset != 0 || declarationSeen || !acdPreviewSchemaDeclaration(token.Inst) {
					return capturedACDProjectionError("INVALID_XML")
				}
				declarationSeen = true
			}
		}
	}
	if !closed || depth != 0 {
		return capturedACDProjectionError("INVALID_XML")
	}
	return nil
}
