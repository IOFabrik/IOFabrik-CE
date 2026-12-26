// Package services provides backend functionality for the IOFabrik application.
// This file contains the GitService which wraps git CLI operations.
package services

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Pre-compiled regular expressions for performance
var (
	// Matches git version string: "git version 2.39.0"
	gitVersionRegex = regexp.MustCompile(`git version (\d+)\.(\d+)\.?(\d*)`)
)

const localChangesCheckError = "The project state could not be checked. Refresh the project and try again."

// GitService provides git operations via CLI
type GitService struct {
	requestReviews      *changeRequestReviews
	fileWatcher         *FileWatcherService
	localLFSDependency  func(context.Context, string, string) error
	localLFSObjects     string // Known LFS storage of one capture. Empty asks Git.
	runner              *CommandRunner
	bus                 *RepoEventBus
	projectionUploads   *acdProjectionUploads
	comparisonTransfers *acdComparisonTransfers
	outOfDate           *outOfDateCheck
	reviewed            *reviewedMerge
}

// NewGitService creates a new GitService instance
func NewGitService() *GitService {
	return &GitService{
		requestReviews:      &changeRequestReviews{open: make(map[string]*changeRequestReview)},
		runner:              NewCommandRunner(),
		projectionUploads:   &acdProjectionUploads{pending: make(map[string]*acdProjectionUpload)},
		comparisonTransfers: &acdComparisonTransfers{pending: make(map[string]*acdComparisonTransfer)},
		outOfDate:           &outOfDateCheck{},
		reviewed:            &reviewedMerge{},
	}
}

func (g *GitService) forGitOperation() *GitService {
	operation := *g
	operation.runner = g.runner.forGitOperation()
	return &operation
}

// SetRepoEventBus wires the service to the repository event bus so state
// holders such as the file watcher can react to mutating operations.
func (g *GitService) SetRepoEventBus(bus *RepoEventBus) {
	g.bus = bus
}

// publishRepoMutation announces that an operation may have changed the
// repository's unmerged state. It is safe to call with no bus attached and is
// intended to be deferred, so it fires on success and failure alike.
func (g *GitService) publishRepoMutation(repoPath string, reason RepoMutationReason) {
	g.bus.Publish(RepoMutated{RepoPath: repoPath, Reason: reason})
}

// RepoInfo contains basic information about a git repository
type RepoInfo struct {
	Path     string `json:"path"`
	IsRepo   bool   `json:"isRepo"`
	Branch   string `json:"branch"`
	HasError bool   `json:"hasError"`
	Error    string `json:"error,omitempty"`
}

// DetectRepo checks if the given path is a git repository
func (g *GitService) DetectRepo(path string) (ri RepoInfo) {
	done := LogMethod("GitService.DetectRepo", map[string]interface{}{"path": path})
	defer func() { done(ri, nil) }()
	ri = RepoInfo{
		Path:   path,
		IsRepo: false,
	}

	// Check if path exists
	info, err := os.Stat(path)
	if err != nil {
		ri.HasError = true
		ri.Error = "Path does not exist"
		return
	}

	if !info.IsDir() {
		ri.HasError = true
		ri.Error = "Path is not a directory"
		return
	}

	// Check if .git folder exists (quick check)
	gitPath := filepath.Join(path, ".git")
	if _, err := os.Stat(gitPath); os.IsNotExist(err) {
		// .git doesn't exist - not a repo
		return
	}

	// Verify it's a valid git repo using git rev-parse
	cmdResult := g.runner.RunGit(path, "rev-parse", "--is-inside-work-tree")
	if !cmdResult.Success {
		ri.HasError = true
		ri.Error = "Not a valid git repository"
		return
	}

	ri.IsRepo = true

	// Get current branch
	branchResult := g.runner.RunGit(path, "branch", "--show-current")
	if branchResult.Success {
		ri.Branch = trimOutput(branchResult.Stdout)
	}

	return
}

// GetRemoteURL returns the URL of the preferred remote.
// Prefers origin when available, otherwise uses the first configured remote.
// Returns empty string when no remotes are configured.
func (g *GitService) GetRemoteURL(repoPath string) string {
	done := LogMethod("GitService.GetRemoteURL", map[string]interface{}{"repoPath": repoPath})
	defer func() { done(nil, nil) }()

	remote, ok := g.getPreferredRemote(repoPath)
	if !ok {
		return ""
	}

	result := g.runner.RunGit(repoPath, "remote", "get-url", remote)
	if !result.Success {
		return ""
	}
	return trimOutput(result.Stdout)
}

// RemoteBranch represents a branch advertised by the origin remote.
// Change Requests use this type exclusively rather than local remote-tracking refs.
type RemoteBranch struct {
	Name string `json:"name"`
	OID  string `json:"oid"`
}

// OriginRemoteURL returns origin's URL and never falls back to another remote.
func (g *GitService) OriginRemoteURL(repoPath string) (string, error) {
	result := g.runner.RunGit(repoPath, "remote", "get-url", "origin")
	if !result.Success {
		return "", fmt.Errorf("origin remote is not configured")
	}

	url := trimOutput(result.Stdout)
	if url == "" {
		return "", fmt.Errorf("origin remote is not configured")
	}
	return url, nil
}

// OriginRemoteBranches lists branches directly from origin. It intentionally
// does not use locally cached remote-tracking refs or a preferred-remote fallback.
func (g *GitService) OriginRemoteBranches(repoPath string) ([]RemoteBranch, error) {
	g = g.forGitOperation()
	if _, err := g.OriginRemoteURL(repoPath); err != nil {
		return nil, err
	}

	result := g.runner.RunGit(repoPath, "ls-remote", "--heads", "origin")
	if !result.Success {
		return nil, fmt.Errorf("failed to list origin branches: %s", getErrorMessage(result))
	}

	branches := make([]RemoteBranch, 0)
	for _, line := range strings.Split(strings.TrimSpace(result.Stdout), "\n") {
		fields := strings.Fields(line)
		if len(fields) != 2 || !strings.HasPrefix(fields[1], "refs/heads/") {
			continue
		}
		name := strings.TrimPrefix(fields[1], "refs/heads/")
		if name != "" {
			branches = append(branches, RemoteBranch{Name: name, OID: fields[0]})
		}
	}
	return branches, nil
}

// OriginTrackingUpstream verifies that branch tracks its same-named origin branch.
func (g *GitService) OriginTrackingUpstream(repoPath string, branch string) (upstream string, ok bool) {
	branch = strings.TrimSpace(branch)
	if branch == "" {
		return "", false
	}

	// getLocalBranchUpstream is refspec-robust (see resolveBranchUpstreamShort),
	// so published feature branches in single-branch clones resolve correctly.
	upstream = g.getLocalBranchUpstream(repoPath, branch)
	return upstream, upstream == "origin/"+branch
}

// InitRepo initializes a new Git repository at the given path.
// Creates the directory if it doesn't exist.
// Returns an error if the path is already a Git repository.
func (g *GitService) InitRepo(path string) (opResult OperationResult) {
	done := LogMethod("GitService.InitRepo", map[string]interface{}{"path": path})
	defer func() { done(opResult, nil) }()
	if path == "" {
		opResult = failedOp("Path is required")
		return
	}

	// Create directory if it doesn't exist
	if err := os.MkdirAll(path, 0755); err != nil {
		opResult = failedOp("Failed to create directory: " + err.Error())
		return
	}

	// Check if already a git repo
	existing := g.DetectRepo(path)
	if existing.IsRepo {
		opResult = failedOp("Directory is already a Git repository")
		return
	}

	// Prefer explicit main default branch when supported.
	result := g.runner.RunGit(path, "init", "-b", "main")
	if !result.Success {
		initErr := getErrorMessage(result)
		lowerInitErr := strings.ToLower(initErr)

		// Fallback for older Git versions that don't support -b/--initial-branch.
		if strings.Contains(lowerInitErr, "unknown switch") ||
			strings.Contains(lowerInitErr, "unknown option") ||
			strings.Contains(lowerInitErr, "unrecognized option") ||
			strings.Contains(lowerInitErr, "initial-branch") {
			legacyInitResult := g.runner.RunGit(path, "init")
			if !legacyInitResult.Success {
				opResult = failedOp("Failed to initialize repository: " + getErrorMessage(legacyInitResult))
				return
			}

			setHeadResult := g.runner.RunGit(path, "symbolic-ref", "HEAD", "refs/heads/main")
			if !setHeadResult.Success {
				opResult = failedOp("Failed to set default branch to main: " + getErrorMessage(setHeadResult))
				return
			}
		} else {
			opResult = failedOp("Failed to initialize repository: " + initErr)
			return
		}
	}

	// This is an explicit creation choice, including before the first Save.
	// Imported repositories never acquire a default from their branch name.
	settings := NewRepositorySettingsService()
	settings.runner = g.runner
	if recorded := settings.recordInitializedDefaultBranch(path, "main"); !recorded.Success {
		opResult = recorded
		return
	}
	opResult = successOp("Repository initialized successfully")
	return
}

// InitRepoWithLFS initializes a new Git repository with LFS enabled.
// Creates the directory if it doesn't exist, runs git init, then git lfs install.
func (g *GitService) InitRepoWithLFS(path string) OperationResult {
	// First initialize the git repo
	initResult := g.InitRepo(path)
	if !initResult.Success {
		return initResult
	}

	// Then initialize LFS
	lfsService := NewLFSService()
	lfsResult := lfsService.InitializeLFS(path)
	if !lfsResult.Success {
		// Git init succeeded but LFS failed - report partial success
		return OperationResult{
			Success: true,
			Message: "Repository initialized, but LFS setup failed: " + lfsResult.Error,
		}
	}

	return successOp("Repository initialized with Git LFS enabled")
}

// trimOutput removes leading/trailing whitespace from command output
func trimOutput(s string) string {
	return strings.TrimSpace(s)
}

// getRemotes returns all configured remote names (e.g. origin, upstream).
func (g *GitService) getRemotes(repoPath string) []string {
	result := g.runner.RunGit(repoPath, "remote")
	if !result.Success {
		return []string{}
	}

	lines := strings.Split(trimOutput(result.Stdout), "\n")
	remotes := make([]string, 0, len(lines))
	for _, line := range lines {
		name := strings.TrimSpace(line)
		if name != "" {
			remotes = append(remotes, name)
		}
	}
	return remotes
}

// getPreferredRemote returns origin when present, otherwise the first configured remote.
func (g *GitService) getPreferredRemote(repoPath string) (string, bool) {
	remotes := g.getRemotes(repoPath)
	if len(remotes) == 0 {
		return "", false
	}
	for _, r := range remotes {
		if r == "origin" {
			return r, true
		}
	}
	return remotes[0], true
}

// unquoteGitPath removes Git's quoting from paths containing spaces or special characters.
// Git uses "path with spaces" format in porcelain output. Also handles escaped characters.
func unquoteGitPath(path string) string {
	path = strings.TrimSpace(path)
	// Git wraps paths with spaces/special chars in double quotes
	if len(path) >= 2 && path[0] == '"' && path[len(path)-1] == '"' {
		// Remove surrounding quotes
		path = path[1 : len(path)-1]
		// Handle common escape sequences used by Git
		// Important: Process \\\\ FIRST before other escapes to avoid double processing
		path = strings.ReplaceAll(path, "\\\\", "\x00BACKSLASH\x00") // Temporary placeholder
		path = strings.ReplaceAll(path, "\\\"", "\"")
		path = strings.ReplaceAll(path, "\\n", "\n")
		path = strings.ReplaceAll(path, "\\t", "\t")
		path = strings.ReplaceAll(path, "\x00BACKSLASH\x00", "\\") // Restore backslashes
	}
	return path
}

// FileStatus represents the status of a changed file
type FileStatus struct {
	Path    string `json:"path"`
	OldPath string `json:"oldPath,omitempty"`
	Name    string `json:"name"`
	Status  string `json:"status"` // "added", "modified", "deleted", "renamed", "untracked"
}

// RepoStatus contains the current state of a repository
type RepoStatus struct {
	Branch            string       `json:"branch"`
	Ahead             int          `json:"ahead"`
	Behind            int          `json:"behind"`
	ChangedFiles      []FileStatus `json:"changedFiles"`
	HasChanges        bool         `json:"hasChanges"`
	HasUpstream       bool         `json:"hasUpstream"`       // true if branch has upstream tracking
	TotalLocalCommits int          `json:"totalLocalCommits"` // total commits on current branch (useful when no upstream)
	HasError          bool         `json:"hasError"`
	Error             string       `json:"error,omitempty"`
}

// Status reports the last locally known branch state without contacting a remote.
func (g *GitService) Status(repoPath string) RepoStatus {
	read, err := g.forLocalRead(context.Background(), repoPath)
	if err != nil {
		return RepoStatus{ChangedFiles: []FileStatus{}, HasError: true, Error: "The project files could not be checked. Refresh the project and try again."}
	}
	defer read.closeLocalRead()
	if err := read.captureReadPolicy(context.Background(), repoPath, true); err != nil {
		message := "The comparison policy could not be checked. Refresh the project and try again."
		if errors.Is(err, errComparisonGitlinkScope) {
			message = comparisonGitlinkScopeNotice
		}
		return RepoStatus{ChangedFiles: []FileStatus{}, HasError: true, Error: message}
	}
	result := read.status(repoPath)
	if !result.HasError && !read.comparisonPolicyUnchanged(context.Background(), repoPath) {
		return RepoStatus{ChangedFiles: []FileStatus{}, HasError: true, Error: "The project changed while its files were checked. Refresh the project and try again."}
	}
	return result
}

