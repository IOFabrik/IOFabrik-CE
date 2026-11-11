package services

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/xml"
	"fmt"
	"io"
	"slices"
	"strings"
	"testing"

	"iofabrik/internal/acdpair"
	"iofabrik/internal/acdpairtest"
)

const schemaModulePath = acdpair.ContentRoot + "/Modules/Drive.xml"

func capturedSchemaFixture(t *testing.T, content []byte) (*FileSystemService, string, ACDPreviewSnapshot) {
	t.Helper()
	project, preview, manifest := browsePreviewFixture(t)
	writeActionFile(t, preview, schemaModulePath, content)
	manifest.Files = slices.DeleteFunc(previewFixtureInventory(t, preview), func(file acdpair.File) bool {
		return file.Path == acdpair.ManifestName
	})
	acdpairtest.Sign(&manifest)
	writeBrowseManifest(t, preview, manifest)
	service := NewFileSystemService()
	snapshot := service.ReadWorkingCopyACDPreview(t.Context(), project, browseACD)
	if snapshot.Status != ACDPreviewVerified {
		t.Fatalf("schema fixture capture returned %q", snapshot.Status)
	}
	return service, project, snapshot
}

func TestACDPreviewXMLSchemaOmitsValuesAndKeepsMemberTypes(t *testing.T) {
	var values strings.Builder
	for index := range 20000 {
		fmt.Fprintf(&values, "<Element Index=\"%d\" Value=\"PRIVATE_RAW_ONLY\" ForceValue=\"PRIVATE_FORCE\"/>", index)
	}
	original := []byte("\xef\xbb\xbf<?xml version=\"1.0\" encoding=\"utf-8\"?>" +
		"<Module Name=\"Drive &amp; IO\" CatalogNumber=\"PRIVATE_CATALOG\"><Ports><Port Name=\"PRIVATE_PORT\"/></Ports><Communications>" +
		"<ConfigTag Suffix=\"CFG\" ExternalAccess=\"Read/Write\"><Data Format=\"L5K\">PRIVATE_L5K</Data><Data Format=\"Decorated\"><Structure DataType=\"ConfigType\"><DataValueMember Name=\"Enabled\" DataType=\"BOOL\" Value=\"PRIVATE_CONFIG\"/></Structure></Data></ConfigTag>" +
		"<Connections><Connection Name=\"C &amp; One\" InputTagSuffix=\"I1\" OutputTagSuffix=\"O1\">" +
		"<InputTag ExternalAccess=\"Read/Write\"><Comments><Comment>PRIVATE_COMMENT</Comment></Comments><Data Format=\"Decorated\"><Structure DataType=\"InputType\">" +
		"<ArrayMember Name=\"Words\" DataType=\"INT\" Dimensions=\"20000\">" + values.String() + "</ArrayMember>" +
		"<StructureMember Name=\"Flags\" DataType=\"FlagType\"><DataValueMember Name=\"Ready\" DataType=\"BOOL\" Radix=\"Decimal\" Value=\"PRIVATE_FLAG\"/></StructureMember>" +
		"<ArrayMember Name=\"Rows\" DataType=\"RowType\" Dimensions=\"2\">" +
		"<Element Index=\"0\"><Comments>PRIVATE_ELEMENT_COMMENT</Comments><Structure DataType=\"RowType\"><DataValueMember Name=\"Value\" DataType=\"DINT\" Value=\"PRIVATE_FIRST_ROW\"/></Structure></Element>" +
		"<Element Index=\"1\"><Structure DataType=\"RowType\"><DataValueMember Name=\"Value\" DataType=\"DINT\" Value=\"PRIVATE_SECOND_ROW\"/></Structure></Element>" +
		"</ArrayMember></Structure></Data></InputTag>" +
		"<OutputTag Suffix=\"Out\"><Data Format=\"Decorated\"><Array DataType=\"SINT\" Dimensions=\"2\"><Element Index=\"0\" Value=\"PRIVATE_OUTPUT\"/><Element Index=\"1\" Value=\"PRIVATE_OUTPUT\"/></Array></Data></OutputTag>" +
		"</Connection></Connections></Communications></Module>")
	service, project, snapshot := capturedSchemaFixture(t, original)
	encoded, err := service.ReadWorkingCopyACDPreviewXMLSchema(t.Context(), project, browseACD, snapshot.SnapshotID, schemaModulePath, maxACDPreviewMetadataBytes)
	if err != nil {
		t.Fatal(err)
	}
	schema, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		t.Fatal(err)
	}
	if len(schema) > 2048 {
		t.Fatalf("schema response retained unrelated payload: %d bytes", len(schema))
	}
	for _, expected := range []string{
		`Name="Drive &amp; IO"`, `Name="C &amp; One"`, `Suffix="CFG"`, `InputTagSuffix="I1"`,
		`OutputTagSuffix="O1"`, `Suffix="Out"`, `ExternalAccess="Read/Write"`,
		`DataType="InputType"`, `Name="Words"`, `Dimensions="20000"`,
		`Name="Flags"`, `DataType="FlagType"`, `Name="Ready"`, `Radix="Decimal"`,
		`Name="Rows"`, `DataType="RowType"`, `DataType="ConfigType"`, `DataType="SINT"`,
	} {
		if !bytes.Contains(schema, []byte(expected)) {
			t.Errorf("schema omitted %s", expected)
		}
	}
	for _, forbidden := range []string{"PRIVATE_", " Value=", " ForceValue=", "L5K", "<Ports", "<Comments"} {
		if bytes.Contains(schema, []byte(forbidden)) {
			t.Errorf("schema retained %q", forbidden)
		}
	}
	if count := bytes.Count(schema, []byte("<Element")); count != 1 {
		t.Errorf("schema retained %d array elements, want one structured representative", count)
	}
	if count := bytes.Count(schema, []byte(`Name="Value"`)); count != 1 {
		t.Errorf("schema repeated the structured array shape %d times", count)
	}
	decoder := xml.NewDecoder(bytes.NewReader(schema))
	for {
		_, err := decoder.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatalf("projected schema is invalid XML: %v", err)
		}
	}
	raw, err := service.ReadWorkingCopyACDPreviewFile(t.Context(), project, browseACD, snapshot.SnapshotID, schemaModulePath, 0, int64(len(original)))
	if err != nil || raw != base64.StdEncoding.EncodeToString(original) {
		t.Fatal("schema projection changed the captured original")
	}
}

