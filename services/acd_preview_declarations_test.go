package services

import (
	"bytes"
	"context"
	"encoding/base64"
	"strings"
	"testing"
)

func TestACDPreviewSelectedDeclarationKeepsValuesWithoutOtherDeclarations(t *testing.T) {
	selected := `<LocalTag Name="State" DataType="DINT" Radix="Decimal" ExternalAccess="Read/Write"><Description><![CDATA[selected description]]></Description><!-- selected comment --><DefaultData Format="Decorated"><DataValue DataType="DINT" Value="42"/></DefaultData><ForceData Format="Decorated"><DataValue DataType="DINT" Value="7"/></ForceData><VendorExtra Flag="kept"/></LocalTag>`
	original := `<AddOnInstructionDefinition Name="Valve" Revision="1.2"><Parameters><Parameter Name="State" DataType="DINT"><DefaultData>OTHER_PARAMETER</DefaultData></Parameter></Parameters><LocalTags Vendor="owner-wrapper"><LocalTag Name="Unrelated" DataType="STRING"><DefaultData>` + strings.Repeat("UNRELATED_VALUE", 150000) + `</DefaultData></LocalTag>` + selected + `</LocalTags><Routines><Routine Name="Logic"/></Routines></AddOnInstructionDefinition>`
	service, scope, id := selectedSchemaCapture(t, original)
	encoded, err := service.ReadWorkingCopyACDPreviewXMLDeclaration(t.Context(), scope.project, scope.acd, id, "owner.xml", "localTag", "State", 2048)
	if err != nil {
		t.Fatal(err)
	}
	got, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		t.Fatal(err)
	}
	want := `<AddOnInstructionDefinition Name="Valve" Revision="1.2"><LocalTags Vendor="owner-wrapper">` + selected + `</LocalTags></AddOnInstructionDefinition>`
	if string(got) != want {
		t.Fatalf("selected declaration lost values, flags, comments, or ownership:\n%s", got)
	}
	if bytes.Contains(got, []byte("UNRELATED")) || bytes.Contains(got, []byte("OTHER_PARAMETER")) {
		t.Fatal("unrelated declaration values crossed the capture boundary")
	}
	raw, err := service.ReadWorkingCopyACDPreviewFile(t.Context(), scope.project, scope.acd, id, "owner.xml", 0, int64(len(original)))
	if err != nil || raw != base64.StdEncoding.EncodeToString([]byte(original)) {
		t.Fatal("selected projection changed the exact captured original")
	}
}

func TestACDPreviewSelectedDeclarationStandaloneAndProgramEnvelopes(t *testing.T) {
	for _, tc := range []struct{ kind, source, want string }{
		{"tag", `<?xml version="1.0" encoding="UTF-8"?><Tag Name="State" DataType="DINT"><Data Format="L5K"><![CDATA[42]]></Data></Tag>`, `<Tag Name="State" DataType="DINT"><Data Format="L5K"><![CDATA[42]]></Data></Tag>`},
		{"parameter", `<Parameter Name="State" DataType="REAL" Usage="Input" Required="true"><DefaultData Format="L5K"><![CDATA[2.5]]></DefaultData></Parameter>`, `<Parameter Name="State" DataType="REAL" Usage="Input" Required="true"><DefaultData Format="L5K"><![CDATA[2.5]]></DefaultData></Parameter>`},
		{"localTag", `<LocalTag Name="State" DataType="DINT"/>`, `<LocalTag Name="State" DataType="DINT"/>`},
		{"tag", `<Program Name="P"><Tags><Tag Name="Other"/><Tag Name="State"><Data Value="9"/></Tag></Tags></Program>`, `<Program Name="P"><Tags><Tag Name="State"><Data Value="9"/></Tag></Tags></Program>`},
		{"parameter", `<Program Name="P"><Parameters><Parameter Name="State" Usage="Output"/></Parameters></Program>`, `<Program Name="P"><Parameters><Parameter Name="State" Usage="Output"/></Parameters></Program>`},
		{"localTag", `<Program Name="P"><LocalTags><LocalTag Name="State"/></LocalTags></Program>`, `<Program Name="P"><LocalTags><LocalTag Name="State"/></LocalTags></Program>`},
	} {
		t.Run(tc.kind+tc.source[:20], func(t *testing.T) {
			service, scope, id := selectedSchemaCapture(t, tc.source)
			encoded, err := service.ReadWorkingCopyACDPreviewXMLDeclaration(t.Context(), scope.project, scope.acd, id, "owner.xml", tc.kind, "state", 4096)
			if err != nil {
				t.Fatal(err)
			}
			got, _ := base64.StdEncoding.DecodeString(encoded)
			if string(got) != tc.want {
				t.Fatalf("wrong selected envelope: %s", got)
			}
		})
	}
}

