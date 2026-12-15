package services

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// A local merge compares two saved branches. Remote settings cannot change it.
type mergeReview struct {
	target, source       string
	targetOID, sourceOID string
}

func (g *GitService) localMergeCommit(repo, name string) (string, error) {
	ref := "refs/heads/" + name
	if name == "" || name == "HEAD" || strings.HasPrefix(name, "-") ||
		!g.runner.RunGit(repo, "check-ref-format", ref).Success ||
		g.runner.RunGit(repo, "symbolic-ref", "--quiet", ref).ExitCode != 1 {
		return "", fmt.Errorf("Choose an available local branch before checking the merge.")
	}
	// rev-parse can fall back to a tag named refs/heads/<name>.
	commit := g.runner.RunGit(repo, "show-ref", "--hash", "--verify", ref)
	if !commit.Success || trimOutput(commit.Stdout) == "" {
		return "", fmt.Errorf("Branch not found on this computer. Choose an available local branch.")
	}
	return trimOutput(commit.Stdout), nil
}

func (g *GitService) localMergeBranches(repo, target, source string) (mergeReview, error) {
	review := mergeReview{target: target, source: source}
	var err error
	review.targetOID, err = g.localMergeCommit(repo, target)
	if err == nil {
		review.sourceOID, err = g.localMergeCommit(repo, source)
	}
	return review, err
}

func (g *GitService) mergeReview(repoPath string) (mergeReview, bool) {
	if g.reviews != nil {
		if review, ok := g.reviews.Load(normalizeRepositoryKey(repoPath)); ok {
			return *review.(*mergeReview), true
		}
	}
	return mergeReview{}, false
}

func operationFileIdentity(name string) (string, error) {
	info, err := os.Lstat(name)
	if err != nil || !info.Mode().IsRegular() {
		return "", fmt.Errorf(reviewUnreadable)
	}
	id, err := previewFileIdentity(name)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%s:%d", id, info.ModTime().UnixNano()), nil
}

// Local merges and snapshot restores have no integration session.
// Match their exact Git control file before offering recovery on restart.
func (g *GitService) ownsOperation(repo, name string, record bool) bool {
	control, err := gitAdminPath(g.runner, repo, name)
	if err != nil {
		return false
	}
	identity, err := operationFileIdentity(control)
	if err != nil {
		return false
	}
	content, err := os.ReadFile(control)
	if err != nil {
		return false
	}
	head := g.runner.RunGit(repo, "rev-parse", "--verify", "HEAD")
	branch := g.runner.RunGit(repo, "symbolic-ref", "--quiet", "HEAD")
	if !head.Success || !branch.Success {
		return false
	}
	token := fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprintf("%s:%s:%s:%s:%x", name, branch.Stdout, head.Stdout, identity, sha256.Sum256(content)))))
	marker := filepath.Join(filepath.Dir(control), "iofabrik-local-operation")
	if record {
		return previewWriteJSON(marker, token) == nil
	}
	data, err := os.ReadFile(marker)
	var expected string
	return err == nil && json.Unmarshal(data, &expected) == nil && expected == token
}