func (g *GitService) status(repoPath string) RepoStatus {
	result := RepoStatus{
		ChangedFiles: []FileStatus{},
	}

	var wg sync.WaitGroup
	var mu sync.Mutex

	var branchResult, aheadBehindResult, upstreamResult, statusResult, commitCountResult, remoteListResult CommandResult

	// Run independent local commands concurrently
	wg.Add(4)

	// Get current branch
	go func() {
		defer wg.Done()
		branchResult = g.runner.RunGit(repoPath, "branch", "--show-current")
	}()

	// Get configured remotes (used to skip upstream checks for local-only repos)
	go func() {
		defer wg.Done()
		remoteListResult = g.runner.RunGit(repoPath, "remote")
	}()

	// Get changed files using git status --porcelain
	go func() {
		defer wg.Done()
		statusResult = g.runner.RunGit(repoPath, "status", "--porcelain=v1", "-z", "--untracked-files=all")
	}()

	// Get local commit count not present on any remote-tracking ref.
	// This is used when the current branch has no upstream to detect whether
	// there are commits that still need publishing.
	go func() {
		defer wg.Done()
		commitCountResult = g.runner.RunGit(repoPath, "rev-list", "--count", "HEAD", "--not", "--remotes")
	}()

	wg.Wait()

	hasRemote := remoteListResult.Success && trimOutput(remoteListResult.Stdout) != ""
	if hasRemote {
		// Detect upstream explicitly so transient failures in ahead/behind math do not
		// incorrectly mark the branch as "no upstream".
		upstreamResult = g.runner.RunGit(repoPath, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}")

		if upstreamResult.Success {
			// Only attempt upstream math when upstream exists.
			aheadBehindResult = g.runner.RunGit(repoPath, "rev-list", "--left-right", "--count", "@{u}...HEAD")
		}
	}

	// A single-branch clone can track a branch outside the clone's fetch mapping.
	// Use only the same-name tracking ref recorded by the last explicit Sync.
	if hasRemote && !upstreamResult.Success && branchResult.Success {
		if upstream, ok := resolveBranchUpstreamShort(g.runner, repoPath, trimOutput(branchResult.Stdout)); ok {
			upstreamResult.Success = true
			aheadBehindResult = g.runner.RunGit(repoPath, "rev-list", "--left-right", "--count", "refs/remotes/"+upstream+"...HEAD")
		}
	}

	// Process branch result
	mu.Lock()
	if branchResult.Success {
		result.Branch = trimOutput(branchResult.Stdout)
	} else {
		// Maybe in detached HEAD state
		result.Branch = "HEAD"
	}

	result.HasUpstream = hasRemote && upstreamResult.Success

	// Process ahead/behind result
	if result.HasUpstream && aheadBehindResult.Success {
		parts := strings.Fields(trimOutput(aheadBehindResult.Stdout))
		if len(parts) == 2 {
			// First is behind (upstream ahead), second is ahead (local ahead)
			if n, err := strconv.Atoi(parts[0]); err == nil {
				result.Behind = n
			}
			if n, err := strconv.Atoi(parts[1]); err == nil {
				result.Ahead = n
			}
		}
	}

	// Process local-not-on-remote commit count only when no upstream exists.
	if !result.HasUpstream && commitCountResult.Success {
		if n, err := strconv.Atoi(trimOutput(commitCountResult.Stdout)); err == nil {
			result.TotalLocalCommits = n
		}
	}

	// Process status result
	if !statusResult.Success {
		result.HasError = true
		result.Error = "Failed to get git status"
		mu.Unlock()
		return result
	}
	mu.Unlock()

	// The Working Changes list uses the same snapshot/current scope as its
	// comparisons. Porcelain's index-only edits are not current source edits.
	old, _, pairErr := g.comparisonPair(context.Background(), repoPath, FileComparisonRequest{Kind: "working"})
	files, listErr := g.comparisonFiles(context.Background(), repoPath, old, "")
	checkOld, _, checkErr := g.comparisonPair(context.Background(), repoPath, FileComparisonRequest{Kind: "working"})
	if pairErr != nil || listErr != nil || checkErr != nil || checkOld != old {
		result.HasError = true
		result.Error = "The changed files could not be checked. Refresh the project and try again."
		if errors.Is(listErr, errComparisonFilterScope) {
			result.Error = comparisonFilterScopeNotice
		}
		return result
	}
	// Keep the untracked label used by existing save flows.
	labels := map[string]string{}
	for _, file := range parseFileChanges(statusResult.Stdout) {
		labels[file.Path] = file.Status
	}
	for i := range files {
		if labels[files[i].Path] == "untracked" && files[i].Status == "added" {
			files[i].Status = labels[files[i].Path]
		}
	}
	result.ChangedFiles = files

	result.HasChanges = len(result.ChangedFiles) > 0
	return result
}

// parseGitStatus converts git status codes to human-readable status
func parseGitStatus(xy string) string {
	// Handle untracked files
	if xy == "??" {
		return "untracked"
	}

	// Check index (staged) and worktree (unstaged) status
	x := xy[0]
	y := xy[1]

	// Prefer worktree status if present, otherwise use index status
	switch {
	case y == 'M' || x == 'M':
		return "modified"
	case y == 'D' || x == 'D':
		return "deleted"
	case y == 'A' || x == 'A':
		return "added"
	case x == 'R':
		return "renamed"
	case y == '?' || x == '?':
		return "untracked"
	default:
		return "modified" // Default to modified for any other status
	}
}

// OperationResult represents the result of a git operation
type OperationResult struct {
	Success      bool   `json:"success"`
	Message      string `json:"message"`
	Error        string `json:"error,omitempty"`
	LFSAvailable *bool  `json:"lfsAvailable,omitempty"`
}

// CommitAll saves every changed file through the same transaction as selected Save.
func (g *GitService) CommitAll(repoPath string, message string) OperationResult {
	if message == "" {
		return failedOp("Commit message is required")
	}
	status := g.runner.RunGit(repoPath, "status", "--porcelain=v1", "-z", "--untracked-files=all")
	if !status.Success {
		return failedOp("The changed files could not be checked. Refresh the project and try again.")
	}
	var paths []string
	for _, file := range parseFileChanges(status.Stdout) {
		paths = append(paths, file.Path)
	}
	if len(paths) == 0 {
		return failedOp("No changes to commit")
	}
	return g.CommitFiles(repoPath, message, paths)
}

// getErrorMessage extracts the most informative error message from a command result.
func getErrorMessage(result CommandResult) string {
	errMsg := ""
	if result.Stderr != "" {
		errMsg = result.Stderr
	} else {
		errMsg = result.Error
	}

	errMsg = strings.TrimSpace(errMsg)
	lowerErr := strings.ToLower(errMsg)

	if strings.Contains(lowerErr, "failed to execute prompt script") ||
		strings.Contains(lowerErr, "could not read username for 'https://github.com'") ||
		(strings.Contains(lowerErr, "terminal prompts disabled") && strings.Contains(lowerErr, "github.com")) ||
		strings.Contains(lowerErr, "/dev/tty") {
		return "GitHub authentication failed. Connect GitHub in IOFabrik and retry."
	}

	return errMsg
}

// ============================================================================
// Helper Functions - Operation Results & Common Checks
// ============================================================================

// failedOp creates a failed OperationResult with the given error message.
func failedOp(errMsg string) OperationResult {
	return OperationResult{Success: false, Error: errMsg}
}

// successOp creates a successful OperationResult with the given message.
func successOp(msg string) OperationResult {
	return OperationResult{Success: true, Message: msg}
}

// requireConfirmation returns an error if confirm is false.
// Used for destructive operations that need explicit user confirmation.
func requireConfirmation(confirm bool) error {
	if !confirm {
		return fmt.Errorf("this operation requires confirmation. Set confirm=true to proceed")
	}
	return nil
}

// requireCleanWorkingTree returns an error if the repo has uncommitted changes.
func (g *GitService) requireCleanWorkingTree(repoPath string) error {
	hasChanges, err := g.HasChanges(repoPath)
	if err != nil {
		return fmt.Errorf("%s", localChangesCheckError)
	}
	if hasChanges {
		return fmt.Errorf("you have uncommitted changes. Please save or discard your changes first")
	}
	return nil
}

// restoreFiles restores file(s) to HEAD state using git restore (2.23+) or git checkout.
// Pass "." to restore all files, or a specific path for a single file.
func (g *GitService) restoreFiles(repoPath string, pathSpec string) error {
	g = g.forGitOperation()
	if g.SupportsRestore() {
		// Git 2.23+: use git restore
		result := g.runner.RunGit(repoPath, "restore", "--", pathSpec)
		if !result.Success {
			return fmt.Errorf("%s", getErrorMessage(result))
		}
		// Also unstage any staged changes
		g.runner.RunGit(repoPath, "restore", "--staged", "--", pathSpec)
	} else {
		// Older git: use checkout
		result := g.runner.RunGit(repoPath, "checkout", "--", pathSpec)
		if !result.Success {
			return fmt.Errorf("%s", getErrorMessage(result))
		}
		// Also unstage any staged changes
		g.runner.RunGit(repoPath, "reset", "HEAD", "--", pathSpec)
	}
	return nil
}

// pluralize returns singular if n==1, otherwise returns singular+"s".
func pluralize(singular string, n int) string {
	if n == 1 {
		return singular
	}
	return singular + "s"
}

// Revalidate locally at mutation entry; discovery is reserved for open/refresh.
func (g *GitService) requireBranchManagement(repoPath, upstream string, branches ...string) OperationResult {
	settings := &RepositorySettingsService{runner: g.runner}
	identity := settings.GetProjectDefaultBranch(repoPath)
	if identity.Identity != ProjectDefaultKnown || identity.EffectiveBranch == "" {
		return failedOp("The default branch is unknown. Establish it in Repository Settings before renaming or deleting branches.")
	}
	if upstream != "" || g.runner.RunGit(repoPath, "config", "--get-all", "branch."+branches[0]+".merge").ExitCode != 1 {
		return failedOp("This branch is connected to a shared branch. Only local branches can be renamed or deleted here.")
	}
	for _, branch := range branches {
		if branch == identity.EffectiveBranch {
			return failedOp("The default branch is protected and cannot be renamed or deleted. Choose another branch.")
		}
	}
	return successOp("")
}

func (g *GitService) localBranchExists(repoPath string, branchName string) bool {
	result := g.runner.RunGit(repoPath, "show-ref", "--verify", "--quiet", "refs/heads/"+branchName)
	return result.Success
}

// resolveBranchUpstreamShort returns branch's upstream in short form (e.g.
// "origin/main"). It uses git's native resolution first and falls back to the
// recorded branch.<name>.remote / branch.<name>.merge config when native
// resolution yields nothing. Native resolution maps the upstream through the
// remote's fetch refspec, so in repositories cloned with a restricted refspec
// (single-branch clones that only mirror `main`) it returns empty for published
// feature branches even though their upstream is recorded and they exist on the
// remote. Returns ("", false) when no upstream is configured.
func resolveBranchUpstreamShort(runner *CommandRunner, repoPath string, branch string) (string, bool) {
	branch = strings.TrimSpace(branch)
	if branch == "" {
		return "", false
	}

	if native := trimOutput(runner.RunGit(repoPath, "for-each-ref", "--format=%(upstream:short)", "refs/heads/"+branch).Stdout); native != "" {
		return native, true
	}

	return configuredBranchUpstream(runner, repoPath, branch)
}

func configuredBranchUpstream(runner *CommandRunner, repoPath, branch string) (string, bool) {
	remoteName := trimOutput(runner.RunGit(repoPath, "config", "--get", "branch."+branch+".remote").Stdout)
	if remoteName == "" {
		return "", false
	}
	mergeRef := trimOutput(runner.RunGit(repoPath, "config", "--get", "branch."+branch+".merge").Stdout)
	if mergeRef == "" {
		return "", false
	}
	return remoteName + "/" + strings.TrimPrefix(mergeRef, "refs/heads/"), true
}

func (g *GitService) getLocalBranchUpstream(repoPath string, branchName string) string {
	upstream, ok := resolveBranchUpstreamShort(g.runner, repoPath, branchName)
	if !ok {
		return ""
	}
	return upstream
}

// ============================================================================
// Primitive Git Operations - Individual Commands
// These methods wrap single git commands for maximum reusability.
// Composite operations (like CommitAll) should use these primitives.
// ============================================================================

