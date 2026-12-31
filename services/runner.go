package services

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

// CommandResult holds the output and status of a command execution
type CommandResult struct {
	Stdout   string `json:"stdout"`
	Stderr   string `json:"stderr"`
	ExitCode int    `json:"exitCode"`
	Success  bool   `json:"success"`
	Error    string `json:"error,omitempty"`
}

// CommandRunner executes shell commands with working directory support
type CommandRunner struct {
	Timeout           time.Duration
	credentials       *gitCredentialProfile
	syncTransport     *syncTarget
	previewOwner      bool
	projectWrite      projectWriteGuard
	reserved          string // The project whose write and preview leases this operation already holds.
	reviewStorage     bool   // Private Change Request refs and content-addressed LFS objects only.
	saveSelection     *saveSelection
	indexFile         string // Operation-local alternate index; never changes process environment.
	reviewIndex       bool   // A scratch review index must never invoke project hooks.
	localRead         bool
	exactObjects      bool // Pin stored objects without replacement refs or working-tree conversions.
	readView          *comparisonReadView
	readPolicy        *comparisonReadPolicy
	readCustomFilters map[string]bool
}

const defaultCommandTimeout = 30 * time.Second

// NewCommandRunner creates a new CommandRunner with default timeout
func NewCommandRunner() *CommandRunner {
	return &CommandRunner{
		Timeout: defaultCommandTimeout,
	}
}

// timeout replaces the default limit for a Git command that writes the index.
// Such a command can work on every file of a large project, and stopping it
// halfway leaves the project partly changed. A limit set by the caller stays.
func (r *CommandRunner) timeout(name string, args []string) time.Duration {
	if r.Timeout == defaultCommandTimeout && (name == GitPath() || name == "git") && (writesIndex(args) || handlesWholeProject(args)) {
		return integrationGitTimeout
	}
	return r.Timeout
}

// handlesWholeProject reports commands that download large files or read every
// saved version. Their time depends on the size of the project.
func handlesWholeProject(args []string) bool {
	switch verb, rest := gitVerb(args); verb {
	case "fsck", "gc", "prune", "repack", "commit-graph":
		return true
	case "lfs":
		return len(rest) > 0 && (rest[0] == "fetch" || rest[0] == "pull")
	}
	return false
}

// writesIndex reports whether Git holds index.lock while this command works.
func writesIndex(args []string) bool {
	switch verb, _ := gitVerb(args); verb {
	case "add", "checkout", "commit", "merge", "mv", "read-tree", "reset", "restore", "rm", "stash", "update-index":
		return true
	}
	return false
}

// Only transport commands inherit the address the user confirmed. Retain
// the remote name for pre-push hooks and Git LFS. Keep the URL out of argv.
func (r *CommandRunner) forSyncTarget(target syncTarget) *CommandRunner {
	if target.address == "" {
		return r
	}
	bound := *r
	bound.syncTransport = &target
	return &bound
}

func (r *CommandRunner) forReviewIndex(dir string) *CommandRunner {
	draft := *r
	draft.indexFile = filepath.Join(dir, "index")
	draft.reviewIndex = true
	return &draft
}

// runWithStderr streams a long-lived command's stderr to its caller. It waits
// exactly once, including after cancellation, and bounds waits on inherited
// pipes. The caller owns output parsing and redacted diagnostic logging.
func (r *CommandRunner) runWithStderr(ctx context.Context, stderr io.Writer, name string, args ...string) CommandResult {
	return r.runWithWriters(ctx, "", io.Discard, stderr, name, args...)
}

