package services

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

var errComparisonFilterScope = errors.New("active file conversion is unavailable")

const comparisonFilterScopeNotice = "The app cannot verify changes made with this project's file conversion. Open the project in its default app to inspect it."

const comparisonPolicyConfigPattern = `^(core\.(autocrlf|eol|safecrlf|attributesfile|excludesfile|ignorecase|filemode|symlinks|precomposeunicode|sparsecheckout|sparsecheckoutcone|checkroundtripencoding|worktree|usereplacerefs)|extensions\.(objectformat|compatobjectformat)|filter\..*|lfs\.(storage|extension\..*)|diff\.(renames|renamelimit|algorithm)|status\.(renames|renamelimit)|index\.(version|sparse))$`

var errComparisonGitlinkScope = errors.New("nested working scope is unavailable")

const comparisonGitlinkScopeNotice = "This project contains a nested project that cannot be checked in this comparison. Open the project in its default app to inspect it."

type comparisonReadPolicy struct {
	config, attributes string
	extra              []string
	initialized        bool
	working            bool
}
type comparisonPolicyBuffer struct {
	bytes.Buffer
	limit int
}

func (b *comparisonPolicyBuffer) Write(p []byte) (int, error) {
	if len(p) > b.limit-b.Len() {
		return 0, fmt.Errorf("comparison policy exceeds limit")
	}
	return b.Buffer.Write(p)
}

func (g *GitService) comparisonConfig(ctx context.Context, repo string) (string, map[string]string, error) {
	ctx, cancel := context.WithTimeout(ctx, g.runner.Timeout)
	defer cancel()
	var output comparisonPolicyBuffer
	output.limit = maxComparisonMetadataBytes
	var diagnostic bytes.Buffer
	result := g.runner.runWithWriters(ctx, repo, &output, &diagnostic, GitPath(), "config", "--null", "--get-regexp", comparisonPolicyConfigPattern)
	if !result.Success && result.ExitCode != 1 {
		return "", nil, fmt.Errorf("comparison policy is unavailable")
	}
	values := map[string]string{}
	records := strings.Split(output.String(), "\x00")
	for _, record := range records {
		if record == "" {
			continue
		}
		key, value, ok := strings.Cut(record, "\n")
		if !ok {
			return "", nil, fmt.Errorf("comparison policy is invalid")
		}
		values[key] = value
	}
	return output.String(), values, nil
}

// The private Git directory has no executable driver or include configuration.
// Real repository commands still own refs, common-dir identity and LFS storage.
func (g *GitService) forLocalRead(ctx context.Context, repo string) (*GitService, error) {
	if g.runner.localRead && g.runner.readView != nil {
		return g, nil
	}
	if _, err := comparisonReplacementControls(); err != nil {
		return nil, err
	}
	read := g.localReads()
	runner := read.runner
	config, values, err := read.comparisonConfig(ctx, repo)
	if err != nil {
		return nil, err
	}
	runner.readPolicy = &comparisonReadPolicy{config: config}
	runner.readCustomFilters = comparisonCustomFilters(values)
	view, err := read.newComparisonReadView(ctx, repo, values)
	if err != nil {
		return nil, err
	}
	runner.readView = view
	return read, nil
}

// localReads returns a copy whose Git commands never start a transfer.
func (g *GitService) localReads() *GitService {
	read, runner := *g, *g.runner
	runner.localRead = true
	read.runner = &runner
	return &read
}

// Only the standard Git LFS filter is understood. The app never runs the others.
func comparisonCustomFilters(values map[string]string) map[string]bool {
	custom := map[string]bool{}
	drivers := map[string]bool{}
	extensions := false
	for key := range values {
		if strings.HasPrefix(key, "lfs.extension.") {
			extensions = true
		}
		if strings.HasPrefix(key, "filter.") {
			if end := strings.LastIndexByte(key, '.'); end > len("filter.") {
				drivers[key[:end]] = true
			}
		}
	}
	for name := range drivers {
		clean, cleanSet := values[name+".clean"]
		process, processSet := values[name+".process"]
		required, requiredSet := values[name+".required"]
		required = strings.ToLower(strings.TrimSpace(required))
		needs := requiredSet && required != "false" && required != "no" && required != "off" && required != "0"
		standard := !extensions && name == "filter.lfs" && (clean != "" || process != "") && (!cleanSet || strings.TrimSpace(clean) == "git-lfs clean -- %f") && (!processSet || strings.TrimSpace(process) == "git-lfs filter-process")
		if !standard && (clean != "" || processSet || needs) {
			custom[strings.TrimPrefix(name, "filter.")] = true
		}
	}
	return custom
}

