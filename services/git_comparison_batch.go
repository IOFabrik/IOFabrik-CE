package services

import (
	"bytes"
	"context"
	"encoding/hex"
	"fmt"
	"sort"
	"strconv"
	"strings"

	"iofabrik/internal/acdpair"
)

type comparisonStoredPointer struct {
	data   []byte
	digest acdpair.Digest
}

// Metadata and small pointer bodies are read once per discovery pass. Working
// bytes are still checked afresh, and no result survives the capture operation.
func (g *GitService) comparisonLFSPointers(ctx context.Context, repo string, objects map[string]bool) (map[string]comparisonStoredPointer, error) {
	pointers := map[string]comparisonStoredPointer{}
	if len(objects) == 0 {
		return pointers, nil
	}
	oids := make([]string, 0, len(objects))
	for oid := range objects {
		if len(oid) != 40 && len(oid) != 64 {
			return nil, fmt.Errorf("invalid stored object")
		}
		if _, err := hex.DecodeString(oid); err != nil {
			return nil, fmt.Errorf("invalid stored object")
		}
		oids = append(oids, oid)
	}
	sort.Strings(oids)
	ctx, cancel := context.WithTimeout(ctx, g.runner.Timeout)
	defer cancel()
	var out comparisonPolicyBuffer
	out.limit = maxTextViewerSize
	var diagnostic bytes.Buffer
	result := g.runner.runWithInput(ctx, repo, strings.NewReader(strings.Join(oids, "\n")+"\n"), &out, &diagnostic, GitPath(), "cat-file", "--batch-check")
	if !result.Success {
		return nil, fmt.Errorf("stored object metadata is unavailable")
	}
	records := strings.Split(strings.TrimSuffix(out.String(), "\n"), "\n")
	if len(records) != len(oids) {
		return nil, fmt.Errorf("incomplete stored object metadata")
	}
	sizes := map[string]int64{}
	captured := map[string][]byte{}
	total := int64(0)
	for i, record := range records {
		fields := strings.Fields(record)
		if len(fields) == 2 && fields[0] == oids[i] && fields[1] == "missing" {
			continue
		}
		if len(fields) != 3 || fields[0] != oids[i] {
			return nil, fmt.Errorf("invalid stored object metadata")
		}
		size, err := strconv.ParseInt(fields[2], 10, 64)
		if err != nil || size < 0 {
			return nil, fmt.Errorf("invalid stored object size")
		}
		if fields[1] != "blob" || size > 1024 {
			continue
		}
		total += size
		if total > maxTextViewerSize {
			return nil, fmt.Errorf("pointer metadata exceeds limit")
		}
		sizes[oids[i]], captured[oids[i]] = size, nil
	}
	if len(sizes) == 0 {
		return pointers, nil
	}
	snapshot := gitACDSnapshot{runner: g.runner, repo: repo}
	if _, err := snapshot.hashBlobs(ctx, sizes, captured); err != nil {
		return nil, err
	}
	for oid, data := range captured {
		digest, pointer, err := acdpair.LFSPointer(data)
		if pointer && err == nil {
			pointers[oid] = comparisonStoredPointer{data: data, digest: digest}
		}
	}
	return pointers, nil
}