func (r *CommandRunner) prepare(ctx context.Context, workDir, name string, args []string) (*exec.Cmd, func()) {
	cleanup := func() {}
	filtering := comparisonFilteringCommand(args)
	var selectionErr error
	if name == GitPath() || name == "git" {
		args, cleanup, selectionErr = r.prepareSaveSelection(workDir, args)
		if r.reviewIndex {
			// Git runs post-index-change even when only GIT_INDEX_FILE changes.
			args = append([]string{"-c", "core.hooksPath=" + filepath.ToSlash(filepath.Dir(r.indexFile))}, args...)
		}
	}
	if r.credentials != nil && (name == GitPath() || name == "git") {
		args = r.credentials.gitArgs(args)
	}
	cmd := exec.CommandContext(ctx, name, args...)
	// Hooks and transports can inherit output pipes. A cancelled command must
	// not keep the caller waiting indefinitely for a descendant to close them.
	cmd.WaitDelay = 2 * time.Second
	if selectionErr != nil {
		cmd.Err = selectionErr
	}
	cmd.Dir = workDir
	cmd.SysProcAttr = hideWindowAttr()
	if name == GitPath() || name == "git" {
		cmd.SysProcAttr = gitWindowAttr()
		r.cancelGitProcessTree(cmd)
	}
	cmd.Env = buildCommandEnv(name)
	if r.credentials != nil && r.credentials.usable && (name == GitPath() || name == "git") {
		// Git and Git LFS transport tracing can log credentials.
		for _, key := range []string{"GIT_TRACE_CURL", "GIT_CURL_VERBOSE", "GIT_TRACE", "GIT_TRANSFER_TRACE"} {
			cmd.Env = removeEnvCaseInsensitive(cmd.Env, key)
		}
		cmd.Env = setEnvCaseInsensitive(cmd.Env, "GIT_TRACE_REDACT", "1")
	}
	if target := r.syncTransport; target != nil && (name == GitPath() || name == "git") {
		cmd.Env = target.transportEnv(cmd.Env)
	}
	if r.reviewStorage && (name == GitPath() || name == "git") {
		cmd.Env = setEnvCaseInsensitive(cmd.Env, "IOFABRIK_REVIEW_REMOTE", "origin")
	}
	if r.localRead && (name == GitPath() || name == "git") {
		// Older supported Git versions ignore GIT_NO_LAZY_FETCH. The empty
		// transport allow-list also denies their implicit promisor transfers.
		cmd.Env = setEnvCaseInsensitive(cmd.Env, "GIT_NO_LAZY_FETCH", "1")
		cmd.Env = setEnvCaseInsensitive(cmd.Env, "GIT_ALLOW_PROTOCOL", "")
	}
	if r.indexFile != "" && (name == GitPath() || name == "git") {
		cmd.Env = setEnvCaseInsensitive(cmd.Env, "GIT_INDEX_FILE", r.indexFile)
	}
	// Read-only queries must not refresh the index while a preview context is
	// being captured. Required Git mutation locks remain enabled.
	if r.previewOwner || name == GitPath() || name == "git" {
		cmd.Env = setEnvCaseInsensitive(cmd.Env, "GIT_OPTIONAL_LOCKS", "0")
	}
	if r.previewOwner && runtime.GOOS == "windows" {
		// The SDK and its authentication adapter share the Windows user's
		// native profile. A launcher may redirect the app's UI settings, but
		// must not redirect the SDK's profile/cache with them.
		if state := platformPreviewStateDirectory(); state != "" {
			cmd.Env = setEnvCaseInsensitive(cmd.Env, "LOCALAPPDATA", filepath.Dir(filepath.Dir(state)))
		}
	}
	if r.readView != nil && (name == GitPath() || name == "git") && filtering {
		cmd.Env = r.readView.environment(cmd.Env)
	}
	if r.exactObjects && (name == GitPath() || name == "git") {
		cmd.Env = setEnvCaseInsensitive(cmd.Env, "GIT_NO_REPLACE_OBJECTS", "1")
		cmd.Env = removeEnvCaseInsensitive(cmd.Env, "GIT_ATTR_SOURCE")
		cmd.Env = setEnvCaseInsensitive(cmd.Env, "GIT_ATTR_NOSYSTEM", "1")
		cmd.Env = removeEnvCaseInsensitive(cmd.Env, "GIT_GRAFT_FILE")
	}
	return cmd, cleanup
}

// runWithWriters keeps caller-owned parsing and logging, and bounds waits on
// inherited pipes after cancellation. The supplied context owns the timeout.
func (r *CommandRunner) runWithWriters(ctx context.Context, workDir string, stdout, stderr io.Writer, name string, args ...string) CommandResult {
	return r.runWithInput(ctx, workDir, nil, stdout, stderr, name, args...)
}

