package services

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Captured before generation; Git's final reference transaction must still
// target this branch and parent and may only change the intended selection.
type acdSaveContext struct {
	Ref   string
	Base  string
	Paths map[string]bool
}

func gitVerb(args []string) (string, []string) {
	for i := 0; i < len(args); i++ {
		if args[i] == "-c" || args[i] == "-C" || args[i] == "--git-dir" || args[i] == "--work-tree" {
			i++
			continue
		}
		if strings.HasPrefix(args[i], "-") {
			continue
		}
		return args[i], args[i+1:]
	}
	return "", nil
}

// A command-scoped hooks directory leaves repository/global configuration and
// installed hooks untouched. Git's prepared reference transaction sees the final
// object after commit hooks and can refuse it before any branch is advanced.
func (r *CommandRunner) prepareLDSDKGit(ctx context.Context, repo string, args []string, stdout, stderr io.Writer) ([]string, func(), error) {
	noop := func() {}
	if repo == "" || !r.ldsdkActive() {
		return args, noop, nil
	}
	verb, rest := gitVerb(args)
	if verb == "branch" && (len(rest) == 0 || len(rest) == 1 && (rest[0] == "--show-current" || rest[0] == "-vv" || rest[0] == "-r") || len(rest) == 2 && rest[0] == "-a" && strings.HasPrefix(rest[1], "--format=")) {
		return args, noop, nil
	}
	switch verb {
	case "commit", "merge", "pull", "cherry-pick", "revert", "update-ref", "reset", "checkout", "switch", "push", "branch", "am", "bisect":
	default:
		return args, noop, nil
	}
	read := *r
	disabled := false
	read.ldsdkEnabled = &disabled
	read.previewOwner = true
	if verb == "pull" {
		// Resolve the incoming snapshot once. Merging its immutable OID avoids
		// refetching a different destination after preflight validation.
		fetch := []string{"fetch"}
		merge := []string{"merge", "--no-edit"}
		for _, arg := range rest {
			switch arg {
			case "--no-rebase":
			case "--ff-only":
				merge = append(merge, arg)
			case "--progress":
				fetch = append(fetch, arg)
				merge = append(merge, arg)
			case "--prune", "--tags":
				fetch = append(fetch, arg)
			default:
				if strings.HasPrefix(arg, "-") {
					return args, noop, fmt.Errorf("unsupported paired Update option")
				}
				fetch = append(fetch, arg)
			}
		}
		if result := read.runWithWriters(ctx, repo, stdout, stderr, GitPath(), fetch...); !result.Success {
			return args, noop, fmt.Errorf("Update could not fetch the incoming project")
		}
		destination := read.RunGit(repo, "rev-parse", "--verify", "FETCH_HEAD^{commit}")
		if !destination.Success {
			return args, noop, fmt.Errorf("Update could not resolve the incoming project")
		}
		position := len(args) - len(rest) - 1
		args = append(append([]string{}, args[:position]...), append(merge, strings.TrimSpace(destination.Stdout))...)
		verb, rest = gitVerb(args)
	}
	if verb == "merge" {
		for _, target := range rest {
			if strings.HasPrefix(target, "-") {
				continue
			}
			resolved := read.RunGit(repo, "rev-parse", "--verify", "--end-of-options", target+"^{commit}")
			if resolved.Success {
				if err := verifyACDRevision(&read, repo, strings.TrimSpace(resolved.Stdout)); err != nil {
					return args, noop, fmt.Errorf("%s", acdPairMessage)
				}
			}
		}
	}
	if verb == "checkout" || verb == "switch" || verb == "reset" {
		if destination := acdCheckoutDestination(verb, rest); destination != "" {
			resolved := read.RunGit(repo, "rev-parse", "--verify", "--end-of-options", destination+"^{commit}")
			if resolved.Success {
				if err := verifyACDRevision(&read, repo, strings.TrimSpace(resolved.Stdout)); err != nil {
					return args, noop, fmt.Errorf("%s", acdPairMessage)
				}
			}
		}
	}
	// Non-repository operations retain Git's existing error behavior.
	original := read.RunGit(repo, "rev-parse", "--path-format=absolute", "--git-path", "hooks")
	if !original.Success {
		return args, noop, nil
	}
	originalPath := strings.TrimSpace(original.Stdout)
	dir, err := os.MkdirTemp("", "iofabrik-acd-hooks-")
	if err != nil {
		return args, noop, err
	}
	cleanup := func() { _ = os.RemoveAll(dir) }
	// A system Git fallback must support the hook contract too. Probe before
	// mutation: old Git versions can silently ignore reference-transaction.
	probe := read.RunGit(repo, "-c", "core.hooksPath="+filepath.ToSlash(dir), "hook", "run", "--ignore-missing", "--to-stdin="+os.DevNull, "reference-transaction", "--", "prepared")
	if !probe.Success {
		cleanup()
		return args, noop, fmt.Errorf("The supporting Git tools cannot verify paired saves. Update the supporting tools, then try again.")
	}
	exe, err := os.Executable()
	if err != nil {
		cleanup()
		return args, noop, err
	}
	hooks := map[string]bool{"reference-transaction": true, "pre-push": true}
	entries, err := os.ReadDir(originalPath)
	// A regular file (commonly /dev/null) is a valid way to disable user hooks.
	if info, statErr := os.Stat(originalPath); statErr == nil && !info.IsDir() {
		entries, err = nil, nil
	}
	if err != nil && !os.IsNotExist(err) {
		cleanup()
		return args, noop, err
	}
	for _, entry := range entries {
		if !entry.IsDir() && !strings.HasSuffix(entry.Name(), ".sample") {
			hooks[entry.Name()] = true
		}
	}
	contextPath := ""
	if r.acdSave != nil {
		contextPath = filepath.Join(dir, "save-context.json")
		data, err := json.Marshal(r.acdSave)
		if err != nil {
			cleanup()
			return args, noop, err
		}
		if err := os.WriteFile(contextPath, data, 0600); err != nil {
			cleanup()
			return args, noop, err
		}
	}
	quote := func(s string) string { return "'" + strings.ReplaceAll(filepath.ToSlash(s), "'", "'\"'\"'") + "'" }
	for hook := range hooks {
		if strings.ContainsAny(hook, "/\\\r\n") {
			cleanup()
			return args, noop, fmt.Errorf("invalid hook name")
		}
		script := "#!/bin/sh\nexec " + quote(exe) + " --ldsdk-hook " + quote(originalPath) + " " + quote(hook) + " " + quote(contextPath) + " \"$@\"\n"
		if err := os.WriteFile(filepath.Join(dir, hook), []byte(script), 0700); err != nil {
			cleanup()
			return args, noop, err
		}
	}
	// Put the override after existing global options, never after the verb.
	position := len(args) - len(rest) - 1
	prepared := append([]string{}, args[:position]...)
	prepared = append(prepared, "-c", "core.hooksPath="+filepath.ToSlash(dir))
	prepared = append(prepared, args[position:]...)
	return prepared, cleanup, nil
}

