package services

import (
	"bytes"
	"context"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"

	"iofabrik/internal/gitread"
)

type comparisonReplacementControl struct {
	name, value string
	present     bool
}
type comparisonReplacementState struct {
	controls []comparisonReplacementControl
	refs     string
}

func comparisonReplacementControls() ([]comparisonReplacementControl, error) {
	controls := []comparisonReplacementControl{}
	for _, name := range []string{"GIT_NO_REPLACE_OBJECTS", "GIT_REPLACE_REF_BASE", "GIT_NAMESPACE"} {
		value, present := os.LookupEnv(name)
		controls = append(controls, comparisonReplacementControl{name, value, present})
	}
	base := controls[1]
	// Git versions disagree on noncanonical raw prefixes; newer Git can abort.
	// Keep supported namespaces exact rather than guessing a normalized mapping.
	if base.present && base.value != "" && (!strings.HasPrefix(base.value, "refs/") || !strings.HasSuffix(base.value, "/") || strings.ContainsAny(base.value, "\r\n\x00")) {
		return nil, fmt.Errorf("replacement namespace is unavailable")
	}
	return controls, nil
}

// Enumerate ref identities without opening their referents. In particular, a
// valid replacement can name a missing promised object and must never fetch it.
func (g *GitService) comparisonReplacements(ctx context.Context, repo string) (comparisonReplacementState, error) {
	controls, err := comparisonReplacementControls()
	if err != nil {
		return comparisonReplacementState{}, err
	}
	if _, err := readDirectly(repo, func(*gitread.Repo) (struct{}, error) { return struct{}{}, nil }); err == nil {
		// Direct reads refuse replacement refs and the variables above.
		return comparisonReplacementState{controls: controls}, nil
	}
	base := "refs/replace/"
	if controls[1].present {
		base = controls[1].value
	}
	ctx, cancel := context.WithTimeout(ctx, g.runner.Timeout)
	defer cancel()
	var output, diagnostic comparisonPolicyBuffer
	output.limit = maxComparisonMetadataBytes
	diagnostic.limit = maxComparisonMetadataBytes
	result := g.runner.runWithWriters(ctx, repo, &output, &diagnostic, GitPath(), "for-each-ref", "--format=%(refname)%09%(objectname)")
	if !result.Success || diagnostic.Len() != 0 {
		return comparisonReplacementState{}, fmt.Errorf("replacement refs are unavailable")
	}
	records := []string{}
	for _, line := range strings.Split(strings.TrimSuffix(output.String(), "\n"), "\n") {
		if line == "" {
			continue
		}
		name, oid, ok := strings.Cut(line, "\t")
		if !ok || !strings.HasPrefix(name, "refs/") || strings.ContainsAny(name, "\r\n\x00 \t") || (len(oid) != 40 && len(oid) != 64) {
			return comparisonReplacementState{}, fmt.Errorf("replacement refs are invalid")
		}
		if _, err := hex.DecodeString(oid); err != nil {
			return comparisonReplacementState{}, fmt.Errorf("replacement refs are invalid")
		}
		if strings.HasPrefix(name, base) {
			records = append(records, oid+" "+name+"\n")
		}
	}
	sort.Slice(records, func(i, j int) bool {
		_, left, _ := strings.Cut(records[i], " ")
		_, right, _ := strings.Cut(records[j], " ")
		return left < right
	})
	return comparisonReplacementState{controls: controls, refs: strings.Join(records, "")}, nil
}

func (state comparisonReplacementState) write(directory string) error {
	if state.refs == "" {
		return nil
	}
	// Exact full ref names leave replacement interpretation and chaining to Git.
	return os.WriteFile(filepath.Join(directory, "packed-refs"), []byte("# pack-refs with: sorted\n"+state.refs), 0600)
}
func (state comparisonReplacementState) environment(env []string) []string {
	for _, control := range state.controls {
		env = removeEnvCaseInsensitive(env, control.name)
		if control.present {
			env = append(env, control.name+"="+control.value)
		}
	}
	return env
}
func (g *GitService) comparisonReplacementPolicyUnchanged(ctx context.Context, repo string) bool {
	view := g.runner.readView
	if view == nil {
		return false
	}
	controls, err := comparisonReplacementControls()
	if err != nil || !reflect.DeepEqual(controls, view.replacements.controls) {
		return false
	}
	current, err := g.comparisonReplacements(ctx, repo)
	return err == nil && reflect.DeepEqual(current.controls, view.replacements.controls) && bytes.Equal([]byte(current.refs), []byte(view.replacements.refs))
}
