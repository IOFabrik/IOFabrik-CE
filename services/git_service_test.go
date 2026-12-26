package services

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// createTestRepo creates a temporary git repository for testing
func createTestRepo(t *testing.T) string {
	t.Helper()

	// Create temp directory
	tmpDir, err := os.MkdirTemp("", "iofabrik-test-*")
	if err != nil {
		t.Fatalf("Failed to create temp dir: %v", err)
	}

	// Initialize git repo
	cmd := exec.Command("git", "init")
	cmd.Dir = tmpDir
	if err := cmd.Run(); err != nil {
		os.RemoveAll(tmpDir)
		t.Fatalf("Failed to init git repo: %v", err)
	}

	// Configure git user for commits
	cmd = exec.Command("git", "config", "user.name", "Test User")
	cmd.Dir = tmpDir
	cmd.Run()

	cmd = exec.Command("git", "config", "user.email", "test@example.com")
	cmd.Dir = tmpDir
	cmd.Run()

	return tmpDir
}

// Save fixtures use an explicit current branch without a default preference.
func createSaveTestRepo(t *testing.T) string {
	t.Helper()
	repo := createTestRepo(t)
	runGitCmd(t, repo, "symbolic-ref", "HEAD", "refs/heads/main")
	return repo
}

// cleanupTestRepo removes a temporary test repository
func cleanupTestRepo(t *testing.T, path string) {
	t.Helper()
	os.RemoveAll(path)
}

func runGitCmd(t *testing.T, dir string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %s failed: %v\n%s", strings.Join(args, " "), err, string(output))
	}
}

func runGitOutput(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	output, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %s failed: %v\n%s", strings.Join(args, " "), err, string(output))
	}
	return string(output)
}

func createTextConflictRepo(t *testing.T, filePath string, base []byte, current []byte, incoming []byte) string {
	t.Helper()
	repoPath := createTestRepo(t)
	runGitCmd(t, repoPath, "config", "core.autocrlf", "false")
	fullPath := filepath.Join(repoPath, filepath.FromSlash(filePath))
	if err := os.MkdirAll(filepath.Dir(fullPath), 0755); err != nil {
		cleanupTestRepo(t, repoPath)
		t.Fatalf("create conflict directory: %v", err)
	}
	if err := os.WriteFile(fullPath, base, 0644); err != nil {
		cleanupTestRepo(t, repoPath)
		t.Fatalf("write base conflict content: %v", err)
	}
	runGitCmd(t, repoPath, "add", "--", filePath)
	runGitCmd(t, repoPath, "commit", "-m", "base")
	mainBranch := strings.TrimSpace(runGitOutput(t, repoPath, "branch", "--show-current"))

	runGitCmd(t, repoPath, "checkout", "-b", "incoming-test")
	if err := os.WriteFile(fullPath, incoming, 0644); err != nil {
		cleanupTestRepo(t, repoPath)
		t.Fatalf("write incoming conflict content: %v", err)
	}
	runGitCmd(t, repoPath, "add", "--", filePath)
	runGitCmd(t, repoPath, "commit", "-m", "incoming")

	runGitCmd(t, repoPath, "checkout", mainBranch)
	if err := os.WriteFile(fullPath, current, 0644); err != nil {
		cleanupTestRepo(t, repoPath)
		t.Fatalf("write current conflict content: %v", err)
	}
	runGitCmd(t, repoPath, "add", "--", filePath)
	runGitCmd(t, repoPath, "commit", "-m", "current")
	merge := exec.Command("git", "merge", "incoming-test")
	merge.Dir = repoPath
	if output, err := merge.CombinedOutput(); err == nil {
		cleanupTestRepo(t, repoPath)
		t.Fatalf("expected merge conflict, output: %s", output)
	}
	return repoPath
}

func createBareRemoteAndLink(t *testing.T, repoPath string) string {
	t.Helper()
	return createBareRemoteAndLinkWithName(t, repoPath, "origin")
}

func createBareRemoteAndLinkWithName(t *testing.T, repoPath string, remoteName string) string {
	t.Helper()

	remoteDir, err := os.MkdirTemp("", "iofabrik-remote-*.git")
	if err != nil {
		t.Fatalf("Failed to create remote temp dir: %v", err)
	}

	runGitCmd(t, remoteDir, "init", "--bare")
	runGitCmd(t, repoPath, "remote", "add", remoteName, remoteDir)

	return remoteDir
}

func TestOriginRemoteURLRequiresOrigin(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)
	createBareRemoteAndLinkWithName(t, repoPath, "upstream")

	if _, err := NewGitService().OriginRemoteURL(repoPath); err == nil {
		t.Fatal("expected missing origin to fail instead of falling back to upstream")
	}
}

func TestOriginRemoteBranchesAndTrackingUpstream(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)
	remotePath := createBareRemoteAndLink(t, repoPath)
	defer os.RemoveAll(remotePath)

	os.WriteFile(filepath.Join(repoPath, "control.txt"), []byte("initial"), 0644)
	runGitCmd(t, repoPath, "add", "control.txt")
	runGitCmd(t, repoPath, "commit", "-m", "initial")
	runGitCmd(t, repoPath, "branch", "-M", "main")
	runGitCmd(t, repoPath, "push", "-u", "origin", "main")

	svc := NewGitService()
	branches, err := svc.OriginRemoteBranches(repoPath)
	if err != nil {
		t.Fatalf("list origin branches: %v", err)
	}
	if len(branches) != 1 || branches[0].Name != "main" || branches[0].OID == "" {
		t.Fatalf("unexpected origin branches: %#v", branches)
	}
	if upstream, ok := svc.OriginTrackingUpstream(repoPath, "main"); !ok || upstream != "origin/main" {
		t.Fatalf("expected origin/main tracking upstream, got %q ok=%v", upstream, ok)
	}
}

// TestOriginTrackingUpstream_RestrictedRefspec verifies that a branch published
// with its upstream in config is still recognized as tracking origin/<branch>
// even when a restricted fetch refspec prevents native `%(upstream)` resolution.
// This mirrors the single-branch-clone state that blocked Change Request creation.
func TestOriginTrackingUpstream_RestrictedRefspec(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)
	remotePath := createBareRemoteAndLink(t, repoPath)
	defer os.RemoveAll(remotePath)

	os.WriteFile(filepath.Join(repoPath, "control.txt"), []byte("initial"), 0644)
	runGitCmd(t, repoPath, "add", "control.txt")
	runGitCmd(t, repoPath, "commit", "-m", "initial")
	runGitCmd(t, repoPath, "branch", "-M", "main")
	runGitCmd(t, repoPath, "push", "-u", "origin", "main")

	featureBranch := "@tester-20260728-1923"
	runGitCmd(t, repoPath, "checkout", "-b", featureBranch)
	runGitCmd(t, repoPath, "push", "-u", "origin", featureBranch)

	// Simulate a single-branch clone: restrict the fetch refspec and drop the
	// feature branch's remote-tracking ref so native `%(upstream)` returns empty.
	runGitCmd(t, repoPath, "config", "remote.origin.fetch", "+refs/heads/main:refs/remotes/origin/main")
	runGitCmd(t, repoPath, "update-ref", "-d", "refs/remotes/origin/"+featureBranch)

	svc := NewGitService()
	if out := runGitOutput(t, repoPath, "for-each-ref", "--format=%(upstream:short)", "refs/heads/"+featureBranch); strings.TrimSpace(out) != "" {
		t.Fatalf("Expected native upstream detection to be broken, got upstream: %q", out)
	}
	if upstream, ok := svc.OriginTrackingUpstream(repoPath, featureBranch); !ok || upstream != "origin/"+featureBranch {
		t.Fatalf("expected origin/%s tracking upstream via fallback, got %q ok=%v", featureBranch, upstream, ok)
	}
}

// TestSyncTargetRestrictedRefspec verifies the sync path recognizes a
// published branch as having an upstream even under a restricted fetch refspec.
// Otherwise Sync skips the pull and the subsequent push is rejected, trapping the
// user in a re-sync loop.
func TestSyncTargetRestrictedRefspec(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)
	remotePath := createBareRemoteAndLink(t, repoPath)
	defer os.RemoveAll(remotePath)

	os.WriteFile(filepath.Join(repoPath, "control.txt"), []byte("initial"), 0644)
	runGitCmd(t, repoPath, "add", "control.txt")
	runGitCmd(t, repoPath, "commit", "-m", "initial")
	runGitCmd(t, repoPath, "branch", "-M", "main")
	runGitCmd(t, repoPath, "push", "-u", "origin", "main")

	featureBranch := "@tester-20260728-1923"
	runGitCmd(t, repoPath, "checkout", "-b", featureBranch)
	runGitCmd(t, repoPath, "push", "-u", "origin", featureBranch)
	runGitCmd(t, repoPath, "config", "remote.origin.fetch", "+refs/heads/main:refs/remotes/origin/main")
	runGitCmd(t, repoPath, "update-ref", "-d", "refs/remotes/origin/"+featureBranch)

	target, err := resolveSyncTarget(NewCommandRunner(), repoPath)
	if err != nil || target.remote != "origin" || target.sourceRef != "refs/heads/"+featureBranch {
		t.Fatalf("expected Sync to pull the published branch with a restricted refspec: %+v, %v", target, err)
	}
}

