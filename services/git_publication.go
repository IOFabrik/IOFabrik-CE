package services

import "strings"

// resolveBranchPushTarget captures one branch's publication destination. Fetch
// refspecs need not include it, so a remote-tracking ref is not a prerequisite.
// Update may publish new work; Merge otherwise follows ordinary git push.
func resolveBranchPushTarget(runner *CommandRunner, repoPath, sourceRef string, publishNew bool) (string, string) {
	if !strings.HasPrefix(sourceRef, "refs/heads/") {
		return "", ""
	}
	result := runner.RunGit(repoPath, "for-each-ref", "--format=%(push:remotename)%00%(push:remoteref)%00%(upstream:remotename)%00%(upstream:remoteref)", sourceRef)
	parts := strings.Split(strings.TrimSpace(result.Stdout), "\x00")
	if !result.Success || len(parts) != 4 {
		return "", ""
	}
	remote, destination, upstreamRemote, upstreamRef := parts[0], parts[1], parts[2], parts[3]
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
		if upstreamRemote == "" && (publishNew || strings.TrimSpace(runner.RunGit(repoPath, "config", "--bool", "--get", "push.autoSetupRemote").Stdout) == "true") {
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
