package services

import (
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

// forLocalRead owns query-only CLI policy. It never changes the shared runner,
// repository configuration, or the application's explicit Fetch/Sync behavior.
func (g *GitService) forLocalRead(ctx context.Context, repo string) (*GitService, error) {
	if g.runner.localRead {
		return g, nil
	}
	read := *g
	runner := *g.runner
	runner.localRead = true
	read.runner = &runner
	queryCtx, cancel := context.WithTimeout(ctx, runner.Timeout)
	defer cancel()
	configured := runner.RunWithContext(queryCtx, repo, GitPath(), "config", "--null", "--name-only", "--get-regexp", `^filter\..*\.(clean|smudge|process|required)$`)
	if !configured.Success && configured.ExitCode != 1 {
		return nil, fmt.Errorf("local comparison configuration is unavailable")
	}
	drivers := map[string]bool{}
	for _, key := range strings.Split(configured.Stdout, "\x00") {
		end := strings.LastIndexByte(key, '.')
		if strings.HasPrefix(key, "filter.") && end > len("filter.") {
			drivers[key[:end]] = true
		}
	}
	names := make([]string, 0, len(drivers))
	for name := range drivers {
		names = append(names, name)
	}
	sort.Strings(names)
	extensions := runner.RunWithContext(queryCtx, repo, GitPath(), "config", "--null", "--name-only", "--get-regexp", `^lfs\.extension\.`)
	if !extensions.Success && extensions.ExitCode != 1 {
		return nil, fmt.Errorf("local conversion configuration is unavailable")
	}
	hasLFSExtensions := extensions.Success && extensions.Stdout != ""
	runner.readCustomFilters = map[string]bool{}
	value := func(key string) (string, bool, error) {
		configured := runner.RunWithContext(queryCtx, repo, GitPath(), "config", "--get", key)
		if !configured.Success {
			if configured.ExitCode == 1 {
				return "", false, nil
			}
			return "", false, fmt.Errorf("local conversion configuration is unavailable")
		}
		return strings.TrimSuffix(configured.Stdout, "\n"), true, nil
	}
	for _, name := range names {
		clean, cleanSet, err := value(name + ".clean")
		if err != nil {
			return nil, err
		}
		process, processSet, err := value(name + ".process")
		if err != nil {
			return nil, err
		}
		required, requiredSet, err := value(name + ".required")
		if err != nil {
			return nil, err
		}
		requiresConversion := requiredSet && required != "false" && required != "no" && required != "off" && required != "0"
		active := clean != "" || processSet || requiresConversion
		standardLFS := !hasLFSExtensions && name == "filter.lfs" && (clean != "" || process != "") && (!cleanSet || strings.TrimSpace(clean) == "git-lfs clean -- %f") && (!processSet || strings.TrimSpace(process) == "git-lfs filter-process")
		if active && !standardLFS {
			runner.readCustomFilters[strings.TrimPrefix(name, "filter.")] = true
		}

		runner.readFilterArgs = append(runner.readFilterArgs, "--config-env="+name+".clean=IOFABRIK_LOCAL_READ_EMPTY", "--config-env="+name+".smudge=IOFABRIK_LOCAL_READ_EMPTY", "--config-env="+name+".process=IOFABRIK_LOCAL_READ_EMPTY", "--config-env="+name+".required=IOFABRIK_LOCAL_READ_FALSE")
	}
	return &read, nil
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