// Add stages a specific file or directory for commit.
// Equivalent to: git add <path>
func (g *GitService) Add(repoPath string, path string) OperationResult {
	if path == "" {
		return failedOp("Path is required")
	}
	result := g.runner.RunGit(repoPath, "add", "--", path)
	if !result.Success {
		return failedOp("Failed to stage file: " + getErrorMessage(result))
	}
	return successOp(fmt.Sprintf("Staged '%s'", path))
}

// AddAll stages all changes in the repository.
// Equivalent to: git add .
func (g *GitService) AddAll(repoPath string) OperationResult {
	result := g.runner.RunGit(repoPath, "add", ".")
	if !result.Success {
		return failedOp("Failed to stage changes: " + getErrorMessage(result))
	}
	return successOp("All changes staged")
}

// AddFiles stages multiple files for commit.
// Equivalent to: git add -- <paths...>
func (g *GitService) AddFiles(repoPath string, paths []string) OperationResult {
	if len(paths) == 0 {
		return failedOp("At least one path is required")
	}
	args := append([]string{"add", "--"}, paths...)
	result := g.runner.RunGit(repoPath, args...)
	if !result.Success {
		return failedOp("Failed to stage files: " + getErrorMessage(result))
	}
	return successOp(fmt.Sprintf("Staged %d file(s)", len(paths)))
}

// Unstage removes a file from the staging area without discarding changes.
// Equivalent to: git restore --staged <path> (Git 2.23+) or git reset HEAD <path>
func (g *GitService) Unstage(repoPath string, path string) OperationResult {
	if path == "" {
		return failedOp("Path is required")
	}
	var result CommandResult
	if g.SupportsRestore() {
		result = g.runner.RunGit(repoPath, "restore", "--staged", "--", path)
	} else {
		result = g.runner.RunGit(repoPath, "reset", "HEAD", "--", path)
	}
	if !result.Success {
		return failedOp("Failed to unstage file: " + getErrorMessage(result))
	}
	return successOp(fmt.Sprintf("Unstaged '%s'", path))
}

// UnstageAll removes all files from the staging area.
// Equivalent to: git restore --staged . (Git 2.23+) or git reset HEAD
func (g *GitService) UnstageAll(repoPath string) OperationResult {
	var result CommandResult
	if g.SupportsRestore() {
		result = g.runner.RunGit(repoPath, "restore", "--staged", ".")
	} else {
		result = g.runner.RunGit(repoPath, "reset", "HEAD")
	}
	if !result.Success {
		return failedOp("Failed to unstage: " + getErrorMessage(result))
	}
	return successOp("All files unstaged")
}

// Restore reverts a file to its HEAD state, discarding working tree changes.
// Does NOT affect staged changes - use Unstage first if needed.
// Equivalent to: git restore <path> (Git 2.23+) or git checkout -- <path>
func (g *GitService) Restore(repoPath string, path string) OperationResult {
	g = g.forGitOperation()
	if path == "" {
		return failedOp("Path is required")
	}
	var result CommandResult
	if g.SupportsRestore() {
		result = g.runner.RunGit(repoPath, "restore", "--", path)
	} else {
		result = g.runner.RunGit(repoPath, "checkout", "--", path)
	}
	if !result.Success {
		return failedOp("Failed to restore file: " + getErrorMessage(result))
	}
	return successOp(fmt.Sprintf("Restored '%s'", path))
}

// RestoreAll reverts all tracked files to HEAD state.
// Does NOT remove untracked files - use Clean for that.
// Equivalent to: git restore . (Git 2.23+) or git checkout -- .
func (g *GitService) RestoreAll(repoPath string) OperationResult {
	g = g.forGitOperation()
	var result CommandResult
	if g.SupportsRestore() {
		result = g.runner.RunGit(repoPath, "restore", ".")
	} else {
		result = g.runner.RunGit(repoPath, "checkout", "--", ".")
	}
	if !result.Success {
		return failedOp("Failed to restore files: " + getErrorMessage(result))
	}
	return successOp("All tracked files restored")
}

// Clean removes untracked files from the working directory.
// Does NOT remove ignored files by default.
// Equivalent to: git clean -fd
func (g *GitService) Clean(repoPath string) OperationResult {
	result := g.runner.RunGit(repoPath, "clean", "-fd")
	if !result.Success {
		return failedOp("Failed to clean untracked files: " + getErrorMessage(result))
	}
	return successOp("Untracked files removed")
}

// CleanDryRun shows what files would be removed by Clean without actually removing them.
// Equivalent to: git clean -fdn
func (g *GitService) CleanDryRun(repoPath string) ([]string, error) {
	result := g.runner.RunGit(repoPath, "clean", "-fdn")
	if !result.Success {
		return nil, fmt.Errorf("failed to list untracked files: %s", getErrorMessage(result))
	}
	lines := strings.Split(strings.TrimSpace(result.Stdout), "\n")
	files := make([]string, 0, len(lines))
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		// git clean -n output: "Would remove <file>"
		if strings.HasPrefix(line, "Would remove ") {
			files = append(files, strings.TrimPrefix(line, "Would remove "))
		} else {
			files = append(files, line)
		}
	}
	return files, nil
}

// Commit creates a commit with staged changes.
// Does NOT auto-stage anything - use Add/AddAll first.
// Equivalent to: git commit -m <message>
func (g *GitService) Commit(repoPath string, message string) (opResult OperationResult) {
	defer g.publishRepoMutation(repoPath, RepoMutationCommit)
	done := LogMethod("GitService.Commit", map[string]interface{}{"repoPath": repoPath, "message": message})
	defer func() { done(opResult, nil) }()
	if message == "" {
		opResult = failedOp("Commit message is required")
		return
	}
	if readiness := g.requireSaveBranch(repoPath); !readiness.Success {
		return readiness
	}
	result := g.runner.RunGit(repoPath, "commit", "-m", message)
	if !result.Success {
		errMsg := getErrorMessage(result)
		if strings.Contains(errMsg, "nothing to commit") {
			opResult = failedOp("Nothing staged to commit")
			return
		}
		opResult = failedOp("Failed to commit: " + errMsg)
		return
	}
	opResult = successOp("Changes committed")
	return
}

// Checkout requires saved work before switching to another branch or commit.
func (g *GitService) Checkout(repoPath string, ref string) OperationResult {
	return g.CheckoutBranch(repoPath, ref)
}

// CheckoutNewBranch creates a new branch and switches to it without safety checks.
// For safer operations with checks, use CreateBranchAndCheckout.
// Equivalent to: git checkout -b <branch>
func (g *GitService) CheckoutNewBranch(repoPath string, branchName string) OperationResult {
	g = g.forGitOperation()
	defer g.publishRepoMutation(repoPath, RepoMutationCheckout)
	done := LogMethod("GitService.CheckoutNewBranch", map[string]interface{}{"repoPath": repoPath, "branchName": branchName})
	defer func() { done(nil, nil) }()
	if branchName == "" {
		return failedOp("Branch name is required")
	}
	result := g.runner.RunGit(repoPath, "checkout", "-b", branchName)
	if !result.Success {
		errMsg := getErrorMessage(result)
		if strings.Contains(errMsg, "already exists") {
			return failedOp(fmt.Sprintf("Branch '%s' already exists", branchName))
		}
		return failedOp("Failed to create branch: " + errMsg)
	}
	return successOp(fmt.Sprintf("Created and switched to '%s'", branchName))
}

// ResetHard resets HEAD, index, and working tree to a specific commit.
// WARNING: This is destructive - all uncommitted changes are lost.
// Equivalent to: git reset --hard <ref>
func (g *GitService) ResetHard(repoPath string, ref string) OperationResult {
	g = g.forGitOperation()
	defer g.publishRepoMutation(repoPath, RepoMutationOther)
	if ref == "" {
		ref = "HEAD"
	}
	result := g.runner.RunGit(repoPath, "reset", "--hard", ref)
	if !result.Success {
		return failedOp("Failed to reset: " + getErrorMessage(result))
	}
	return successOp(fmt.Sprintf("Reset to %s", ref))
}

// ResetSoft resets HEAD to a specific commit but keeps all changes staged.
// Equivalent to: git reset --soft <ref>
func (g *GitService) ResetSoft(repoPath string, ref string) OperationResult {
	if ref == "" {
		return failedOp("Reference is required")
	}
	result := g.runner.RunGit(repoPath, "reset", "--soft", ref)
	if !result.Success {
		return failedOp("Failed to reset: " + getErrorMessage(result))
	}
	return successOp(fmt.Sprintf("Soft reset to %s", ref))
}

// ResetMixed resets HEAD and index to a specific commit, keeping working tree changes.
// This is the default git reset behavior.
// Equivalent to: git reset <ref>
func (g *GitService) ResetMixed(repoPath string, ref string) OperationResult {
	defer g.publishRepoMutation(repoPath, RepoMutationOther)
	if ref == "" {
		ref = "HEAD"
	}
	result := g.runner.RunGit(repoPath, "reset", ref)
	if !result.Success {
		return failedOp("Failed to reset: " + getErrorMessage(result))
	}
	return successOp(fmt.Sprintf("Reset to %s", ref))
}

// GetCurrentBranch returns the name of the current branch.
// Returns empty string if in detached HEAD state.
func (g *GitService) GetCurrentBranch(repoPath string) (string, error) {
	result := g.runner.RunGit(repoPath, "branch", "--show-current")
	if !result.Success {
		return "", fmt.Errorf("failed to get current branch: %s", getErrorMessage(result))
	}
	return trimOutput(result.Stdout), nil
}

// HasChanges returns true if the repository has uncommitted changes.
func (g *GitService) HasChanges(repoPath string) (bool, error) {
	result := g.runner.RunGit(repoPath, "status", "--porcelain")
	if !result.Success {
		return false, fmt.Errorf("failed to check status: %s", getErrorMessage(result))
	}
	return strings.TrimSpace(result.Stdout) != "", nil
}

// HasStagedChanges returns true if there are staged (but uncommitted) changes.
func (g *GitService) HasStagedChanges(repoPath string) (bool, error) {
	result := g.runner.RunGit(repoPath, "diff", "--cached", "--quiet")
	// Exit code 0 = no staged changes, 1 = has staged changes
	return result.ExitCode == 1, nil
}

// RemoveFile removes a file from the working tree and stages the removal.
// Equivalent to: git rm <path>
func (g *GitService) RemoveFile(repoPath string, path string, cached bool) OperationResult {
	previewRelease, previewErr := previewMutationLease(repoPath)
	if previewErr != nil {
		return failedOp(previewErr.Error())
	}
	defer previewRelease()

	if path == "" {
		return failedOp("Path is required")
	}
	args := []string{"rm"}
	if cached {
		args = append(args, "--cached") // Remove from index only, keep working tree copy
	}
	args = append(args, "--", path)
	result := g.runner.RunGit(repoPath, args...)
	if !result.Success {
		return failedOp("Failed to remove file: " + getErrorMessage(result))
	}
	return successOp(fmt.Sprintf("Removed '%s'", path))
}

// MoveFile renames/moves a file and stages the change.
// Equivalent to: git mv <source> <destination>
func (g *GitService) MoveFile(repoPath string, source string, destination string) OperationResult {
	previewRelease, previewErr := previewMutationLease(repoPath)
	if previewErr != nil {
		return failedOp(previewErr.Error())
	}
	defer previewRelease()

	if source == "" || destination == "" {
		return failedOp("Source and destination paths are required")
	}
	result := g.runner.RunGit(repoPath, "mv", source, destination)
	if !result.Success {
		return failedOp("Failed to move file: " + getErrorMessage(result))
	}
	return successOp(fmt.Sprintf("Moved '%s' to '%s'", source, destination))
}

// ============================================================================
// Composite Operations - Built from primitives
// These methods combine multiple primitives for common workflows.
// ============================================================================

// CommitInfo represents a single commit
type CommitInfo struct {
	Hash         string `json:"hash"`
	ShortHash    string `json:"shortHash"`
	Message      string `json:"message"`
	Author       string `json:"author"`
	AuthorEmail  string `json:"authorEmail"`
	Date         string `json:"date"`
	RelativeDate string `json:"relativeDate"`
}

// GetRecentCommits returns recent commits from the repository
func (g *GitService) GetRecentCommits(repoPath string, limit int) ([]CommitInfo, error) {
	done := LogMethod("GitService.GetRecentCommits", map[string]interface{}{"repoPath": repoPath, "limit": limit})
	defer func() { done(nil, nil) }()
	if limit <= 0 {
		limit = 20
	}

	// Format: hash|short_hash|message|author|email|date|relative_date
	format := "%H|%h|%s|%an|%ae|%ci|%cr"
	result := g.runner.RunGit(repoPath, "log", "-n", strconv.Itoa(limit), "--pretty=format:"+format)
	if !result.Success {
		return nil, fmt.Errorf("failed to get commits: %s", result.Stderr)
	}

	commits := []CommitInfo{}
	lines := strings.Split(result.Stdout, "\n")
	for _, line := range lines {
		if line == "" {
			continue
		}

		parts := strings.SplitN(line, "|", 7)
		if len(parts) < 7 {
			continue
		}

		commits = append(commits, CommitInfo{
			Hash:         parts[0],
			ShortHash:    parts[1],
			Message:      parts[2],
			Author:       parts[3],
			AuthorEmail:  parts[4],
			Date:         parts[5],
			RelativeDate: parts[6],
		})
	}

	return commits, nil
}