func (r *CommandRunner) runWithInput(ctx context.Context, workDir string, stdin io.Reader, stdout, stderr io.Writer, name string, args ...string) CommandResult {
	release, guardErr := r.previewCommandLease(workDir, name, args)
	if guardErr != nil {
		return CommandResult{ExitCode: -1, Error: guardErr.Error(), Stderr: guardErr.Error()}
	}
	defer release()
	cmd, cleanup := r.prepare(ctx, workDir, name, args)
	defer cleanup()
	cmd.Stdout = stdout
	cmd.Stderr = stderr
	cmd.Stdin = stdin
	err := cmd.Run()
	result := CommandResult{Success: err == nil}
	if err != nil {
		result.Error = err.Error()
		if ctx.Err() != nil {
			result.Error = ctx.Err().Error()
		}
		result.ExitCode = -1
		if exitErr, ok := err.(*exec.ExitError); ok {
			result.ExitCode = exitErr.ExitCode()
		}
	}
	return result
}

// Run executes a command in the specified working directory
func (r *CommandRunner) Run(workDir string, name string, args ...string) CommandResult {
	ctx, cancel := context.WithTimeout(context.Background(), r.timeout(name, args))
	defer cancel()

	return r.RunWithContext(ctx, workDir, name, args...)
}

// RunWithContext executes a command with a custom context
func (r *CommandRunner) RunWithContext(ctx context.Context, workDir string, name string, args ...string) CommandResult {
	release, guardErr := r.previewCommandLease(workDir, name, args)
	if guardErr != nil {
		return CommandResult{ExitCode: -1, Error: guardErr.Error(), Stderr: guardErr.Error()}
	}
	defer release()
	logger := GetDebugLogger()
	start := time.Now()

	var stdout, stderr bytes.Buffer
	cmd, cleanup := r.prepare(ctx, workDir, name, args)
	defer cleanup()
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	err := cmd.Run()

	result := CommandResult{
		Stdout:   stdout.String(),
		Stderr:   stderr.String(),
		ExitCode: 0,
		Success:  true,
	}

	if err != nil {
		result.Success = false
		result.Error = err.Error()
		if ctx.Err() != nil {
			result.Error = ctx.Err().Error()
		}

		// Extract exit code if available
		if exitErr, ok := err.(*exec.ExitError); ok {
			result.ExitCode = exitErr.ExitCode()
		} else {
			result.ExitCode = -1
		}
	}

	// Debug logging
	if logger.IsEnabled() {
		duration := time.Since(start).Milliseconds()
		level := LogLevelInfo
		if !result.Success {
			level = LogLevelError
		}
		logger.Log(level, LogCategoryCommand, "CommandRunner.Run",
			fmt.Sprintf("%s %s → exit %d (%dms)", name, strings.Join(args, " "), result.ExitCode, duration),
			LogDetails{
				Command:  name,
				Args:     args,
				WorkDir:  workDir,
				ExitCode: result.ExitCode,
				Stdout:   truncate(result.Stdout, maxFieldLen),
				Stderr:   truncate(result.Stderr, maxFieldLen),
				Error:    result.Error,
			},
			duration,
		)
	}

	return result
}

// RunGit is a convenience method for running git commands.
// Uses the resolved git binary when available, otherwise falls back to PATH.
func (r *CommandRunner) RunGit(repoPath string, args ...string) CommandResult {
	return r.Run(repoPath, GitPath(), args...)
}

// RunGitRaw executes a git command and returns raw stdout bytes.
// Use for binary content (images, etc.) where string conversion corrupts data.
// Returns the raw bytes and any error encountered.
func (r *CommandRunner) RunGitRaw(repoPath string, args ...string) ([]byte, error) {
	release, guardErr := r.previewCommandLease(repoPath, GitPath(), args)
	if guardErr != nil {
		return nil, guardErr
	}
	defer release()
	logger := GetDebugLogger()
	start := time.Now()

	ctx, cancel := context.WithTimeout(context.Background(), r.Timeout)
	defer cancel()

	var stdout bytes.Buffer
	var stderr bytes.Buffer
	cmd, cleanup := r.prepare(ctx, repoPath, GitPath(), args)
	defer cleanup()
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	err := cmd.Run()

	// Debug logging
	if logger.IsEnabled() {
		duration := time.Since(start).Milliseconds()
		level := LogLevelInfo
		exitCode := 0
		errStr := ""
		if err != nil {
			level = LogLevelError
			exitCode = -1
			errStr = err.Error()
		}
		logger.Log(level, LogCategoryCommand, "CommandRunner.RunGitRaw",
			fmt.Sprintf("git %s → exit %d (%dms)", strings.Join(args, " "), exitCode, duration),
			LogDetails{
				Command:  "git",
				Args:     args,
				WorkDir:  repoPath,
				ExitCode: exitCode,
				Stdout:   fmt.Sprintf("[%d bytes raw]", stdout.Len()),
				Stderr:   truncate(stderr.String(), maxFieldLen),
				Error:    errStr,
			},
			duration,
		)
	}

	if err != nil {
		errMsg := stderr.String()
		if errMsg == "" {
			errMsg = err.Error()
		}
		return nil, fmt.Errorf("git %v failed: %s", args, errMsg)
	}

	return stdout.Bytes(), nil
}

