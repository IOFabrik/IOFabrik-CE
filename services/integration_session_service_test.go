package services

import (
	"os"
	"testing"
)

func newTestIntegrationService(t *testing.T) *IntegrationSessionService {
	t.Helper()
	service := NewIntegrationSessionService(NewGitService())
	service.store = newTestSessionStore(t)
	return service
}

// newFeatureBranchRepo is the ordinary IOFabrik shape: one project
// directory, the user on a feature branch, the destination checked out nowhere.
func newFeatureBranchRepo(t *testing.T) string {
	t.Helper()
	repo := createTestRepo(t)
	t.Cleanup(func() { os.RemoveAll(repo) })

	runGitCmd(t, repo, "config", "core.autocrlf", "false")
	commitFileAt(t, repo, "shared.txt", "base\n", "base")
	runGitCmd(t, repo, "branch", "-M", "main")
	selectTestDefault(t, repo, "main")
	runGitCmd(t, repo, "checkout", "-b", "feature")
	return repo
}
