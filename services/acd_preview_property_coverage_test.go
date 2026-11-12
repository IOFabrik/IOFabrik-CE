package services

import (
	"encoding/base64"
	"strings"
	"testing"
)

func TestACDPreviewPropertiesDoNotEraseUnsupportedEvidence(t *testing.T) {
	for _, tc := range []struct{ kind, source string }{
		{"program", `<Program Name="P"><Description xmlns="urn:foreign">opaque</Description></Program>`},
		{"aoi", `<AddOnInstructionDefinition Name="A"><RevisionNote xmlns="urn:foreign">opaque</RevisionNote></AddOnInstructionDefinition>`},
		{"controller", `<RSLogix5000Content><Controller Name="C"><Description xmlns="urn:foreign">opaque</Description></Controller></RSLogix5000Content>`},
		{"task", `<Task Name="T"><ScheduledPrograms xmlns="urn:foreign"><ScheduledProgram Name="P"/></ScheduledPrograms></Task>`},
		{"task", `<Task Name="T"><ScheduledPrograms><v:ScheduledProgram xmlns:v="urn:foreign" Name="P"/></ScheduledPrograms></Task>`},
		{"task", `<Task Name="T"><ScheduledPrograms><EncodedData>opaque</EncodedData></ScheduledPrograms></Task>`},
		{"task", `<Task Name="T"><ScheduledPrograms><![CDATA[opaque]]></ScheduledPrograms></Task>`},
		{"task", `<Task Name="T"><EventInfo xmlns="urn:foreign" EventTrigger="EVENT_TAG"/></Task>`},
		{"task", `<Task Name="T"><EncodedData>opaque</EncodedData></Task>`},
		{"module", `<Module Name="M"><EKey xmlns="urn:foreign" State="Disabled"/></Module>`},
		{"module", `<Module Name="M"><Ports xmlns="urn:foreign"><Port Id="1"/></Ports></Module>`},
		{"module", `<Module Name="M"><Ports><v:Port xmlns:v="urn:foreign" Id="1"/></Ports></Module>`},
		{"module", `<Module Name="M"><Ports><EncodedData>opaque</EncodedData></Ports></Module>`},
		{"module", `<Module Name="M"><Ports><![CDATA[opaque]]></Ports></Module>`},
		{"module", `<Module Name="M"><Communications xmlns="urn:foreign"><Connections><Connection Name="C"/></Connections></Communications></Module>`},
		{"module", `<Module Name="M"><Communications><Connections xmlns="urn:foreign"><Connection Name="C"/></Connections></Communications></Module>`},
		{"module", `<Module Name="M"><Communications><Connections><v:Connection xmlns:v="urn:foreign" Name="C"/></Connections></Communications></Module>`},
		{"module", `<Module Name="M"><Communications><Connections><EncodedData>opaque</EncodedData></Connections></Communications></Module>`},
		{"module", `<Module Name="M"><Communications><Connections><![CDATA[opaque]]></Connections></Communications></Module>`},
		{"module", `<Module Name="M"><Communications><Connections><Connection Name="C"><InputTag xmlns="urn:foreign" DataType="DINT"/></Connection></Connections></Communications></Module>`},
		{"module", `<Module Name="M"><Communications><Connections><Connection Name="C"><InputTag xmlns:d="urn:foreign" d:DataType="DINT"/></Connection></Connections></Communications></Module>`},
		{"module", `<Module Name="M"><Communications><Connections><Connection Name="C"><OutputTag xmlns:d="urn:foreign" d:DataType="REAL"/></Connection></Connections></Communications></Module>`},
	} {
		t.Run(tc.kind+"/"+tc.source, func(t *testing.T) {
			service, scope, id := selectedSchemaCapture(t, tc.source)
			got, err := service.ReadWorkingCopyACDPreviewXMLProperties(t.Context(), scope.project, scope.acd, id, "owner.xml", tc.kind, 4096)
			if err == nil || got != "" {
				decoded, _ := base64.StdEncoding.DecodeString(got)
				t.Fatalf("erased unsupported property evidence into a valid-looking projection: %s (%v)", decoded, err)
			}
		})
	}
}

func TestACDPreviewMetadataRetainsUnavailableScheduleEvidence(t *testing.T) {
	for _, body := range []string{
		`<ScheduledPrograms xmlns="urn:foreign"><ScheduledProgram Name="P"/></ScheduledPrograms>`,
		`<ScheduledPrograms><v:ScheduledProgram xmlns:v="urn:foreign" Name="P"/></ScheduledPrograms>`,
		`<ScheduledPrograms><EncodedData>opaque</EncodedData></ScheduledPrograms>`,
		`<ScheduledPrograms><![CDATA[opaque]]></ScheduledPrograms>`,
		"<ScheduledPrograms>\u00a0</ScheduledPrograms>",
		`<EncodedData>opaque</EncodedData>`,
	} {
		t.Run(body, func(t *testing.T) {
			service, scope, id := selectedSchemaCapture(t, `<Task Name="T">`+body+`</Task>`)
			got, err := service.ReadWorkingCopyACDPreviewXMLMetadata(t.Context(), scope.project, scope.acd, id, "owner.xml", []string{"ScheduledPrograms/ScheduledProgram"}, 4096)
			if err == nil || got != "" {
				t.Fatalf("unsupported task schedule became valid empty context: %q (%v)", got, err)
			}
		})
	}
	for _, body := range []string{"", `<ScheduledPrograms/>`, "<ScheduledPrograms> \n </ScheduledPrograms>", `<ScheduledPrograms><ScheduledProgram Name="P"/></ScheduledPrograms>`} {
		service, scope, id := selectedSchemaCapture(t, `<Task Name="T">`+body+`</Task>`)
		got, err := service.ReadWorkingCopyACDPreviewXMLMetadata(t.Context(), scope.project, scope.acd, id, "owner.xml", []string{"ScheduledPrograms/ScheduledProgram"}, 4096)
		decoded, decodeErr := base64.StdEncoding.DecodeString(got)
		if err != nil || decodeErr != nil || !strings.Contains(string(decoded), `<Task Name="T">`) {
			t.Fatalf("lost a supported empty or named task schedule: %q (%v)", got, err)
		}
	}
}

func TestACDPreviewPropertiesExcludeOpaqueIOValues(t *testing.T) {
	source := `<Module Name="M"><Communications><Connections><Connection Name="C"><InputTag DataType="DINT"><EncodedData>PRIVATE_INPUT</EncodedData></InputTag><OutputTag DataType="REAL"><EncryptedData>PRIVATE_OUTPUT</EncryptedData></OutputTag></Connection></Connections></Communications></Module>`
	service, scope, id := selectedSchemaCapture(t, source)
	encoded, err := service.ReadWorkingCopyACDPreviewXMLProperties(t.Context(), scope.project, scope.acd, id, "owner.xml", "module", 4096)
	if err != nil {
		t.Fatal(err)
	}
	data, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || strings.Contains(string(data), "PRIVATE") || !strings.Contains(string(data), `DataType="DINT"`) || !strings.Contains(string(data), `DataType="REAL"`) {
		t.Fatalf("lost supported connection headers or transferred unrelated opaque values: %s (%v)", data, err)
	}
}