// ============================================================================
// Git Graph Types and Methods - For visualization
// ============================================================================

// GraphCommit represents a commit with parent references for graph visualization
type GraphCommit struct {
	Hash         string   `json:"hash"`
	ShortHash    string   `json:"shortHash"`
	Message      string   `json:"message"`
	Author       string   `json:"author"`
	AuthorEmail  string   `json:"authorEmail"`
	Date         string   `json:"date"`
	RelativeDate string   `json:"relativeDate"`
	Parents      []string `json:"parents"` // Parent commit hashes
	Refs         []string `json:"refs"`    // Branch and tag refs pointing to this commit
}

// CommitGraphResult contains commits and branch information for graph visualization
type CommitGraphResult struct {
	Commits  []GraphCommit     `json:"commits"`
	Branches map[string]string `json:"branches"` // branch name -> commit hash
	Tags     map[string]string `json:"tags"`     // tag name -> commit hash
	HasError bool              `json:"hasError"`
	Error    string            `json:"error,omitempty"`
}

// GetCommitGraph returns commits with parent references and branch/tag info for graph visualization
func (g *GitService) GetCommitGraph(repoPath string, limit int) CommitGraphResult {
	if limit <= 0 {
		limit = 50
	}

	result := CommitGraphResult{
		Commits:  []GraphCommit{},
		Branches: make(map[string]string),
		Tags:     make(map[string]string),
	}

	// NUL delimiters keep literal pipes in commit metadata and ref names.
	// -z with tformat also terminates each nine-field record with NUL.
	// %P = parent hashes (space-separated), %D = ref names
	format := "%H%x00%h%x00%P%x00%D%x00%s%x00%an%x00%ae%x00%ci%x00%cr"
	cmdResult := g.runner.RunGit(repoPath, "log", "-z", "-n", strconv.Itoa(limit), "--no-show-signature", "--pretty=tformat:"+format, "--decorate=full", "--all")
	if !cmdResult.Success {
		result.HasError = true
		result.Error = cmdResult.Stderr
		return result
	}

	fields := strings.Split(cmdResult.Stdout, "\x00")
	for len(fields) >= 9 {
		parts := fields[:9]
		fields = fields[9:]

		// Parse parent hashes (space-separated)
		var parents []string
		if parts[2] != "" {
			parents = strings.Split(parts[2], " ")
		}

		// Parse refs (comma-separated, may include "HEAD -> branch", "tag: v1.0.0", etc.)
		var refs []string
		if parts[3] != "" {
			refParts := strings.Split(parts[3], ", ")
			for _, ref := range refParts {
				ref = strings.TrimSpace(ref)
				// Clean up ref formatting
				ref = strings.TrimPrefix(ref, "HEAD -> ")
				ref = strings.TrimPrefix(ref, "tag: ")
				if ref != "" && ref != "HEAD" {
					refs = append(refs, ref)
				}
			}
		}

		result.Commits = append(result.Commits, GraphCommit{
			Hash:         parts[0],
			ShortHash:    parts[1],
			Parents:      parents,
			Refs:         refs,
			Message:      parts[4],
			Author:       parts[5],
			AuthorEmail:  parts[6],
			Date:         parts[7],
			RelativeDate: parts[8],
		})
	}

	// Get branch to commit mapping
	branchResult := g.runner.RunGit(repoPath, "branch", "-a", "--format=%(refname:short)%00%(objectname)")
	if branchResult.Success {
		for _, line := range strings.Split(branchResult.Stdout, "\n") {
			if line == "" {
				continue
			}
			parts := strings.SplitN(line, "\x00", 2)
			if len(parts) == 2 {
				branchName := strings.TrimPrefix(parts[0], "origin/")
				result.Branches[branchName] = parts[1]
			}
		}
	}

	// Get tag to commit mapping
	tagResult := g.runner.RunGit(repoPath, "tag", "--format=%(refname:short)%00%(objectname)")
	if tagResult.Success {
		for _, line := range strings.Split(tagResult.Stdout, "\n") {
			if line == "" {
				continue
			}
			parts := strings.SplitN(line, "\x00", 2)
			if len(parts) == 2 {
				result.Tags[parts[0]] = parts[1]
			}
		}
	}

	return result
}

// ============================================================================
// v2 Types and Methods - History, Diffs, Branches, Recovery
// ============================================================================

// CommitDetail contains detailed information about a single commit
type CommitDetail struct {
	Hash         string           `json:"hash"`
	ShortHash    string           `json:"shortHash"`
	Message      string           `json:"message"`
	Body         string           `json:"body,omitempty"` // Full commit message body
	Author       string           `json:"author"`
	AuthorEmail  string           `json:"authorEmail"`
	Date         string           `json:"date"`
	RelativeDate string           `json:"relativeDate"`
	ParentHashes []string         `json:"parentHashes"`
	Files        []CommitFileInfo `json:"files"` // Files changed in this commit
	Stats        CommitStats      `json:"stats"` // Overall stats
	HasError     bool             `json:"hasError"`
	Error        string           `json:"error,omitempty"`
}

// CommitFileInfo represents a file changed in a commit
type CommitFileInfo struct {
	Path      string `json:"path"`
	OldPath   string `json:"oldPath,omitempty"` // For renames
	Status    string `json:"status"`            // "added", "modified", "deleted", "renamed"
	Additions int    `json:"additions"`
	Deletions int    `json:"deletions"`
}

// CommitStats contains overall statistics for a commit
type CommitStats struct {
	FilesChanged int `json:"filesChanged"`
	Additions    int `json:"additions"`
	Deletions    int `json:"deletions"`
}

// BranchInfo represents a git branch
type BranchInfo struct {
	Name            string `json:"name"`
	IsCurrent       bool   `json:"isCurrent"`
	IsRemote        bool   `json:"isRemote"`
	Upstream        string `json:"upstream,omitempty"`        // Remote tracking branch
	LastUpdatedUnix int64  `json:"lastUpdatedUnix,omitempty"` // Last commit timestamp on this branch (unix seconds)
}

// BranchList contains all branches in a repository
type BranchList struct {
	Current  string       `json:"current"`
	Local    []BranchInfo `json:"local"`
	Remote   []BranchInfo `json:"remote"`
	HasError bool         `json:"hasError"`
	Error    string       `json:"error,omitempty"`
}

// GitVersion represents parsed git version
type GitVersion struct {
	Major int
	Minor int
	Patch int
}

// GetGitVersion returns the installed git version.
// Used to determine feature compatibility (e.g., git restore requires 2.23+).
func (g *GitService) GetGitVersion() (*GitVersion, error) {
	result := g.runner.RunGit(".", "--version")
	if !result.Success {
		return nil, fmt.Errorf("failed to get git version: %s", result.Error)
	}

	output := trimOutput(result.Stdout)
	matches := gitVersionRegex.FindStringSubmatch(output)
	if len(matches) < 3 {
		return nil, fmt.Errorf("unable to parse git version: %s", output)
	}

	major, _ := strconv.Atoi(matches[1])
	minor, _ := strconv.Atoi(matches[2])
	patch := 0
	if len(matches) > 3 && matches[3] != "" {
		patch, _ = strconv.Atoi(matches[3])
	}

	return &GitVersion{Major: major, Minor: minor, Patch: patch}, nil
}

// SupportsRestore returns true if git version supports 'git restore' (2.23+)
func (g *GitService) SupportsRestore() bool {
	version, err := g.GetGitVersion()
	if err != nil {
		return false
	}
	// git restore was introduced in Git 2.23
	return version.Major > 2 || (version.Major == 2 && version.Minor >= 23)
}

// RawDiffResult contains raw unified diff text for react-diff-view parsing
type RawDiffResult struct {
	Path      string `json:"path"`
	OldPath   string `json:"oldPath,omitempty"`
	Status    string `json:"status"` // "added", "modified", "deleted", "renamed"
	Binary    bool   `json:"binary"`
	RawDiff   string `json:"rawDiff"` // Raw unified diff text
	HasError  bool   `json:"hasError"`
	Error     string `json:"error,omitempty"`
	TargetRef string `json:"targetRef,omitempty"` // Resolved target ref (for merge review)
	SourceRef string `json:"sourceRef,omitempty"` // Resolved source ref (for merge review)
}

// DiffWorkingRaw returns the raw unified diff text of a file in the working tree vs HEAD
// This is designed to be consumed by react-diff-view's parseDiff function
func (g *GitService) DiffWorkingRaw(repoPath string, filePath string) RawDiffResult {
	done := LogMethod("GitService.DiffWorkingRaw", map[string]interface{}{"repoPath": repoPath, "filePath": filePath})
	defer func() { done(nil, nil) }()
	result := RawDiffResult{
		Path:   filePath,
		Status: "modified",
	}

	g = g.forGitOperation()

	// Working Changes compare the last snapshot directly with the current file.
	// The index can hold a different version and must not choose this baseline.
	head, err := g.comparisonCommit(context.Background(), repoPath, "HEAD")
	if err != nil {
		return g.CaptureFileComparison(context.Background(), repoPath, FileComparisonRequest{Kind: "working", Path: filePath}).FileDiff
	}
	paths, err := g.rawViewerPaths(repoPath, head, "", &result)
	if err != nil {
		result.HasError, result.Error = true, err.Error()
		return result
	}
	filePath = result.Path
	diffArgs := append([]string{"diff", "--textconv", "-M", head, "--"}, paths...)
	diffResult := g.runner.viewerPatch(repoPath, diffArgs...)
	if len(diffResult.Stdout) > maxViewerBytes {
		result.HasError, result.Error = true, errViewerTooLarge.Error()
		return result
	}
	if !diffResult.Success {
		// Try diff for untracked files (compare with /dev/null)
		diffResult = g.runner.viewerPatch(repoPath, "diff", "--textconv", "--no-index", "/dev/null", filePath)
		if len(diffResult.Stdout) > maxViewerBytes {
			result.HasError, result.Error = true, errViewerTooLarge.Error()
			return result
		}
		if !diffResult.Success && diffResult.ExitCode != 1 {
			result.HasError = true
			result.Error = "Failed to get diff: " + diffResult.Stderr
			return result
		}
		result.Status = "added"
	}

	if diffResult.Stdout == "" {
		// Check if untracked file
		statusResult := g.runner.RunGit(repoPath, "status", "--porcelain", "--", ":(literal)"+filePath)
		if statusResult.Success && strings.HasPrefix(statusResult.Stdout, "??") {
			// Untracked file - create a synthetic diff
			result.Status = "added"
			content, err := readViewerFile(filepath.Join(repoPath, filePath))
			if err == nil {
				result.RawDiff, err = g.createRawAddedFileDiff(filePath, string(content))
			}
			if err != nil {
				result.HasError, result.Error = true, err.Error()
			}
			return result
		}
		return result
	}

	// Check for binary file
	if strings.Contains(diffResult.Stdout, "Binary files") || strings.Contains(diffResult.Stdout, "GIT binary patch") {
		result.Binary = true
		return result
	}

	if containsLFSPointerDiff(diffResult.Stdout) {
		if g.recoverRawViewerLFS(repoPath, head, "", result) {
			retryResult := g.runner.viewerPatch(repoPath, diffArgs...)
			if len(retryResult.Stdout) > maxViewerBytes {
				result.HasError, result.Error = true, errViewerTooLarge.Error()
				return result
			}
			if retryResult.Success || retryResult.ExitCode == 1 {

				if !containsLFSPointerDiff(retryResult.Stdout) {
					if strings.Contains(retryResult.Stdout, "Binary files") || strings.Contains(retryResult.Stdout, "GIT binary patch") {
						result.Binary = true
						return result
					}
					result.RawDiff = retryResult.Stdout
					return result
				}
			}
		}

		result.HasError = true
		result.Error = g.lfsContentUnavailableError(repoPath, filePath)
		return result
	}

	result.RawDiff = diffResult.Stdout
	return result
}

