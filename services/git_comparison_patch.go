package services

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

type capturedPatchInput struct {
	old, current ComparisonRevision
	status       string
}

// Only private captured bytes are compared. Every caller, including a single
// original, uses this batch path; failures never retry individual Git diffs.
func (g *GitService) capturedTextPatches(ctx context.Context, inputs []capturedPatchInput) []RawDiffResult {
	results := make([]RawDiffResult, len(inputs))
	pending := map[string]int{}
	for i, input := range inputs {
		old, current := input.old, input.current
		result := RawDiffResult{Path: current.Path, Status: input.status, TargetRef: old.Revision, SourceRef: current.Revision}
		if old.Path != current.Path {
			result.OldPath = old.Path
		}
		switch {
		case old.State == "unavailable" || current.State == "unavailable":
			result.HasError, result.Error = true, "The text comparison is unavailable because a version could not be read. Reload to try again."
		case old.Binary != nil || current.Binary != nil || strings.IndexByte(old.Content, 0) >= 0 || strings.IndexByte(current.Content, 0) >= 0:
			result.Binary = true
		case old.Content == current.Content && old.State == current.State && old.Path == current.Path:
		default:
			pending[fmt.Sprintf("%08d", i)] = i
		}
		results[i] = result
	}
	fail := func(message string) []RawDiffResult {
		for _, i := range pending {
			results[i].RawDiff = ""
			results[i].HasError, results[i].Error = true, message
		}
		return results
	}
	if len(pending) == 0 {
		return results
	}
	const unavailable = "The text comparison could not be prepared. Reload to try again."
	const diskUnavailable = "The text comparison could not be prepared. Check available disk space and reload."
	if ctx.Err() != nil {
		return fail(unavailable)
	}
	directory, err := os.MkdirTemp("", "iofabrik-comparison-")
	if err != nil {
		return fail(diskUnavailable)
	}
	defer os.RemoveAll(directory)
	for _, name := range []string{"previous", "current"} {
		if err := os.Mkdir(filepath.Join(directory, name), 0700); err != nil {
			return fail(diskUnavailable)
		}
	}
	for id, i := range pending {
		if ctx.Err() != nil {
			return fail(unavailable)
		}
		if err := os.WriteFile(filepath.Join(directory, "previous", id), []byte(inputs[i].old.Content), 0600); err != nil {
			return fail(diskUnavailable)
		}
		if err := os.WriteFile(filepath.Join(directory, "current", id), []byte(inputs[i].current.Content), 0600); err != nil {
			return fail(diskUnavailable)
		}
	}
	patch := g.comparisonGit(ctx, directory, "diff", "--no-index", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color", "--src-prefix=a/", "--dst-prefix=b/", "--", "previous", "current")
	if (!patch.Success && patch.ExitCode != 1) || ctx.Err() != nil {
		return fail(unavailable)
	}
	hunks, err := capturedPatchHunks(patch.Stdout, pending)
	if err != nil {
		return fail(unavailable)
	}
	for id, i := range pending {
		input := inputs[i]
		old, current := input.old, input.current
		quote := func(path string) string {
			if strings.ContainsAny(path, "\"\\\t\r\n") {
				return strconv.Quote(path)
			}
			return path
		}
		oldLabel, newLabel := quote("a/"+old.Path), quote("b/"+current.Path)
		var header strings.Builder
		fmt.Fprintf(&header, "diff --git %s %s\n", oldLabel, newLabel)
		if old.State == "absent" {
			header.WriteString("new file mode 100644\n")
			oldLabel = "/dev/null"
		}
		if current.State == "absent" {
			header.WriteString("deleted file mode 100644\n")
			newLabel = "/dev/null"
		}
		if old.Path != current.Path {
			prefix := "rename"
			if input.status == "copied" {
				prefix = "copy"
			}
			fmt.Fprintf(&header, "%s from %s\n%s to %s\n", prefix, quote(old.Path), prefix, quote(current.Path))
		}
		fmt.Fprintf(&header, "--- %s\n+++ %s\n", oldLabel, newLabel)
		header.WriteString(hunks[id])
		results[i].RawDiff = header.String()
	}
	return results
}

// Numeric private filenames keep Git quoting and rename matching independent
// of original paths. Unexpected or duplicate sections fail the whole batch.
func capturedPatchHunks(patch string, pending map[string]int) (map[string]string, error) {
	hunks := map[string]string{}
	for patch != "" {
		header, rest, found := strings.Cut(patch, "\n")
		if !found {
			return nil, fmt.Errorf("incomplete captured patch")
		}
		fields := strings.Fields(header)
		if len(fields) != 4 || fields[0] != "diff" || fields[1] != "--git" {
			return nil, fmt.Errorf("invalid captured patch header")
		}
		id := strings.TrimPrefix(fields[2], "a/previous/")
		if _, ok := pending[id]; !ok || fields[2] != "a/previous/"+id || fields[3] != "b/current/"+id {
			return nil, fmt.Errorf("unexpected captured patch identity")
		}
		if _, duplicate := hunks[id]; duplicate {
			return nil, fmt.Errorf("duplicate captured patch")
		}
		next := strings.Index(rest, "\ndiff --git ")
		section := rest
		patch = ""
		if next >= 0 {
			section, patch = rest[:next+1], rest[next+1:]
		}
		hunks[id] = ""
		if at := strings.Index(section, "\n@@ "); at >= 0 {
			hunks[id] = section[at+1:]
		}
	}
	return hunks, nil
}