func TestACDPreviewXMLSchemaEnforcesScopeAndResponseLimit(t *testing.T) {
	service, project, snapshot := capturedSchemaFixture(t, []byte("<Module Name=\"Drive\"><Communications><ConfigTag><Data Format=\"Decorated\"><DataValue DataType=\"BOOL\" Value=\"1\"/></Data></ConfigTag></Communications></Module>"))
	for _, test := range []struct {
		name, project, acd, snapshot, path string
		limit                              int64
	}{
		{"other project", t.TempDir(), browseACD, snapshot.SnapshotID, schemaModulePath, 1024},
		{"other source", project, "Other.ACD", snapshot.SnapshotID, schemaModulePath, 1024},
		{"other snapshot", project, browseACD, "other", schemaModulePath, 1024},
		{"other file", project, browseACD, snapshot.SnapshotID, "../source.ACD", 1024},
		{"zero", project, browseACD, snapshot.SnapshotID, schemaModulePath, 0},
		{"negative", project, browseACD, snapshot.SnapshotID, schemaModulePath, -1},
		{"too large", project, browseACD, snapshot.SnapshotID, schemaModulePath, maxACDPreviewMetadataBytes + 1},
		{"too small", project, browseACD, snapshot.SnapshotID, schemaModulePath, 16},
	} {
		t.Run(test.name, func(t *testing.T) {
			data, err := service.ReadWorkingCopyACDPreviewXMLSchema(t.Context(), test.project, test.acd, test.snapshot, test.path, test.limit)
			if err == nil || data != "" {
				t.Fatalf("out-of-scope or oversized read returned %q, %v", data, err)
			}
		})
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if data, err := service.ReadWorkingCopyACDPreviewXMLSchema(ctx, project, browseACD, snapshot.SnapshotID, schemaModulePath, 1024); err == nil || data != "" {
		t.Fatal("accepted a canceled schema read")
	}
	large := []byte(`<Module Name="` + strings.Repeat("x", maxACDPreviewMetadataBytes+1) + `"/>`)
	id := service.acdPreviews.store(acdPreviewScope{project, browseACD}, map[string][]byte{schemaModulePath: large})
	if data, err := service.ReadWorkingCopyACDPreviewXMLSchema(t.Context(), project, browseACD, id, schemaModulePath, maxACDPreviewMetadataBytes); err == nil || data != "" {
		t.Fatal("accepted a schema whose single attribute exceeds the response limit")
	}
}

func TestACDPreviewXMLSchemaRejectsMalformedSource(t *testing.T) {
	for _, content := range []string{
		"<!DOCTYPE Module [<!ENTITY private 'secret'>]><Module Name=\"&private;\"/>",
		"<Module><Ports><Port></Ports></Module>",
		"<Module/><Module/>",
		"<Module/><?xml version=\"1.0\"?>",
		"<?xml version=\"1.0\"?><?xml version=\"1.0\"?><Module/>",
		" <?xml version=\"1.0\"?><Module/>",
		"<Module><?xml version=\"1.0\"?></Module>",
		"<?xml?><Module/>",
		"<?xml standalone=\"yes\" version=\"1.0\"?><Module/>",
		"<?xml version=\"1.0\" unknown=\"value\"?><Module/>",
		"<?xml version=\"1.0\" standalone=\"maybe\"?><Module/>",
		"<?xml version=\"1.0\" version=\"1.0\"?><Module/>",
		"<Module Name=\"One\" Name=\"Two\"/>",
		"<Module><Ignored Name=\"One\" Name=\"Two\"/></Module>",
		"<Program/>",
		"<Module xmlns=\"urn:unknown\"/>",
		"  ",
		"text<Module/>",
		"<Module/>text",
		"<Module>" + strings.Repeat("<Hidden>", 300) + strings.Repeat("</Hidden>", 300) + "</Module>",
	} {
		t.Run(content[:min(len(content), 40)], func(t *testing.T) {
			service := NewFileSystemService()
			scope := acdPreviewScope{t.TempDir(), browseACD}
			id := service.acdPreviews.store(scope, map[string][]byte{schemaModulePath: []byte(content)})
			data, err := service.ReadWorkingCopyACDPreviewXMLSchema(t.Context(), scope.project, browseACD, id, schemaModulePath, maxACDPreviewMetadataBytes)
			if err == nil || data != "" {
				t.Fatal("accepted malformed or excessive-depth original XML")
			}
		})
	}
}

func TestACDPreviewXMLSchemaFindsFirstStructuredElement(t *testing.T) {
	content := []byte(`<?xml version='1.0' encoding='UTF-8' standalone='yes'?><Module><Communications><ConfigTag><Data Format="Decorated"><Array DataType="Row" Dimensions="3"><Element Index="0" Value="1"/><Element Index="1"><Structure DataType="Row"><ArrayMember Name="Nested" DataType="Child" Dimensions="2"><Element Index="0"/><Element Index="1"><Structure DataType="Child"><DataValueMember Name="Ready" DataType="BOOL" Value="1"/></Structure></Element></ArrayMember></Structure></Element><Element Index="2"><Structure DataType="Row"><DataValueMember Name="Unrelated" DataType="DINT"/></Structure></Element></Array></Data></ConfigTag></Communications></Module>`)
	service, project, snapshot := capturedSchemaFixture(t, content)
	encoded, err := service.ReadWorkingCopyACDPreviewXMLSchema(t.Context(), project, browseACD, snapshot.SnapshotID, schemaModulePath, maxACDPreviewMetadataBytes)
	if err != nil {
		t.Fatal(err)
	}
	schema, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		t.Fatal(err)
	}
	if count := bytes.Count(schema, []byte(`<Element Index="1">`)); count != 2 {
		t.Errorf("schema retained %d structured representatives, want two", count)
	}
	if !bytes.Contains(schema, []byte(`Name="Ready" DataType="BOOL"`)) || bytes.Contains(schema, []byte(`Name="Unrelated"`)) || bytes.Contains(schema, []byte(`Index="0"`)) || bytes.Contains(schema, []byte(` Value=`)) {
		t.Fatalf("schema did not isolate the first structured element at each depth: %s", schema)
	}
}