func TestACDPreviewSelectedDeclarationRejectsAmbiguousMalformedOrWrongScope(t *testing.T) {
	for _, content := range []string{
		`<Program Name="P"><Tags><Tag Name="State"/><Tag Name="state"/></Tags></Program>`,
		`<Program Name="P"><Tags><Tag Name="State"/></Tags><Tags><Tag Name="Other"/></Tags></Program>`,
		`<Tag Name="State" Name="Other"/>`, `<Tag Name="Other"/>`,
		`<Tag Name="State"/><Tag Name="State"/>`,
		`<!DOCTYPE Tag [<!ENTITY secret "value">]><Tag Name="State"/>`,
		`<Tag xmlns="urn:other" Name="State"/>`,
		`<Program Name="P"><Tags><Tag xmlns="urn:other" Name="State"/></Tags></Program>`,
		`<Tag Name="State"><Data></Tag>`,
		`<Program Name="P"><Tags><Tag Name="State"/></Tags><Unrelated></Program>`,
		`<Tag Name="State">` + strings.Repeat("<Data>", 300) + strings.Repeat("</Data>", 300) + `</Tag>`,
		`<?XML version="1.0"?><Tag Name="State"/>`,
		`<Tag Name="State"/>trailing text`,
		"\u00a0<Tag Name=\"State\"/>", `<Tag Name="State"/>` + "\u00a0",
	} {
		t.Run(content[:min(len(content), 40)], func(t *testing.T) {
			service, scope, id := selectedSchemaCapture(t, content)
			if got, err := service.ReadWorkingCopyACDPreviewXMLDeclaration(t.Context(), scope.project, scope.acd, id, "owner.xml", "tag", "State", 4096); err == nil || got != "" {
				t.Fatalf("accepted invalid selected declaration: %q %v", got, err)
			}
		})
	}
	service, scope, id := selectedSchemaCapture(t, `<Tag Name="State"><Data>42</Data></Tag>`)
	for _, limit := range []int64{-1, 0, 8, maxWorkingPreviewBytes + 1} {
		if _, err := service.ReadWorkingCopyACDPreviewXMLDeclaration(t.Context(), scope.project, scope.acd, id, "owner.xml", "tag", "State", limit); err == nil {
			t.Fatalf("accepted invalid or insufficient bound %d", limit)
		}
	}
	if _, err := service.ReadWorkingCopyACDPreviewXMLDeclaration(t.Context(), t.TempDir(), scope.acd, id, "owner.xml", "tag", "State", 4096); err == nil {
		t.Fatal("read another project's capture")
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := service.ReadWorkingCopyACDPreviewXMLDeclaration(ctx, scope.project, scope.acd, id, "owner.xml", "tag", "State", 4096); err == nil {
		t.Fatal("ignored cancellation")
	}
	service.ReleaseWorkingCopyACDPreview(scope.project, scope.acd, id)
	service.acdPreviews.byteLimit = 1
	if service.acdPreviews.store(scope, map[string][]byte{"other.xml": []byte("x")}) == "" {
		t.Fatal("could not evict the released capture")
	}
	if _, err := service.ReadWorkingCopyACDPreviewXMLDeclaration(t.Context(), scope.project, scope.acd, id, "owner.xml", "tag", "State", 4096); err == nil {
		t.Fatal("read an evicted capture")
	}
}

func TestACDPreviewDeclarationMetadataRejectsUnsupportedCollections(t *testing.T) {
	paths := []string{"Tags/Tag", "Parameters/Parameter", "LocalTags/LocalTag"}
	for _, owner := range []string{"Program", "AddOnInstructionDefinition"} {
		for _, collection := range []struct{ wrapper, element string }{{"Tags", "Tag"}, {"Parameters", "Parameter"}, {"LocalTags", "LocalTag"}} {
			for _, body := range []string{
				`<` + collection.wrapper + ` xmlns="urn:foreign"><` + collection.element + ` Name="Value"/></` + collection.wrapper + `>`,
				`<` + collection.wrapper + `><` + collection.element + ` xmlns="urn:foreign" Name="Value"/></` + collection.wrapper + `>`,
				`<` + collection.wrapper + `><EncryptedData>opaque declarations</EncryptedData></` + collection.wrapper + `>`,
				`<` + collection.wrapper + `><![CDATA[opaque declarations]]></` + collection.wrapper + `>`,
			} {
				t.Run(owner+"/"+collection.wrapper+"/"+body, func(t *testing.T) {
					original := `<` + owner + ` Name="P">` + body + `</` + owner + `>`
					service, scope, id := selectedSchemaCapture(t, original)
					got, err := service.ReadWorkingCopyACDPreviewXMLMetadata(t.Context(), scope.project, scope.acd, id, "owner.xml", paths, 262144)
					if err == nil || got != "" {
						t.Fatalf("unsupported declaration content became empty metadata: %q %v", got, err)
					}
					raw, err := service.ReadWorkingCopyACDPreviewFile(t.Context(), scope.project, scope.acd, id, "owner.xml", 0, int64(len(original)))
					if err != nil || raw != base64.StdEncoding.EncodeToString([]byte(original)) {
						t.Fatal("unsupported content lost its exact original")
					}
				})
			}
		}
		for _, element := range []string{"EncodedData", "EncryptedData", "ExternalContent"} {
			original := `<` + owner + ` Name="P"><` + element + `>opaque declarations</` + element + `></` + owner + `>`
			service, scope, id := selectedSchemaCapture(t, original)
			if got, err := service.ReadWorkingCopyACDPreviewXMLMetadata(t.Context(), scope.project, scope.acd, id, "owner.xml", paths, 262144); err == nil || got != "" {
				t.Errorf("opaque owner content became empty metadata: %s", element)
			}
		}
	}
}

func TestACDPreviewDeclarationMetadataKeepsKnownAbsenceUsable(t *testing.T) {
	for _, owner := range []string{"Program", "AddOnInstructionDefinition"} {
		for _, body := range []string{"", "<Tags/><Parameters/><LocalTags/>", "<Description>owner description</Description><Tags> \t\r\n</Tags><Routines><Routine Name=\"Main\"><EncryptedData>unrelated routine</EncryptedData></Routine></Routines>"} {
			service, scope, id := selectedSchemaCapture(t, `<`+owner+` Name="P">`+body+`</`+owner+`>`)
			if _, err := service.ReadWorkingCopyACDPreviewXMLMetadata(t.Context(), scope.project, scope.acd, id, "owner.xml", []string{"Tags/Tag", "Parameters/Parameter", "LocalTags/LocalTag"}, 262144); err != nil {
				t.Fatalf("known absence became unavailable: %s %v", owner, err)
			}
		}
	}
}
