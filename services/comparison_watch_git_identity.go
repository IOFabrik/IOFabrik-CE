package services

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"iofabrik/internal/gitread"
)

// comparisonWatchGitIdentity reads ref/configuration identities and control bytes,
// without running a working diff, reading PLC bodies, or constructing a capture.
// Returned paths include native admin directories and exact external input files.
func (g *GitService) comparisonWatchGitIdentity(ctx context.Context, repo string, request FileComparisonRequest) (string, []string, error) {
	unavailable := func() (string, []string, error) {
		return "", nil, fmt.Errorf("comparison monitoring identity is unavailable")
	}
	ctx, cancel := context.WithTimeout(ctx, g.runner.Timeout)
	defer cancel()
	if ctx.Err() != nil {
		return unavailable()
	}
	// Metadata commands retain the actual repository/configuration. The local
	// runner policy prevents missing promised objects from starting a transfer.
	read := g.localReads()
	var config string
	var values map[string]string
	var origins []string
	err := inParallel(func() (err error) {
		config, values, err = read.comparisonConfig(ctx, repo)
		return err
	}, func() (err error) {
		// Names and origins reveal include-file ownership without reading or logging
		// arbitrary configuration values (which may contain credentials).
		origins, err = read.comparisonWatchConfigOrigins(ctx, repo)
		return err
	})
	if err != nil {
		return unavailable()
	}
	paths, err := read.comparisonGitPaths(ctx, repo, values)
	if err != nil || len(paths) != 8 {
		return unavailable()
	}
	gitDir, commonDir, project := paths[0], paths[1], paths[7]
	selected, err := os.Stat(repo)
	if err != nil || !selected.IsDir() {
		return unavailable()
	}
	top, err := os.Stat(project)
	if err != nil || !top.IsDir() || !os.SameFile(selected, top) {
		return unavailable()
	}
	old, current, err := read.comparisonPair(ctx, repo, request)
	if err != nil {
		return unavailable()
	}
	branch, err := read.comparisonBranch(ctx, repo)
	if err != nil {
		return unavailable()
	}
	replacement, err := read.comparisonReplacements(ctx, repo)
	if err != nil {
		return unavailable()
	}
	inputs := map[string]bool{gitDir: true, commonDir: true, filepath.Join(project, ".git"): true}
	for _, name := range origins {
		inputs[name] = true
	}
	for _, key := range []string{"core.attributesfile", "core.excludesfile"} {
		value, present := values[key]
		name, err := comparisonMetadataPath(project, key, value, present)
		if err != nil {
			return unavailable()
		}
		if name != "" {
			inputs[name] = true
		}
	}
	// Also arm default global config locations before their first creation. A
	// non-empty explicit override is interpreted by Git, not normalized away.
	if value, present := os.LookupEnv("GIT_CONFIG_GLOBAL"); present {
		if value != "" {
			name, err := comparisonWatchAbsolutePath(repo, value)
			if err != nil {
				return unavailable()
			}
			inputs[name] = true
		}
	} else {
		home, err := comparisonReadHome()
		if err != nil {
			return unavailable()
		}
		inputs[filepath.Join(home, ".gitconfig")] = true
		xdg := os.Getenv("XDG_CONFIG_HOME")
		if xdg == "" {
			xdg = filepath.Join(home, ".config")
		}
		if !filepath.IsAbs(xdg) {
			return unavailable()
		}
		inputs[filepath.Join(xdg, "git", "config")] = true
	}
	if value, present := os.LookupEnv("GIT_CONFIG_SYSTEM"); present && value != "" {
		name, err := comparisonWatchAbsolutePath(repo, value)
		if err != nil {
			return unavailable()
		}
		inputs[name] = true
	}
	ordered := make([]string, 0, len(inputs))
	for name := range inputs {
		ordered = append(ordered, filepath.Clean(name))
	}
	sort.Strings(ordered)
	hash := sha256.New()
	fmt.Fprintf(hash, "pair:%q:%q:%q\nhead:%q\nconfig:%q\nroot:%q:%s\n", request.Kind, old, current, branch, config, project, previewSnapshotIdentity(top))
	for _, control := range replacement.controls {
		fmt.Fprintf(hash, "replacement-control:%q:%t:%q\n", control.name, control.present, control.value)
	}
	fmt.Fprintf(hash, "replacement-refs:%q\n", replacement.refs)
	for _, name := range ordered {
		if ctx.Err() != nil {
			return unavailable()
		}
		info, err := os.Lstat(name)
		if comparisonPathAbsent(err) {
			fmt.Fprintf(hash, "input:%q:absent\n", name)
			continue
		}
		if err != nil || info.Mode()&os.ModeSymlink != 0 || previewSnapshotReparse(info) {
			return unavailable()
		}
		if info.IsDir() {
			fmt.Fprintf(hash, "directory:%q:%s\n", name, previewSnapshotIdentity(info))
			continue
		}
		if info.Size() > maxComparisonMetadataBytes {
			return unavailable()
		}
		digest, err := comparisonContentFile(ctx, name, info, false)
		if err != nil {
			return unavailable()
		}
		fmt.Fprintf(hash, "input:%q:%s\n", name, digest)
	}
	// A focus check must not publish an identity assembled across a ref/policy
	// change, even though native invalidation can independently mark it outdated.
	checkOld, checkCurrent, err := read.comparisonPair(ctx, repo, request)
	if err != nil || checkOld != old || checkCurrent != current {
		return unavailable()
	}
	checkConfig, _, err := read.comparisonConfig(ctx, repo)
	if err != nil || checkConfig != config {
		return unavailable()
	}
	checkReplacement, err := read.comparisonReplacements(ctx, repo)
	if err != nil || !comparisonWatchSameReplacements(replacement, checkReplacement) || ctx.Err() != nil {
		return unavailable()
	}
	return hex.EncodeToString(hash.Sum(nil)), ordered, nil
}