// DiffCommitFileRaw returns the raw unified diff text for a specific file in a commit
func (g *GitService) DiffCommitFileRaw(repoPath string, hash string, filePath string) RawDiffResult {
	result := RawDiffResult{
		Path:   filePath,
		Status: "modified",
	}

	if hash == "" {
		result.HasError = true
		result.Error = "Commit hash is required"
		return result
	}

	g = g.forGitOperation()

	// Keep ordinary file text conversion and explicit LFS recovery, while using
	// the actual stored first parent and effective replacement policy.
	runner := *g.runner
	runner.localRead = true
	g.runner = &runner
	ctx, cancel := context.WithTimeout(context.Background(), g.runner.Timeout)
	defer cancel()
	oid, parents, err := g.historyCommitIdentity(ctx, repoPath, hash)
	if err != nil {
		result.HasError, result.Error = true, err.Error()
		return result
	}
	var previous string
	if len(parents) > 0 {
		previous = parents[0]
	}
	paths, err := g.rawViewerPaths(repoPath, previous, oid, &result)
	if err != nil {
		result.HasError, result.Error = true, err.Error()
		return result
	}
	args := []string{"diff-tree", "--root", "-p", "--no-commit-id", "-r", "--no-ext-diff", "--textconv", "-M", oid, "--"}
	if previous != "" {
		args = []string{"diff", "--no-ext-diff", "--textconv", "-M", previous, oid, "--"}
	}
	args = append(args, paths...)
	diffResult := g.runner.viewerPatch(repoPath, args...)
	if len(diffResult.Stdout) > maxViewerBytes {
		result.HasError, result.Error = true, errViewerTooLarge.Error()
		return result
	}
	if !diffResult.Success {
		result.HasError = true
		result.Error = "This file comparison is unavailable. Check that its saved versions and required tools are available, then retry."
		return result
	}

	if diffResult.Stdout == "" {
		return result
	}

	// Check for binary file
	if strings.Contains(diffResult.Stdout, "Binary files") || strings.Contains(diffResult.Stdout, "GIT binary patch") {
		result.Binary = true
		return result
	}

	if containsLFSPointerDiff(diffResult.Stdout) {
		if g.recoverRawViewerLFS(repoPath, previous, oid, result) {
			retryResult := g.runner.viewerPatch(repoPath, args...)
			if len(retryResult.Stdout) > maxViewerBytes {
				result.HasError, result.Error = true, errViewerTooLarge.Error()
				return result
			}
			if retryResult.Success {
				if strings.Contains(retryResult.Stdout, "Binary files") || strings.Contains(retryResult.Stdout, "GIT binary patch") {
					result.Binary = true
					return result
				}
				if !containsLFSPointerDiff(retryResult.Stdout) {
					result.RawDiff = retryResult.Stdout
					return result
				}
			}
		}

		result.HasError = true
		result.Error = g.lfsContentUnavailableError(repoPath, filePath)
		return result
	}

	result.RawDiff = diffResult.Stdout
	return result
}

func (g *GitService) DiffMergeReviewFileRaw(repoPath string, targetBranch string, sourceBranch string, filePath string) RawDiffResult {
	result := RawDiffResult{
		Path:   filePath,
		Status: "modified",
	}

	if targetBranch == "" || sourceBranch == "" {
		result.HasError = true
		result.Error = "Both target and source branches are required"
		return result
	}

	if strings.TrimSpace(filePath) == "" {
		result.HasError = true
		result.Error = "File path is required"
		return result
	}

	repoInfo := g.DetectRepo(repoPath)
	if !repoInfo.IsRepo {
		result.HasError = true
		result.Error = "Not a valid git repository"
		return result
	}

	targetRef, err := g.resolveMergeReviewDiffRef(repoPath, targetBranch)
	if err != nil {
		result.HasError = true
		result.Error = err.Error()
		return result
	}

	sourceRef, err := g.resolveMergeReviewDiffRef(repoPath, sourceBranch)
	if err != nil {
		result.HasError = true
		result.Error = err.Error()
		return result
	}

	// Store resolved refs so the frontend can use them for specialized viewers.
	result.TargetRef = targetRef
	result.SourceRef = sourceRef

	g = g.forGitOperation()

	target, targetErr := g.comparisonCommit(context.Background(), repoPath, targetRef)
	source, sourceErr := g.comparisonCommit(context.Background(), repoPath, sourceRef)
	if targetErr != nil || sourceErr != nil {
		result.HasError, result.Error = true, errViewerInputUnavailable.Error()
		return result
	}
	paths, err := g.rawViewerPaths(repoPath, target, source, &result)
	if err != nil {
		result.HasError, result.Error = true, err.Error()
		return result
	}
	args := append([]string{"diff", "--textconv", "-M", target, source, "--"}, paths...)
	diffResult := g.runner.viewerPatch(repoPath, args...)
	if len(diffResult.Stdout) > maxViewerBytes {
		result.HasError, result.Error = true, errViewerTooLarge.Error()
		return result
	}
	if !diffResult.Success && diffResult.ExitCode != 1 {
		result.HasError = true
		result.Error = "Failed to get diff: " + getErrorMessage(diffResult)
		return result
	}

	if strings.Contains(diffResult.Stdout, "Binary files") || strings.Contains(diffResult.Stdout, "GIT binary patch") {
		result.Binary = true
		return result
	}

	if containsLFSPointerDiff(diffResult.Stdout) {
		if g.recoverRawViewerLFS(repoPath, target, source, result) {
			retryResult := g.runner.viewerPatch(repoPath, args...)
			if len(retryResult.Stdout) > maxViewerBytes {
				result.HasError, result.Error = true, errViewerTooLarge.Error()
				return result
			}
			if retryResult.Success || retryResult.ExitCode == 1 {
				if !containsLFSPointerDiff(retryResult.Stdout) &&
					!strings.Contains(retryResult.Stdout, "Binary files") &&
					!strings.Contains(retryResult.Stdout, "GIT binary patch") {
					result.RawDiff = retryResult.Stdout
					return result
				}
				if strings.Contains(retryResult.Stdout, "Binary files") || strings.Contains(retryResult.Stdout, "GIT binary patch") {
					result.Binary = true
					return result
				}
			}
		}
		result.HasError = true
		result.Error = g.lfsContentUnavailableError(repoPath, filePath)
		return result
	}

	result.RawDiff = diffResult.Stdout
	return result
}

func (g *GitService) resolveMergeReviewDiffRef(repoPath string, ref string) (string, error) {
	// The commit suffix distinguishes an exact snapshot revision from a branch
	// with a hexadecimal name. Keep the existing branch lookup for other inputs.
	oid, exact := strings.CutSuffix(ref, "^{commit}")
	if !exact || !historyObjectID(oid) {
		// Change Request comparisons also use fully qualified snapshot refs.
		if strings.HasPrefix(ref, "refs/") {
			return g.resolveBranchRef(repoPath, ref, false)
		}
		name := "refs/heads/" + ref
		// A missing branch must not resolve to a similarly named tag.
		if ref != "HEAD" && !strings.HasPrefix(ref, "-") &&
			g.runner.RunGit(repoPath, "symbolic-ref", "--quiet", "--no-recurse", name).ExitCode == 1 {
			branch := g.runner.RunGit(repoPath, "show-ref", "--hash", "--verify", name)
			if branch.Success {
				return trimOutput(branch.Stdout), nil
			}
		}
		return "", fmt.Errorf("Choose an available local branch before comparing these files.")
	}
	resolved, err := g.comparisonCommit(context.Background(), repoPath, oid)
	if err != nil || !strings.EqualFold(resolved, oid) {
		return "", fmt.Errorf("A saved revision needed for this comparison is unavailable")
	}
	return resolved, nil
}

// createRawAddedFileDiff creates a synthetic unified diff for a newly added file
func (g *GitService) createRawAddedFileDiff(filePath string, content string) (string, error) {
	lines := strings.Count(content, "\n") + 1
	var sb strings.Builder

	sb.WriteString(fmt.Sprintf("diff --git a/%s b/%s\n", filePath, filePath))
	sb.WriteString("new file mode 100644\n")
	sb.WriteString("--- /dev/null\n")
	sb.WriteString(fmt.Sprintf("+++ b/%s\n", filePath))
	sb.WriteString(fmt.Sprintf("@@ -0,0 +1,%d @@\n", lines))
	// Each line gains a plus sign, and the final line gains a newline.
	if sb.Len()+len(content)+lines+1 > maxViewerBytes {
		return "", errViewerTooLarge
	}
	for line := range strings.SplitSeq(content, "\n") {
		sb.WriteString("+")
		sb.WriteString(line)
		sb.WriteString("\n")
	}

	return sb.String(), nil
}

// ============================================================================
// File Content at Revision
// ============================================================================

// FileContentResult contains the content of a file at a specific git revision
type FileContentResult struct {
	TooLarge bool   `json:"tooLarge,omitempty"`
	Content  string `json:"content"`
	HasError bool   `json:"hasError"`
	Error    string `json:"error,omitempty"`
}

func (g *GitService) readFileAtRevisionWithTimeout(repoPath string, filePath string, revision string, timeout time.Duration) FileContentResult {
	data, result := g.readViewerRevision(repoPath, filePath, revision, timeout)
	result.Content = string(data)
	return result
}

func (g *GitService) readViewerRevision(repoPath, filePath, revision string, timeout time.Duration) ([]byte, FileContentResult) {
	switch {
	case repoPath == "":
		return nil, FileContentResult{HasError: true, Error: "Repository path is required"}
	case filePath == "":
		return nil, FileContentResult{HasError: true, Error: "File path is required"}
	case revision == "":
		return nil, FileContentResult{HasError: true, Error: "Revision is required"}
	}
	relPath, err := toRepoRelativePath(repoPath, filePath)
	if err != nil {
		return nil, FileContentResult{HasError: true, Error: err.Error()}
	}
	g = g.forGitOperation()
	ref := revision + ":" + relPath
	data, err := g.runner.viewerRevision(repoPath, ref, timeout)
	if err == nil && isLFSPointer(data) && (g.tryFetchLFSForFile(repoPath, relPath, revision) || g.tryPullLFSForFile(repoPath, relPath)) {
		data, err = g.runner.viewerRevision(repoPath, ref, timeout)
	}
	if err == errViewerTooLarge {
		return nil, FileContentResult{HasError: true, TooLarge: true, Error: err.Error()}
	}
	if err != nil {
		return nil, buildFileContentError(err.Error(), filePath, revision)
	}
	if isLFSPointer(data) {
		return nil, FileContentResult{HasError: true, Error: fmt.Sprintf("File '%s' is stored in Git LFS but the actual content could not be retrieved. Check your connection and download the project files, then reload.", relPath)}
	}
	return data, FileContentResult{}
}

func toRepoRelativePath(repoPath string, filePath string) (string, error) {
	cleaned := filepath.Clean(filePath)
	if cleaned == "." {
		return "", fmt.Errorf("File path must point to a file")
	}

	if filepath.IsAbs(cleaned) {
		rel, err := filepath.Rel(repoPath, cleaned)
		if err != nil {
			return "", fmt.Errorf("Failed to resolve file path: %w", err)
		}
		if rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
			return "", fmt.Errorf("File path must be within the repository")
		}
		return filepath.ToSlash(rel), nil
	}

	if cleaned == ".." || strings.HasPrefix(cleaned, ".."+string(os.PathSeparator)) {
		return "", fmt.Errorf("File path must be within the repository")
	}

	return filepath.ToSlash(cleaned), nil
}

func buildFileContentError(errMsg string, filePath string, revision string) FileContentResult {
	if strings.Contains(errMsg, "does not exist") || strings.Contains(errMsg, "not exist in") {
		return FileContentResult{
			HasError: true,
			Error:    fmt.Sprintf("File '%s' does not exist at revision '%s'", filePath, revision),
		}
	}
	if strings.Contains(errMsg, "bad revision") || strings.Contains(errMsg, "unknown revision") {
		return FileContentResult{
			HasError: true,
			Error:    fmt.Sprintf("Invalid revision: '%s'", revision),
		}
	}
	return FileContentResult{
		HasError: true,
		Error:    fmt.Sprintf("Failed to read file at revision: %s", errMsg),
	}
}

// ReadFileAtRevision returns the content of a file at a specific git revision.
// Uses `git show <revision>:<path>` to retrieve the content.
// The revision can be a commit hash, branch name, tag, HEAD~N, etc.
// For working tree content, use os.ReadFile directly instead.
func (g *GitService) ReadFileAtRevision(repoPath string, filePath string, revision string) FileContentResult {
	return g.readFileAtRevisionWithTimeout(repoPath, filePath, revision, 0)
}

// ReadFileAtRevisionLarge reads viewer text with a 2-minute timeout and the
// same size limit as working-tree text reads (including resolved LFS content).
func (g *GitService) ReadFileAtRevisionLarge(repoPath string, filePath string, revision string) FileContentResult {
	return g.readFileAtRevisionWithTimeout(repoPath, filePath, revision, 2*time.Minute)
}

// FileBase64Result contains the result of reading a binary file from a git revision as base64.
type FileBase64Result struct {
	Success  bool   `json:"success"`
	Data     string `json:"data,omitempty"`     // Base64-encoded file content
	MimeType string `json:"mimeType,omitempty"` // MIME type based on extension
	Size     int64  `json:"size,omitempty"`     // Raw file size in bytes
	Error    string `json:"error,omitempty"`
}

// GetFileAtRevisionBase64 reads a binary file from a git revision and returns it as base64.
// Uses `git show <revision>:<path>` with raw byte capture so binary content (PDFs, etc.)
// is not corrupted by string conversion. The revision can be a commit hash, branch, tag,
// HEAD, HEAD~N, etc.
func (g *GitService) GetFileAtRevisionBase64(repoPath string, filePath string, revision string) FileBase64Result {
	data, result := g.readViewerRevision(repoPath, filePath, revision, 0)
	if result.HasError {
		return FileBase64Result{Error: result.Error}
	}
	if len(data) == 0 {
		return FileBase64Result{Error: fmt.Sprintf("Empty content at %s:%s", revision, filePath)}
	}
	return FileBase64Result{
		Success:  true,
		Data:     base64.StdEncoding.EncodeToString(data),
		MimeType: mimeTypeFromExt(filepath.Ext(filePath)),
		Size:     int64(len(data)),
	}
}

