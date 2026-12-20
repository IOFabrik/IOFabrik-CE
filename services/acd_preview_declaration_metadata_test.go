package services

import (
	"context"
	"encoding/base64"
	"errors"
	"strings"
	"testing"
)

func TestACDPreviewDeclarationMetadataRejectsIncompleteScope(t *testing.T) {
	for _, owner := range []string{"Program", "AddOnInstructionDefinition"} {
		for _, collection := range []struct{ name, entry string }{{"Tags", "Tag"}, {"Parameters", "Parameter"}, {"LocalTags", "LocalTag"}} {
			for _, tc := range []struct{ name, body string }{
				{"namespaced collection", `<` + collection.name + ` xmlns="urn:foreign"><` + collection.entry + ` Name="Hidden"/></` + collection.name + `>`},
				{"prefixed collection", `<v:` + collection.name + ` xmlns:v="urn:foreign"><v:` + collection.entry + ` Name="Hidden"/></v:` + collection.name + `>`},
				{"namespaced entry", `<` + collection.name + `><v:` + collection.entry + ` xmlns:v="urn:foreign" Name="Hidden"/></` + collection.name + `>`},
				{"encoded collection", `<` + collection.name + `><EncodedData>PRIVATE</EncodedData></` + collection.name + `>`},
				{"encrypted collection", `<` + collection.name + `><EncryptedData>PRIVATE</EncryptedData></` + collection.name + `>`},
				{"external collection", `<` + collection.name + `><ExternalContent>PRIVATE</ExternalContent></` + collection.name + `>`},
				{"encoded owner", `<EncodedData>PRIVATE</EncodedData>`},
				{"encrypted owner", `<EncryptedData>PRIVATE</EncryptedData>`},
				{"external owner", `<ExternalContent>PRIVATE</ExternalContent>`},
				{"unknown collection child", `<` + collection.name + `><Unsupported Name="Hidden"/></` + collection.name + `>`},
				{"wrapped entry", `<` + collection.name + `><Wrapper><` + collection.entry + ` Name="Hidden"/></Wrapper></` + collection.name + `>`},
				{"collection text", `<` + collection.name + `>unavailable declarations</` + collection.name + `>`},
				{"collection CDATA", `<` + collection.name + `><![CDATA[unavailable declarations]]></` + collection.name + `>`},
				{"collection non XML whitespace", `<` + collection.name + ">\u00a0</" + collection.name + `>`},
				{"owner text", `unavailable declarations`},
				{"owner CDATA", `<![CDATA[unavailable declarations]]>`},
				{"duplicate collections", `<` + collection.name + `/><` + collection.name + `/>`},
			} {
				t.Run(owner+"/"+collection.name+"/"+tc.name, func(t *testing.T) {
					original := `<` + owner + ` Name="Owner">` + tc.body + `</` + owner + `>`
					service, scope, id := selectedSchemaCapture(t, original)
					encoded, err := service.ReadWorkingCopyACDPreviewXMLMetadata(t.Context(), scope.project, scope.acd, id, "owner.xml", []string{collection.name + "/" + collection.entry}, 4096)
					if err == nil || encoded != "" {
						projection, _ := base64.StdEncoding.DecodeString(encoded)
						t.Fatalf("unsupported declaration scope became clean metadata: %s (%v)", projection, err)
					}
					raw, err := service.ReadWorkingCopyACDPreviewFile(t.Context(), scope.project, scope.acd, id, "owner.xml", 0, int64(len(original)))
					if err != nil || raw != base64.StdEncoding.EncodeToString([]byte(original)) {
						t.Fatalf("metadata rejection damaged the captured original: %v", err)
					}
				})
			}
		}
	}
}

