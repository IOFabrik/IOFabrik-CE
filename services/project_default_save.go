package services

import "strings"

// Save requires an attached branch, including an unborn branch before its first
// snapshot. Default identity is a classification, never a Save prerequisite.
func (g *GitService) requireSaveBranch(repoPath string) OperationResult {
	head := g.runner.RunGit(repoPath, "symbolic-ref", "--quiet", "HEAD")
	if !head.Success || !strings.HasPrefix(strings.TrimSpace(head.Stdout), "refs/heads/") {
		return failedOp("Switch to a branch or create a branch from this snapshot, then save again.")
	}
	return successOp("")
}
