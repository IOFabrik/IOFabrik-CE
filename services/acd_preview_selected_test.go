package services

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/xml"
	"io"
	"strings"
	"testing"
)

func selectedSchemaCapture(t *testing.T, content string) (*FileSystemService, acdPreviewScope, string) {
	t.Helper()
	service := NewFileSystemService()
	scope := acdPreviewScope{t.TempDir(), browseACD}
	id := service.acdPreviews.store(scope, map[string][]byte{"owner.xml": []byte(content)})
	if id == "" {
		t.Fatal("could not retain schema fixture")
	}
	return service, scope, id
}

func TestACDPreviewSelectedDeclarationSchemaOmitsUnrelatedValues(t *testing.T) {
	original := `<AddOnInstructionDefinition Name="Valve"><Parameters><Parameter Name="State" DataType="DINT"><DefaultData Format="Decorated"><DataValue DataType="DINT" Value="OTHER_PARAMETER"/></DefaultData></Parameter></Parameters><LocalTags><LocalTag Name="Unrelated" DataType="STRING"><DefaultData Format="Decorated">` + strings.Repeat("UNRELATED_VALUE", 30000) + `</DefaultData></LocalTag><LocalTag Name="State" DataType="PIDE"><DefaultData Format="Decorated"><Structure DataType="PIDE"><DataValueMember Name="EnableIn" DataType="BOOL" Value="1"/><DataValueMember Name="PV" DataType="REAL" Value="PRIVATE_VALUE"/><DataValueMember Name="EnableOut" DataType="BOOL" ForceValue="PRIVATE_FORCE"/></Structure></DefaultData></LocalTag></LocalTags></AddOnInstructionDefinition>`
	service, scope, id := selectedSchemaCapture(t, original)
	encoded, err := service.ReadWorkingCopyACDPreviewXMLDeclarationSchema(t.Context(), scope.project, scope.acd, id, "owner.xml", "localTag", "State", maxACDPreviewMetadataBytes)
	if err != nil {
		t.Fatal(err)
	}
	schema, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		t.Fatal(err)
	}
	if len(schema) > 1024 {
		t.Fatalf("selected schema transferred %d bytes", len(schema))
	}
	for _, forbidden := range []string{"UNRELATED", "OTHER_PARAMETER", "PRIVATE_", " Value=", " ForceValue=", "<Parameters"} {
		if bytes.Contains(schema, []byte(forbidden)) {
			t.Errorf("schema transferred %q", forbidden)
		}
	}
	decoder := xml.NewDecoder(bytes.NewReader(schema))
	var names []string
	for {
		token, err := decoder.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		if start, ok := token.(xml.StartElement); ok {
			for _, attr := range start.Attr {
				if attr.Name.Local == "Name" {
					names = append(names, attr.Value)
				}
			}
		}
	}
	if got := strings.Join(names, ","); got != "Valve,State,EnableIn,PV,EnableOut" {
		t.Fatalf("schema changed selected ownership or member order: %s", got)
	}
	raw, err := service.ReadWorkingCopyACDPreviewFile(t.Context(), scope.project, scope.acd, id, "owner.xml", 0, int64(len(original)))
	if err != nil || raw != base64.StdEncoding.EncodeToString([]byte(original)) {
		t.Fatal("schema projection changed the captured original")
	}
}

