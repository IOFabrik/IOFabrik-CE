package services

import (
	"context"
	"fmt"
	"sort"
	"strings"
)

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
	for _, name := range names {
		runner.readFilterArgs = append(runner.readFilterArgs, "--config-env="+name+".clean=IOFABRIK_LOCAL_READ_EMPTY", "--config-env="+name+".smudge=IOFABRIK_LOCAL_READ_EMPTY", "--config-env="+name+".process=IOFABRIK_LOCAL_READ_EMPTY", "--config-env="+name+".required=IOFABRIK_LOCAL_READ_FALSE")
	}
	return &read, nil
}
