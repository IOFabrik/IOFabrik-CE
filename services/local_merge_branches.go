package services

import "strings"

const localMergeEnvironmentError = "Git settings from the launch environment override the project folder or index. Restart IOFabrik without those settings and reopen Merge."

// LocalMergeBranches lists the saved branch at HEAD and the other local branches.
type LocalMergeBranches struct {
	SourceBranch string   `json:"sourceBranch"`
	Targets      []string `json:"targets"`
	Error        string   `json:"error,omitempty"`
}

func (s *IntegrationSessionService) GetLocalMergeBranches(repoPath string) LocalMergeBranches {
	branches := LocalMergeBranches{Targets: []string{}}
	if mergeRepositoryOverridden() {
		branches.Error = localMergeEnvironmentError
		return branches
	}
	runner := *s.git
	runner.localRead = true
	result := runner.RunGit(repoPath, "for-each-ref", "--format=%(HEAD)%09%(refname:lstrip=2)%09%(symref)", "refs/heads")
	if !result.Success {
		branches.Error = "Could not read the local branches. Try again."
		return branches
	}
	for _, line := range strings.Split(result.Stdout, "\n") {
		fields := strings.SplitN(strings.TrimSuffix(line, "\r"), "\t", 3)
		if len(fields) != 3 || fields[2] != "" {
			continue
		}
		head, name := fields[0], fields[1]
		if head == "*" {
			branches.SourceBranch = name
		} else {
			branches.Targets = append(branches.Targets, name)
		}
	}
	return branches
}
