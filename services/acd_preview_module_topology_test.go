package services

import (
	"encoding/base64"
	"strings"
	"testing"
)

func TestACDPreviewModuleTopologyRetainsBoundedBusFacts(t *testing.T) {
	source := `<Module Name="Rack" ParentModule="Local" ParentModPortId="2"><Ports><Port Id="1" Type="Ethernet" Address="192.0.2.1" Upstream="true"/><Port Id="2" Type="PointIO"><Bus Size="16"/></Port></Ports><Communications><ConfigTag ConfigSize="14"><Data>PRIVATE_VALUE</Data></ConfigTag></Communications></Module>`
	service, scope, id := selectedSchemaCapture(t, source)
	encoded, err := service.ReadWorkingCopyACDPreviewXMLMetadata(t.Context(), scope.project, scope.acd, id, "owner.xml", []string{"Ports/Port", "Ports/Port/Bus"}, 4096)
	if err != nil {
		t.Fatal(err)
	}
	got, err := base64.StdEncoding.DecodeString(encoded)
	want := `<Module Name="Rack" ParentModule="Local" ParentModPortId="2"><Ports><Port Id="1" Type="Ethernet" Address="192.0.2.1" Upstream="true"/><Port Id="2" Type="PointIO"><Bus Size="16"/></Port></Ports></Module>`
	if err != nil || string(got) != want {
		t.Fatalf("lost bounded port-to-bus ownership: %s (%v)", got, err)
	}
}

func TestACDPreviewModuleTopologyDoesNotEraseUnsupportedStructure(t *testing.T) {
	for _, body := range []string{
		`<Ports/><Ports/>`,
		`<Ports><UnknownPort Id="1"/></Ports>`,
		`<Ports><Port xmlns="urn:unknown" Id="1"/></Ports>`,
		`<Ports><Port Id="1"><Bus Size="4"/><Bus Size="7"/></Port></Ports>`,
		`<Ports><Port Id="1"><UnknownBus Size="4"/></Port></Ports>`,
		`<Ports><Port Id="1"><Bus Size="4"><Unknown/></Bus></Port></Ports>`,
		`<Ports><![CDATA[opaque ports]]></Ports>`,
		`<EncodedData>opaque module</EncodedData>`,
	} {
		t.Run(body, func(t *testing.T) {
			source := `<Module Name="Rack">` + body + `</Module>`
			service, scope, id := selectedSchemaCapture(t, source)
			encoded, err := service.ReadWorkingCopyACDPreviewXMLMetadata(t.Context(), scope.project, scope.acd, id, "owner.xml", []string{"Ports/Port", "Ports/Port/Bus"}, 4096)
			if err == nil || encoded != "" {
				t.Fatalf("unsupported module topology became a healthy projection: %s (%v)", encoded, err)
			}
			raw, err := service.ReadWorkingCopyACDPreviewFile(t.Context(), scope.project, scope.acd, id, "owner.xml", 0, int64(len(source)))
			if err != nil || raw != base64.StdEncoding.EncodeToString([]byte(source)) {
				t.Fatalf("failed metadata damaged original access: %v", err)
			}
		})
	}
}

func TestACDPreviewModulePropertiesRetainConfigurationHeadersWithoutValues(t *testing.T) {
	source := `<Module Name="Rack"><Communications><ConfigTag ConfigSize="14" FutureConfig="exact"><Data Format="Decorated"><Structure DataType="AB:Output:C:0"><DataValueMember Name="Private" Value="123456"/></Structure></Data></ConfigTag></Communications></Module>`
	service, scope, id := selectedSchemaCapture(t, source)
	encoded, err := service.ReadWorkingCopyACDPreviewXMLProperties(t.Context(), scope.project, scope.acd, id, "owner.xml", "module", 4096)
	if err != nil {
		t.Fatal(err)
	}
	got, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || !strings.Contains(string(got), `<ConfigTag ConfigSize="14" FutureConfig="exact">`) || strings.Contains(string(got), "123456") || strings.Contains(string(got), "Structure") {
		t.Fatalf("lost exact configuration headers or transferred values: %s (%v)", got, err)
	}
}
