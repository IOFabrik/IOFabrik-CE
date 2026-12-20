package services

import (
	"context"
	"encoding/base64"
	"path"
	"strings"
)

// Prepare only immutable view metadata, after capture has sealed its source
// identity and watch baseline. Confirmation reads never prepare headers.
func (g *GitService) prepareCapturedACDHeaders(ctx context.Context, capture *ACDComparisonCapture) {
	previous := make(map[string]*ACDComparisonFile)
	for _, revision := range []*ACDComparisonRevision{&capture.OldRevision, &capture.NewRevision} {
		if revision.State != "present" || revision.Status != ACDPreviewVerified {
			continue
		}
		for i := range revision.Files {
			if ctx.Err() != nil {
				return
			}
			file := &revision.Files[i]
			if !strings.EqualFold(path.Ext(file.Path), ".xml") {
				continue
			}
			// Both revisions were verified independently. Reuse only a successful
			// projection of the same complete XML, including everything after the header.
			if old := previous[file.Path]; old != nil && old.Size == file.Size && old.ContentBase64 == file.ContentBase64 {
				file.XMLHeaderEnd = old.XMLHeaderEnd
				continue
			}
			// The existing projector validates through EOF and retains its own
			// per-file timeout. Failures leave the original projection path intact.
			header, err := g.ProjectCapturedACDPreviewXML(ctx, file.ContentBase64, ACDPreviewXMLProjectionRequest{
				Kind: "header", MaxBytes: min(file.Size, int64(maxACDPreviewHeaderBytes)),
			})
			if err != nil {
				continue
			}
			prefix, err := base64.StdEncoding.DecodeString(header)
			if err == nil && len(prefix) > 0 && int64(len(prefix)) <= file.Size {
				file.XMLHeaderEnd = int64(len(prefix))
				if revision == &capture.OldRevision {
					previous[file.Path] = file
				}
			}
		}
	}
}
