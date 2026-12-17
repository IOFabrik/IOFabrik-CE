package services

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"iofabrik/internal/acdpair"
)

func TestCapturedHeaderPreparationPreservesFailuresAndRaw(t *testing.T) {
	for _, source := range []string{
		`<Tag/>`, "\xef\xbb\xbf<?xml version=\"1.0\"?>\r\n<!--prefix-->\r\n<Tag Name=\"λ\"/>\r\n",
		`<Tag Name="valid"><Broken></Tag>`, `<Tag/><Other/>`, "<Tag><!--\x01--></Tag>",
		`<Tag ` + strings.Repeat(" ", maxACDPreviewHeaderBytes) + `/>`,
	} {
		encoded := base64.StdEncoding.EncodeToString([]byte(source))
		file := ACDComparisonFile{Path: "RSLogix5000Content/Tags/T.xml", Size: int64(len(source)), ContentBase64: encoded}
		capture := ACDComparisonCapture{Identity: "source identity", NewRevision: ACDComparisonRevision{
			State: "present", Status: ACDPreviewVerified, Files: []ACDComparisonFile{file},
		}}
		service := &GitService{}
		header, projectionErr := service.ProjectCapturedACDPreviewXML(t.Context(), encoded,
			ACDPreviewXMLProjectionRequest{Kind: "header", MaxBytes: min(file.Size, int64(maxACDPreviewHeaderBytes))})
		service.prepareCapturedACDHeaders(t.Context(), &capture)
		got := capture.NewRevision.Files[0]
		if projectionErr == nil {
			prefix, err := base64.StdEncoding.DecodeString(header)
			if err != nil || got.XMLHeaderEnd != int64(len(prefix)) || !bytes.Equal([]byte(source)[:got.XMLHeaderEnd], prefix) {
				t.Fatal("prepared offset differs from the existing projection")
			}
		} else if got.XMLHeaderEnd != 0 {
			t.Fatal("an invalid or oversized header was marked prepared")
		}
		got.XMLHeaderEnd = 0
		if got != file || capture.Identity != "source identity" || capture.HasError || capture.NewRevision.Status != ACDPreviewVerified {
			t.Fatal("structured preparation changed original bytes or source availability")
		}
	}
}

func TestCapturedHeadersRequireIdenticalWholeXML(t *testing.T) {
	file := func(path, xml string) ACDComparisonFile {
		return ACDComparisonFile{Path: path, Size: int64(len(xml)), ContentBase64: base64.StdEncoding.EncodeToString([]byte(xml))}
	}
	valid := file("Tag.xml", "<Tag><Data/></Tag>")
	other := file("Other.xml", "<Other/>")
	for _, tc := range []struct {
		name    string
		current ACDComparisonFile
		want    int64
	}{
		{"identical", valid, 5},
		{"same size and header, malformed tail", file(valid.Path, "<Tag><Data/></Bad>"), 0},
		{"different header", file(valid.Path, "<Tag Name=\"x\"/>"), 15},
	} {
		t.Run(tc.name, func(t *testing.T) {
			capture := ACDComparisonCapture{
				OldRevision: ACDComparisonRevision{State: "present", Status: ACDPreviewVerified, Files: []ACDComparisonFile{valid, other}},
				NewRevision: ACDComparisonRevision{State: "present", Status: ACDPreviewVerified, Files: []ACDComparisonFile{other, tc.current}},
			}
			(&GitService{}).prepareCapturedACDHeaders(t.Context(), &capture)
			if got := capture.NewRevision.Files[1].XMLHeaderEnd; got != tc.want {
				t.Fatalf("header end = %d, want %d", got, tc.want)
			}
			if capture.OldRevision.Files[0].XMLHeaderEnd != 5 || capture.NewRevision.Files[0].XMLHeaderEnd != 8 {
				t.Fatal("header offsets crossed files or revisions")
			}
		})
	}
}

func TestCapturedHeaderPreparationCancellationAndUnavailableContext(t *testing.T) {
	file := ACDComparisonFile{Path: "RSLogix5000Content/T.xml", Size: 6, ContentBase64: base64.StdEncoding.EncodeToString([]byte(`<Tag/>`))}
	for _, canceled := range []bool{false, true} {
		ctx, cancel := context.WithCancel(t.Context())
		capture := ACDComparisonCapture{OldRevision: ACDComparisonRevision{State: "unavailable", Status: ACDPreviewUnreadable, Files: []ACDComparisonFile{file}},
			NewRevision: ACDComparisonRevision{State: "present", Status: ACDPreviewVerified, Files: []ACDComparisonFile{file}}}
		if canceled {
			cancel()
		}
		(&GitService{}).prepareCapturedACDHeaders(ctx, &capture)
		cancel()
		if capture.OldRevision.Files[0].XMLHeaderEnd != 0 {
			t.Fatal("unavailable context was prepared")
		}
		if canceled != (capture.NewRevision.Files[0].XMLHeaderEnd == 0) {
			t.Fatal("preparation ignored cancellation")
		}
	}
}

func TestACDComparisonPreparesHeaderOffsetsAfterCapture(t *testing.T) {
	repo, preview := acdComparisonFixture(t)
	xml := `<?xml version="1.0"?>` + "\r\n<!--prefix-->\r\n" + `<Routine Name="λ" Type="ST"><STContent/></Routine>`
	updateACDComparisonFixture(t, repo, preview, xml)
	service := NewGitService()
	request := FileComparisonRequest{Kind: "working", Path: browseACD}
	before := service.captureACDComparison(t.Context(), repo, request, nil)
	after := service.CaptureACDComparison(t.Context(), repo, request)
	if before.HasError || after.HasError {
		t.Fatalf("capture failed: %s / %s", before.Error, after.Error)
	}
	var wire struct {
		NewRevision struct {
			Files []struct {
				Path          string
				Size          int64
				ContentBase64 string
				XMLHeaderEnd  int64
			}
		}
	}
	data, err := json.Marshal(after)
	if err != nil {
		t.Fatal(err)
	}
	if err = json.Unmarshal(data, &wire); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, file := range wire.NewRevision.Files {
		if file.Path != acdpair.ContentRoot+"/Routine.xml" {
			continue
		}
		found = true
		original, err := os.ReadFile(filepath.Join(preview, filepath.FromSlash(file.Path)))
		if err != nil {
			t.Fatal(err)
		}
		prefix, err := service.ProjectCapturedACDPreviewXML(t.Context(), file.ContentBase64, ACDPreviewXMLProjectionRequest{Kind: "header", MaxBytes: maxACDPreviewHeaderBytes})
		if err != nil {
			t.Fatal(err)
		}
		wanted, err := base64.StdEncoding.DecodeString(prefix)
		if err != nil {
			t.Fatal(err)
		}
		if file.XMLHeaderEnd != int64(len(wanted)) || file.XMLHeaderEnd <= 0 {
			t.Fatalf("header offset=%d, want %d", file.XMLHeaderEnd, len(wanted))
		}
		if !bytes.Equal(original[:file.XMLHeaderEnd], wanted) {
			t.Fatal("offset changed the original prefix")
		}
	}
	if !found {
		t.Fatal("captured XML omitted")
	}
	// Existing wire fields, including source identity and Raw, must stay identical.
	var oldContract, newContract acdCaptureContract
	data, _ = json.Marshal(before)
	if err = json.Unmarshal(data, &oldContract); err != nil {
		t.Fatal(err)
	}
	data, _ = json.Marshal(after)
	if err = json.Unmarshal(data, &newContract); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(oldContract, newContract) {
		t.Fatal("header preparation changed source identity, capture or Raw")
	}
}