// RunGitWithStdin runs a git command with stdin input.
// Uses the resolved git binary when available, otherwise falls back to PATH.
func (r *CommandRunner) RunGitWithStdin(repoPath string, stdinInput string, args ...string) CommandResult {
	return r.RunWithStdin(repoPath, stdinInput, GitPath(), args...)
}

// MustRunGit runs a git command and returns an error if it fails
func (r *CommandRunner) MustRunGit(repoPath string, args ...string) (string, error) {
	result := r.RunGit(repoPath, args...)
	if !result.Success {
		errMsg := result.Stderr
		if errMsg == "" {
			errMsg = result.Error
		}
		return "", fmt.Errorf("git %v failed: %s", args, errMsg)
	}
	return result.Stdout, nil
}

// RunWithStdin executes a command with provided stdin input
func (r *CommandRunner) RunWithStdin(workDir string, stdinInput string, name string, args ...string) CommandResult {
	ctx, cancel := context.WithTimeout(context.Background(), r.timeout(name, args))
	defer cancel()

	return r.RunWithContextAndStdin(ctx, workDir, stdinInput, name, args...)
}

// RunWithContextAndStdin executes a command with a custom context and stdin input
func (r *CommandRunner) RunWithContextAndStdin(ctx context.Context, workDir string, stdinInput string, name string, args ...string) CommandResult {
	release, guardErr := r.previewCommandLease(workDir, name, args)
	if guardErr != nil {
		return CommandResult{ExitCode: -1, Error: guardErr.Error(), Stderr: guardErr.Error()}
	}
	defer release()
	logger := GetDebugLogger()
	start := time.Now()

	var stdout, stderr bytes.Buffer
	cmd, cleanup := r.prepare(ctx, workDir, name, args)
	defer cleanup()
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	cmd.Stdin = bytes.NewBufferString(stdinInput)

	err := cmd.Run()

	result := CommandResult{
		Stdout:   stdout.String(),
		Stderr:   stderr.String(),
		ExitCode: 0,
		Success:  true,
	}

	if err != nil {
		result.Success = false
		result.Error = err.Error()
		if ctx.Err() != nil {
			result.Error = ctx.Err().Error()
		}

		// Extract exit code if available
		if exitErr, ok := err.(*exec.ExitError); ok {
			result.ExitCode = exitErr.ExitCode()
		} else {
			result.ExitCode = -1
		}
	}

	// Debug logging
	if logger.IsEnabled() {
		duration := time.Since(start).Milliseconds()
		level := LogLevelInfo
		if !result.Success {
			level = LogLevelError
		}
		logger.Log(level, LogCategoryCommand, "CommandRunner.RunWithStdin",
			fmt.Sprintf("%s %s → exit %d (%dms)", name, strings.Join(args, " "), result.ExitCode, duration),
			LogDetails{
				Command:  name,
				Args:     args,
				WorkDir:  workDir,
				ExitCode: result.ExitCode,
				Stdout:   truncate(result.Stdout, maxFieldLen),
				Stderr:   truncate(result.Stderr, maxFieldLen),
				Error:    result.Error,
			},
			duration,
		)
	}

	return result
}

