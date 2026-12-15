package services

import "strings"

// resolveBranchPushTarget captures one branch's publication destination. Fetch
// refspecs need not include it, so a remote-tracking ref is not a prerequisite.
// Merge and Sync follow ordinary git push.
func resolveBranchPushTarget(runner *CommandRunner, repoPath, sourceRef string) (string, string) {
	return resolvePublicationTarget(runner, repoPath, sourceRef, false)
}

func resolvePublicationTarget(runner *CommandRunner, repoPath, sourceRef string, firstPublish bool) (string, string) {
	if !strings.HasPrefix(sourceRef, "refs/heads/") {
		return "", ""
	}
	result := runner.RunGit(repoPath, "for-each-ref", "--format=%(push:remotename)%00%(push:remoteref)%00%(upstream:remotename)%00%(upstream:remoteref)", sourceRef)
	parts := strings.Split(strings.TrimSpace(result.Stdout), "\x00")
	if !result.Success || len(parts) != 4 {
		return "", ""
	}
	remote, destination, upstreamRemote, upstreamRef := parts[0], parts[1], parts[2], parts[3]
	// A narrow fetch spec can hide both upstream fields even though
	// the branch has a recorded remote and merge ref.
	if upstreamRemote == "" && !firstPublish {
		key := "branch." + strings.TrimPrefix(sourceRef, "refs/heads/")
		upstreamRemote = strings.TrimSpace(runner.RunGit(repoPath, "config", "--get", key+".remote").Stdout)
		upstreamRef = strings.TrimSpace(runner.RunGit(repoPath, "config", "--get", key+".merge").Stdout)
	}
	if remote == "" {
		remotes := strings.Fields(runner.RunGit(repoPath, "remote").Stdout)
		for _, name := range remotes {
			if name == "origin" || len(remotes) == 1 {
				remote = name
			}
		}
	}
	if remote == "" || remote == "." {
		return "", ""
	}
	pushURL := runner.RunGit(repoPath, "remote", "get-url", "--push", remote)
	if !pushURL.Success {
		return "", ""
	}
	// An explicit push refspec overrides push.default. An unmatched refspec
	// must not fall through to a guessed same-name destination.
	if runner.RunGit(repoPath, "config", "--get-all", "remote."+remote+".push").Success {
		if strings.HasPrefix(destination, "refs/heads/") {
			return remote, destination
		}
		return "", ""
	}
	mode := strings.TrimSpace(runner.RunGit(repoPath, "config", "--get", "push.default").Stdout)
	// Explicit first publication establishes tracking for this same branch.
	if firstPublish && (mode == "" || mode == "simple" || mode == "upstream" || mode == "tracking" || mode == "current") {
		return remote, sourceRef
	}
	switch mode {
	case "current":
		return remote, sourceRef
	case "upstream", "tracking":
		if upstreamRemote == remote && strings.HasPrefix(upstreamRef, "refs/heads/") {
			return remote, upstreamRef
		}
	case "", "simple":
		if upstreamRemote == remote && upstreamRef == sourceRef || upstreamRemote != "" && upstreamRemote != remote {
			return remote, sourceRef
		}
		if upstreamRemote == "" && strings.TrimSpace(runner.RunGit(repoPath, "config", "--bool", "--get", "push.autoSetupRemote").Stdout) == "true" {
			return remote, sourceRef
		}
	case "matching":
		// Matching only publishes branches already present at the remote.
		if runner.forGitOperation().RunGit(repoPath, "ls-remote", "--exit-code", strings.TrimSpace(pushURL.Stdout), sourceRef).Success {
			return remote, sourceRef
		}
	}
	return "", ""
}