func (g *GitService) closeLocalRead() {
	if g.runner.readView != nil {
		g.runner.readView.close()
	}
}

func (g *GitService) comparisonAttributes(ctx context.Context, repo string, working bool, extra []string) (string, error) {
	if working {
		if err := g.comparisonIndexGitlinks(ctx, repo); err != nil {
			return "", err
		}
	}
	names := map[string]bool{}
	// One fresh tree supplies both saved gitlink modes and literal paths,
	// including files removed from the index.
	head := g.comparisonGit(ctx, repo, "rev-parse", "--verify", "--end-of-options", "HEAD^{tree}")
	if !head.Success {
		// Only an unborn branch can safely omit the saved inventory.
		if old, _, err := g.comparisonPair(ctx, repo, FileComparisonRequest{Kind: "working"}); err != nil || old != "" {
			return "", fmt.Errorf("saved scope is unavailable")
		}
	} else {
		tree := strings.TrimSpace(head.Stdout)
		if !historyObjectID(tree) {
			return "", fmt.Errorf("invalid saved tree")
		}
		saved := g.comparisonGit(ctx, repo, "ls-tree", "-r", "-z", tree)
		if !saved.Success || saved.Stdout != "" && !strings.HasSuffix(saved.Stdout, "\x00") {
			return "", fmt.Errorf("comparison paths are unavailable")
		}
		for records := saved.Stdout; records != ""; {
			var record string
			record, records, _ = strings.Cut(records, "\x00")
			header, name, ok := strings.Cut(record, "\t")
			fields := strings.Fields(header)
			if !ok || name == "" || len(fields) != 3 {
				return "", fmt.Errorf("invalid saved path")
			}
			if working && fields[0] == "160000" {
				return "", errComparisonGitlinkScope
			}
			names[name] = true
		}
	}
	listed := g.comparisonGit(ctx, repo, "ls-files", "--cached", "--others", "--exclude-standard", "-z")
	if !listed.Success {
		return "", fmt.Errorf("comparison paths are unavailable")
	}
	for _, name := range strings.Split(listed.Stdout, "\x00") {
		if name != "" {
			names[name] = true
		}
	}
	for _, name := range extra {
		if name != "" {
			names[name] = true
		}
	}
	ordered := make([]string, 0, len(names))
	for name := range names {
		ordered = append(ordered, name)
	}
	sort.Strings(ordered)
	input := strings.Join(ordered, "\x00")
	if len(ordered) == 0 {
		return input, nil
	}
	queryCtx, cancel := context.WithTimeout(ctx, g.runner.Timeout)
	defer cancel()
	var output comparisonPolicyBuffer
	output.limit = maxComparisonMetadataBytes
	var diagnostic bytes.Buffer
	result := g.runner.runWithInput(queryCtx, repo, strings.NewReader(input+"\x00"), &output, &diagnostic, GitPath(), "check-attr", "-a", "-z", "--stdin")
	if !result.Success {
		return "", fmt.Errorf("comparison attributes are unavailable")
	}
	return input + "\x00\x00" + output.String(), nil
}

func (policy *comparisonReadPolicy) covers(paths []string) bool {
	// comparisonAttributes records the sorted, NUL-delimited input before
	// the check-attr response. Only complete literal names count.
	input, _, ok := strings.Cut(policy.attributes, "\x00\x00")
	if !ok {
		return false
	}
	names := strings.Split(input, "\x00")
	for _, path := range paths {
		if path != "" {
			i := sort.SearchStrings(names, path)
			if i == len(names) || names[i] != path {
				return false
			}
		}
	}
	return true
}