func acdCheckoutDestination(verb string, args []string) string {
	for _, arg := range args {
		if arg == "--" {
			return ""
		}
	}
	destination := "HEAD"
	for i := 0; i < len(args); i++ {
		switch args[i] {
		case "-b", "-B", "-c", "-C":
			i++
		case "--orphan":
			return ""
		default:
			if !strings.HasPrefix(args[i], "-") {
				destination = args[i]
			}
		}
	}
	return destination
}

// RunLDSDKCommand supplies an SDK-free CLI and the app's scoped hook dispatcher.
// It runs before GUI startup; invoking verification never enables licensed app features.
func RunLDSDKCommand(args []string, stdin io.Reader, stdout, stderr io.Writer) (bool, int) {
	if len(args) == 0 || args[0] != "--ldsdk-verify" && args[0] != "--ldsdk-hook" {
		return false, 0
	}
	fail := func(err error) (bool, int) {
		if args[0] == "--ldsdk-hook" {
			fmt.Fprint(stderr, "IOFABRIK_ACD_GATE: ")
		}
		fmt.Fprintln(stderr, err)
		return true, 1
	}
	runner := NewCommandRunner()
	disabled := false
	runner.ldsdkEnabled = &disabled
	runner.previewOwner = true
	repo, err := os.Getwd()
	if err != nil {
		return fail(err)
	}
	if args[0] == "--ldsdk-hook" {
		if len(args) < 4 {
			return fail(fmt.Errorf("invalid LDSDK hook arguments"))
		}
		original, hook := args[1], args[2]
		var saveContext *acdSaveContext
		if args[3] != "" {
			data, err := os.ReadFile(args[3])
			if err != nil {
				return fail(err)
			}
			if err := json.Unmarshal(data, &saveContext); err != nil {
				return fail(err)
			}
		}
		var input []byte
		if hook == "reference-transaction" || hook == "pre-push" || hook == "post-rewrite" || hook == "pre-receive" || hook == "post-receive" {
			input, err = io.ReadAll(io.LimitReader(stdin, (8<<20)+1))
			if err != nil {
				return fail(err)
			}
			if len(input) > 8<<20 {
				return fail(fmt.Errorf("hook input exceeds the supported size"))
			}
		}
		delegated := []string{"-c", "core.hooksPath=" + original, "hook", "run", "--ignore-missing"}
		if len(input) > 0 {
			file, err := os.CreateTemp("", "iofabrik-hook-input-")
			if err != nil {
				return fail(err)
			}
			defer os.Remove(file.Name())
			_, err = file.Write(input)
			closeErr := file.Close()
			if err != nil {
				return fail(err)
			}
			if closeErr != nil {
				return fail(closeErr)
			}
			delegated = append(delegated, "--to-stdin="+file.Name())
		}
		delegated = append(delegated, hook)
		if len(args) > 4 {
			delegated = append(delegated, "--")
			delegated = append(delegated, args[4:]...)
		}
		// LFS uploads run in pre-push. Preserve the app's five-minute network
		// operation allowance instead of imposing the ordinary query timeout.
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
		result := runner.RunWithContextAndStdin(ctx, repo, string(input), GitPath(), delegated...)
		cancel()
		fmt.Fprint(stdout, result.Stdout)
		fmt.Fprint(stderr, result.Stderr)
		if !result.Success {
			return true, 1
		}
		if hook == "reference-transaction" && (len(args) != 5 || args[4] != "prepared") {
			return true, 0
		}
		if hook != "reference-transaction" && hook != "pre-push" {
			return true, 0
		}
		for _, line := range strings.Split(strings.TrimSpace(string(input)), "\n") {
			if line == "" {
				continue
			}
			fields := strings.Fields(line)
			var oid, parent, ref string
			if hook == "reference-transaction" {
				if len(fields) != 3 {
					return fail(fmt.Errorf("invalid reference transaction"))
				}
				parent, oid, ref = fields[0], fields[1], fields[2]
				if ref != "HEAD" && !strings.HasPrefix(ref, "refs/heads/") {
					continue
				}
			} else {
				if len(fields) != 4 {
					return fail(fmt.Errorf("invalid push update"))
				}
				ref, oid = fields[0], fields[1]
			}
			// Git also reports symbolic-reference updates as ref:<target>.
			// Resolve the target, rather than treating the marker as an OID.
			for _, value := range []*string{&oid, &parent} {
				if strings.HasPrefix(*value, "ref:") {
					resolved := runner.RunGit(repo, "rev-parse", "--verify", "--end-of-options", strings.TrimPrefix(*value, "ref:")+"^{commit}")
					if !resolved.Success {
						// HEAD can point at an unborn branch: there is no destination
						// snapshot to validate until its first commit.
						missing := runner.RunGit(repo, "show-ref", "--verify", "--quiet", strings.TrimPrefix(*value, "ref:"))
						if ref == "HEAD" && missing.ExitCode == 1 {
							*value = "0"
							continue
						}
						return fail(fmt.Errorf("%s: destination snapshot is unavailable", ref))
					}
					*value = strings.TrimSpace(resolved.Stdout)
				}
			}
			if strings.Trim(oid, "0") == "" {
				continue
			}
			if saveContext != nil && hook == "reference-transaction" {
				if ref != "HEAD" && ref != saveContext.Ref || strings.Trim(parent, "0") != "" && parent != saveContext.Base || strings.Trim(parent, "0") == "" && saveContext.Base != "" {
					return fail(fmt.Errorf("the project branch changed during Save; refresh and try again"))
				}
				var changed CommandResult
				if saveContext.Base == "" {
					changed = runner.RunGit(repo, "ls-tree", "-r", "--name-only", "-z", oid)
				} else {
					changed = runner.RunGit(repo, "diff-tree", "-r", "--no-renames", "--name-only", "-z", saveContext.Base, oid)
				}
				if !changed.Success {
					return fail(fmt.Errorf("cannot check final Save selection"))
				}
				for _, p := range strings.Split(changed.Stdout, "\x00") {
					if p != "" && !saveContext.Paths[p] {
						return fail(fmt.Errorf("%s: a hook changed an unselected file", p))
					}
				}
				if err := verifyACDLocalPayloads(runner, repo, oid); err != nil {
					return fail(err)
				}
			}
			var parents []string
			if parent != "" && strings.Trim(parent, "0") != "" {
				parents = append(parents, parent)
			}
			if err := verifyACDRevision(runner, repo, oid, parents...); err != nil {
				return fail(fmt.Errorf("%s: %w", ref, err))
			}
		}
		return true, 0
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
