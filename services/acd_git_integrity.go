package services

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"hash"
	"io"
	"sort"
	"strconv"
	"strings"
)

var errACDGitObjectIdentity = errors.New("stored object identity does not match its contents")

func acdGitObjectHash(oid, kind string, size int64) (hash.Hash, error) {
	var digest hash.Hash
	switch len(oid) {
	case sha1.Size * 2:
		digest = sha1.New()
	case sha256.Size * 2:
		digest = sha256.New()
	default:
		return nil, fmt.Errorf("invalid stored object identity")
	}
	if _, err := hex.DecodeString(oid); err != nil {
		return nil, fmt.Errorf("invalid stored object identity")
	}
	_, _ = fmt.Fprintf(digest, "%s %d\x00", kind, size)
	return digest, nil
}

// Git reports the requested OID even when cat-file reads replacement contents.
// Resolve the captured effective mapping before checking an object's identity.
func acdGitObjectResolver(ctx context.Context, runner *CommandRunner, repo string) (func(string) (string, error), error) {
	if runner.noReplaceObjects {
		return func(oid string) (string, error) { return oid, nil }, nil
	}
	state := comparisonReplacementState{}
	if runner.readView != nil {
		state = runner.readView.replacements
	} else {
		var err error
		state, err = (&GitService{runner: runner}).comparisonReplacements(ctx, repo)
		if err != nil {
			return nil, err
		}
	}
	base, enabled := "refs/replace/", true
	for _, control := range state.controls {
		if control.name == "GIT_NO_REPLACE_OBJECTS" && control.present {
			enabled = false
		}
		if control.name == "GIT_REPLACE_REF_BASE" && control.present {
			base = control.value
		}
	}
	configured := runner.RunWithContext(ctx, repo, GitPath(), "config", "--type=bool", "--get", "core.useReplaceRefs")
	if configured.Success {
		enabled = enabled && strings.TrimSpace(configured.Stdout) == "true"
	} else if configured.ExitCode != 1 {
		return nil, fmt.Errorf("replacement configuration is unavailable")
	}
	replacements := map[string]string{}
	if enabled {
		for _, line := range strings.Split(state.refs, "\n") {
			target, name, ok := strings.Cut(line, " ")
			if !ok || !strings.HasPrefix(name, base) {
				continue
			}
			original := strings.TrimPrefix(name, base)
			if (len(original) == sha1.Size*2 || len(original) == sha256.Size*2) && len(original) == len(target) {
				if _, err := hex.DecodeString(original); err == nil {
					replacements[original] = target
				}
			}
		}
	}
	return func(oid string) (string, error) {
		for depth := 0; depth <= len(replacements); depth++ {
			if next, exists := replacements[oid]; exists {
				oid = next
			} else {
				return oid, nil
			}
		}
		return "", fmt.Errorf("replacement object cycle")
	}, nil
}

// Inspect the actual tree components, which recursive ls-tree paths cannot
// distinguish from a slash-named entry aliasing an authentic nested file.
// One batch reads each distinct tree once. Its byte budget comes from the
// already captured recursive listing, avoiding one subprocess per directory.
func (s *gitACDSnapshot) validateTrees(ctx context.Context, trees map[string]bool, budget int64) error {
	oids := make([]string, 0, len(trees))
	for oid := range trees {
		oids = append(oids, oid)
	}
	sort.Strings(oids)
	reader, writer := io.Pipe()
	parsed := make(chan error, 1)
	go func() {
		err := readACDTreeBatch(ctx, reader, oids, budget)
		_ = reader.CloseWithError(err)
		parsed <- err
	}()
	var diagnostic bytes.Buffer
	result := s.runner.runWithInput(ctx, s.repo, strings.NewReader(strings.Join(oids, "\n")+"\n"), writer, &diagnostic,
		GitPath(), "cat-file", "--batch")
	_ = writer.Close()
	err := <-parsed
	if !result.Success || err != nil {
		return fmt.Errorf("stored tree components are unavailable")
	}
	return nil
}

func readACDTreeBatch(ctx context.Context, input io.Reader, oids []string, budget int64) error {
	reader := bufio.NewReader(input)
	for _, oid := range oids {
		header, err := reader.ReadString('\n')
		fields := strings.Fields(header)
		if err != nil || len(fields) != 3 || fields[0] != oid || fields[1] != "tree" {
			return fmt.Errorf("invalid stored tree header")
		}
		size, err := strconv.ParseInt(fields[2], 10, 64)
		if err != nil || size < 0 || size > budget {
			return fmt.Errorf("stored tree exceeds its listing bounds")
		}
		budget -= size
		data, err := io.ReadAll(io.LimitReader(reader, size))
		if err != nil || int64(len(data)) != size {
			return fmt.Errorf("incomplete stored tree")
		}
		digest, err := acdGitObjectHash(oid, "tree", size)
		if err != nil {
			return err
		}
		_, _ = digest.Write(data)
		if hex.EncodeToString(digest.Sum(nil)) != oid {
			return errACDGitObjectIdentity
		}
		if terminator, err := reader.ReadByte(); err != nil || terminator != '\n' {
			return fmt.Errorf("invalid stored tree terminator")
		}
		seen := map[string]bool{}
		for len(data) > 0 {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			modeEnd, nameEnd := bytes.IndexByte(data, ' '), bytes.IndexByte(data, 0)
			width := len(oid) / 2
			if modeEnd < 1 || nameEnd <= modeEnd+1 || len(data)-nameEnd-1 < width {
				return fmt.Errorf("invalid stored tree entry")
			}
			mode, name := string(data[:modeEnd]), string(data[modeEnd+1:nameEnd])
			if name == "." || name == ".." || strings.Contains(name, "/") || seen[name] {
				return fmt.Errorf("unsafe stored tree component")
			}
			seen[name] = true
			switch mode {
			case "40000", "100644", "100755", "120000", "160000":
			default:
				return fmt.Errorf("unsupported stored tree mode")
			}
			data = data[nameEnd+1+width:]
		}
	}
	if _, err := reader.ReadByte(); err != io.EOF {
		return fmt.Errorf("unexpected stored tree output")
	}
	return nil
}