func TestACDPreviewDeclarationMetadataPreservesHeaderEvidence(t *testing.T) {
	for _, owner := range []string{"Program", "AddOnInstructionDefinition"} {
		for _, collection := range []struct{ name, entry string }{{"Tags", "Tag"}, {"Parameters", "Parameter"}, {"LocalTags", "LocalTag"}} {
			opening := `<` + collection.name + `>`
			closing := `</` + collection.name + `>`
			entry := `<` + collection.entry + ` Name="Local" DataType="DINT">`
			end := `</` + collection.entry + `>`
			for _, tc := range []struct{ name, body, want string }{
				{"absent", "", ""},
				{"empty", `<` + collection.name + `/>`, `<` + collection.name + `/>`},
				{"XML whitespace", opening + " \t\r\n " + closing, opening + closing},
				{"singleton", opening + entry + `<DefaultData><Data Value="PRIVATE_VALUE"/></DefaultData>` + end + closing, opening + entry + end + closing},
				{"protected value body", opening + entry + `<EncodedData>PRIVATE</EncodedData><EncryptedData>PRIVATE</EncryptedData><ExternalContent>PRIVATE</ExternalContent>` + end + closing, opening + entry + end + closing},
				{"missing name", opening + `<` + collection.entry + ` DataType="DINT"/>` + closing, opening + `<` + collection.entry + ` DataType="DINT"/>` + closing},
				{"duplicate names", opening + `<` + collection.entry + ` Name="Same"/><` + collection.entry + ` Name="same"/>` + closing, opening + `<` + collection.entry + ` Name="Same"/><` + collection.entry + ` Name="same"/>` + closing},
				{"namespaced identity evidence", opening + `<` + collection.entry + ` xmlns:v="urn:foreign" v:Name="Hidden" DataType="DINT"/>` + closing, opening + `<` + collection.entry + ` xmlns:v="urn:foreign" v:Name="Hidden" DataType="DINT"/>` + closing},
			} {
				t.Run(owner+"/"+collection.name+"/"+tc.name, func(t *testing.T) {
					prefix, suffix := `<`+owner+` Name="Owner">`, `</`+owner+`>`
					service, scope, id := selectedSchemaCapture(t, prefix+tc.body+suffix)
					encoded, err := service.ReadWorkingCopyACDPreviewXMLMetadata(t.Context(), scope.project, scope.acd, id, "owner.xml", []string{collection.name + "/" + collection.entry}, 4096)
					projection, decodeErr := base64.StdEncoding.DecodeString(encoded)
					if err != nil || decodeErr != nil || string(projection) != prefix+tc.want+suffix {
						t.Fatalf("lost declaration header evidence: %s (%v, %v)", projection, err, decodeErr)
					}
					if strings.Contains(string(projection), "PRIVATE") {
						t.Fatal("metadata transferred declaration value content")
					}
				})
			}
		}
	}
}

func TestACDPreviewDeclarationMetadataFailureLeavesIndependentReadsUsable(t *testing.T) {
	service := NewFileSystemService()
	scope := acdPreviewScope{t.TempDir(), browseACD}
	unsupported := []byte(`<Program Name="Unavailable"><Tags><EncodedData>PRIVATE</EncodedData></Tags></Program>`)
	independent := []byte(`<Program Name="Independent"><Tags><Tag Name="Known" DataType="BOOL"><Data>PRIVATE</Data></Tag></Tags></Program>`)
	id := service.acdPreviews.store(scope, map[string][]byte{"unavailable.xml": unsupported, "independent.xml": independent})
	if id == "" {
		t.Fatal("could not retain fixture capture")
	}
	paths := []string{"Tags/Tag"}
	if encoded, err := service.ReadWorkingCopyACDPreviewXMLMetadata(t.Context(), scope.project, scope.acd, id, "unavailable.xml", paths, 4096); err == nil || encoded != "" {
		t.Fatal("unsupported scope did not report unavailable metadata")
	}
	encoded, err := service.ReadWorkingCopyACDPreviewXMLMetadata(t.Context(), scope.project, scope.acd, id, "independent.xml", paths, 4096)
	projection, decodeErr := base64.StdEncoding.DecodeString(encoded)
	if err != nil || decodeErr != nil || string(projection) != `<Program Name="Independent"><Tags><Tag Name="Known" DataType="BOOL"></Tag></Tags></Program>` {
		t.Fatalf("independent metadata became unavailable: %s (%v)", projection, err)
	}
	for path, original := range map[string][]byte{"unavailable.xml": unsupported, "independent.xml": independent} {
		encoded, err := service.ReadWorkingCopyACDPreviewFile(t.Context(), scope.project, scope.acd, id, path, 0, int64(len(original)))
		if err != nil || encoded != base64.StdEncoding.EncodeToString(original) {
			t.Fatalf("lost captured original %s: %v", path, err)
		}
	}
}

