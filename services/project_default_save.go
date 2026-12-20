package services

import "strings"

// Save requires an attached branch, including an unborn branch before its first
// snapshot. Default identity is a classification, never a Save prerequisite.
func (g *GitService) requireSaveBranch(repoPath string) OperationResult {
	if mergeInProgress(g.runner, repoPath) || externalOperationInProgress(g.runner, repoPath) {
		return failedOp("Finish or cancel the current operation where it was started before saving.")
	}
	head := g.runner.RunGit(repoPath, "symbolic-ref", "--quiet", "HEAD")
	if !head.Success || !strings.HasPrefix(strings.TrimSpace(head.Stdout), "refs/heads/") {
		return failedOp("Switch to a branch or create a branch from this snapshot, then save again.")
	}
	return successOp("")
}