func buildCommandEnv(commandPath string) []string {
	env := os.Environ()
	if runtime.GOOS != "windows" {
		return env
	}

	// GUI app child processes can inherit IDE/shell askpass variables that point
	// to scripts unavailable in our packaged Windows runtime (for example, bash-
	// based prompt scripts referencing /dev/tty). Remove those to prevent cryptic
	// auth failures such as "failed to execute prompt script".
	env = normalizeWindowsPromptEnv(env)

	prependDirs := make([]string, 0, 6)
	seen := map[string]struct{}{}

	addDir := func(dir string) {
		dir = strings.TrimSpace(dir)
		if dir == "" {
			return
		}
		key := strings.ToLower(dir)
		if _, exists := seen[key]; exists {
			return
		}
		if info, err := os.Stat(dir); err == nil && info.IsDir() {
			seen[key] = struct{}{}
			prependDirs = append(prependDirs, dir)
		}
	}

	// Keep the command's own directory at the front when available.
	if filepath.IsAbs(commandPath) {
		addDir(filepath.Dir(commandPath))
	}

	// Always prioritize managed user-level portable tool directories.
	for _, dir := range localManagedPathPrepends() {
		addDir(dir)
	}

	// Ensure tools such as Git LFS can find the resolved Git executable.
	gitPath := GitPath()
	if filepath.IsAbs(gitPath) {
		gitDir := filepath.Dir(gitPath)
		addDir(gitDir)

		// Typical bundled layout:
		//   <install>/git/cmd/git.exe
		//   <install>/git/mingw64/bin/git.exe and *.dll
		if strings.EqualFold(filepath.Base(gitDir), "cmd") || strings.EqualFold(filepath.Base(gitDir), "bin") {
			gitRoot := filepath.Dir(gitDir)
			if isGitSystemDir(gitRoot) {
				gitRoot = filepath.Dir(gitRoot)
			}
			for _, system := range gitSystemDirs {
				addDir(filepath.Join(gitRoot, system, "bin"))
			}
			addDir(filepath.Join(gitRoot, "usr", "bin"))
		}
	}

	lfsPath := LfsPath()
	if filepath.IsAbs(lfsPath) {
		addDir(filepath.Dir(lfsPath))
	}

	if len(prependDirs) == 0 {
		return env
	}

	pathKey := "Path"
	pathValue := ""
	pathIdx := -1
	for i, kv := range env {
		if idx := strings.IndexByte(kv, '='); idx > 0 {
			key := kv[:idx]
			if strings.EqualFold(key, "Path") {
				pathKey = key
				pathValue = kv[idx+1:]
				pathIdx = i
				break
			}
		}
	}

	newPath := strings.Join(prependDirs, ";")
	if strings.TrimSpace(pathValue) != "" {
		newPath += ";" + pathValue
	}

	newEntry := pathKey + "=" + newPath
	if pathIdx >= 0 {
		env[pathIdx] = newEntry
	} else {
		env = append(env, newEntry)
	}

	return env
}

func normalizeWindowsPromptEnv(env []string) []string {
	for _, key := range []string{
		"GIT_ASKPASS",
		"SSH_ASKPASS",
		"VSCODE_GIT_ASKPASS_MAIN",
		"VSCODE_GIT_ASKPASS_NODE",
		"VSCODE_GIT_ASKPASS_EXTRA_ARGS",
	} {
		env = removeEnvCaseInsensitive(env, key)
	}

	// Force non-interactive credential behavior for background CLI calls.
	env = setEnvCaseInsensitive(env, "GIT_TERMINAL_PROMPT", "0")
	env = setEnvCaseInsensitive(env, "GCM_INTERACTIVE", "never")
	env = setEnvCaseInsensitive(env, "GIT_SSH_COMMAND", "ssh -o BatchMode=yes")

	return env
}

func removeEnvCaseInsensitive(env []string, key string) []string {
	filtered := env[:0]
	for _, kv := range env {
		idx := strings.IndexByte(kv, '=')
		if idx <= 0 {
			filtered = append(filtered, kv)
			continue
		}
		k := kv[:idx]
		if strings.EqualFold(k, key) {
			continue
		}
		filtered = append(filtered, kv)
	}
	return filtered
}

func setEnvCaseInsensitive(env []string, key string, value string) []string {
	entry := key + "=" + value
	for i, kv := range env {
		idx := strings.IndexByte(kv, '=')
		if idx <= 0 {
			continue
		}
		k := kv[:idx]
		if strings.EqualFold(k, key) {
			env[i] = k + "=" + value
			return env
		}
	}
	return append(env, entry)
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