func TestDeleteBranchRestrictedRefspecPreservesRemote(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)
	remotePath := createBareRemoteAndLink(t, repoPath)
	defer os.RemoveAll(remotePath)

	os.WriteFile(filepath.Join(repoPath, "control.txt"), []byte("initial"), 0644)
	runGitCmd(t, repoPath, "add", "control.txt")
	runGitCmd(t, repoPath, "commit", "-m", "initial")
	runGitCmd(t, repoPath, "branch", "-M", "main")
	runGitCmd(t, repoPath, "push", "-u", "origin", "main")

	featureBranch := "@tester-20260728-1931"
	runGitCmd(t, repoPath, "checkout", "-b", featureBranch)
	runGitCmd(t, repoPath, "push", "-u", "origin", featureBranch)
	runGitCmd(t, repoPath, "config", "remote.origin.fetch", "+refs/heads/main:refs/remotes/origin/main")
	runGitCmd(t, repoPath, "update-ref", "-d", "refs/remotes/origin/"+featureBranch)

	// Switch away so the feature branch can be deleted.
	runGitCmd(t, repoPath, "checkout", "main")

	svc := NewGitService()
	if selected := NewRepositorySettingsService().SetProjectDefaultBranch(repoPath, "main", testProjectDefaultOrigin(repoPath)); !selected.Success {
		t.Fatal(selected.Error)
	}

	if res := svc.DeleteBranch(repoPath, featureBranch, true); res.Success || !svc.localBranchExists(repoPath, featureBranch) ||
		revParse(t, remotePath, featureBranch) != revParse(t, repoPath, featureBranch) {
		t.Fatal("tracked branch changed under a narrow fetch mapping", res)
	}
}

// TestUnquoteGitPath tests the unquoteGitPath helper function
func TestUnquoteGitPath(t *testing.T) {
	tests := []struct {
		name     string
		input    string
		expected string
	}{
		{
			name:     "simple path",
			input:    "file.txt",
			expected: "file.txt",
		},
		{
			name:     "path with spaces quoted",
			input:    `"Test_file_for Conflict.md"`,
			expected: "Test_file_for Conflict.md",
		},
		{
			name:     "path with multiple spaces",
			input:    `"path with multiple spaces.txt"`,
			expected: "path with multiple spaces.txt",
		},
		{
			name:     "path with leading/trailing whitespace",
			input:    "  file.txt  ",
			expected: "file.txt",
		},
		{
			name:     "quoted path with whitespace around",
			input:    `  "spaced file.txt"  `,
			expected: "spaced file.txt",
		},
		{
			name:     "path with escaped quote",
			input:    `"file\"name.txt"`,
			expected: `file"name.txt`,
		},
		{
			name:     "path with backslash",
			input:    `"path\\to\\file.txt"`,
			expected: `path\to\file.txt`,
		},
		{
			name:     "nested directory with spaces",
			input:    `"My Projects/Some Folder/file.txt"`,
			expected: "My Projects/Some Folder/file.txt",
		},
		{
			name:     "empty string",
			input:    "",
			expected: "",
		},
		{
			name:     "just quotes",
			input:    `""`,
			expected: "",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			result := unquoteGitPath(tt.input)
			if result != tt.expected {
				t.Errorf("unquoteGitPath(%q) = %q, want %q", tt.input, result, tt.expected)
			}
		})
	}
}

func TestDetectRepo_ValidRepo(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()
	result := svc.DetectRepo(repoPath)

	if !result.IsRepo {
		t.Errorf("Expected IsRepo to be true, got false")
	}
	if result.HasError {
		t.Errorf("Expected no error, got: %s", result.Error)
	}
	if result.Path != repoPath {
		t.Errorf("Expected path %s, got %s", repoPath, result.Path)
	}
}