func TestACDPreviewDeclarationMetadataIgnoresUnrequestedCollections(t *testing.T) {
	service, scope, id := selectedSchemaCapture(t, `<Program Name="P"><Tags><Tag Name="Known"/></Tags><Parameters xmlns="urn:foreign"><Parameter Name="Other"/></Parameters><LocalTags>unavailable locals</LocalTags><Routines><EncodedData>PRIVATE</EncodedData></Routines></Program>`)
	encoded, err := service.ReadWorkingCopyACDPreviewXMLMetadata(t.Context(), scope.project, scope.acd, id, "owner.xml", []string{"Tags/Tag"}, 4096)
	projection, decodeErr := base64.StdEncoding.DecodeString(encoded)
	if err != nil || decodeErr != nil || string(projection) != `<Program Name="P"><Tags><Tag Name="Known"/></Tags></Program>` {
		t.Fatalf("unrequested collections blocked independent tag headers: %s (%v)", projection, err)
	}
}

func TestACDPreviewDeclarationMetadataRetainsCancellationAndBounds(t *testing.T) {
	service, scope, id := selectedSchemaCapture(t, `<Program Name="P"><Tags><Tag Name="Known"/><Tag Name="Other"/></Tags></Program>`)
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if encoded, err := service.ReadWorkingCopyACDPreviewXMLMetadata(ctx, scope.project, scope.acd, id, "owner.xml", []string{"Tags/Tag"}, 4096); !errors.Is(err, context.Canceled) || encoded != "" {
		t.Fatalf("lost metadata cancellation: %q (%v)", encoded, err)
	}
	for _, limit := range []int64{0, 8, maxACDPreviewMetadataBytes + 1} {
		if encoded, err := service.ReadWorkingCopyACDPreviewXMLMetadata(t.Context(), scope.project, scope.acd, id, "owner.xml", []string{"Tags/Tag"}, limit); err == nil || encoded != "" {
			t.Fatalf("accepted unsupported metadata response bound %d", limit)
		}
	}
}

type cancelDuringMetadataRead struct {
	context.Context
	cancel context.CancelFunc
	checks int
}

func (c *cancelDuringMetadataRead) Err() error {
	c.checks++
	// Allow the service preflight and the first decoder buffer to complete.
	if c.checks == 3 {
		c.cancel()
	}
	return c.Context.Err()
}

func TestACDPreviewMetadataCancelledDuringDecode(t *testing.T) {
	doc := "<Program><Tags><Tag Name=\"T\"><Data>" + strings.Repeat("x", 8192) + "</Data></Tag></Tags></Program>"
	service, scope, id := selectedSchemaCapture(t, doc)
	parent, cancel := context.WithCancel(t.Context())
	defer cancel()
	ctx := &cancelDuringMetadataRead{Context: parent, cancel: cancel}
	read := func(ctx context.Context) (string, error) {
		return service.ReadWorkingCopyACDPreviewXMLMetadata(ctx, scope.project, scope.acd, id, "owner.xml", []string{"Tags/Tag"}, 4096)
	}
	if result, err := read(ctx); !errors.Is(err, context.Canceled) || result != "" {
		t.Fatalf("interrupted read returned %q, %v", result, err)
	}
	if result, err := read(t.Context()); err != nil || result == "" {
		t.Fatalf("retry on the same capture failed: %v", err)
	}
}
