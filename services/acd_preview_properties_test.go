package services

import (
	"context"
	"encoding/base64"
	"strings"
	"testing"
)

func TestACDPreviewPropertiesExcludeDeclarationValues(t *testing.T) {
	large := strings.Repeat("UNRELATED_VALUE", 100000)
	for _, tc := range []struct {
		kind, source string
		want, reject []string
	}{
		{"controller", `<RSLogix5000Content SoftwareRevision="34.01"><Controller Name="C" ProcessorType="1756-L73"><Description><![CDATA[selected controller description]]></Description><Tags><Tag Name="Other"><Data>` + large + `</Data></Tag></Tags><Programs><Program Name="Other"/></Programs></Controller></RSLogix5000Content>`, []string{`SoftwareRevision="34.01"`, `ProcessorType="1756-L73"`, `<![CDATA[selected controller description]]>`}, []string{"<Tags", "<Programs", "UNRELATED"}},
		{"program", `<Program Name="P" MainRoutineName="Logic" Disabled="false"><Description><![CDATA[selected program description]]></Description><Tags><Tag Name="Other"><Data>` + large + `</Data></Tag></Tags><Routines><Routine Name="Logic"/></Routines></Program>`, []string{`Name="P"`, `MainRoutineName="Logic"`, "selected program description"}, []string{"<Tags", "<Routines", "UNRELATED"}},
		{"aoi", `<AddOnInstructionDefinition Name="A" Revision="1.2"><Description>selected description</Description><RevisionNote><![CDATA[selected revision note]]></RevisionNote><AdditionalHelpText><![CDATA[selected help]]></AdditionalHelpText><Parameters><Parameter Name="Other"><DefaultData>` + large + `</DefaultData></Parameter></Parameters><LocalTags><LocalTag Name="Other"/></LocalTags><Routines><Routine Name="Logic"/></Routines></AddOnInstructionDefinition>`, []string{`Revision="1.2"`, "selected revision note", "selected help"}, []string{"<Parameters", "<LocalTags", "<Routines", "UNRELATED"}},
		{"task", `<Task Name="T" Type="PERIODIC" Rate="10"><Description>selected task description</Description><EventInfo EventTrigger="EVENT_TAG" EventTag="Start"><Data>EVENT_BODY_PRIVATE</Data></EventInfo><ScheduledPrograms><ScheduledProgram Name="Second"/><ScheduledProgram Name="First"/></ScheduledPrograms><VendorExtra>` + large + `</VendorExtra></Task>`, []string{`Rate="10"`, "selected task description", `EventTag="Start"`, `<ScheduledProgram Name="Second"/><ScheduledProgram Name="First"/>`}, []string{"EVENT_BODY_PRIVATE", "<VendorExtra", "UNRELATED"}},
		{"module", `<Module Name="M" Inhibited="false"><Description>selected module description</Description><EKey State="Disabled"/><Ports><Port Id="1" Address="3"><Bus Size="17"/><Data>PORT_BODY_PRIVATE</Data></Port></Ports><Communications><ConfigTag><Data>CONFIG_BODY_PRIVATE</Data></ConfigTag><Connections><Connection Name="C" RPI="10000"><InputTag Name="INPUT_NAME_PRIVATE" DataType="DINT"><Data>` + large + `</Data></InputTag><OutputTag Name="OUTPUT_NAME_PRIVATE" DataType="REAL"><ForceData>FORCE_BODY_PRIVATE</ForceData></OutputTag><VendorExtra>CONNECTION_PRIVATE</VendorExtra></Connection></Connections></Communications></Module>`, []string{`Inhibited="false"`, "selected module description", `State="Disabled"`, `Size="17"`, `RPI="10000"`, `DataType="DINT"`, `DataType="REAL"`, "<ConfigTag>"}, []string{"PRIVATE", "<Data", "<ForceData", "UNRELATED", "<VendorExtra"}},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			service, scope, id := selectedSchemaCapture(t, tc.source)
			encoded, err := service.ReadWorkingCopyACDPreviewXMLProperties(t.Context(), scope.project, scope.acd, id, "owner.xml", tc.kind, 4096)
			if err != nil {
				t.Fatal(err)
			}
			data, err := base64.StdEncoding.DecodeString(encoded)
			if err != nil || len(data) > 4096 {
				t.Fatalf("invalid bounded properties: %v, %d", err, len(data))
			}
			for _, want := range tc.want {
				if !strings.Contains(string(data), want) {
					t.Errorf("lost supported property %q: %s", want, data)
				}
			}
			for _, reject := range tc.reject {
				if strings.Contains(string(data), reject) {
					t.Errorf("transferred excluded body %q", reject)
				}
			}
			original, err := service.ReadWorkingCopyACDPreviewFile(t.Context(), scope.project, scope.acd, id, "owner.xml", 0, int64(len(tc.source)))
			if err != nil || original != base64.StdEncoding.EncodeToString([]byte(tc.source)) {
				t.Fatal("property projection changed the captured original")
			}
		})
	}
}

func TestACDPreviewPropertiesValidateEntireXMLAndBounds(t *testing.T) {
	for _, source := range []string{
		`<Program Name="P" Name="Other"/>`, `<Program xmlns="urn:other" Name="P"/>`,
		`<!DOCTYPE Program [<!ENTITY secret "value">]><Program Name="P"/>`,
		`<?XML version="1.0"?><Program Name="P"/>`,
		`<Program Name="P"><Description>good</Description><Tags><Tag></Tags></Program>`,
		`<Program Name="P"/><Program Name="P"/>`, `<Program Name="P"/>outside`,
		`<Program Name="P"><Tags>` + strings.Repeat("<Data>", 300) + strings.Repeat("</Data>", 300) + `</Tags></Program>`,
		`<Module Name="P"/>`,
	} {
		t.Run(source[:min(len(source), 40)], func(t *testing.T) {
			service, scope, id := selectedSchemaCapture(t, source)
			if got, err := service.ReadWorkingCopyACDPreviewXMLProperties(t.Context(), scope.project, scope.acd, id, "owner.xml", "program", 4096); err == nil || got != "" {
				t.Fatalf("accepted invalid property XML: %q %v", got, err)
			}
		})
	}
	service, scope, id := selectedSchemaCapture(t, `<Program Name="P"><Description>kept</Description></Program>`)
	for _, limit := range []int64{-1, 0, 8, (8 << 20) + 1} {
		if _, err := service.ReadWorkingCopyACDPreviewXMLProperties(t.Context(), scope.project, scope.acd, id, "owner.xml", "program", limit); err == nil {
			t.Fatalf("accepted invalid or insufficient output bound %d", limit)
		}
	}
	if _, err := service.ReadWorkingCopyACDPreviewXMLProperties(t.Context(), t.TempDir(), scope.acd, id, "owner.xml", "program", 4096); err == nil {
		t.Fatal("read another project's capture")
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := service.ReadWorkingCopyACDPreviewXMLProperties(ctx, scope.project, scope.acd, id, "owner.xml", "program", 4096); err == nil {
		t.Fatal("ignored cancellation")
	}
}
