package services

import (
	"fmt"
	"strings"
)

// A legacy merge review belongs to exact commits and routes. Keep this private
// to GitService so the UI only passes its explicit branch choices.
type mergeReview struct {
	target, source, targetRef, sourceRef string
	targetOID, sourceOID, localTargetOID string
	route                                string
}

func (g *GitService) mergeReview(repoPath string) (mergeReview, bool) {
	if g.reviews != nil {
		if review, ok := g.reviews.Load(normalizeRepositoryKey(repoPath)); ok {
			return *review.(*mergeReview), true
		}
	}
	return mergeReview{}, false
}

func (g *GitService) validateMergeReview(repoPath, target string) error {
	review, ok := g.mergeReview(repoPath)
	if !ok {
		return nil
	}
	if review.targetOID == "" {
		return fmt.Errorf("This merge is still being checked. Wait for the check to finish, then try again.")
	}
	if review.target != target || review.route != g.mergePublicationRoute(repoPath, target) {
		return fmt.Errorf("The destination or its sharing settings changed. Check the merge again before continuing.")
	}
	for ref, expected := range map[string]string{
		review.sourceRef:       review.sourceOID,
		review.targetRef:       review.targetOID,
		"refs/heads/" + target: review.localTargetOID,
	} {
		actual := g.runner.RunGit(repoPath, "rev-parse", "--verify", ref+"^{commit}")
		if (expected != "" && !actual.Success) || trimOutput(actual.Stdout) != expected {
			return fmt.Errorf("A branch changed after this review. Check the merge again before continuing.")
		}
	}
	return nil
}

// Capture the settings Git uses to publish this destination. Changing the
// project default does not change these; changing a route requires a new review.
func (g *GitService) mergePublicationRoute(repoPath, branch string) string {
	var route strings.Builder
	for _, key := range []string{"branch." + branch + ".remote", "branch." + branch + ".merge", "branch." + branch + ".pushRemote", "remote.pushDefault", "push.default", "push.autoSetupRemote"} {
		route.WriteString(g.runner.RunGit(repoPath, "config", "--get-all", key).Stdout)
		route.WriteByte(0)
	}
	// Remote URLs/refspecs are kept in memory only and never sent to the UI.
	route.WriteString(g.runner.RunGit(repoPath, "config", "--get-regexp", "^remote\\.").Stdout)
	return route.String()
}

func (g *GitService) hasMergePublicationTarget(repoPath string) bool {
	branch := g.DetectRepo(repoPath).Branch
	remote, ref := resolveBranchPushTarget(g.runner, repoPath, "refs/heads/"+branch, false)
	return remote != "" && ref != ""
}