func (g *GitService) captureReadPolicy(ctx context.Context, repo string, working bool, extra ...string) error {
	attrs, err := g.comparisonAttributes(ctx, repo, working, extra)
	if err != nil {
		return err
	}
	g.runner.readPolicy.attributes = attrs
	g.runner.readPolicy.extra = append([]string{}, extra...)
	g.runner.readPolicy.initialized = true
	g.runner.readPolicy.working = working
	return nil
}
func (g *GitService) comparisonPolicyUnchanged(ctx context.Context, repo string) bool {
	policy := g.runner.readPolicy
	if !g.comparisonReplacementPolicyUnchanged(ctx, repo) {
		return false
	}
	if policy == nil || !policy.initialized || !g.runner.readView.sameMetadata(ctx) {
		return false
	}
	config, _, err := g.comparisonConfig(ctx, repo)
	if err != nil || config != policy.config {
		return false
	}
	attrs, err := g.comparisonAttributes(ctx, repo, policy.working, policy.extra)
	return err == nil && attrs == policy.attributes
}

func (g *GitService) comparisonIndexGitlinks(ctx context.Context, repo string) error {
	staged := g.comparisonGit(ctx, repo, "ls-files", "--stage", "-z")
	if !staged.Success {
		return fmt.Errorf("working scope is unavailable")
	}
	for _, record := range strings.Split(staged.Stdout, "\x00") {
		if strings.HasPrefix(record, "160000 ") {
			return errComparisonGitlinkScope
		}
	}
	return nil
}

func comparisonFilteringCommand(args []string) bool {
	if len(args) == 0 {
		return false
	}
	switch args[0] {
	case "status", "diff", "hash-object", "check-attr", "ls-files", "merge-tree", "read-tree", "checkout-index":
		return true
	case "cat-file":
		for _, arg := range args[1:] {
			if arg == "--filters" || arg == "--textconv" {
				return true
			}
		}
	case "merge-base":
		// The merge and its bases must use the same private history.
		return len(args) == 4 && args[1] == "--all" && historyObjectID(args[2]) && historyObjectID(args[3])
	}
	return false
}

// Scope cannot be certified by replacing an unknown clean conversion with the
// identity operation. Check present paths even when filter-free Git says clean.
func (g *GitService) comparisonFilterScope(ctx context.Context, repo, old string) error {
	if len(g.runner.readCustomFilters) == 0 {
		return nil
	}
	names := map[string]bool{}
	listed := g.comparisonGit(ctx, repo, "ls-files", "--cached", "--others", "--exclude-standard", "-z")
	if !listed.Success {
		return fmt.Errorf("working file scope is unavailable")
	}
	for _, name := range strings.Split(listed.Stdout, "\x00") {
		if name != "" {
			names[name] = true
		}
	}
	if old != "" {
		saved := g.comparisonGit(ctx, repo, "ls-tree", "-r", "--name-only", "-z", old)
		if !saved.Success {
			return fmt.Errorf("saved file scope is unavailable")
		}
		for _, name := range strings.Split(saved.Stdout, "\x00") {
			if name != "" {
				names[name] = true
			}
		}
	}
	paths := []string{}
	expected := map[string]bool{}
	for name := range names {
		info, err := os.Lstat(filepath.Join(repo, filepath.FromSlash(name)))
		if comparisonPathAbsent(err) {
			continue
		}
		if err != nil {
			return fmt.Errorf("source scope is unavailable")
		}
		if info.Mode().IsRegular() {
			paths = append(paths, name)
			expected[name] = true
		}
	}
	if len(paths) == 0 {
		return nil
	}
	sort.Strings(paths)
	queryCtx, cancel := context.WithTimeout(ctx, g.runner.Timeout)
	defer cancel()
	attrs := g.runner.RunWithContextAndStdin(queryCtx, repo, strings.Join(paths, "\x00")+"\x00", GitPath(), "check-attr", "-z", "--stdin", "filter")
	if !attrs.Success {
		return fmt.Errorf("source conversion scope is unavailable")
	}
	fields := strings.Split(strings.TrimSuffix(attrs.Stdout, "\x00"), "\x00")
	if len(fields)%3 != 0 {
		return fmt.Errorf("invalid source conversion scope")
	}
	for i := 0; i < len(fields); i += 3 {
		if !expected[fields[i]] || fields[i+1] != "filter" {
			return fmt.Errorf("invalid source conversion scope")
		}
		delete(expected, fields[i])
		if g.runner.readCustomFilters[fields[i+2]] {
			return errComparisonFilterScope
		}
	}
	if len(expected) != 0 {
		return fmt.Errorf("incomplete source conversion scope")
	}
	return nil
}
