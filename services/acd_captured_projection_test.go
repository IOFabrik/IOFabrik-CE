package services

import (
	"context"
	"encoding/base64"
	"strings"
	"testing"
	"time"
)

func capturedXMLProjection(t *testing.T, source string, request ACDPreviewXMLProjectionRequest) string {
	t.Helper()
	encoded, err := (&GitService{}).ProjectCapturedACDPreviewXML(t.Context(), base64.StdEncoding.EncodeToString([]byte(source)), request)
	if err != nil {
		t.Fatal(err)
	}
	data, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func TestCapturedACDXMLProjectionSkipsLargeValuesWithoutInventingCurrentFiles(t *testing.T) {
	header := `<Program Name="Captured"><LocalTags><LocalTag Name="State" DataType="DINT">`
	source := header + `<Data Format="Decorated"><Structure>` + strings.Repeat(`<DataValueMember Name="Value" Value="1"/>`, 110000) + `</Structure></Data></LocalTag></LocalTags></Program>`
	request := ACDPreviewXMLProjectionRequest{Kind: "metadata", SelectedPaths: []string{"LocalTags/LocalTag"}, MaxBytes: 4096}
	got := capturedXMLProjection(t, source, request)
	if got != header+`</LocalTag></LocalTags></Program>` {
		t.Fatalf("large original became unexpected metadata: %.300s", got)
	}
	if strings.Contains(got, "DataValueMember") {
		t.Fatal("metadata materialized the unrelated values")
	}
	if prefix := capturedXMLProjection(t, source, ACDPreviewXMLProjectionRequest{Kind: "header", MaxBytes: 4096}); prefix != `<Program Name="Captured">` {
		t.Fatalf("header = %q", prefix)
	}
}

func TestCapturedACDXMLProjectionRetainsSelectedOriginalAndProperties(t *testing.T) {
	source := `<Program Name="Previous"><Description><![CDATA[Previous description]]></Description><LocalTags><LocalTag Name="State" DataType="DINT"><Data Format="Decorated"><DataValue DataType="DINT" Value="7"/></Data></LocalTag><LocalTag Name="Other" DataType="DINT"><Data Format="L5K"><![CDATA[99]]></Data></LocalTag></LocalTags></Program>`
	selected := capturedXMLProjection(t, source, ACDPreviewXMLProjectionRequest{Kind: "declaration", DeclarationKind: "localTag", Name: "State", MaxBytes: 4096})
	if !strings.Contains(selected, `Value="7"`) || strings.Contains(selected, `Other`) || strings.Contains(selected, `99`) {
		t.Fatalf("declaration borrowed unrelated content: %s", selected)
	}
	properties := capturedXMLProjection(t, source, ACDPreviewXMLProjectionRequest{Kind: "properties", PropertyKind: "program", MaxBytes: maxViewerBytes})
	if properties != `<Program Name="Previous"><Description><![CDATA[Previous description]]></Description></Program>` {
		t.Fatalf("properties = %s", properties)
	}
	schema := capturedXMLProjection(t, source, ACDPreviewXMLProjectionRequest{Kind: "declaration-schema", DeclarationKind: "localTag", Name: "State", MaxBytes: 4096})
	if !strings.Contains(schema, `DataType="DINT"`) || strings.Contains(schema, `Value="7"`) || strings.Contains(schema, `Other`) {
		t.Fatalf("schema retained values or unrelated declarations: %s", schema)
	}
	module := `<Module Name="M"><Communications><Connections><Connection><InputTag DataType="DINT"><Data Format="Decorated"><DataValue DataType="DINT" Value="7"/></Data></InputTag></Connection></Connections></Communications></Module>`
	moduleSchema := capturedXMLProjection(t, module, ACDPreviewXMLProjectionRequest{Kind: "schema", MaxBytes: 4096})
	if !strings.Contains(moduleSchema, `DataType="DINT"`) || strings.Contains(moduleSchema, `Value="7"`) {
		t.Fatalf("module schema retained values: %s", moduleSchema)
	}
}

func TestCapturedACDXMLProjectionValidatesEntireOriginalBeforeHeader(t *testing.T) {
	for name, source := range map[string]string{
		"malformed suffix":              `<Program Name="Good"><Broken></Program>`,
		"second root":                   `<Program/><Program/>`,
		"trailing text":                 `<Program/>tail`,
		"duplicate omitted attribute":   `<Program><Data Value="1" Value="2"/></Program>`,
		"DTD":                           `<!DOCTYPE Program [<!ENTITY data "value">]><Program/>`,
		"XML 1.1":                       `<?xml version="1.1"?><Program/>`,
		"foreign encoding":              `<?xml version="1.0" encoding="utf-16"?><Program/>`,
		"bad declaration":               `<?xml unknown="1" version="1.0"?><Program/>`,
		"late declaration":              `<Program/><?xml version="1.0"?>`,
		"invalid UTF-8":                 "<Program><Data>\xff</Data></Program>",
		"illegal XML character":         "<Program><Data>\x01</Data></Program>",
		"illegal comment character":     "<Program><!--\x01--></Program>",
		"illegal instruction character": "<Program><?note \x01?></Program>",
	} {
		t.Run(name, func(t *testing.T) {
			got, err := (&GitService{}).ProjectCapturedACDPreviewXML(t.Context(), base64.StdEncoding.EncodeToString([]byte(source)), ACDPreviewXMLProjectionRequest{Kind: "header", MaxBytes: 4096})
			if err == nil || got != "" || !strings.Contains(err.Error(), "INVALID_XML") {
				t.Fatalf("invalid original produced projection %q, %v", got, err)
			}
			if strings.Contains(err.Error(), source) {
				t.Fatal("projection error disclosed original content")
			}
		})
	}
}

func TestCapturedACDXMLProjectionHonorsBoundsAndCancellation(t *testing.T) {
	source := base64.StdEncoding.EncodeToString([]byte(`<Program Name="Captured"/>`))
	for _, request := range []ACDPreviewXMLProjectionRequest{
		{Kind: "header", MaxBytes: 4},
		{Kind: "header", MaxBytes: maxACDPreviewHeaderBytes + 1},
		{Kind: "metadata", MaxBytes: maxACDPreviewMetadataBytes + 1},
		{Kind: "declaration", DeclarationKind: "localTag", Name: "State", MaxBytes: maxViewerBytes + 1},
		{Kind: "properties", PropertyKind: "program", MaxBytes: 0},
		{Kind: "properties", PropertyKind: "program", MaxBytes: maxViewerBytes + 1},
		{Kind: "metadata", SelectedPaths: make([]string, 129), MaxBytes: 4096},
		{Kind: "metadata", SelectedPaths: []string{strings.Repeat("A", maxACDPreviewHeaderBytes+1)}, MaxBytes: 4096},
		{Kind: "unknown", MaxBytes: 4096},
	} {
		if got, err := (&GitService{}).ProjectCapturedACDPreviewXML(t.Context(), source, request); err == nil || got != "" {
			t.Fatalf("invalid request produced %q, %v", got, err)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if got, err := (&GitService{}).ProjectCapturedACDPreviewXML(ctx, source, ACDPreviewXMLProjectionRequest{Kind: "header", MaxBytes: 4096}); err == nil || got != "" || !strings.Contains(err.Error(), "PARSE_CANCELLED") {
		t.Fatalf("cancelled projection = %q, %v", got, err)
	}
	deep := `<Program>` + strings.Repeat(`<Data>`, 64) + strings.Repeat(`</Data>`, 64) + `</Program>`
	if got, err := (&GitService{}).ProjectCapturedACDPreviewXML(t.Context(), base64.StdEncoding.EncodeToString([]byte(deep)), ACDPreviewXMLProjectionRequest{Kind: "header", MaxBytes: 4096}); err == nil || got != "" || !strings.Contains(err.Error(), "XML_DEPTH_LIMIT_EXCEEDED") {
		t.Fatalf("over-depth projection = %q, %v", got, err)
	}
	oversized := strings.Repeat("A", base64.StdEncoding.EncodedLen(maxViewerBytes)+1)
	if got, err := (&GitService{}).ProjectCapturedACDPreviewXML(t.Context(), oversized, ACDPreviewXMLProjectionRequest{Kind: "header", MaxBytes: 4096}); err == nil || got != "" || !strings.Contains(err.Error(), "SOURCE_BYTE_LIMIT_EXCEEDED") {
		t.Fatalf("oversized transport = %q, %v", got, err)
	}
	expired, release := context.WithDeadline(t.Context(), time.Now().Add(-time.Second))
	defer release()
	if got, err := (&GitService{}).ProjectCapturedACDPreviewXML(expired, source, ACDPreviewXMLProjectionRequest{Kind: "header", MaxBytes: 4096}); err == nil || got != "" || !strings.Contains(err.Error(), "PARSE_TIMEOUT") {
		t.Fatalf("expired projection = %q, %v", got, err)
	}
}

func TestCapturedACDXMLProjectionBoundsStreamingWork(t *testing.T) {
	source := `<Program>` + strings.Repeat(`<Data/>`, maxCapturedACDXMLTokens/2+1) + `</Program>`
	got, err := (&GitService{}).ProjectCapturedACDPreviewXML(t.Context(), base64.StdEncoding.EncodeToString([]byte(source)), ACDPreviewXMLProjectionRequest{Kind: "header", MaxBytes: 4096})
	if err == nil || got != "" || !strings.Contains(err.Error(), "XML_SCAN_LIMIT_EXCEEDED") {
		t.Fatalf("scan beyond its work budget produced %q, %v", got, err)
	}
}
