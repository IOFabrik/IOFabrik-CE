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

// The final commit must use the captured branch/parent and selected paths,
// including after user hooks have run. No file format affects this check.
type saveSelection struct {
	Ref         string
	Base        string
	Paths       map[string]bool
	MergeTree   string
	MergeParent string
}

// A regular merge has two parents. A squash or restore has only the original tip.
func (s *saveSelection) matchesCommit(runner *CommandRunner, repo, oid string) bool {
	want := s.MergeTree + " " + s.Base
	if s.MergeParent != "" {
		want += " " + s.MergeParent
	}
	commit := runner.RunGit(repo, "--no-replace-objects", "log", "-1", "--no-show-signature", "--format=%T %P", oid, "--")
	return commit.Success && strings.TrimSpace(commit.Stdout) == want
}

func (r *CommandRunner) prepareSaveSelection(repo string, args []string) ([]string, func(), error) {
	noop := func() {}
	verb, rest := gitVerb(args)
	// Git launches the commit internally when finishing a conflicted restore.
	continueRestore := verb == "revert" && len(rest) == 1 && rest[0] == "--continue"
	if r.saveSelection == nil || verb != "commit" && !continueRestore {
		return args, noop, nil
	}
	read := *r
	read.saveSelection = nil
	read.previewOwner = true
	original := read.RunGit(repo, "rev-parse", "--path-format=absolute", "--git-path", "hooks")
	if !original.Success {
		return args, noop, fmt.Errorf("The selected files could not be protected. Refresh the project and try saving again.")
	}
	originalPath := strings.TrimSpace(original.Stdout)
	dir, err := os.MkdirTemp("", "iofabrik-save-hooks-")
	if err != nil {
		return args, noop, err
	}
	cleanup := func() { _ = os.RemoveAll(dir) }
	// Old Git can silently ignore reference-transaction. Refuse before Save
	// rather than losing the selected-file transaction guarantee.
	probe := read.RunGit(repo, "-c", "core.hooksPath="+filepath.ToSlash(dir), "hook", "run", "--ignore-missing", "--to-stdin="+os.DevNull, "reference-transaction", "--", "prepared")
	if !probe.Success {
		cleanup()
		return args, noop, fmt.Errorf("The supporting tools cannot protect the selected files during Save. Update the supporting tools, then try again.")
	}
	exe, err := os.Executable()
	if err != nil {
		cleanup()
		return args, noop, err
	}
	hooks := map[string]bool{"reference-transaction": true}
	entries, err := os.ReadDir(originalPath)
	if info, statErr := os.Stat(originalPath); statErr == nil && !info.IsDir() {
		entries, err = nil, nil // A regular file can deliberately disable user hooks.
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
	contextPath := filepath.Join(dir, "selection.json")
	data, err := json.Marshal(r.saveSelection)
	if err == nil {
		err = os.WriteFile(contextPath, data, 0600)
	}
	if err != nil {
		cleanup()
		return args, noop, err
	}
	quote := func(s string) string { return "'" + strings.ReplaceAll(filepath.ToSlash(s), "'", "'\"'\"'") + "'" }
	for hook := range hooks {
		if strings.ContainsAny(hook, "/\\\r\n") {
			cleanup()
			return args, noop, fmt.Errorf("invalid hook name")
		}
		script := "#!/bin/sh\nexec " + quote(exe) + " --save-hook " + quote(originalPath) + " " + quote(hook) + " " + quote(contextPath) + " \"$@\"\n"
		if err := os.WriteFile(filepath.Join(dir, hook), []byte(script), 0700); err != nil {
			cleanup()
			return args, noop, err
		}
	}
	position := len(args) - len(rest) - 1
	prepared := append([]string{}, args[:position]...)
	prepared = append(prepared, "-c", "core.hooksPath="+filepath.ToSlash(dir))
	prepared = append(prepared, args[position:]...)
	return prepared, cleanup, nil
}

// RunSaveHookCommand delegates installed hooks unchanged and protects only the
// selected Save transaction. It runs before the desktop application starts.
func RunSaveHookCommand(args []string, stdin io.Reader, stdout, stderr io.Writer) (bool, int) {
	if len(args) == 0 || args[0] != "--save-hook" {
		return false, 0
	}
	fail := func(err error) (bool, int) { fmt.Fprintln(stderr, err); return true, 1 }
	if len(args) < 4 {
		return fail(fmt.Errorf("invalid Save hook arguments"))
	}
	original, hook := args[1], args[2]
	data, err := os.ReadFile(args[3])
	if err != nil {
		return fail(err)
	}
	var selection saveSelection
	if err := json.Unmarshal(data, &selection); err != nil {
		return fail(err)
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
	repo, err := os.Getwd()
	if err != nil {
		return fail(err)
	}
	runner := NewCommandRunner()
	runner.previewOwner = true
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	result := runner.RunWithContextAndStdin(ctx, repo, string(input), GitPath(), delegated...)
	fmt.Fprint(stdout, result.Stdout)
	fmt.Fprint(stderr, result.Stderr)
	if !result.Success {
		return true, 1
	}
	if hook != "reference-transaction" || len(args) != 5 || args[4] != "prepared" {
		return true, 0
	}
	branch := runner.RunGit(repo, "symbolic-ref", "-q", "HEAD")
	if !branch.Success || strings.TrimSpace(branch.Stdout) != selection.Ref {
		return fail(fmt.Errorf("The project branch changed while saving. Refresh the project and try again."))
	}
	for _, line := range strings.Split(strings.TrimSpace(string(input)), "\n") {
		if line == "" {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) != 3 {
			return fail(fmt.Errorf("invalid Save reference transaction"))
		}
		parent, oid, ref := fields[0], fields[1], fields[2]
		if ref != "HEAD" && !strings.HasPrefix(ref, "refs/heads/") {
			continue
		}
		if ref != "HEAD" && ref != selection.Ref || parent != selection.Base && !(strings.Trim(parent, "0") == "" && selection.Base == "") || strings.HasPrefix(oid, "ref:") || strings.Trim(oid, "0") == "" {
			return fail(fmt.Errorf("The project branch changed while saving. Refresh the project and try again."))
		}
		if selection.MergeTree != "" {
			// Hooks run before Git prepares the reference transaction. The
			// candidate must still be the exact merge the user reviewed.
			if !selection.matchesCommit(runner, repo, oid) {
				return fail(fmt.Errorf("The merge changed while saving. Check your files and reopen the review."))
			}
			continue
		}
		var changed CommandResult
		if selection.Base == "" {
			changed = runner.RunGit(repo, "ls-tree", "-r", "--name-only", "-z", oid)
		} else {
			changed = runner.RunGit(repo, "diff-tree", "-r", "--no-renames", "--name-only", "-z", selection.Base, oid)
		}
		if !changed.Success {
			return fail(fmt.Errorf("The selected files could not be checked. Refresh the project and try saving again."))
		}
		for _, path := range strings.Split(changed.Stdout, "\x00") {
			if path != "" && !selection.Paths[path] {
				return fail(fmt.Errorf("A save hook changed an unselected file. Select it before saving again."))
			}
		}
	}
	return true, 0
}
