package services

func (g *GitService) hasMergePublicationTarget(repoPath string) bool {
	branch := g.DetectRepo(repoPath).Branch
	remote, ref := resolveBranchPushTarget(g.runner, repoPath, "refs/heads/"+branch)
	return remote != "" && ref != ""
}
