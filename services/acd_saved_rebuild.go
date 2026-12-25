package services

import (
	"fmt"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"

	"iofabrik/internal/acdpair"
)

// uncheckedMissingFiles marks a rebuild that cannot prove that the project is
// complete, because the Git history does not contain both merged versions.
const uncheckedMissingFiles = "missingFiles"

// uncheckedNewerACD marks an ACD that was saved after its last preview, so its
// latest changes are in no project file and a rebuild does not contain them.
const uncheckedNewerACD = "newerACD"

// uncheckedDeletedNames marks an unfinished search for the names of deleted
// items. It feeds only a warning, so it must not stop a merge.
const uncheckedDeletedNames = "deletedNames"

// PlanSavedRebuild describes the rebuild of a saved project whose ACD is out of
// date. It changes nothing, and refuses a project that cannot be saved now. A
// different tree in a later plan means that the project changed, so an ACD built
// from the first plan is outdated.
func (g *GitService) PlanSavedRebuild(repoPath, project string) ACDRebuildPlan {
	fail := func(message string) ACDRebuildPlan { return ACDRebuildPlan{OperationResult: failedOp(message)} }
	if err := g.runner.projectWrite.check(repoPath); err != nil {
		return fail(err.Error())
	}
	if ready := g.requireSaveBranch(repoPath); !ready.Success {
		return ACDRebuildPlan{OperationResult: ready}
	}
	if cleanForReview(g.runner, repoPath) != nil {
		return fail("Save or discard your changes, and finish any open merge, before you rebuild an ACD.")
	}
	runner := g.runner.forMergeRead()
	tree := localMergeRevision(runner, repoPath, "HEAD", "tree")
	entries, ok := readLocalMergeTree(runner, repoPath, tree)
	outOfDate, err := g.GetOutOfDateACDs(repoPath)
	if !ok || err != nil {
		return fail("The project files could not be checked. Refresh the project and try again.")
	}
	marked := slices.IndexFunc(outOfDate, func(acd OutOfDateACD) bool { return acd.Project == project })
	if marked < 0 {
		return fail(fmt.Sprintf("%s already matches the saved project files.", path.Base(project)))
	}
	_, inGit := entries[project]
	planned := ACDRebuild{Project: project, InGit: inGit, Mentions: []DeletedItem{}, Unchecked: []string{uncheckedMissingFiles}}
	root := acdpair.Preview(project)
	if merge := savedMerge(runner, repoPath, root); merge != nil {
		sides, err := merge.sides(runner, repoPath)
		if err != nil {
			return fail(unreadableACD)
		}
		content := projectContent(entries, root)
		current, incoming := projectContent(sides.entries[0], root), projectContent(sides.entries[1], root)
		// A version that does not match its own ACD can already be incomplete.
		currentOK, _ := sides.verified(0, project)
		incomingOK, _ := sides.verified(1, project)
		if currentOK && incomingOK {
			missing, err := merge.missingFile(runner, repoPath, root, content, current, incoming)
			if err != nil {
				return fail(unreadableACD)
			}
			if missing != "" {
				planned.Blocked = fmt.Sprintf("%s is missing from the saved project, and neither merged version deleted it. Restore it from History, save it, then try again.", missing)
			}
			planned.Unchecked = []string{}
		}
		planned.searchDeletedNames(runner, repoPath, tree, sides, entries)
	}
	if outOfDate[marked].newer {
		planned.Unchecked = append(planned.Unchecked, uncheckedNewerACD)
	}
	return ACDRebuildPlan{OperationResult: successOp(""), Tree: tree, Projects: []ACDRebuild{planned}}
}