// comparisonBranch returns the ref of the current branch, or "" for a detached HEAD.
func (g *GitService) comparisonBranch(ctx context.Context, repo string) (string, error) {
	if branch, err := readDirectly(repo, (*gitread.Repo).Branch); err == nil {
		return branch, nil
	}
	symbolic := g.comparisonGit(ctx, repo, "symbolic-ref", "-q", "HEAD")
	if !symbolic.Success && symbolic.ExitCode != 1 {
		return "", fmt.Errorf("current branch is unavailable")
	}
	return strings.TrimSuffix(symbolic.Stdout, "\n"), nil
}

func comparisonWatchSameReplacements(left, right comparisonReplacementState) bool {
	if left.refs != right.refs || len(left.controls) != len(right.controls) {
		return false
	}
	for i := range left.controls {
		if left.controls[i] != right.controls[i] {
			return false
		}
	}
	return true
}
func comparisonWatchAbsolutePath(repo, name string) (string, error) {
	if name == "" || strings.ContainsAny(name, "\r\n\x00") {
		return "", fmt.Errorf("comparison configuration path is unavailable")
	}
	if !filepath.IsAbs(name) {
		name = filepath.Join(repo, name)
	}
	return filepath.Clean(name), nil
}
func (g *GitService) comparisonWatchConfigOrigins(ctx context.Context, repo string) ([]string, error) {
	var output, diagnostic comparisonPolicyBuffer
	output.limit = maxComparisonMetadataBytes
	diagnostic.limit = maxComparisonMetadataBytes
	result := g.runner.runWithWriters(ctx, repo, &output, &diagnostic, GitPath(), "config", "--null", "--show-origin", "--name-only", "--list")
	if !result.Success || ctx.Err() != nil {
		return nil, fmt.Errorf("comparison configuration inputs are unavailable")
	}
	records := strings.Split(strings.TrimSuffix(output.String(), "\x00"), "\x00")
	if len(records) == 1 && records[0] == "" {
		return nil, nil
	}
	if len(records)%2 != 0 {
		return nil, fmt.Errorf("comparison configuration inputs are invalid")
	}
	paths := map[string]bool{}
	for i := 0; i < len(records); i += 2 {
		value, ok := strings.CutPrefix(records[i], "file:")
		if !ok {
			continue
		}
		name, err := comparisonWatchAbsolutePath(repo, value)
		if err != nil {
			return nil, err
		}
		paths[name] = true
	}
	ordered := make([]string, 0, len(paths))
	for name := range paths {
		ordered = append(ordered, name)
	}
	sort.Strings(ordered)
	return ordered, nil
}
