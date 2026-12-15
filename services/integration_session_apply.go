package services

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Build the complete result against a private copy of the real index. Clean
// merges and resolutions staged in a previous build survive byte for byte.
func (s *IntegrationSessionService) prepareReviewTree(session integrationSession) (string, error) {
	repo := session.OpenProjectPath
	in, err := readReviewInputs(s.git, session)
	if err != nil {
		return "", err
	}
	chosen := make(map[string]int)
	for _, file := range session.Review.Files {
		if !file.Conflicted {
			continue
		}
		side := 1
		version := file.Current
		switch file.Choice {
		case "current":
		case "incoming":
			side = 2
			version = file.Incoming
		default:
			return "", fmt.Errorf("Choose a version for every conflicted file before saving.")
		}
		if version.State == "unavailable" || version != in.version(file.Path, side, true) {
			return "", fmt.Errorf("A chosen version is unavailable. Reopen the review and check the file.")
		}
		chosen[file.Path] = side
	}
	index, err := gitAdminPath(s.git, repo, "index")
	if err != nil {
		return "", fmt.Errorf(reviewUnreadable)
	}
	data, err := os.ReadFile(index)
	if err != nil {
		return "", fmt.Errorf(reviewUnreadable)
	}
	temp, err := os.MkdirTemp(filepath.Dir(index), "iofabrik-review-")
	if err != nil {
		return "", fmt.Errorf(reviewUnreadable)
	}
	defer os.RemoveAll(temp)
	draft := *s.git
	draft.indexFile = filepath.Join(temp, "index")
	if err := os.WriteFile(draft.indexFile, data, 0600); err != nil {
		return "", fmt.Errorf(reviewUnreadable)
	}
	tracked := draft.RunGit(repo, "ls-files", "-z")
	if !tracked.Success {
		return "", fmt.Errorf(reviewUnreadable)
	}
	paths := map[string]bool{}
	for _, name := range strings.Split(tracked.Stdout, "\x00") {
		if chosen[reviewOwner(name, in.owners)] != 0 {
			paths[name] = true
		}
	}
	for i := 1; i <= 2; i++ {
		for name := range in.trees[i].files {
			if chosen[reviewOwner(name, in.owners)] == i && !paths[name] {
				// A previously absent preview member must never displace an
				// ignored file or a directory in the open project.
				if _, err := os.Lstat(filepath.Join(repo, filepath.FromSlash(name))); !os.IsNotExist(err) {
					return "", fmt.Errorf(reviewChanged)
				}
				paths[name] = true
			}
		}
	}
	var entries strings.Builder
	for name := range paths {
		tree := in.trees[chosen[reviewOwner(name, in.owners)]]
		version := tree.objects[name]
		mode := tree.files[name].Mode
		if version == "" && mode != "" || mode != "" && mode != "100644" && mode != "100755" {
			return "", fmt.Errorf(reviewUnreadable)
		}
		fmt.Fprintf(&entries, "0 %s\t%s\x00", strings.Repeat("0", len(session.SourceOID)), name)
		if version != "" {
			fmt.Fprintf(&entries, "%s %s\t%s\x00", mode, version, name)
		}
	}
	if entries.Len() > 0 && !draft.RunGitWithStdin(repo, entries.String(), "update-index", "-z", "--index-info").Success {
		return "", fmt.Errorf(reviewUnreadable)
	}
	tree := draft.RunGit(repo, "write-tree")
	if !tree.Success {
		return "", fmt.Errorf("Some files are still unresolved. Check your choices before saving.")
	}
	return strings.TrimSpace(tree.Stdout), nil
}

func (s *IntegrationSessionService) finishSessionReview(id string, expectedChoices []string) OperationResult {
	session, err := s.store.load(id)
	if err != nil {
		return failedOp(reviewUnreadable)
	}
	release := sharedRepositoryCoordinator.lockRepo(session.OpenProjectPath)
	defer release()
	session, err = s.store.load(id)
	if err != nil {
		return failedOp(reviewUnreadable)
	}
	if err := validateSessionReview(s.git, session); err != nil {
		return failedOp(err.Error())
	}
	if session.Review.Files == nil {
		return failedOp(reviewUnreadable)
	}
	// The conflict list is fixed and ordered for the lifetime of the review.
	// An older window must not commit choices that it never displayed.
	for _, file := range session.Review.Files {
		if !file.Conflicted {
			continue
		}
		if len(expectedChoices) == 0 || expectedChoices[0] != file.Choice {
			return failedOp("The file choices changed. Review them again before saving.")
		}
		expectedChoices = expectedChoices[1:]
	}
	if len(expectedChoices) != 0 {
		return failedOp(reviewChanged)
	}
	repo := session.OpenProjectPath
	if session.PreparedTree == "" {
		tree, err := s.prepareReviewTree(session)
		if err != nil {
			return failedOp(err.Error())
		}
		if err := validateSessionReview(s.git, session); err != nil {
			return failedOp(err.Error())
		}
		session.PreparedTree = tree
		if err := s.store.save(session); err != nil {
			return failedOp("Could not save the review. Check local storage and try again.")
		}
		// The draft began with this exact index. Apply its complete tree in
		// one operation, including deletions of unmerged files. HEAD and
		// MERGE_HEAD stay in place until the explicit commit below.
		if !s.git.RunGit(repo, "read-tree", "--reset", "-u", tree).Success {
			if validateSessionReview(s.git, session) == nil {
				session.PreparedTree = ""
				if err := s.store.save(session); err != nil {
					return failedOp(reviewUnreadable)
				}
			}
			return failedOp("Could not apply the file choices. Check the project and reopen the review.")
		}
	}
	actual := s.git.RunGit(repo, "write-tree")
	if !actual.Success || strings.TrimSpace(actual.Stdout) != session.PreparedTree {
		return failedOp(reviewChanged)
	}
	stamp, err := reviewRevision(s.git, repo)
	if err != nil {
		return failedOp(err.Error())
	}
	session.Review.Revision = stamp
	session.State = integrationStateReady
	session.Error = ""
	if err := s.completeOpenProjectMerge(&session); err != nil {
		session.State, session.Error = integrationStateFailed, err.Error()
	}
	session.UpdatedAt = time.Now().Unix()
	if err := s.store.save(session); err != nil {
		return failedOp("Could not save the review status. Reopen the project before continuing.")
	}
	s.publishMutation(repo)
	s.emit(session)
	if session.Error != "" {
		return failedOp(session.Error)
	}
	if sessionIsMergeRecovery(session) {
		return successOp("The recovered merge is saved on this computer.")
	}
	return successOp("Saved locally. Choose Sync to share this result.")
}