// isLFSPointer checks if raw file content is a Git LFS pointer (not actual file data).
// LFS pointers start with "version https://git-lfs" and are small text files.
func isLFSPointer(data []byte) bool {
	if len(data) > 1024 {
		return false // LFS pointers are always small (<200 bytes)
	}
	return bytes.HasPrefix(data, []byte("version https://git-lfs"))
}

func containsLFSPointerDiff(rawDiff string) bool {
	if rawDiff == "" {
		return false
	}

	// Direct pointer-line changes.
	hasVersionAddOrRemove := strings.Contains(rawDiff, "\n+version https://git-lfs") ||
		strings.Contains(rawDiff, "\n-version https://git-lfs") ||
		strings.HasPrefix(rawDiff, "+version https://git-lfs") ||
		strings.HasPrefix(rawDiff, "-version https://git-lfs")
	if hasVersionAddOrRemove {
		return true
	}

	// Common LFS pointer update case: version line is unchanged context,
	// while oid/size lines are changed (+/-). In this scenario we still want
	// to surface the explicit LFS content-unavailable error.
	hasLfsVersionContext := strings.Contains(rawDiff, "\n version https://git-lfs") ||
		strings.Contains(rawDiff, "\n+version https://git-lfs") ||
		strings.Contains(rawDiff, "\n-version https://git-lfs") ||
		strings.HasPrefix(rawDiff, "version https://git-lfs") ||
		strings.HasPrefix(rawDiff, "+version https://git-lfs") ||
		strings.HasPrefix(rawDiff, "-version https://git-lfs")

	hasPointerPayloadChange := strings.Contains(rawDiff, "\n+oid sha256:") ||
		strings.Contains(rawDiff, "\n-oid sha256:") ||
		strings.HasPrefix(rawDiff, "+oid sha256:") ||
		strings.HasPrefix(rawDiff, "-oid sha256:") ||
		strings.Contains(rawDiff, "\n+size ") ||
		strings.Contains(rawDiff, "\n-size ") ||
		strings.HasPrefix(rawDiff, "+size ") ||
		strings.HasPrefix(rawDiff, "-size ")

	return hasLfsVersionContext && hasPointerPayloadChange
}

func (g *GitService) lfsContentUnavailableError(repoPath string, filePath string) string {
	lfsVersionResult := g.runner.RunGit(repoPath, "lfs", "version")
	if !lfsVersionResult.Success {
		return fmt.Sprintf("File '%s' is stored in Git LFS but the actual content could not be retrieved for diff because git-lfs is unavailable in this environment. Install git-lfs and run 'git lfs pull'.", filePath)
	}

	return fmt.Sprintf("File '%s' is stored in Git LFS but the actual content for this revision is not available locally for diff. The app attempted to fetch it automatically; run 'git lfs pull' and try again if the issue persists.", filePath)
}

// tryPullLFSForFile attempts to hydrate LFS content for the current checkout
// of a specific file path. Returns true when pull succeeds.
func (g *GitService) tryPullLFSForFile(repoPath string, filePath string) bool {
	g = g.forGitOperation()
	lfsCheck := g.runner.RunGit(repoPath, "lfs", "version")
	if !lfsCheck.Success {
		return false
	}

	remote, ok := g.getPreferredRemote(repoPath)
	if !ok {
		return false
	}

	includePath := filepath.ToSlash(strings.TrimPrefix(filePath, "./"))
	pullResult := g.runner.RunGit(repoPath, "lfs", "pull", "--include="+includePath, "--exclude=", remote)
	return pullResult.Success
}

// tryFetchLFSForFile attempts to fetch LFS objects for a specific file at the
// given refs. Returns true if the fetch completed without error (objects may
// now be available). Returns false when git-lfs is not installed or the fetch
// failed.
func (g *GitService) tryFetchLFSForFile(repoPath string, filePath string, refs ...string) bool {
	g = g.forGitOperation()
	// Verify git-lfs is available
	lfsCheck := g.runner.RunGit(repoPath, "lfs", "version")
	if !lfsCheck.Success {
		return false
	}

	remote, ok := g.getPreferredRemote(repoPath)
	if !ok {
		return false
	}

	// Normalise the path for the --include glob (forward slashes, no leading ./).
	includePath := filepath.ToSlash(strings.TrimPrefix(filePath, "./"))
	hadSuccess := false

	refCandidates := make([]string, 0, len(refs)*4)
	seenRefs := map[string]struct{}{}
	addRefCandidate := func(ref string) {
		ref = strings.TrimSpace(ref)
		if ref == "" {
			return
		}
		if _, ok := seenRefs[ref]; ok {
			return
		}
		seenRefs[ref] = struct{}{}
		refCandidates = append(refCandidates, ref)
	}

	for _, ref := range refs {
		ref = strings.TrimSpace(ref)
		if ref == "" {
			continue
		}

		addRefCandidate(ref)

		if strings.HasPrefix(ref, "origin/") {
			addRefCandidate(strings.TrimPrefix(ref, "origin/"))
		}

		if !strings.HasPrefix(ref, "refs/") {
			addRefCandidate("refs/heads/" + ref)
			addRefCandidate("refs/remotes/origin/" + ref)
		}
	}

	for _, ref := range refCandidates {
		args := []string{"lfs", "fetch", "--include=" + includePath, remote, ref}
		result := g.runner.RunGit(repoPath, args...)
		if result.Success {
			hadSuccess = true
		}
	}

	if hadSuccess {
		return true
	}

	// Historical reads can populate the cache. Only working-copy callers
	// may request a pull, which also writes files into the checkout.
	return g.runner.RunGit(repoPath, "lfs", "fetch", "--include="+includePath, remote).Success
}

// EnsureLFSForRefs fetches LFS objects for a specific file at the given branch
// refs. This is exposed to the frontend so specialized diff viewers (image,
// PDF, L5X, 3D) can ensure LFS content is available before attempting to load
// file contents at those revisions.
func (g *GitService) EnsureLFSForRefs(repoPath string, filePath string, refs ...string) OperationResult {
	previewRelease, previewErr := previewMutationLease(repoPath)
	if previewErr != nil {
		return failedOp(previewErr.Error())
	}
	defer previewRelease()

	g = g.forGitOperation()
	done := LogMethod("GitService.EnsureLFSForRefs", map[string]interface{}{"repoPath": repoPath, "filePath": filePath, "refs": refs})
	defer func() { done(nil, nil) }()

	if repoPath == "" {
		return failedOp("Repository path is required")
	}
	if filePath == "" {
		return failedOp("File path is required")
	}

	lfsCheck := g.runner.RunGit(repoPath, "lfs", "version")
	if !lfsCheck.Success {
		return failedOp("Git LFS is not installed")
	}

	includePath := filepath.ToSlash(strings.TrimPrefix(filePath, "./"))
	var lastError string

	for _, ref := range refs {
		ref = strings.TrimSpace(ref)
		if ref == "" {
			continue
		}
		// Resolve the ref (handles plain branch names → origin/<branch>).
		resolved, err := g.resolveBranchRef(repoPath, ref, true)
		if err != nil {
			resolved = ref // Use as-is if resolution fails
		}
		remote, hasRemote := g.getPreferredRemote(repoPath)
		if !hasRemote {
			lastError = "No remote configured"
			continue
		}
		args := []string{"lfs", "fetch", "--include=" + includePath, remote, resolved}
		result := g.runner.RunGit(repoPath, args...)
		if !result.Success {
			lastError = getErrorMessage(result)
		}
	}

	if lastError != "" {
		// Return success anyway — best-effort. The viewer will show its own error
		// if objects are still missing.
		return successOp("LFS fetch completed with warnings")
	}
	return successOp("LFS objects fetched")
}

// EnsureOriginLFSForRef fetches LFS objects for one immutable ref from origin.
// A missing git-lfs installation is explicit but non-fatal because snapshots can
// still be used for non-LFS files.
func (g *GitService) EnsureOriginLFSForRef(repoPath string, ref string) OperationResult {
	previewRelease, previewErr := previewMutationLease(repoPath)
	if previewErr != nil {
		return failedOp(previewErr.Error())
	}
	defer previewRelease()

	g = g.forGitOperation()
	if repoPath == "" {
		return failedOp("Repository path is required")
	}
	if strings.TrimSpace(ref) == "" {
		return failedOp("Reference is required")
	}
	if _, err := g.OriginRemoteURL(repoPath); err != nil {
		return failedOp(err.Error())
	}

	lfsCheck := g.runner.RunGit(repoPath, "lfs", "version")
	if !lfsCheck.Success {
		available := false
		return OperationResult{
			Success:      true,
			Message:      "Git LFS is not installed; LFS objects were not hydrated",
			LFSAvailable: &available,
		}
	}

	result := g.runner.RunGit(repoPath, "lfs", "fetch", "origin", ref)
	if !result.Success {
		available := true
		return OperationResult{
			Success:      false,
			Error:        "Failed to fetch LFS objects: " + getErrorMessage(result),
			LFSAvailable: &available,
		}
	}

	available := true
	return OperationResult{
		Success:      true,
		Message:      "LFS objects fetched",
		LFSAvailable: &available,
	}
}

// Branches reads ref metadata directly. Subjects, terminal colors and linked
// worktree markers in human-readable branch listings are not branch metadata.
func (g *GitService) Branches(repoPath string) BranchList {
	done := LogMethod("GitService.Branches", map[string]interface{}{"repoPath": repoPath})
	defer func() { done(nil, nil) }()
	result := BranchList{Local: []BranchInfo{}, Remote: []BranchInfo{}}
	current := g.runner.RunGit(repoPath, "branch", "--show-current")
	if current.Success {
		result.Current = trimOutput(current.Stdout)
	}
	refs := g.runner.RunGit(repoPath, "for-each-ref",
		"--format=%(refname)%00%(upstream:short)%00%(committerdate:unix)%00%(symref)", "refs/heads", "refs/remotes")
	if !refs.Success {
		result.HasError = true
		result.Error = "Failed to get branches: " + refs.Stderr
		return result
	}
	for _, line := range strings.Split(refs.Stdout, "\n") {
		fields := strings.Split(line, "\x00")
		if len(fields) != 4 || fields[3] != "" {
			continue
		}
		if remote, ok := strings.CutPrefix(fields[0], "refs/remotes/"); ok {
			result.Remote = append(result.Remote, BranchInfo{Name: remote, IsRemote: true})
			continue
		}
		name, ok := strings.CutPrefix(fields[0], "refs/heads/")
		if !ok {
			continue
		}
		branch := BranchInfo{Name: name, IsCurrent: name == result.Current, Upstream: fields[1]}
		if branch.Upstream == "" {
			branch.Upstream, _ = configuredBranchUpstream(g.runner, repoPath, name)
		}
		branch.LastUpdatedUnix, _ = strconv.ParseInt(fields[2], 10, 64)
		result.Local = append(result.Local, branch)
	}
	return result
}

// CheckoutBranch switches to an existing branch.
// Fails if there are uncommitted changes to prevent accidental loss.
func (g *GitService) CheckoutBranch(repoPath string, branchName string) OperationResult {
	g, finishWrite, guardErr := g.reserveProject(repoPath)
	if guardErr != nil {
		return failedOp(guardErr.Error())
	}
	defer finishWrite()

	g = g.forGitOperation()
	defer g.publishRepoMutation(repoPath, RepoMutationCheckout)
	done := LogMethod("GitService.CheckoutBranch", map[string]interface{}{"repoPath": repoPath, "branchName": branchName})
	defer func() { done(nil, nil) }()
	if branchName == "" {
		return failedOp("Branch name is required")
	}

	if err := g.requireCleanWorkingTree(repoPath); err != nil {
		return failedOp(err.Error())
	}

	result := g.runner.RunGit(repoPath, "checkout", branchName)
	if !result.Success {
		errMsg := getErrorMessage(result)
		if strings.Contains(errMsg, "did not match any") {
			return failedOp(fmt.Sprintf("Branch '%s' does not exist", branchName))
		}
		return failedOp("Failed to switch branch: " + errMsg)
	}

	return successOp(fmt.Sprintf("Switched to branch '%s'", branchName))
}

// CreateBranchAndCheckout creates a new branch and switches to it.
// Fails if there are uncommitted changes or if the branch name is invalid.
func (g *GitService) CreateBranchAndCheckout(repoPath string, branchName string) OperationResult {
	g, finishWrite, guardErr := g.reserveProject(repoPath)
	if guardErr != nil {
		return failedOp(guardErr.Error())
	}
	defer finishWrite()

	g = g.forGitOperation()
	defer g.publishRepoMutation(repoPath, RepoMutationCheckout)
	done := LogMethod("GitService.CreateBranchAndCheckout", map[string]interface{}{"repoPath": repoPath, "branchName": branchName})
	defer func() { done(nil, nil) }()
	if branchName == "" {
		return failedOp("Branch name is required")
	}

	if err := g.requireCleanWorkingTree(repoPath); err != nil {
		return failedOp(err.Error())
	}

	// Validate branch name (git's ref naming rules)
	if strings.ContainsAny(branchName, " \t\n~^:?*[\\") {
		return failedOp("Invalid branch name. Branch names cannot contain spaces or special characters like ~ ^ : ? * [ \\")
	}

	result := g.runner.RunGit(repoPath, "checkout", "-b", branchName)
	if !result.Success {
		errMsg := getErrorMessage(result)
		if strings.Contains(errMsg, "already exists") {
			return failedOp(fmt.Sprintf("Branch '%s' already exists", branchName))
		}
		return failedOp("Failed to create branch: " + errMsg)
	}

	return successOp(fmt.Sprintf("Created and switched to new branch '%s'", branchName))
}

