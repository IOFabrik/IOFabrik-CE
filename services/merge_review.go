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

// A live merge or restore already owns the worktree and index. Keep the
// original branch pair and conflict stages next to this worktree's control
// file. A later branch move must not change the evidence shown on restart.
type localOperation struct {
	Token          string            `json:"token"`
	CurrentBranch  string            `json:"currentBranch"`
	CurrentOID     string            `json:"currentOid"`
	IncomingBranch string            `json:"incomingBranch,omitempty"`
	IncomingOID    string            `json:"incomingOid"`
	Stages         []string          `json:"stages,omitempty"`
	OtherEntries   string            `json:"otherEntries"`
	Unresolved     map[string]string `json:"unresolved,omitempty"`
}

func (g *GitService) operationIdentity(repo, name string) (localOperation, string, bool) {
	control, err := gitAdminPath(g.runner, repo, name)
	if err != nil {
		return localOperation{}, "", false
	}
	identity, err := operationFileIdentity(control)
	if err != nil {
		return localOperation{}, "", false
	}
	content, err := os.ReadFile(control)
	if err != nil {
		return localOperation{}, "", false
	}
	head := g.runner.RunGit(repo, "rev-parse", "--verify", "HEAD")
	branch := g.runner.RunGit(repo, "symbolic-ref", "--quiet", "HEAD")
	if !head.Success || !branch.Success {
		return localOperation{}, "", false
	}
	token := fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprintf("%s:%s:%s:%s:%x", name, branch.Stdout, head.Stdout, identity, sha256.Sum256(content)))))
	op := localOperation{
		Token: token, CurrentBranch: strings.TrimPrefix(trimOutput(branch.Stdout), "refs/heads/"),
		CurrentOID: trimOutput(head.Stdout),
	}
	if name != "SQUASH_MSG" {
		op.IncomingOID = strings.TrimSpace(string(content))
		if !historyObjectID(op.IncomingOID) {
			return localOperation{}, "", false
		}
	}
	return op, filepath.Join(filepath.Dir(control), "iofabrik-local-operation"), true
}

const localRecoveryRecordError = "Git started the operation, but IOFabrik could not record it for recovery. Check the project and finish or cancel the operation in Git."

func (g *GitService) recordLocalOperation(repo, name string, merge *mergeReview) bool {
	op, marker, ok := g.operationIdentity(repo, name)
	if !ok {
		return false
	}
	if merge != nil {
		if op.CurrentBranch != merge.target || op.CurrentOID != merge.targetOID ||
			(op.IncomingOID != "" && op.IncomingOID != merge.sourceOID) {
			return false
		}
		op.IncomingBranch, op.IncomingOID = merge.source, merge.sourceOID
	}
	index := g.runner.RunGit(repo, "ls-files", "-u", "-z")
	if !index.Success {
		return false
	}
	op.Stages = strings.Split(strings.TrimSuffix(index.Stdout, "\x00"), "\x00")
	op.Unresolved = make(map[string]string)
	_, err := op.recoveryIndex(g.runner, repo, true)
	return err == nil && previewWriteJSON(marker, op) == nil
}

func (g *GitService) currentLocalOperation(repo, name string) (localOperation, bool) {
	current, marker, ok := g.operationIdentity(repo, name)
	if !ok {
		return localOperation{}, false
	}
	data, err := os.ReadFile(marker)
	var op localOperation
	if err != nil || json.Unmarshal(data, &op) != nil || current.Token != op.Token ||
		op.CurrentBranch != current.CurrentBranch || op.CurrentOID != current.CurrentOID ||
		!historyObjectID(op.IncomingOID) || current.IncomingOID != "" && op.IncomingOID != current.IncomingOID {
		return localOperation{}, false
	}
	return op, true
}
