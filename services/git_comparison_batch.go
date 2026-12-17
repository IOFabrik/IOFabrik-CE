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
	// Bound transient metadata and bodies per batch, without introducing a
	// repository-wide limit on ordinary small files.
	const batchSize = 256
	snapshot := gitACDSnapshot{runner: g.runner, repo: repo}
	for start := 0; start < len(oids); start += batchSize {
		chunk := oids[start:min(start+batchSize, len(oids))]
		var out comparisonPolicyBuffer
		out.limit = maxComparisonMetadataBytes
		var diagnostic bytes.Buffer
		result := g.runner.runWithInput(ctx, repo, strings.NewReader(strings.Join(chunk, "\n")+"\n"), &out, &diagnostic, GitPath(), "cat-file", "--batch-check")
		if !result.Success {
			return nil, fmt.Errorf("stored object metadata is unavailable")
		}
		records := strings.Split(strings.TrimSuffix(out.String(), "\n"), "\n")
		if len(records) != len(chunk) {
			return nil, fmt.Errorf("incomplete stored object metadata")
		}
		sizes := map[string]int64{}
		captured := map[string][]byte{}
		for i, record := range records {
			fields := strings.Fields(record)
			if len(fields) == 2 && fields[0] == chunk[i] && fields[1] == "missing" {
				continue
			}
			if len(fields) != 3 || fields[0] != chunk[i] {
				return nil, fmt.Errorf("invalid stored object metadata")
			}
			size, err := strconv.ParseInt(fields[2], 10, 64)
			if err != nil || size < 0 {
				return nil, fmt.Errorf("invalid stored object size")
			}
			if fields[1] != "blob" || size > 1024 {
				continue
			}
			sizes[chunk[i]], captured[chunk[i]] = size, nil
		}
		if len(sizes) == 0 {
			continue
		}
		if _, err := snapshot.hashBlobs(ctx, sizes, captured); err != nil {
			return nil, err
		}
		for oid, data := range captured {
			digest, pointer, err := acdpair.LFSPointer(data)
			if pointer && err == nil {
				pointers[oid] = comparisonStoredPointer{data: data, digest: digest}
			}
		}
	}
	return pointers, nil
}