func TestDetectRepo_NotARepo(t *testing.T) {
	// Create a regular directory (not a git repo)
	tmpDir, err := os.MkdirTemp("", "not-a-repo-*")
	if err != nil {
		t.Fatalf("Failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(tmpDir)

	svc := NewGitService()
	result := svc.DetectRepo(tmpDir)

	if result.IsRepo {
		t.Errorf("Expected IsRepo to be false for non-repo directory")
	}
}

func TestDetectRepo_NonExistentPath(t *testing.T) {
	svc := NewGitService()
	result := svc.DetectRepo("/nonexistent/path/that/does/not/exist")

	if result.IsRepo {
		t.Errorf("Expected IsRepo to be false for non-existent path")
	}
	if !result.HasError {
		t.Errorf("Expected HasError to be true")
	}
}

// ============================================================================
// InitRepo Tests
// ============================================================================

func TestInitRepo_Success(t *testing.T) {
	// Create a temp directory but don't init git
	tmpDir, err := os.MkdirTemp("", "init-test-*")
	if err != nil {
		t.Fatalf("Failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(tmpDir)

	targetPath := filepath.Join(tmpDir, "new-repo")

	svc := NewGitService()
	result := svc.InitRepo(targetPath)

	if !result.Success {
		t.Errorf("Expected success, got error: %s", result.Error)
	}

	// Verify it's actually a git repo now
	info := svc.DetectRepo(targetPath)
	if !info.IsRepo {
		t.Error("Expected directory to be a valid git repo after init")
	}

	branch, err := svc.GetCurrentBranch(targetPath)
	if err != nil {
		t.Fatalf("Expected to read current branch, got error: %v", err)
	}
	if branch != "main" {
		t.Errorf("Expected default branch 'main', got '%s'", branch)
	}
}

func TestInitRepo_AlreadyExists(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()
	result := svc.InitRepo(repoPath)

	if result.Success {
		t.Error("Expected failure when initializing existing repo")
	}
	if !strings.Contains(result.Error, "already a Git repository") {
		t.Errorf("Expected 'already a Git repository' error, got: %s", result.Error)
	}
}

func TestInitRepo_EmptyPath(t *testing.T) {
	svc := NewGitService()
	result := svc.InitRepo("")

	if result.Success {
		t.Error("Expected failure for empty path")
	}
	if !strings.Contains(result.Error, "Path is required") {
		t.Errorf("Expected 'Path is required' error, got: %s", result.Error)
	}
}

func TestInitRepoWithLFS_Success(t *testing.T) {
	lfsSvc := NewLFSService()
	if !lfsSvc.IsLFSInstalled() {
		t.Skip("Git LFS is not installed, skipping test")
	}

	// Create a temp directory
	tmpDir, err := os.MkdirTemp("", "init-lfs-test-*")
	if err != nil {
		t.Fatalf("Failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(tmpDir)

	targetPath := filepath.Join(tmpDir, "new-lfs-repo")

	gitSvc := NewGitService()
	result := gitSvc.InitRepoWithLFS(targetPath)

	if !result.Success {
		t.Errorf("Expected success, got error: %s", result.Error)
	}

	// Verify it's a git repo
	info := gitSvc.DetectRepo(targetPath)
	if !info.IsRepo {
		t.Error("Expected directory to be a valid git repo after init")
	}

	// Verify message mentions LFS
	if !strings.Contains(result.Message, "LFS") {
		t.Errorf("Expected message to mention LFS, got: %s", result.Message)
	}
}

func TestStatus_EmptyRepo(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()
	result := svc.Status(repoPath)

	if result.HasError {
		t.Errorf("Expected no error, got: %s", result.Error)
	}
	if result.HasChanges {
		t.Errorf("Expected no changes in empty repo")
	}
	if len(result.ChangedFiles) != 0 {
		t.Errorf("Expected 0 changed files, got %d", len(result.ChangedFiles))
	}
}

func TestStatus_WithChanges(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	// Create a file
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("hello world"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}

	svc := NewGitService()
	result := svc.Status(repoPath)

	if result.HasError {
		t.Errorf("Expected no error, got: %s", result.Error)
	}
	if !result.HasChanges {
		t.Errorf("Expected HasChanges to be true")
	}
	if len(result.ChangedFiles) != 1 {
		t.Errorf("Expected 1 changed file, got %d", len(result.ChangedFiles))
	}
	if len(result.ChangedFiles) > 0 && result.ChangedFiles[0].Status != "untracked" {
		t.Errorf("Expected status 'untracked', got '%s'", result.ChangedFiles[0].Status)
	}
}

func TestStatus_AfterPushWithUpstream_NoPendingSnapshots(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	remotePath := createBareRemoteAndLink(t, repoPath)
	defer os.RemoveAll(remotePath)

	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("hello world"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}

	svc := NewGitService()
	commitResult := svc.CommitAll(repoPath, "Initial commit")
	if !commitResult.Success {
		t.Fatalf("Expected commit to succeed, got: %s", commitResult.Error)
	}

	runGitCmd(t, repoPath, "push", "-u", "origin", "HEAD")

	status := svc.Status(repoPath)
	if status.HasError {
		t.Fatalf("Expected no status error, got: %s", status.Error)
	}
	if !status.HasUpstream {
		t.Fatalf("Expected HasUpstream=true after push -u")
	}
	if status.Ahead != 0 {
		t.Fatalf("Expected Ahead=0 after push, got %d", status.Ahead)
	}
	if status.TotalLocalCommits != 0 {
		t.Fatalf("Expected TotalLocalCommits=0 with upstream, got %d", status.TotalLocalCommits)
	}
}

// TestStatus_PublishedBranchWithRestrictedRefspec reproduces the single-branch
// clone scenario: a feature branch is pushed with its upstream recorded in
// config, but the fetch refspec only mirrors the default branch, so no
// remote-tracking ref exists for the feature branch and `@{u}` fails. The status
// must still report the branch as published with no pending snapshots.
func TestStatus_PublishedBranchWithRestrictedRefspec(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	remotePath := createBareRemoteAndLink(t, repoPath)
	defer os.RemoveAll(remotePath)

	svc := NewGitService()

	// Seed the default branch and publish it.
	if err := os.WriteFile(filepath.Join(repoPath, "seed.txt"), []byte("seed"), 0644); err != nil {
		t.Fatalf("Failed to write seed file: %v", err)
	}
	if commit := svc.CommitAll(repoPath, "Initial commit"); !commit.Success {
		t.Fatalf("Expected initial commit to succeed, got: %s", commit.Error)
	}
	runGitCmd(t, repoPath, "branch", "-M", "main")
	runGitCmd(t, repoPath, "push", "-u", "origin", "main")

	// Create and publish a feature branch (records branch.<name>.remote/merge).
	featureBranch := "@tester-20260728-1923"
	runGitCmd(t, repoPath, "checkout", "-b", featureBranch)
	if err := os.WriteFile(filepath.Join(repoPath, "feature.txt"), []byte("feature"), 0644); err != nil {
		t.Fatalf("Failed to write feature file: %v", err)
	}
	if commit := svc.CommitAll(repoPath, "Feature commit"); !commit.Success {
		t.Fatalf("Expected feature commit to succeed, got: %s", commit.Error)
	}
	runGitCmd(t, repoPath, "push", "-u", "origin", featureBranch)

	// Simulate a single-branch clone: restrict the fetch refspec to the default
	// branch and drop the feature branch's remote-tracking ref so `@{u}` fails.
	runGitCmd(t, repoPath, "config", "remote.origin.fetch", "+refs/heads/main:refs/remotes/origin/main")
	runGitCmd(t, repoPath, "update-ref", "-d", "refs/remotes/origin/"+featureBranch)

	// Guard: confirm the degraded state actually breaks native upstream detection.
	if out := runGitOutput(t, repoPath, "for-each-ref", "--format=%(upstream:short)", "refs/heads/"+featureBranch); strings.TrimSpace(out) != "" {
		t.Fatalf("Expected native upstream detection to be broken, got upstream: %q", out)
	}

	status := svc.Status(repoPath)
	if status.HasError {
		t.Fatalf("Expected no status error, got: %s", status.Error)
	}
	if !status.HasUpstream {
		t.Fatalf("Expected HasUpstream=true for a published branch with a restricted refspec")
	}
	if status.Ahead != 0 {
		t.Fatalf("Expected Ahead=0 for a fully pushed branch, got %d", status.Ahead)
	}
	if status.Behind != 0 {
		t.Fatalf("Expected Behind=0 for a fully pushed branch, got %d", status.Behind)
	}
	if status.TotalLocalCommits != 0 {
		t.Fatalf("Expected TotalLocalCommits=0 when upstream is detected, got %d", status.TotalLocalCommits)
	}
}

func TestCommitAll_Success(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	// Create a file
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("hello world"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}

	svc := NewGitService()
	result := svc.CommitAll(repoPath, "Test commit message")

	if !result.Success {
		t.Errorf("Expected Success to be true, got error: %s", result.Error)
	}

	// Verify no more changes after commit
	status := svc.Status(repoPath)
	if status.HasChanges {
		t.Errorf("Expected no changes after commit")
	}
}

func TestCommitAll_NoChanges(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()
	result := svc.CommitAll(repoPath, "Test commit message")

	if result.Success {
		t.Errorf("Expected Success to be false when no changes")
	}
	if result.Error == "" {
		t.Errorf("Expected an error message")
	}
}

func TestCommitAll_EmptyMessage(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	// Create a file
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("hello world"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}

	svc := NewGitService()
	result := svc.CommitAll(repoPath, "")

	if result.Success {
		t.Errorf("Expected Success to be false with empty message")
	}
	if result.Error == "" {
		t.Errorf("Expected an error message for empty commit message")
	}
}

func TestGetRecentCommits_WithCommits(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	// Create and commit a file
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("hello world"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}

	svc := NewGitService()
	commitResult := svc.CommitAll(repoPath, "First commit")
	if !commitResult.Success {
		t.Fatalf("Failed to create commit: %s", commitResult.Error)
	}

	// Get commits
	commits, err := svc.GetRecentCommits(repoPath, 10)
	if err != nil {
		t.Errorf("Expected no error, got: %v", err)
	}
	if len(commits) != 1 {
		t.Errorf("Expected 1 commit, got %d", len(commits))
	}
	if len(commits) > 0 {
		if commits[0].Message != "First commit" {
			t.Errorf("Expected message 'First commit', got '%s'", commits[0].Message)
		}
		if commits[0].Hash == "" {
			t.Errorf("Expected non-empty hash")
		}
		if commits[0].ShortHash == "" {
			t.Errorf("Expected non-empty short hash")
		}
	}
}

func TestGetRecentCommits_EmptyRepo(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()
	commits, err := svc.GetRecentCommits(repoPath, 10)

	// Empty repo with no commits should return an error or empty list
	if err == nil && len(commits) > 0 {
		t.Errorf("Expected empty commits or error for repo with no commits")
	}
}

func TestSyncRequiresConnection(t *testing.T) {
	repo := newFeatureBranchRepo(t)
	if r := newTestIntegrationService(t).PrepareSync(repo); r.Revision != "" || r.Error == "" {
		t.Fatal("offered Sync with no connection", r)
	}
}

func TestStatus_MultipleFileTypes(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create and commit initial file
	file1 := filepath.Join(repoPath, "file1.txt")
	if err := os.WriteFile(file1, []byte("initial content"), 0644); err != nil {
		t.Fatalf("Failed to create file1: %v", err)
	}
	svc.CommitAll(repoPath, "Initial commit")

	// Modify committed file
	if err := os.WriteFile(file1, []byte("modified content"), 0644); err != nil {
		t.Fatalf("Failed to modify file1: %v", err)
	}

	// Add new untracked file
	file2 := filepath.Join(repoPath, "file2.txt")
	if err := os.WriteFile(file2, []byte("new file"), 0644); err != nil {
		t.Fatalf("Failed to create file2: %v", err)
	}

	status := svc.Status(repoPath)

	if !status.HasChanges {
		t.Errorf("Expected HasChanges to be true")
	}
	if len(status.ChangedFiles) != 2 {
		t.Errorf("Expected 2 changed files, got %d", len(status.ChangedFiles))
	}

	// Check we have both modified and untracked
	hasModified := false
	hasUntracked := false
	for _, f := range status.ChangedFiles {
		if f.Status == "modified" {
			hasModified = true
		}
		if f.Status == "untracked" {
			hasUntracked = true
		}
	}

	if !hasModified {
		t.Errorf("Expected a modified file")
	}
	if !hasUntracked {
		t.Errorf("Expected an untracked file")
	}
}

// ============================================================================
// v2 Tests - History, Diffs, Branches, Recovery
// ============================================================================

func TestGetGitVersion(t *testing.T) {
	svc := NewGitService()
	version, err := svc.GetGitVersion()

	if err != nil {
		t.Skipf("Git not available: %v", err)
	}

	if version.Major < 1 {
		t.Errorf("Expected git major version >= 1, got %d", version.Major)
	}

	t.Logf("Git version: %d.%d.%d", version.Major, version.Minor, version.Patch)
}

func TestSupportsRestore(t *testing.T) {
	svc := NewGitService()
	supportsRestore := svc.SupportsRestore()

	version, err := svc.GetGitVersion()
	if err != nil {
		t.Skipf("Git not available: %v", err)
	}

	expected := version.Major > 2 || (version.Major == 2 && version.Minor >= 23)
	if supportsRestore != expected {
		t.Errorf("SupportsRestore() = %v, expected %v for git %d.%d", supportsRestore, expected, version.Major, version.Minor)
	}
}

func TestShowCommit_Success(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create and commit a file
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("hello world"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}

	commitResult := svc.CommitAll(repoPath, "Test commit")
	if !commitResult.Success {
		t.Fatalf("Failed to create commit: %s", commitResult.Error)
	}

	// Get the commit hash
	commits, err := svc.GetRecentCommits(repoPath, 1)
	if err != nil || len(commits) == 0 {
		t.Fatalf("Failed to get commits: %v", err)
	}

	// Show the commit
	detail := svc.ShowCommit(repoPath, commits[0].Hash)

	if detail.HasError {
		t.Errorf("Expected no error, got: %s", detail.Error)
	}
	if detail.Hash != commits[0].Hash {
		t.Errorf("Expected hash %s, got %s", commits[0].Hash, detail.Hash)
	}
	if detail.Message != "Test commit" {
		t.Errorf("Expected message 'Test commit', got '%s'", detail.Message)
	}
	if len(detail.Files) != 1 {
		t.Errorf("Expected 1 file changed, got %d", len(detail.Files))
	}
	if len(detail.Files) > 0 && detail.Files[0].Path != "test.txt" {
		t.Errorf("Expected file 'test.txt', got '%s'", detail.Files[0].Path)
	}
}

func TestShowCommit_InvalidHash(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()
	detail := svc.ShowCommit(repoPath, "invalid-hash-that-does-not-exist")

	if !detail.HasError {
		t.Error("Expected error for invalid hash")
	}
}

func TestShowCommit_EmptyHash(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()
	detail := svc.ShowCommit(repoPath, "")

	if !detail.HasError {
		t.Error("Expected error for empty hash")
	}
	if detail.Error != "Commit hash is required" {
		t.Errorf("Expected 'Commit hash is required', got '%s'", detail.Error)
	}
}

func TestDiffWorking_ModifiedFile(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create and commit a file
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("line1\nline2\nline3"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}
	svc.CommitAll(repoPath, "Initial commit")

	// Modify the file
	if err := os.WriteFile(testFile, []byte("line1\nmodified line2\nline3"), 0644); err != nil {
		t.Fatalf("Failed to modify test file: %v", err)
	}

	diff := svc.DiffWorkingRaw(repoPath, "test.txt")

	if diff.HasError {
		t.Errorf("Expected no error, got: %s", diff.Error)
	}
	if diff.RawDiff == "" {
		t.Error("Expected non-empty raw diff")
	}
	if diff.Binary {
		t.Error("Expected non-binary file")
	}

	// Check that the raw diff contains add (+) and delete (-) lines
	if !strings.Contains(diff.RawDiff, "+") || !strings.Contains(diff.RawDiff, "-") {
		t.Error("Expected both add and delete lines in diff")
	}
}

func TestDiffWorking_UntrackedFile(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create an untracked file
	testFile := filepath.Join(repoPath, "new-file.txt")
	if err := os.WriteFile(testFile, []byte("new content"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}

	diff := svc.DiffWorkingRaw(repoPath, "new-file.txt")

	if diff.HasError {
		t.Errorf("Expected no error, got: %s", diff.Error)
	}
	// For untracked files, the whole file is shown as added
	if diff.RawDiff == "" {
		t.Error("Expected non-empty raw diff for new file")
	}
}

func TestDiffCommitFileRaw_Success(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create initial commit
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("initial content"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}
	svc.CommitAll(repoPath, "First commit")

	commits, _ := svc.GetRecentCommits(repoPath, 1)
	hash := commits[0].Hash

	// Get diff for commit
	diff := svc.DiffCommitFileRaw(repoPath, hash, "test.txt")

	if diff.HasError {
		t.Errorf("Expected no error, got: %s", diff.Error)
	}
	if diff.RawDiff == "" {
		t.Error("Expected non-empty raw diff")
	}
}

func TestDiffCommitFileRaw_InvalidHash(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	diff := svc.DiffCommitFileRaw(repoPath, "", "test.txt")
	if !diff.HasError {
		t.Error("Expected error for empty hash")
	}
}

func TestDiffWorkingRaw_ReturnsLFSPointerError(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	filePath := "asset.bin"
	absolute := filepath.Join(repoPath, filePath)
	if err := os.WriteFile(absolute, []byte("plain content"), 0644); err != nil {
		t.Fatalf("Failed to write initial file: %v", err)
	}
	svc.CommitAll(repoPath, "Initial commit")

	lfsPointer := "version https://git-lfs.github.com/spec/v1\noid sha256:1111111111111111111111111111111111111111111111111111111111111111\nsize 123\n"
	if err := os.WriteFile(absolute, []byte(lfsPointer), 0644); err != nil {
		t.Fatalf("Failed to write lfs pointer file: %v", err)
	}

	diff := svc.DiffWorkingRaw(repoPath, filePath)
	if !diff.HasError {
		t.Fatalf("Expected HasError for LFS pointer diff")
	}
	if !strings.Contains(diff.Error, "stored in Git LFS") {
		t.Fatalf("Expected LFS error message, got: %s", diff.Error)
	}
}

func TestDiffCommitFileRaw_ReturnsLFSPointerError(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	filePath := "asset.bin"
	absolute := filepath.Join(repoPath, filePath)
	if err := os.WriteFile(absolute, []byte("plain content"), 0644); err != nil {
		t.Fatalf("Failed to write initial file: %v", err)
	}
	svc.CommitAll(repoPath, "Initial commit")

	lfsPointer := "version https://git-lfs.github.com/spec/v1\noid sha256:2222222222222222222222222222222222222222222222222222222222222222\nsize 456\n"
	if err := os.WriteFile(absolute, []byte(lfsPointer), 0644); err != nil {
		t.Fatalf("Failed to write lfs pointer file: %v", err)
	}
	svc.CommitAll(repoPath, "LFS pointer commit")

	hash := strings.TrimSpace(runGitOutput(t, repoPath, "rev-parse", "HEAD"))
	diff := svc.DiffCommitFileRaw(repoPath, hash, filePath)

	if !diff.HasError {
		t.Fatalf("Expected HasError for LFS pointer diff")
	}
	if !strings.Contains(diff.Error, "stored in Git LFS") {
		t.Fatalf("Expected LFS error message, got: %s", diff.Error)
	}
}

func TestContainsLFSPointerDiff(t *testing.T) {
	tests := []struct {
		name string
		raw  string
		want bool
	}{
		{
			name: "detects added lfs pointer line",
			raw: `diff --git a/file.l5x b/file.l5x
index 111..222 100644
--- a/file.l5x
+++ b/file.l5x
@@ -1,3 +1,3 @@
-version https://git-lfs.github.com/spec/v1
+version https://git-lfs.github.com/spec/v1
 oid sha256:abc
 size 123`,
			want: true,
		},
		{
			name: "ignores regular text diff",
			raw: `diff --git a/file.txt b/file.txt
@@ -1 +1 @@
-hello
+world`,
			want: false,
		},
		{
			name: "detects pointer when oid changes but version line is unchanged",
			raw: `diff --git a/file.bin b/file.bin
index 111..222 100644
--- a/file.bin
+++ b/file.bin
@@ -1,3 +1,3 @@
 version https://git-lfs.github.com/spec/v1
-oid sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
+oid sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
 size 123`,
			want: true,
		},
		{
			name: "handles empty diff",
			raw:  "",
			want: false,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := containsLFSPointerDiff(tc.raw)
			if got != tc.want {
				t.Fatalf("containsLFSPointerDiff() = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestBranchesUsesTrackingMetadata(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	runGitCmd(t, f.local, "checkout", "-b", "local")
	commitFileAt(t, f.local, "work.txt", "local", "[WIP] calibrate")
	runGitCmd(t, f.local, "config", "remote.company.fetch", "+refs/heads/other:refs/remotes/company/other")
	branches := NewGitService().Branches(f.local)
	if branches.HasError || branches.Current != "local" || len(branches.Local) != 2 || len(branches.Remote) != 1 || branches.Remote[0].Name != "company/release" {
		t.Fatal(branches)
	}
	for _, branch := range branches.Local {
		want, ok := map[string]string{"local": "", "release": "company/release"}[branch.Name]
		if !ok || branch.Upstream != want || branch.IsCurrent != (branch.Name == "local") || branch.LastUpdatedUnix <= 0 {
			t.Fatal(branch)
		}
	}
}

// A branch list reads the recorded upstreams once, however many branches lack a tracking ref.
func TestBranchesReadsRecordedUpstreamsOnce(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	runGitCmd(t, f.local, "config", "remote.company.fetch", "+refs/heads/other:refs/remotes/company/other")
	want := map[string]string{"release": "company/release", "plain": "", "work.remote": "company/feature/pump", "Work": "company/upper", "no-merge": ""}
	for name := range want {
		if name != "release" {
			runGitCmd(t, f.local, "branch", "--no-track", name)
		}
	}
	runGitCmd(t, f.local, "config", "branch.work.remote.remote", "company")
	runGitCmd(t, f.local, "config", "branch.work.remote.merge", "refs/heads/feature/pump")
	runGitCmd(t, f.local, "config", "branch.Work.remote", "company")
	runGitCmd(t, f.local, "config", "branch.Work.merge", "refs/heads/upper")
	runGitCmd(t, f.local, "config", "branch.no-merge.remote", "company")

	got := map[string]string{}
	for _, branch := range NewGitService().Branches(f.local).Local {
		got[branch.Name] = branch.Upstream
		single, _ := configuredBranchUpstream(NewCommandRunner(), f.local, branch.Name)
		if single != branch.Upstream {
			t.Errorf("%s: one branch gives %q, the list gives %q", branch.Name, single, branch.Upstream)
		}
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("upstreams = %v, want %v", got, want)
	}
}

func TestStatusReadsTheBranchState(t *testing.T) {
	type state struct {
		branch                     string
		hasUpstream                bool
		ahead, behind, unpublished int
	}
	check := func(t *testing.T, repo string, want state) {
		t.Helper()
		status := NewGitService().Status(repo)
		if got := (state{status.Branch, status.HasUpstream, status.Ahead, status.Behind, status.TotalLocalCommits}); status.HasError || got != want {
			t.Fatalf("status = %+v (%s), want %+v", got, status.Error, want)
		}
	}
	diverged := func(t *testing.T) defaultSyncFixture {
		f := newDefaultSyncFixture(t, true)
		f.createConflict(t)
		commitFileAt(t, f.local, "more.txt", "more\n", "second local change")
		runGitCmd(t, f.local, "fetch", "company")
		return f
	}
	t.Run("ahead and behind", func(t *testing.T) {
		f := diverged(t)
		runGitCmd(t, f.local, "config", "status.aheadBehind", "false")
		check(t, f.local, state{branch: "release", hasUpstream: true, ahead: 2, behind: 1})
	})
	t.Run("upstream outside the fetch mapping", func(t *testing.T) {
		f := diverged(t)
		runGitCmd(t, f.local, "config", "remote.company.fetch", "+refs/heads/other:refs/remotes/company/other")
		check(t, f.local, state{branch: "release", hasUpstream: true, ahead: 2, behind: 1})
	})
	t.Run("upstream deleted", func(t *testing.T) {
		f := diverged(t)
		runGitCmd(t, f.local, "update-ref", "-d", "refs/remotes/company/release")
		check(t, f.local, state{branch: "release", hasUpstream: true})
	})
	t.Run("branch without an upstream", func(t *testing.T) {
		f := diverged(t)
		runGitCmd(t, f.local, "checkout", "-b", "feature/pump")
		check(t, f.local, state{branch: "feature/pump", unpublished: 2})
	})
	t.Run("detached", func(t *testing.T) {
		f := diverged(t)
		runGitCmd(t, f.local, "checkout", "--detach")
		check(t, f.local, state{unpublished: 2})
	})
	t.Run("local upstream without a remote", func(t *testing.T) {
		repo := createTestRepo(t)
		defer cleanupTestRepo(t, repo)
		commitFileAt(t, repo, "a.txt", "a", "first")
		runGitCmd(t, repo, "branch", "-M", "main")
		runGitCmd(t, repo, "checkout", "-b", "work", "--track", "main")
		check(t, repo, state{branch: "work", unpublished: 1})
	})
	t.Run("before the first save", func(t *testing.T) {
		repo := createTestRepo(t)
		defer cleanupTestRepo(t, repo)
		runGitCmd(t, repo, "symbolic-ref", "HEAD", "refs/heads/main")
		check(t, repo, state{branch: "main"})
	})
}

func TestBranches_Success(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create initial commit (required for branches)
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("content"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}
	svc.CommitAll(repoPath, "Initial commit")

	branches := svc.Branches(repoPath)

	if branches.HasError {
		t.Errorf("Expected no error, got: %s", branches.Error)
	}
	if len(branches.Local) == 0 {
		t.Error("Expected at least one local branch")
	}

	// Check current branch
	if branches.Current == "" {
		t.Error("Expected non-empty current branch")
	}

	// Find current branch in local list
	found := false
	for _, b := range branches.Local {
		if b.Name == branches.Current && b.IsCurrent {
			found = true
			break
		}
	}
	if !found {
		t.Error("Expected to find current branch in local branches")
	}
}

func TestCreateBranchAndCheckout_Success(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create initial commit
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("content"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}
	svc.CommitAll(repoPath, "Initial commit")

	// Create new branch
	result := svc.CreateBranchAndCheckout(repoPath, "feature-branch")

	if !result.Success {
		t.Errorf("Expected success, got error: %s", result.Error)
	}

	// Verify we're on the new branch
	branches := svc.Branches(repoPath)
	if branches.Current != "feature-branch" {
		t.Errorf("Expected current branch 'feature-branch', got '%s'", branches.Current)
	}
}

func TestCreateBranchAndCheckout_WithUncommittedChanges(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create initial commit
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("content"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}
	svc.CommitAll(repoPath, "Initial commit")

	// Create uncommitted changes
	if err := os.WriteFile(testFile, []byte("modified"), 0644); err != nil {
		t.Fatalf("Failed to modify test file: %v", err)
	}

	// Try to create new branch
	result := svc.CreateBranchAndCheckout(repoPath, "feature-branch")

	if result.Success {
		t.Error("Expected failure when there are uncommitted changes")
	}
	if !strings.Contains(result.Error, "uncommitted changes") {
		t.Errorf("Expected error about uncommitted changes, got: %s", result.Error)
	}
}

func TestCreateBranchAndCheckout_EmptyName(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	result := svc.CreateBranchAndCheckout(repoPath, "")

	if result.Success {
		t.Error("Expected failure for empty branch name")
	}
	if result.Error != "Branch name is required" {
		t.Errorf("Expected 'Branch name is required', got '%s'", result.Error)
	}
}

func TestCreateBranchAndCheckout_InvalidName(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create initial commit
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("content"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}
	svc.CommitAll(repoPath, "Initial commit")

	result := svc.CreateBranchAndCheckout(repoPath, "invalid branch name")

	if result.Success {
		t.Error("Expected failure for invalid branch name")
	}
	if !strings.Contains(result.Error, "Invalid branch name") {
		t.Errorf("Expected error about invalid branch name, got: %s", result.Error)
	}
}

func TestCheckoutBranch_Success(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create initial commit
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("content"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}
	svc.CommitAll(repoPath, "Initial commit")

	// Create a new branch
	svc.CreateBranchAndCheckout(repoPath, "feature")

	// Switch back to main/master
	branches := svc.Branches(repoPath)
	mainBranch := "master"
	for _, b := range branches.Local {
		if b.Name == "main" {
			mainBranch = "main"
			break
		}
	}

	result := svc.CheckoutBranch(repoPath, mainBranch)

	if !result.Success {
		t.Errorf("Expected success, got error: %s", result.Error)
	}

	// Verify we're on the original branch
	newBranches := svc.Branches(repoPath)
	if newBranches.Current != mainBranch {
		t.Errorf("Expected current branch '%s', got '%s'", mainBranch, newBranches.Current)
	}
}

func TestCheckoutBranch_WithUncommittedChanges(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create initial commit
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("content"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}
	svc.CommitAll(repoPath, "Initial commit")

	// Create a new branch via git directly
	runner := NewCommandRunner()
	runner.RunGit(repoPath, "branch", "feature")

	// Create uncommitted changes
	if err := os.WriteFile(testFile, []byte("modified"), 0644); err != nil {
		t.Fatalf("Failed to modify test file: %v", err)
	}

	// Try to checkout
	result := svc.CheckoutBranch(repoPath, "feature")

	if result.Success {
		t.Error("Expected failure when there are uncommitted changes")
	}
	if !strings.Contains(result.Error, "uncommitted changes") {
		t.Errorf("Expected error about uncommitted changes, got: %s", result.Error)
	}
}

func TestCheckoutBranch_NonExistent(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create initial commit
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("content"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}
	svc.CommitAll(repoPath, "Initial commit")

	result := svc.CheckoutBranch(repoPath, "non-existent-branch")

	if result.Success {
		t.Error("Expected failure for non-existent branch")
	}
	if !strings.Contains(result.Error, "does not exist") {
		t.Errorf("Expected error about branch not existing, got: %s", result.Error)
	}
}

func TestBranchManagementOnlyChangesLocalBranches(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	g := NewGitService()
	runGitCmd(t, f.local, "branch", "draft")
	if r := g.RenameBranch(f.local, "draft", "renamed", true); !r.Success {
		t.Fatal(r)
	}
	if r := g.DeleteBranch(f.local, "renamed", true); !r.Success || g.localBranchExists(f.local, "renamed") {
		t.Fatal(r)
	}
	runGitCmd(t, f.local, "branch", "shared")
	runGitCmd(t, f.local, "push", "-u", "company", "shared")
	before := revParse(t, f.remote, "shared")
	if g.RenameBranch(f.local, "shared", "other", true).Success || g.DeleteBranch(f.local, "shared", true).Success ||
		revParse(t, f.local, "shared") != before || revParse(t, f.remote, "shared") != before || g.localBranchExists(f.remote, "other") {
		t.Fatal("rename or delete changed a shared branch")
	}
}

func TestRenameBranch_ProtectedBranchBlocked(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create initial commit
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("content"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}
	svc.CommitAll(repoPath, "Initial commit")

	protected := svc.Branches(repoPath).Current
	if selected := NewRepositorySettingsService().SetProjectDefaultBranch(repoPath, protected, testProjectDefaultOrigin(repoPath)); !selected.Success {
		t.Fatal(selected.Error)
	}

	result := svc.RenameBranch(repoPath, protected, "renamed-default", true)
	if result.Success {
		t.Fatal("Expected protected branch rename to fail")
	}
	if !strings.Contains(strings.ToLower(result.Error), "protected") {
		t.Fatalf("Expected protected-branch error, got: %s", result.Error)
	}
}

func TestRenameBranch_RequiresConfirmation(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()
	result := svc.RenameBranch(repoPath, "feature/a", "feature/b", false)
	if result.Success {
		t.Fatal("Expected rename to fail without confirmation")
	}
	if !strings.Contains(result.Error, "requires confirmation") {
		t.Fatalf("Expected confirmation error, got: %s", result.Error)
	}
}

func TestDeleteBranch_BlocksCurrentAndProtected(t *testing.T) {
	repo := defaultBranchTestRepo(t, "work", "trunk")
	runGitCmd(t, repo, "checkout", "work")
	if selected := NewRepositorySettingsService().SetProjectDefaultBranch(repo, "trunk", ""); !selected.Success {
		t.Fatal(selected.Error)
	}
	svc := NewGitService()
	for _, branch := range []string{"work", "trunk"} {
		if result := svc.DeleteBranch(repo, branch, true); result.Success {
			t.Fatalf("deleted restricted branch %s", branch)
		}
	}
}

func TestDeleteBranch_RequiresConfirmation(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()
	result := svc.DeleteBranch(repoPath, "feature/a", false)
	if result.Success {
		t.Fatal("Expected delete to fail without confirmation")
	}
	if !strings.Contains(result.Error, "requires confirmation") {
		t.Fatalf("Expected confirmation error, got: %s", result.Error)
	}
}

// ============================================================================
// ResetHardHead Tests
// ============================================================================

func TestResetHardHead_Success(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create and commit a file
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("original"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}
	svc.CommitAll(repoPath, "Initial commit")

	// Modify the file and add an untracked file
	if err := os.WriteFile(testFile, []byte("modified"), 0644); err != nil {
		t.Fatalf("Failed to modify test file: %v", err)
	}
	newFile := filepath.Join(repoPath, "new.txt")
	if err := os.WriteFile(newFile, []byte("new content"), 0644); err != nil {
		t.Fatalf("Failed to create new file: %v", err)
	}

	// Verify changes exist
	status := svc.Status(repoPath)
	if !status.HasChanges {
		t.Fatal("Expected changes before reset")
	}

	// Reset hard with confirmation
	result := svc.ResetHardHead(repoPath, true)

	if !result.Success {
		t.Errorf("Expected success, got error: %s", result.Error)
	}

	// Verify no changes
	newStatus := svc.Status(repoPath)
	if newStatus.HasChanges {
		t.Errorf("Expected no changes after reset, got %d files", len(newStatus.ChangedFiles))
	}

	// Verify file content is restored
	content, _ := os.ReadFile(testFile)
	if string(content) != "original" {
		t.Errorf("Expected 'original', got '%s'", string(content))
	}

	// Verify untracked file is removed
	if _, err := os.Stat(newFile); !os.IsNotExist(err) {
		t.Error("Expected untracked file to be removed")
	}
}

func TestResetHardHead_WithoutConfirmation(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create changes
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("content"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}

	// Try to reset without confirmation
	result := svc.ResetHardHead(repoPath, false)

	if result.Success {
		t.Error("Expected failure without confirmation")
	}
	if !strings.Contains(result.Error, "requires confirmation") {
		t.Errorf("Expected error about confirmation, got: %s", result.Error)
	}
}

func TestResetHardHead_NoChanges(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create initial commit
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("content"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}
	svc.CommitAll(repoPath, "Initial commit")

	// Try to reset when there are no changes
	result := svc.ResetHardHead(repoPath, true)

	if result.Success {
		t.Error("Expected failure when no changes to rewind")
	}
	if !strings.Contains(result.Error, "No changes to rewind") {
		t.Errorf("Expected error about no changes, got: %s", result.Error)
	}
}

// ============================================================================
// ResetSoftHead Tests
// ============================================================================

func TestResetSoftHead_Success(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create two commits
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("first"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}
	svc.CommitAll(repoPath, "First commit")

	if err := os.WriteFile(testFile, []byte("second"), 0644); err != nil {
		t.Fatalf("Failed to modify test file: %v", err)
	}
	svc.CommitAll(repoPath, "Second commit")

	// Verify we have 2 commits
	commits, _ := svc.GetRecentCommits(repoPath, 10)
	if len(commits) != 2 {
		t.Fatalf("Expected 2 commits, got %d", len(commits))
	}

	// Reset with confirmation
	result := svc.ResetSoftHead(repoPath, 1, true)

	if !result.Success {
		t.Errorf("Expected success, got error: %s", result.Error)
	}

	// Verify we have 1 commit now
	newCommits, _ := svc.GetRecentCommits(repoPath, 10)
	if len(newCommits) != 1 {
		t.Errorf("Expected 1 commit after reset, got %d", len(newCommits))
	}

	// Verify changes are staged
	status := svc.Status(repoPath)
	if !status.HasChanges {
		t.Error("Expected staged changes after soft reset")
	}
}

func TestResetSoftHead_WithoutConfirmation(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create a commit
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("content"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}
	svc.CommitAll(repoPath, "First commit")

	// Try to reset without confirmation
	result := svc.ResetSoftHead(repoPath, 1, false)

	if result.Success {
		t.Error("Expected failure without confirmation")
	}
	if !strings.Contains(result.Error, "requires confirmation") {
		t.Errorf("Expected error about confirmation, got: %s", result.Error)
	}
}

func TestResetSoftHead_NotEnoughCommits(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create just one commit
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("content"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}
	svc.CommitAll(repoPath, "First commit")

	// Try to reset 2 commits
	result := svc.ResetSoftHead(repoPath, 2, true)

	if result.Success {
		t.Error("Expected failure when not enough commits")
	}
	if !strings.Contains(result.Error, "Not enough commits") {
		t.Errorf("Expected error about not enough commits, got: %s", result.Error)
	}
}

func TestDiscardAll_Success(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create and commit a file
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("original"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}
	svc.CommitAll(repoPath, "Initial commit")

	// Modify the file and add an untracked file
	if err := os.WriteFile(testFile, []byte("modified"), 0644); err != nil {
		t.Fatalf("Failed to modify test file: %v", err)
	}
	newFile := filepath.Join(repoPath, "new.txt")
	if err := os.WriteFile(newFile, []byte("new content"), 0644); err != nil {
		t.Fatalf("Failed to create new file: %v", err)
	}

	// Verify changes exist
	status := svc.Status(repoPath)
	if !status.HasChanges {
		t.Fatal("Expected changes before discard")
	}

	// Discard all with confirmation
	result := svc.DiscardAll(repoPath, true)

	if !result.Success {
		t.Errorf("Expected success, got error: %s", result.Error)
	}

	// Verify no changes
	newStatus := svc.Status(repoPath)
	if newStatus.HasChanges {
		t.Errorf("Expected no changes after discard, got %d files", len(newStatus.ChangedFiles))
	}

	// Verify file content is restored
	content, _ := os.ReadFile(testFile)
	if string(content) != "original" {
		t.Errorf("Expected 'original', got '%s'", string(content))
	}
}

func TestDiscardAll_WithoutConfirmation(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create changes
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("content"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}

	// Try to discard without confirmation
	result := svc.DiscardAll(repoPath, false)

	if result.Success {
		t.Error("Expected failure without confirmation")
	}
	if !strings.Contains(result.Error, "requires confirmation") {
		t.Errorf("Expected error about confirmation, got: %s", result.Error)
	}
}

func TestDiscardAll_NoChanges(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create initial commit
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("content"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}
	svc.CommitAll(repoPath, "Initial commit")

	// Try to discard when there are no changes
	result := svc.DiscardAll(repoPath, true)

	if result.Success {
		t.Error("Expected failure when no changes to discard")
	}
	if !strings.Contains(result.Error, "No changes to discard") {
		t.Errorf("Expected error about no changes, got: %s", result.Error)
	}
}

func TestDiscardFile_Success(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create and commit files
	file1 := filepath.Join(repoPath, "file1.txt")
	file2 := filepath.Join(repoPath, "file2.txt")
	if err := os.WriteFile(file1, []byte("original1"), 0644); err != nil {
		t.Fatalf("Failed to create file1: %v", err)
	}
	if err := os.WriteFile(file2, []byte("original2"), 0644); err != nil {
		t.Fatalf("Failed to create file2: %v", err)
	}
	svc.CommitAll(repoPath, "Initial commit")

	// Modify both files
	if err := os.WriteFile(file1, []byte("modified1"), 0644); err != nil {
		t.Fatalf("Failed to modify file1: %v", err)
	}
	if err := os.WriteFile(file2, []byte("modified2"), 0644); err != nil {
		t.Fatalf("Failed to modify file2: %v", err)
	}

	// Discard only file1
	result := svc.DiscardFile(repoPath, "file1.txt", true)

	if !result.Success {
		t.Errorf("Expected success, got error: %s", result.Error)
	}

	// Verify file1 is restored but file2 is still modified
	content1, _ := os.ReadFile(file1)
	content2, _ := os.ReadFile(file2)

	if string(content1) != "original1" {
		t.Errorf("Expected file1 to be 'original1', got '%s'", string(content1))
	}
	if string(content2) != "modified2" {
		t.Errorf("Expected file2 to still be 'modified2', got '%s'", string(content2))
	}
}

func TestDiscardFile_UntrackedFile(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create an untracked file
	untrackedFile := filepath.Join(repoPath, "untracked.txt")
	if err := os.WriteFile(untrackedFile, []byte("content"), 0644); err != nil {
		t.Fatalf("Failed to create untracked file: %v", err)
	}

	// Discard (remove) the untracked file
	result := svc.DiscardFile(repoPath, "untracked.txt", true)

	if !result.Success {
		t.Errorf("Expected success, got error: %s", result.Error)
	}

	// Verify file is removed
	if _, err := os.Stat(untrackedFile); !os.IsNotExist(err) {
		t.Error("Expected untracked file to be removed")
	}
}

func TestDiscardFile_WithoutConfirmation(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create a file
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("content"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}

	// Try to discard without confirmation
	result := svc.DiscardFile(repoPath, "test.txt", false)

	if result.Success {
		t.Error("Expected failure without confirmation")
	}
	if !strings.Contains(result.Error, "requires confirmation") {
		t.Errorf("Expected error about confirmation, got: %s", result.Error)
	}
}

func TestDiffCommitFileRaw_WithModification(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create initial commit
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("initial"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}
	svc.CommitAll(repoPath, "Initial commit")

	// Modify and commit
	if err := os.WriteFile(testFile, []byte("modified"), 0644); err != nil {
		t.Fatalf("Failed to modify test file: %v", err)
	}
	svc.CommitAll(repoPath, "Second commit")

	// Get the latest commit hash
	commits, _ := svc.GetRecentCommits(repoPath, 1)
	hash := commits[0].Hash

	// Get diff for file in commit
	diff := svc.DiffCommitFileRaw(repoPath, hash, "test.txt")

	if diff.HasError {
		t.Errorf("Expected no error, got: %s", diff.Error)
	}
	if diff.RawDiff == "" {
		t.Error("Expected non-empty raw diff")
	}
}

// ============================================================================
// v2 Additional Tests - Stash Operations
// ============================================================================

func TestStashPush_Success(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create and commit initial file
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("initial"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}
	svc.CommitAll(repoPath, "Initial commit")

	// Make changes
	if err := os.WriteFile(testFile, []byte("modified"), 0644); err != nil {
		t.Fatalf("Failed to modify test file: %v", err)
	}

	// Stash the changes
	result := svc.StashPush(repoPath, "Test stash message")

	if !result.Success {
		t.Errorf("Expected success, got error: %s", result.Error)
	}

	// Verify working tree is clean
	status := svc.Status(repoPath)
	if status.HasChanges {
		t.Error("Expected clean working tree after stash")
	}
}

func TestStashPush_NoChanges(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create and commit initial file
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("initial"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}
	svc.CommitAll(repoPath, "Initial commit")

	// Try to stash with no changes
	result := svc.StashPush(repoPath, "")

	if result.Success {
		t.Error("Expected failure when no changes to stash")
	}
}

func TestStashList_Success(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create and commit initial file
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("initial"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}
	svc.CommitAll(repoPath, "Initial commit")

	// Make changes and stash
	if err := os.WriteFile(testFile, []byte("modified"), 0644); err != nil {
		t.Fatalf("Failed to modify test file: %v", err)
	}
	svc.StashPush(repoPath, "My test stash")

	// List stashes
	stashes, err := svc.StashList(repoPath)
	if err != nil {
		t.Fatalf("Failed to list stashes: %v", err)
	}

	if len(stashes) == 0 {
		t.Fatal("Expected at least one stash")
	}

	// Verify the index is correctly parsed (this was a bug - using loop index instead of actual stash index)
	if stashes[0].Index != 0 {
		t.Errorf("Expected first stash to have Index=0, got %d", stashes[0].Index)
	}
	if stashes[0].Name != "stash@{0}" {
		t.Errorf("Expected stash name 'stash@{0}', got '%s'", stashes[0].Name)
	}
	if !strings.Contains(stashes[0].Message, "My test stash") {
		t.Errorf("Expected stash message to contain 'My test stash', got '%s'", stashes[0].Message)
	}
}

// TestStashList_MultipleStashes verifies correct index parsing with multiple stashes
func TestStashList_MultipleStashes(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create and commit initial file
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("initial"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}
	svc.CommitAll(repoPath, "Initial commit")

	// Create multiple stashes
	for i := 0; i < 3; i++ {
		if err := os.WriteFile(testFile, []byte(fmt.Sprintf("change-%d", i)), 0644); err != nil {
			t.Fatalf("Failed to modify test file: %v", err)
		}
		svc.StashPush(repoPath, fmt.Sprintf("Stash %d", i))
	}

	// List stashes
	stashes, err := svc.StashList(repoPath)
	if err != nil {
		t.Fatalf("Failed to list stashes: %v", err)
	}

	if len(stashes) != 3 {
		t.Fatalf("Expected 3 stashes, got %d", len(stashes))
	}

	// Verify indices are correct (stashes are LIFO, so newest is index 0)
	for i, stash := range stashes {
		expectedName := fmt.Sprintf("stash@{%d}", i)
		if stash.Name != expectedName {
			t.Errorf("Stash %d: expected name '%s', got '%s'", i, expectedName, stash.Name)
		}
		if stash.Index != i {
			t.Errorf("Stash %d: expected Index=%d, got %d", i, i, stash.Index)
		}
	}
}

func TestStashPop_Success(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create and commit initial file
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("initial"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}
	svc.CommitAll(repoPath, "Initial commit")

	// Make changes and stash
	if err := os.WriteFile(testFile, []byte("modified"), 0644); err != nil {
		t.Fatalf("Failed to modify test file: %v", err)
	}
	svc.StashPush(repoPath, "Test stash")

	// Pop the stash
	result := svc.StashPop(repoPath)

	if !result.Success {
		t.Errorf("Expected success, got error: %s", result.Error)
	}

	// Verify changes are restored
	content, _ := os.ReadFile(testFile)
	if string(content) != "modified" {
		t.Errorf("Expected 'modified', got '%s'", string(content))
	}
}

func TestStashPop_NoStashes(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create initial commit
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("initial"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}
	svc.CommitAll(repoPath, "Initial commit")

	// Try to pop with no stashes
	result := svc.StashPop(repoPath)

	if result.Success {
		t.Error("Expected failure when no stashes to pop")
	}
}

func TestStashDrop_Success(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create and commit initial file
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("initial"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}
	svc.CommitAll(repoPath, "Initial commit")

	// Make changes and stash
	if err := os.WriteFile(testFile, []byte("modified"), 0644); err != nil {
		t.Fatalf("Failed to modify test file: %v", err)
	}
	svc.StashPush(repoPath, "Test stash")

	// Drop the stash
	result := svc.StashDrop(repoPath, 0, true)

	if !result.Success {
		t.Errorf("Expected success, got error: %s", result.Error)
	}

	// Verify stash is gone
	stashes, _ := svc.StashList(repoPath)
	if len(stashes) != 0 {
		t.Errorf("Expected 0 stashes after drop, got %d", len(stashes))
	}
}

func TestStashDrop_RequiresConfirmation(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	result := svc.StashDrop(repoPath, 0, false)

	if result.Success {
		t.Error("Expected failure without confirmation")
	}
	if !strings.Contains(result.Error, "requires confirmation") {
		t.Errorf("Expected error about confirmation, got: %s", result.Error)
	}
}

func TestStashAndSwitchBranch_Success(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create and commit initial file
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("initial"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}
	svc.CommitAll(repoPath, "Initial commit")

	// Make changes
	if err := os.WriteFile(testFile, []byte("modified"), 0644); err != nil {
		t.Fatalf("Failed to modify test file: %v", err)
	}

	// Switch to new branch with stash
	result := svc.StashAndSwitchBranch(repoPath, "feature-branch", true)

	if !result.Success {
		t.Errorf("Expected success, got error: %s", result.Error)
	}

	// Verify we're on the new branch
	branches := svc.Branches(repoPath)
	if branches.Current != "feature-branch" {
		t.Errorf("Expected to be on 'feature-branch', got '%s'", branches.Current)
	}

	// Verify changes are restored
	content, _ := os.ReadFile(testFile)
	if string(content) != "modified" {
		t.Errorf("Expected 'modified', got '%s'", string(content))
	}
}

func TestStashAndSwitchBranch_NoChanges(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create and commit initial file
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("initial"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}
	svc.CommitAll(repoPath, "Initial commit")

	// Switch to new branch without any changes
	result := svc.StashAndSwitchBranch(repoPath, "feature-branch", true)

	if !result.Success {
		t.Errorf("Expected success, got error: %s", result.Error)
	}

	// Verify we're on the new branch
	branches := svc.Branches(repoPath)
	if branches.Current != "feature-branch" {
		t.Errorf("Expected to be on 'feature-branch', got '%s'", branches.Current)
	}
}

// ============================================================================
// External Git operations
// ============================================================================

func TestGetMergeState_NoMerge(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create initial commit
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("initial"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}
	svc.CommitAll(repoPath, "Initial commit")

	state := svc.GetMergeState(repoPath)

	if state.InMerge {
		t.Error("Expected InMerge to be false")
	}
	if state.InRebase {
		t.Error("Expected InRebase to be false")
	}
	if state.HasConflicts {
		t.Error("Expected HasConflicts to be false")
	}
}

func TestExternalOperationBlocksProjectWrites(t *testing.T) {
	for _, kind := range []string{"merge", "squash-merge", "revert", "operation", "sequencer", "locked"} {
		t.Run(kind, func(t *testing.T) {
			repo := createTextConflictRepo(t, "logic.txt", []byte("base"), []byte("current"), []byte("incoming"))
			t.Cleanup(func() { cleanupTestRepo(t, repo) })
			service := newTestIntegrationService(t)
			settings := NewRepositorySettingsService()
			service.GuardProjectWrites(NewFileSystemService(), NewPreviewGenerationService(), NewLFSService(), settings)
			git := service.target
			if kind == "operation" {
				// A merge can have an unresolved index without a MERGE_HEAD.
				runGitCmd(t, repo, "merge", "--quit")
			} else if kind != "merge" {
				runGitCmd(t, repo, "merge", "--abort")
				name := map[string]string{"squash-merge": "SQUASH_MSG", "revert": "REVERT_HEAD", "sequencer": "sequencer", "locked": "index.lock"}[kind]
				path, err := gitAdminPath(git.runner, repo, name)
				if err != nil {
					t.Fatal(err)
				}
				if kind == "sequencer" {
					err = os.Mkdir(path, 0700)
				} else {
					err = os.WriteFile(path, []byte("external operation"), 0600)
				}
				if err != nil {
					t.Fatal(err)
				}
			}
			expected := kind
			if kind == "sequencer" {
				expected = "operation"
			}
			state := git.GetMergeState(repo)
			if state.StuckType != expected || !state.operationInProgress() || state.UserMessage == "" {
				t.Fatalf("unrecognized external operation: %+v", state)
			}
			before := runGitOutput(t, repo, "ls-files", "-s", "-z")
			if result := git.CreateBranchAndCheckout(repo, "other"); result.Success {
				t.Fatal("branch switch allowed during an external Git operation")
			}
			if result := settings.RepairRepository(repo); result.Success {
				t.Fatal("repository repair allowed during an external Git operation")
			}
			if git.GetMergeState(repo).StuckType != expected || runGitOutput(t, repo, "ls-files", "-s", "-z") != before {
				t.Fatal("external operation changed")
			}
		})
	}
}

func TestDiffMergeReviewFileRaw_ReturnsDiff(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()
	runGitCmd(t, repoPath, "branch", "-M", "main")

	os.WriteFile(filepath.Join(repoPath, "diffme.txt"), []byte("line1\nbase\n"), 0644)
	svc.CommitAll(repoPath, "Initial commit")

	runGitCmd(t, repoPath, "checkout", "-b", "feature/diff")
	os.WriteFile(filepath.Join(repoPath, "diffme.txt"), []byte("line1\nchanged\n"), 0644)
	svc.CommitAll(repoPath, "Diff commit")

	diff := svc.DiffMergeReviewFileRaw(repoPath, "main", "feature/diff", "diffme.txt")
	if diff.HasError {
		t.Fatalf("Expected no error, got: %s", diff.Error)
	}
	if diff.Binary {
		t.Fatalf("Expected text diff, got binary")
	}
	if !strings.Contains(diff.RawDiff, "-line1") && !strings.Contains(diff.RawDiff, "-base") {
		t.Fatalf("Expected raw diff content, got: %s", diff.RawDiff)
	}
}

func TestDiffMergeReviewFileRaw_ReturnsLFSPointerError(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()
	runGitCmd(t, repoPath, "branch", "-M", "main")

	filePath := "asset.bin"
	os.WriteFile(filepath.Join(repoPath, filePath), []byte("base content\n"), 0644)
	svc.CommitAll(repoPath, "Initial commit")

	runGitCmd(t, repoPath, "checkout", "-b", "feature/lfs")
	lfsPointer := "version https://git-lfs.github.com/spec/v1\noid sha256:3333333333333333333333333333333333333333333333333333333333333333\nsize 789\n"
	os.WriteFile(filepath.Join(repoPath, filePath), []byte(lfsPointer), 0644)
	svc.CommitAll(repoPath, "Pointer change")

	diff := svc.DiffMergeReviewFileRaw(repoPath, "main", "feature/lfs", filePath)
	if !diff.HasError {
		t.Fatalf("Expected HasError for LFS pointer diff")
	}
	if !strings.Contains(diff.Error, "stored in Git LFS") {
		t.Fatalf("Expected LFS error message, got: %s", diff.Error)
	}
}

// ============================================================================
// ReadFileAtRevision Tests
// ============================================================================

func TestReadFileAtRevision_Success(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create initial commit with a file
	testFile := filepath.Join(repoPath, "test.txt")
	if err := os.WriteFile(testFile, []byte("initial content"), 0644); err != nil {
		t.Fatalf("Failed to create test file: %v", err)
	}
	svc.CommitAll(repoPath, "First commit")

	// Read the file at HEAD
	result := svc.ReadFileAtRevision(repoPath, "test.txt", "HEAD")

	if result.HasError {
		t.Fatalf("Expected no error, got: %s", result.Error)
	}
	if result.Content != "initial content" {
		t.Errorf("Expected 'initial content', got: '%s'", result.Content)
	}
}

func TestReadFileAtRevision_MultipleRevisions(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create first commit
	testFile := filepath.Join(repoPath, "test.txt")
	os.WriteFile(testFile, []byte("version 1"), 0644)
	svc.CommitAll(repoPath, "Commit 1")

	commits1, _ := svc.GetRecentCommits(repoPath, 1)
	hash1 := commits1[0].Hash

	// Create second commit with modified file
	os.WriteFile(testFile, []byte("version 2"), 0644)
	svc.CommitAll(repoPath, "Commit 2")

	// Read at old revision should return old content
	resultOld := svc.ReadFileAtRevision(repoPath, "test.txt", hash1)
	if resultOld.HasError {
		t.Fatalf("Expected no error for old revision, got: %s", resultOld.Error)
	}
	if resultOld.Content != "version 1" {
		t.Errorf("Expected 'version 1' at old revision, got: '%s'", resultOld.Content)
	}

	// Read at HEAD should return new content
	resultNew := svc.ReadFileAtRevision(repoPath, "test.txt", "HEAD")
	if resultNew.HasError {
		t.Fatalf("Expected no error for HEAD, got: %s", resultNew.Error)
	}
	if resultNew.Content != "version 2" {
		t.Errorf("Expected 'version 2' at HEAD, got: '%s'", resultNew.Content)
	}
}

func TestReadFileAtRevision_FileDoesNotExist(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create a commit so HEAD exists
	testFile := filepath.Join(repoPath, "other.txt")
	os.WriteFile(testFile, []byte("content"), 0644)
	svc.CommitAll(repoPath, "Initial commit")

	// Try to read a file that doesn't exist at this revision
	result := svc.ReadFileAtRevision(repoPath, "nonexistent.txt", "HEAD")

	if !result.HasError {
		t.Error("Expected error for non-existent file")
	}
	if !strings.Contains(result.Error, "does not exist") {
		t.Errorf("Expected 'does not exist' error, got: %s", result.Error)
	}
}

func TestReadFileAtRevision_InvalidRevision(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create a commit so the repo has history
	testFile := filepath.Join(repoPath, "test.txt")
	os.WriteFile(testFile, []byte("content"), 0644)
	svc.CommitAll(repoPath, "Initial commit")

	result := svc.ReadFileAtRevision(repoPath, "test.txt", "invalid-hash-abc123")

	if !result.HasError {
		t.Error("Expected error for invalid revision")
	}
}

func TestReadFileAtRevision_EmptyParams(t *testing.T) {
	svc := NewGitService()

	// Empty repoPath
	result := svc.ReadFileAtRevision("", "test.txt", "HEAD")
	if !result.HasError {
		t.Error("Expected error for empty repoPath")
	}

	// Empty filePath
	result = svc.ReadFileAtRevision("/tmp", "", "HEAD")
	if !result.HasError {
		t.Error("Expected error for empty filePath")
	}

	// Empty revision
	result = svc.ReadFileAtRevision("/tmp", "test.txt", "")
	if !result.HasError {
		t.Error("Expected error for empty revision")
	}
}

func TestReadFileAtRevision_SubdirectoryFile(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create a file in a subdirectory
	subDir := filepath.Join(repoPath, "src", "config")
	os.MkdirAll(subDir, 0755)
	testFile := filepath.Join(subDir, "settings.l5x")
	os.WriteFile(testFile, []byte("<RSLogix5000Content>test</RSLogix5000Content>"), 0644)
	svc.CommitAll(repoPath, "Add L5X file")

	// Read the file using absolute path to validate repo-relative conversion
	result := svc.ReadFileAtRevision(repoPath, testFile, "HEAD")

	if result.HasError {
		t.Fatalf("Expected no error, got: %s", result.Error)
	}
	if result.Content != "<RSLogix5000Content>test</RSLogix5000Content>" {
		t.Errorf("Unexpected content: '%s'", result.Content)
	}
}

func TestReadFileAtRevision_HeadTildeNotation(t *testing.T) {
	repoPath := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewGitService()

	// Create first commit
	testFile := filepath.Join(repoPath, "test.txt")
	os.WriteFile(testFile, []byte("first"), 0644)
	svc.CommitAll(repoPath, "First commit")

	// Create second commit
	os.WriteFile(testFile, []byte("second"), 0644)
	svc.CommitAll(repoPath, "Second commit")

	// HEAD~1 should give us the first version
	result := svc.ReadFileAtRevision(repoPath, "test.txt", "HEAD~1")

	if result.HasError {
		t.Fatalf("Expected no error, got: %s", result.Error)
	}
	if result.Content != "first" {
		t.Errorf("Expected 'first' at HEAD~1, got: '%s'", result.Content)
	}
}