// savedMerge prepares the merge that last changed the project files again. It
// returns nil if that save does not record both versions, as after a squash.
func savedMerge(runner *CommandRunner, repo, root string) *preparedMerge {
	last := runner.RunGit(repo, "--no-replace-objects", "--literal-pathspecs", "rev-list", "--max-count=1", "--parents", "HEAD", "--", root+"/"+acdpair.ContentRoot)
	commits := strings.Fields(last.Stdout)
	if !last.Success || len(commits) != 3 {
		return nil
	}
	merge, err := prepareTree(runner, repo, commits[1], commits[2], "")
	if err != nil {
		return nil
	}
	return merge
}

// SaveRebuiltACD replaces an out-of-date ACD and its preview in the open
// project, and saves both as one new commit. The merge stays unchanged.
func (g *GitService) SaveRebuiltACD(repoPath, tree, project string) OperationResult {
	g, finishWrite, guardErr := g.reserveProject(repoPath)
	if guardErr != nil {
		return failedOp(guardErr.Error())
	}
	defer finishWrite()
	runner := g.runner.forMergeRead()
	// The new commit follows the save that is checked here, never a later one.
	head := localMergeRevision(runner, repoPath, "HEAD", "commit")
	plan := g.PlanSavedRebuild(repoPath, project)
	if !plan.Success {
		return plan.OperationResult
	}
	const outdated = "The project changed after this ACD was built, so the new ACD is outdated. Select Rebuild ACD again."
	if plan.Tree != tree || plan.Projects[0].Blocked != "" {
		return failedOp(outdated)
	}
	name := path.Base(project)
	result, outside, failure := addBuiltACDs(runner, repoPath, tree, []string{project})
	if failure != "" {
		return failedOp(failure)
	}
	if err := checkReviewCheckout(g.runner, repoPath, result); err != nil {
		return failedOp(err.Error())
	}
	commit := runner.RunGit(repoPath, "commit-tree", result, "-p", head, "-m", "Rebuild "+name)
	if !commit.Success {
		return failedOp("The new ACD could not be saved. Check your Git author settings and try again.")
	}
	defer g.publishRepoMutation(repoPath, RepoMutationCommit)
	saved, undo := saveOutsideGit(repoPath, outside)
	// A fast-forward refuses to replace files that changed after the check.
	merged := g.runner.forGitOperation().RunGit(repoPath, "-c", mergeOptionsKey(localMergeHead(runner, repoPath))+"=",
		"merge", "--ff-only", "--no-autostash", "--no-overwrite-ignore", "--no-edit", strings.TrimSpace(commit.Stdout))
	if !merged.Success {
		undo()
		if localMergeRevision(runner, repoPath, "HEAD", "commit") != head {
			return failedOp(outdated) // Git refuses before it changes any file.
		}
		if g.restoreProject(repoPath, project, result) {
			return failedOp(fmt.Sprintf("%s was not replaced. Close it in Studio 5000, then try again.", name))
		}
		return failedOp(fmt.Sprintf("%s was not saved, and some project files changed. Close Studio 5000, then select Discard All to return to your last save.", name))
	}
	return successOp(fmt.Sprintf("Rebuilt %s saved.", name) + saved)
}

// restoreProject returns one project to the last save after Git stopped while it
// was replacing files. The project had no unsaved changes before, so only files
// from the interrupted result can differ.
func (g *GitService) restoreProject(repoPath, project, result string) bool {
	runner := g.runner.forMergeRead()
	saved, ok := readLocalMergeTree(runner, repoPath, "HEAD")
	written, writtenOK := readLocalMergeTree(runner, repoPath, result)
	if !ok || !writtenOK {
		return false
	}
	for name := range written {
		if _, found := saved[name]; !found {
			// checkReviewCheckout proved that this file did not exist before.
			_ = os.Remove(filepath.Join(repoPath, filepath.FromSlash(name)))
		}
	}
	args := []string{"--literal-pathspecs", "restore", "--worktree", "--source=HEAD", "--", acdpair.Preview(project)}
	if _, inGit := saved[project]; inGit {
		args = append(args, project)
	}
	g.runner.forGitOperation().RunGit(repoPath, args...)
	return cleanForReview(g.runner, repoPath) == nil
}