func TestACDPreviewSelectedDeclarationSchemaEnvelopesAndBounds(t *testing.T) {
	for _, tc := range []struct{ kind, content string }{
		{"tag", `<Tag Name="State" DataType="DINT"><Data Format="Decorated"><DataValue DataType="DINT" Value="99"/></Data></Tag>`},
		{"parameter", `<Parameter Name="State" DataType="DINT" Usage="Input"><DefaultData Format="Decorated"><DataValue DataType="DINT" Value="99"/></DefaultData></Parameter>`},
		{"localTag", `<LocalTag Name="State" DataType="DINT"><DefaultData Format="Decorated"><DataValue DataType="DINT" Value="99"/></DefaultData></LocalTag>`},
		{"tag", `<Program Name="P"><Tags><Tag Name="State" DataType="DINT"><Data Format="Decorated"><DataValue DataType="DINT" Value="99"/></Data></Tag></Tags></Program>`},
	} {
		t.Run(tc.kind+tc.content[:20], func(t *testing.T) {
			service, scope, id := selectedSchemaCapture(t, tc.content)
			got, err := service.ReadWorkingCopyACDPreviewXMLDeclarationSchema(t.Context(), scope.project, scope.acd, id, "owner.xml", tc.kind, "state", 2048)
			if err != nil || got == "" {
				t.Fatalf("selected schema failed: %v", err)
			}
			for _, limit := range []int64{-1, 0, 8, maxACDPreviewMetadataBytes + 1} {
				if _, err := service.ReadWorkingCopyACDPreviewXMLDeclarationSchema(t.Context(), scope.project, scope.acd, id, "owner.xml", tc.kind, "State", limit); err == nil {
					t.Fatalf("accepted invalid or insufficient output bound %d", limit)
				}
			}
			if _, err := service.ReadWorkingCopyACDPreviewXMLDeclarationSchema(t.Context(), t.TempDir(), scope.acd, id, "owner.xml", tc.kind, "State", 2048); err == nil {
				t.Fatal("read another project's capture")
			}
			ctx, cancel := context.WithCancel(t.Context())
			cancel()
			if _, err := service.ReadWorkingCopyACDPreviewXMLDeclarationSchema(ctx, scope.project, scope.acd, id, "owner.xml", tc.kind, "State", 2048); err == nil {
				t.Fatal("ignored cancellation")
			}
		})
	}
}

func TestACDPreviewSelectedDeclarationSchemaRejectsAmbiguousOrUnsafeXML(t *testing.T) {
	for _, content := range []string{
		`<Program Name="P"><LocalTags><LocalTag Name="State"/><LocalTag Name="state"/></LocalTags></Program>`,
		`<LocalTag Name="State" Name="Other"/>`,
		`<LocalTag Name="Other"/>`,
		`<LocalTag Name="State"/><LocalTag Name="State"/>`,
		`<!DOCTYPE LocalTag [<!ENTITY secret "value">]><LocalTag Name="State"/>`,
		`<LocalTag xmlns="urn:other" Name="State"/>`,
		`<LocalTag Name="State"><DefaultData></LocalTag>`,
		`<LocalTag Name="State">` + strings.Repeat("<Data>", 300) + strings.Repeat("</Data>", 300) + `</LocalTag>`,
	} {
		t.Run(content[:min(len(content), 32)], func(t *testing.T) {
			service, scope, id := selectedSchemaCapture(t, content)
			if got, err := service.ReadWorkingCopyACDPreviewXMLDeclarationSchema(t.Context(), scope.project, scope.acd, id, "owner.xml", "localTag", "State", 2048); err == nil || got != "" {
				t.Fatalf("accepted ambiguous or unsafe XML: %q, %v", got, err)
			}
		})
	}
}

func TestGitACDPreviewRevisionTracksPinnedTreeWithoutDiskReads(t *testing.T) {
	project, preview, _ := gitBrowseFixture(t)
	service := NewFileSystemService()
	first := service.GetGitACDPreviewRevision(t.Context(), project, "HEAD")
	if first != service.ReadGitACDPreview(t.Context(), project, browseACD, "HEAD").Revision {
		t.Fatal("poll identity differs from immutable capture")
	}
	writeActionFile(t, preview, "untracked-note.txt", []byte("not part of the Git tree"))
	if got := service.GetGitACDPreviewRevision(t.Context(), project, "HEAD"); got != first {
		t.Fatal("disk supplied Git revision identity")
	}
	commitGitBrowse(t, project)
	if got := service.GetGitACDPreviewRevision(t.Context(), project, "HEAD"); got == first || !gitPreviewObjectID(got) {
		t.Fatal("HEAD movement did not replace the polling identity")
	}
	if got := service.GetGitACDPreviewRevision(t.Context(), project, "no-such-revision"); got != string(ACDPreviewUnavailable) {
		t.Fatalf("unavailable ref returned %q", got)
	}
}
