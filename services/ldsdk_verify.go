package services

import (
	"fmt"
	"io"
	"os"
	"strings"
)

// RunLDSDKCommand is an explicit, SDK-free diagnostic. Its result is never
// consulted by the application's Git operations.
func RunLDSDKCommand(args []string, _ io.Reader, stdout, stderr io.Writer) (bool, int) {
	if len(args) == 0 || args[0] != "--ldsdk-verify" {
		return false, 0
	}
	fail := func(err error) (bool, int) {
		fmt.Fprintln(stderr, err)
		return true, 1
	}
	runner := NewCommandRunner()
	runner.previewOwner = true
	repo, err := os.Getwd()
	if err != nil {
		return fail(err)
	}
	var revision string
	var parents []string
	for i := 1; i < len(args); i++ {
		switch args[i] {
		case "--repo":
			i++
			if i >= len(args) {
				return fail(fmt.Errorf("--repo needs a path"))
			}
			repo = args[i]
		case "--staged":
			revision = ":"
		case "--commit", "--tree":
			i++
			if i >= len(args) {
				return fail(fmt.Errorf("revision is required"))
			}
			revision = args[i]
		case "--parent":
			i++
			if i >= len(args) {
				return fail(fmt.Errorf("parent revision is required"))
			}
			parents = append(parents, args[i])
		default:
			return fail(fmt.Errorf("usage: --ldsdk-verify [--repo path] (--staged | --commit revision | --tree tree) [--parent revision]"))
		}
	}
	if revision == "" {
		return fail(fmt.Errorf("choose --staged, --commit or --tree"))
	}
	if revision == ":" {
		result := runner.RunGit(repo, "write-tree")
		if !result.Success {
			return fail(fmt.Errorf("the staged snapshot cannot be read"))
		}
		revision = strings.TrimSpace(result.Stdout)
		if len(parents) == 0 && runner.RunGit(repo, "rev-parse", "--verify", "HEAD").Success {
			parents = append(parents, "HEAD")
		}
	}
	if err := verifyACDRevision(runner, repo, revision, parents...); err != nil {
		return fail(err)
	}
	fmt.Fprintln(stdout, "ACD pairing verified.")
	return true, 0
}