// RenameBranch only changes a local, untracked branch.
func (g *GitService) RenameBranch(repoPath string, oldName string, newName string, confirm bool) OperationResult {
	g, finishWrite, guardErr := g.reserveProject(repoPath)
	if guardErr != nil {
		return failedOp(guardErr.Error())
	}
	defer finishWrite()

	done := LogMethod("GitService.RenameBranch", map[string]interface{}{"repoPath": repoPath, "oldName": oldName, "newName": newName, "confirm": confirm})
	defer func() { done(nil, nil) }()

	if err := requireConfirmation(confirm); err != nil {
		return failedOp(err.Error())
	}

	oldName = strings.TrimSpace(oldName)
	newName = strings.TrimSpace(newName)

	if oldName == "" || newName == "" {
		return failedOp("Old and new branch names are required")
	}
	if oldName == newName {
		return failedOp("New branch name must be different from the current name")
	}
	upstream := g.getLocalBranchUpstream(repoPath, oldName)
	if check := g.requireBranchManagement(repoPath, upstream, oldName, newName); !check.Success {
		return check
	}

	nameValidation := g.runner.RunGit(repoPath, "check-ref-format", "--branch", newName)
	// --branch expands checkout shorthand such as @{-1}. Only accept the exact
	// name checked above, so Git cannot substitute a protected destination.
	if !nameValidation.Success || trimOutput(nameValidation.Stdout) != newName {
		return failedOp("Choose a valid new branch name. Enter the branch name directly instead of using a shortcut.")
	}

	if !g.localBranchExists(repoPath, oldName) {
		return failedOp(fmt.Sprintf("Branch '%s' does not exist", oldName))
	}
	if g.localBranchExists(repoPath, newName) {
		return failedOp(fmt.Sprintf("Branch '%s' already exists", newName))
	}

	renameResult := g.runner.RunGit(repoPath, "branch", "-m", oldName, newName)
	if !renameResult.Success {
		return failedOp("Failed to rename branch: " + getErrorMessage(renameResult))
	}

	return successOp(fmt.Sprintf("Renamed branch '%s' to '%s'", oldName, newName))
}

// DeleteBranch never removes a shared branch.
func (g *GitService) DeleteBranch(repoPath string, branchName string, confirm bool) OperationResult {
	g, finishWrite, guardErr := g.reserveProject(repoPath)
	if guardErr != nil {
		return failedOp(guardErr.Error())
	}
	defer finishWrite()

	done := LogMethod("GitService.DeleteBranch", map[string]interface{}{"repoPath": repoPath, "branchName": branchName, "confirm": confirm})
	defer func() { done(nil, nil) }()

	if err := requireConfirmation(confirm); err != nil {
		return failedOp(err.Error())
	}

	branchName = strings.TrimSpace(branchName)
	if branchName == "" {
		return failedOp("Branch name is required")
	}
	upstream := g.getLocalBranchUpstream(repoPath, branchName)
	if check := g.requireBranchManagement(repoPath, upstream, branchName); !check.Success {
		return check
	}
	if !g.localBranchExists(repoPath, branchName) {
		return failedOp(fmt.Sprintf("Branch '%s' does not exist", branchName))
	}

	currentBranch, err := g.GetCurrentBranch(repoPath)
	if err != nil {
		return failedOp("Failed to determine current branch: " + err.Error())
	}
	if currentBranch == branchName {
		return failedOp("Cannot delete the currently checked-out branch")
	}

	deleteLocalResult := g.runner.RunGit(repoPath, "branch", "-D", branchName)
	if !deleteLocalResult.Success {
		return failedOp("Could not delete the local branch. Check that it is not open in another copy.")
	}

	return successOp(fmt.Sprintf("Deleted local branch '%s'", branchName))
}

// ResetHardHead resets the working directory to HEAD, discarding all uncommitted changes.
// This is the "Rewind" feature - returns to the last committed state.
// Requires confirm=true as a safety measure for destructive operations.
// This is a composite operation that combines ResetHard("HEAD") + Clean().
// For finer control, use ResetHard() and Clean() separately.
func (g *GitService) ResetHardHead(repoPath string, confirm bool) OperationResult {
	previewRelease, previewErr := previewMutationLease(repoPath)
	if previewErr != nil {
		return failedOp(previewErr.Error())
	}
	defer previewRelease()

	defer g.publishRepoMutation(repoPath, RepoMutationOther)
	done := LogMethod("GitService.ResetHardHead", map[string]interface{}{"repoPath": repoPath, "confirm": confirm})
	defer func() { done(nil, nil) }()
	if err := requireConfirmation(confirm); err != nil {
		return failedOp(err.Error())
	}

	hasChanges, err := g.HasChanges(repoPath)
	if err != nil {
		return failedOp("Failed to check status: " + err.Error())
	}
	if !hasChanges {
		return failedOp("No changes to rewind")
	}

	// Reset tracked files using primitive
	resetResult := g.ResetHard(repoPath, "HEAD")
	if !resetResult.Success {
		return failedOp("Failed to rewind: " + resetResult.Error)
	}

	// Clean untracked files using primitive (ignore failure - may have nothing to clean)
	g.Clean(repoPath)

	return successOp("Rewound to last snapshot. All uncommitted changes have been discarded.")
}

// ResetSoftHead undoes the last n commits, keeping changes staged.
// This is the "Undo Last Save" feature - changes remain in the working directory.
// Requires confirm=true as a safety measure for destructive operations.
// This is a wrapper around ResetSoft() with validation.
func (g *GitService) ResetSoftHead(repoPath string, n int, confirm bool) OperationResult {
	previewRelease, previewErr := previewMutationLease(repoPath)
	if previewErr != nil {
		return failedOp(previewErr.Error())
	}
	defer previewRelease()

	done := LogMethod("GitService.ResetSoftHead", map[string]interface{}{"repoPath": repoPath, "n": n, "confirm": confirm})
	defer func() { done(nil, nil) }()
	if err := requireConfirmation(confirm); err != nil {
		return failedOp(err.Error())
	}

	if n <= 0 {
		return failedOp("Number of commits to undo must be greater than 0")
	}

	// Verify sufficient commit history exists
	commits, err := g.GetRecentCommits(repoPath, n+1)
	if err != nil || len(commits) < n {
		return failedOp(fmt.Sprintf("Cannot undo %d commit(s). Not enough commits in history.", n))
	}

	// Use primitive
	resetResult := g.ResetSoft(repoPath, fmt.Sprintf("HEAD~%d", n))
	if !resetResult.Success {
		return failedOp("Failed to undo commits: " + resetResult.Error)
	}

	plural := pluralize("commit", n)
	return successOp(fmt.Sprintf("Undid last %d %s. Your changes are still staged.", n, plural))
}

// DiscardAll discards all uncommitted changes in the working directory.
// This includes modified files, staged changes, and untracked files.
// Requires confirm=true as a safety measure for destructive operations.
// This is a composite operation that combines UnstageAll() + RestoreAll() + Clean().
// For finer control, use those methods separately.
func (g *GitService) DiscardAll(repoPath string, confirm bool) OperationResult {
	g, finishWrite, guardErr := g.reserveProject(repoPath)
	if guardErr != nil {
		return failedOp(guardErr.Error())
	}
	defer finishWrite()

	defer g.publishRepoMutation(repoPath, RepoMutationOther)
	done := LogMethod("GitService.DiscardAll", map[string]interface{}{"repoPath": repoPath, "confirm": confirm})
	defer func() { done(nil, nil) }()
	if err := requireConfirmation(confirm); err != nil {
		return failedOp(err.Error())
	}

	hasChanges, err := g.HasChanges(repoPath)
	if err != nil {
		return failedOp("Failed to check status: " + err.Error())
	}
	if !hasChanges {
		return failedOp("No changes to discard")
	}

	// First unstage any staged changes
	g.UnstageAll(repoPath) // Ignore error - may have nothing staged

	// Restore tracked files to HEAD state using primitive
	restoreResult := g.RestoreAll(repoPath)
	if !restoreResult.Success {
		return failedOp("Failed to discard changes: " + restoreResult.Error)
	}

	// Clean untracked files using primitive (ignore failure - may have nothing to clean)
	g.Clean(repoPath)

	return successOp("All changes have been discarded")
}

// DiscardFile discards changes to a specific file.
// For untracked files, the file is deleted. For tracked files, changes are reverted to HEAD.
// Requires confirm=true as a safety measure for destructive operations.
// This is a composite operation that combines Unstage() + Restore() or file deletion.
// For finer control, use those methods separately.
func (g *GitService) DiscardFile(repoPath string, filePath string, confirm bool) OperationResult {
	g, finishWrite, guardErr := g.reserveProject(repoPath)
	if guardErr != nil {
		return failedOp(guardErr.Error())
	}
	defer finishWrite()

	defer g.publishRepoMutation(repoPath, RepoMutationOther)
	done := LogMethod("GitService.DiscardFile", map[string]interface{}{"repoPath": repoPath, "filePath": filePath, "confirm": confirm})
	defer func() { done(nil, nil) }()
	if err := requireConfirmation(confirm); err != nil {
		return failedOp(err.Error())
	}

	if filePath == "" {
		return failedOp("File path is required")
	}

	// Check if file has changes
	statusResult := g.runner.RunGit(repoPath, "status", "--porcelain", "--", filePath)
	if !statusResult.Success || trimOutput(statusResult.Stdout) == "" {
		return failedOp("File has no changes to discard")
	}

	// Handle untracked files by deleting them
	if len(statusResult.Stdout) >= 2 && statusResult.Stdout[:2] == "??" {
		fullPath := filepath.Join(repoPath, filePath)
		if err := os.Remove(fullPath); err != nil {
			return failedOp("Failed to remove untracked file: " + err.Error())
		}
		return successOp(fmt.Sprintf("Removed untracked file '%s'", filePath))
	}

	// For tracked files: first unstage if staged, then restore
	g.Unstage(repoPath, filePath) // Ignore error - may not be staged

	restoreResult := g.Restore(repoPath, filePath)
	if !restoreResult.Success {
		return failedOp("Failed to discard changes: " + restoreResult.Error)
	}

	return successOp(fmt.Sprintf("Discarded changes to '%s'", filePath))
}

// ============================================================================
// v2 Additions - Stash Operations
// ============================================================================

// StashEntry represents a single stash entry
type StashEntry struct {
	Index   int    `json:"index"`
	Name    string `json:"name"`    // e.g., "stash@{0}"
	Message string `json:"message"` // Stash message
	Branch  string `json:"branch"`  // Branch the stash was created on
}

// StashPush creates a new stash with an optional message.
// Stashes all tracked changes (staged and unstaged).
func (g *GitService) StashPush(repoPath string, message string) OperationResult {
	previewRelease, previewErr := previewMutationLease(repoPath)
	if previewErr != nil {
		return failedOp(previewErr.Error())
	}
	defer previewRelease()

	done := LogMethod("GitService.StashPush", map[string]interface{}{"repoPath": repoPath, "message": message})
	defer func() { done(nil, nil) }()
	hasChanges, err := g.HasChanges(repoPath)
	if err != nil {
		return failedOp(localChangesCheckError)
	}
	if !hasChanges {
		return failedOp("No changes to stash")
	}

	args := []string{"stash", "push"}
	if message != "" {
		args = append(args, "-m", message)
	}

	result := g.runner.RunGit(repoPath, args...)
	if !result.Success {
		return failedOp("Failed to stash changes: " + getErrorMessage(result))
	}

	return successOp("Changes stashed successfully")
}

// StashPop applies the most recent stash and removes it from the stash list.
func (g *GitService) StashPop(repoPath string) OperationResult {
	previewRelease, previewErr := previewMutationLease(repoPath)
	if previewErr != nil {
		return failedOp(previewErr.Error())
	}
	defer previewRelease()

	g = g.forGitOperation()
	defer g.publishRepoMutation(repoPath, RepoMutationStash)
	done := LogMethod("GitService.StashPop", map[string]interface{}{"repoPath": repoPath})
	defer func() { done(nil, nil) }()
	result := g.runner.RunGit(repoPath, "stash", "pop")
	if !result.Success {
		errMsg := getErrorMessage(result)
		if strings.Contains(errMsg, "No stash entries") {
			return failedOp("No stashes to apply")
		}
		if strings.Contains(errMsg, "CONFLICT") || strings.Contains(errMsg, "conflict") {
			return failedOp("Conflict while applying stash. Please resolve conflicts manually.")
		}
		return failedOp("Failed to apply stash: " + errMsg)
	}

	return successOp("Stash applied and removed")
}

// StashList returns all stash entries.
func (g *GitService) StashList(repoPath string) ([]StashEntry, error) {
	result := g.runner.RunGit(repoPath, "stash", "list", "--pretty=format:%gd|%gs")
	if !result.Success {
		return nil, fmt.Errorf("failed to list stashes: %s", getErrorMessage(result))
	}

	output := strings.TrimSpace(result.Stdout)
	if output == "" {
		return []StashEntry{}, nil
	}

	lines := strings.Split(output, "\n")
	entries := make([]StashEntry, 0, len(lines))
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}

		parts := strings.SplitN(line, "|", 2)
		// Parse index from stash ref like "stash@{0}"
		stashIdx := len(entries) // fallback to order in list
		if len(parts[0]) > 0 {
			// Extract number from "stash@{N}"
			if start := strings.Index(parts[0], "{"); start >= 0 {
				if end := strings.Index(parts[0], "}"); end > start {
					if n, err := strconv.Atoi(parts[0][start+1 : end]); err == nil {
						stashIdx = n
					}
				}
			}
		}

		entry := StashEntry{
			Index: stashIdx,
			Name:  parts[0],
		}
		if len(parts) > 1 {
			entry.Message = parts[1]
			// Extract branch from message like "WIP on main: abc123 commit msg"
			if strings.HasPrefix(entry.Message, "WIP on ") || strings.HasPrefix(entry.Message, "On ") {
				if colonIdx := strings.Index(entry.Message, ":"); colonIdx > 0 {
					branchPart := entry.Message[:colonIdx]
					if spaceIdx := strings.LastIndex(branchPart, " "); spaceIdx > 0 {
						entry.Branch = branchPart[spaceIdx+1:]
					}
				}
			}
		}
		entries = append(entries, entry)
	}

	return entries, nil
}

// StashDrop removes a specific stash entry by index.
// Requires confirm=true as a safety measure.
func (g *GitService) StashDrop(repoPath string, index int, confirm bool) OperationResult {
	previewRelease, previewErr := previewMutationLease(repoPath)
	if previewErr != nil {
		return failedOp(previewErr.Error())
	}
	defer previewRelease()

	done := LogMethod("GitService.StashDrop", map[string]interface{}{"repoPath": repoPath, "index": index, "confirm": confirm})
	defer func() { done(nil, nil) }()
	if err := requireConfirmation(confirm); err != nil {
		return failedOp(err.Error())
	}

	stashRef := fmt.Sprintf("stash@{%d}", index)
	result := g.runner.RunGit(repoPath, "stash", "drop", stashRef)
	if !result.Success {
		errMsg := getErrorMessage(result)
		if strings.Contains(errMsg, "does not exist") || strings.Contains(errMsg, "No stash entries") {
			return failedOp(fmt.Sprintf("Stash entry %s does not exist", stashRef))
		}
		return failedOp("Failed to drop stash: " + errMsg)
	}

	return successOp(fmt.Sprintf("Dropped %s", stashRef))
}

// Keep the existing binding for Branch and save. Creating a branch preserves
// the pending files at the same revision. Switching to another requires a save.
func (g *GitService) StashAndSwitchBranch(repoPath string, targetBranch string, createNew bool) OperationResult {
	if !createNew {
		return g.CheckoutBranch(repoPath, targetBranch)
	}
	g, finishWrite, guardErr := g.reserveProject(repoPath)
	if guardErr != nil {
		return failedOp(guardErr.Error())
	}
	defer finishWrite()

	g = g.forGitOperation()
	defer g.publishRepoMutation(repoPath, RepoMutationStash)
	done := LogMethod("GitService.StashAndSwitchBranch", map[string]interface{}{"repoPath": repoPath, "targetBranch": targetBranch, "createNew": createNew})
	defer func() { done(nil, nil) }()
	if targetBranch == "" {
		return failedOp("Branch name is required")
	}

	// A new branch starts at the same snapshot. Switching directly preserves
	// the index (including rename pairs) and all unselected working changes,
	// including before the first snapshot when Git cannot stash.
	if !g.runner.RunGit(repoPath, "rev-parse", "--verify", "HEAD").Success {
		if ready := g.requireSaveBranch(repoPath); !ready.Success {
			return ready
		}
	}
	if !g.runner.RunGit(repoPath, "check-ref-format", "--branch", targetBranch).Success {
		return failedOp("That branch name is unavailable. Choose a valid new branch name and try again.")
	}
	if result := g.runner.RunGit(repoPath, "checkout", "-b", targetBranch); !result.Success {
		return failedOp("The new branch could not be created. Choose another branch name and try again.")
	}
	return successOp("New branch created with your unsaved changes.")
}

// ============================================================================
// External operation detection
// ============================================================================

// MergeState describes operations and locks owned by Git in this working copy.
// IOFabrik only observes these operations. Its own reviews live in the session store.
type MergeState struct {
	// Core merge state
	InMerge       bool `json:"inMerge"`
	InSquashMerge bool `json:"inSquashMerge"` // .git/SQUASH_MSG exists (squash merge in progress)
	InRebase      bool `json:"inRebase"`
	HasConflicts  bool `json:"hasConflicts"`

	// Additional stuck states
	InCherryPick bool `json:"inCherryPick"` // .git/CHERRY_PICK_HEAD exists
	InRevert     bool `json:"inRevert"`     // .git/REVERT_HEAD exists
	InBisect     bool `json:"inBisect"`     // .git/BISECT_LOG exists
	InAM         bool `json:"inAM"`         // .git/rebase-apply/applying exists
	IsDetached   bool `json:"isDetached"`   // HEAD points to commit hash, not branch
	HasLockFile  bool `json:"hasLockFile"`  // One or more Git lock files exist

	// Additional context
	DetachedAt  string   `json:"detachedAt,omitempty"`  // Commit hash when detached
	LockFiles   []string `json:"lockFiles,omitempty"`   // List of lock files found
	StuckType   string   `json:"stuckType,omitempty"`   // Primary stuck state type for UI
	UserMessage string   `json:"userMessage,omitempty"` // User-friendly explanation
}

func (s MergeState) operationInProgress() bool {
	return s.StuckType != "" && s.StuckType != "detached"
}

// GetMergeState only reads the worktree's own administrative files and index.
// A detached checkout can also have an operation pending. Report that first.
func (g *GitService) GetMergeState(repoPath string) MergeState {
	names := []string{
		"MERGE_HEAD", "SQUASH_MSG", "CHERRY_PICK_HEAD", "REVERT_HEAD", "sequencer",
		"rebase-merge", "rebase-apply", "rebase-apply/applying",
		"BISECT_LOG", "BISECT_START", "HEAD", "index.lock", "HEAD.lock", "config.lock",
	}
	paths, err := gitAdminPaths(g.runner, repoPath, names...)
	if err != nil {
		return MergeState{}
	}
	files := make(map[string]string, len(names))
	for i, name := range names {
		files[name] = paths[i]
	}
	exists := func(name string) bool {
		_, err := os.Stat(files[name])
		return !os.IsNotExist(err)
	}
	unmerged := g.runner.RunGit(repoPath, "ls-files", "-u", "-z")
	state := MergeState{
		InMerge:       exists("MERGE_HEAD"),
		InSquashMerge: exists("SQUASH_MSG"),
		InCherryPick:  exists("CHERRY_PICK_HEAD"),
		InRevert:      exists("REVERT_HEAD"),
		InAM:          exists("rebase-apply/applying"),
		InBisect:      exists("BISECT_LOG") || exists("BISECT_START"),
		HasConflicts:  unmerged.Stdout != "",
	}
	state.InRebase = exists("rebase-merge") || (!state.InAM && exists("rebase-apply"))
	if data, err := os.ReadFile(files["HEAD"]); err == nil && !strings.HasPrefix(string(data), "ref:") {
		state.IsDetached = true
		state.DetachedAt = strings.TrimSpace(string(data))
	}
	for _, name := range []string{"index.lock", "HEAD.lock", "config.lock"} {
		if exists(name) {
			state.LockFiles = append(state.LockFiles, name)
		}
	}
	state.HasLockFile = len(state.LockFiles) > 0
	switch {
	case state.HasLockFile:
		state.StuckType = "locked"
		state.UserMessage = "This project is locked. Wait for the other operation to finish, then refresh."
	case state.InMerge:
		state.StuckType = "merge"
	case state.InSquashMerge:
		state.StuckType = "squash-merge"
	case state.InAM:
		state.StuckType = "am"
	case state.InRebase:
		state.StuckType = "rebase"
	case state.InCherryPick:
		state.StuckType = "cherry-pick"
	case state.InRevert:
		state.StuckType = "revert"
	case state.InBisect:
		state.StuckType = "bisect"
	case state.HasConflicts || exists("sequencer"):
		state.StuckType = "operation"
	case !unmerged.Success:
		state.StuckType = "operation"
		state.UserMessage = localChangesCheckError
	case state.IsDetached:
		state.StuckType = "detached"
		state.UserMessage = "You're not on any branch. Create a branch to save your work."
	}
	if state.operationInProgress() && state.UserMessage == "" {
		state.UserMessage = "Finish or cancel the operation where it was started, then refresh this project."
	}
	return state
}

func (g *GitService) resolveBranchRef(repoPath string, branch string, preferRemote bool) (string, error) {
	branch = strings.TrimSpace(branch)
	if branch == "" {
		return "", fmt.Errorf("branch name is required")
	}

	// A fully-qualified ref is already unambiguous. Change Request snapshots pass
	// refs/iofabrik/... names here, and prefixing them with a remote would
	// only work by accident through the fallback below.
	if strings.HasPrefix(branch, "refs/") {
		if g.runner.RunGit(repoPath, "rev-parse", "--verify", branch).Success {
			return branch, nil
		}
		return "", fmt.Errorf("ref '%s' not found", branch)
	}

	preferredRemote, hasRemote := g.getPreferredRemote(repoPath)

	if preferRemote {
		if hasRemote {
			remoteRef := "refs/remotes/" + preferredRemote + "/" + branch
			if g.runner.RunGit(repoPath, "rev-parse", "--verify", remoteRef).Success {
				return remoteRef, nil
			}
		}
		if g.runner.RunGit(repoPath, "rev-parse", "--verify", "refs/heads/"+branch).Success {
			return "refs/heads/" + branch, nil
		}
		return "", fmt.Errorf("branch '%s' not found locally or on remote", branch)
	}

	if g.runner.RunGit(repoPath, "rev-parse", "--verify", "refs/heads/"+branch).Success {
		return "refs/heads/" + branch, nil
	}
	if hasRemote {
		remoteRef := "refs/remotes/" + preferredRemote + "/" + branch
		if g.runner.RunGit(repoPath, "rev-parse", "--verify", remoteRef).Success {
			return remoteRef, nil
		}
	}

	return "", fmt.Errorf("branch '%s' not found locally or on remote", branch)
}

func safeRepoRelativePath(repoPath string, relativePath string) (string, error) {
	cleanRelative := filepath.Clean(filepath.FromSlash(relativePath))
	if cleanRelative == "." || cleanRelative == "" || filepath.IsAbs(cleanRelative) {
		return "", fmt.Errorf("invalid relative path")
	}

	fullPath := filepath.Join(repoPath, cleanRelative)
	rel, err := filepath.Rel(repoPath, fullPath)
	if err != nil {
		return "", err
	}
	if rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("path escapes repository")
	}

	return fullPath, nil
}

// CreateBranchFromDetached creates a new branch from the current detached HEAD position.
// This saves the user's work by attaching it to a named branch.
func (g *GitService) CreateBranchFromDetached(repoPath string, branchName string) OperationResult {
	previewRelease, previewErr := previewMutationLease(repoPath)
	if previewErr != nil {
		return failedOp(previewErr.Error())
	}
	defer previewRelease()

	g = g.forGitOperation()
	if branchName == "" {
		return failedOp("Branch name is required")
	}

	state := g.GetMergeState(repoPath)
	if !state.IsDetached {
		return failedOp("Not in detached HEAD state")
	}

	// Create and checkout the new branch
	result := g.runner.RunGit(repoPath, "checkout", "-b", branchName)
	if !result.Success {
		errMsg := getErrorMessage(result)
		if strings.Contains(errMsg, "already exists") {
			return failedOp(fmt.Sprintf("Branch '%s' already exists. Choose a different name.", branchName))
		}
		return failedOp("Failed to create branch: " + errMsg)
	}

	return successOp(fmt.Sprintf("Created branch '%s' and switched to it. Your work is now saved.", branchName))
}

// ============================================================================
// JSON Helpers
// ============================================================================

// parseJSON parses JSON data into a struct
func parseJSON(data []byte, v interface{}) error {
	return json.Unmarshal(data, v)
}

// formatJSON formats a value as indented JSON
func formatJSON(v interface{}) ([]byte, error) {
	return json.MarshalIndent(v, "", "  ")
}
