package services

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
)

// Each capture owns its fetch destinations, even when a refresh sees the
// same two commits. An older client can still clear its legacy namespace.
const changeRequestRefNamespace = "refs/iofabrik/request-reviews"

func changeRequestRefPrefix(handle string) string {
	return changeRequestRefNamespace + "/" + handle
}

type changeRequestReviews struct {
	sync.Mutex
	open map[string]*changeRequestReview
}

type changeRequestReview struct {
	repo     string
	marker   *os.File
	snapshot ChangeRequestSnapshot
	readers  sync.WaitGroup
	merge    func() *preparedMerge
}

var reviewMarkerName = regexp.MustCompile(`^iofabrik-review-([0-9a-f]{32})\.lock$`)

// Keep the exception on a copy used only by the private storage commands.
func (r *CommandRunner) forReviewStorage() *CommandRunner {
	runner := *r
	runner.reviewStorage = true
	return &runner
}

// A crash closes the descriptor. Only the next process that obtains the
// exclusive lock may reclaim these refs, including from a linked worktree.
func lockReviewMarker(path string, flags int) (*os.File, error) {
	file, err := os.OpenFile(path, os.O_RDWR|flags, 0600)
	if err != nil {
		return nil, err
	}
	if err := lockPreviewFile(file, true, false); err != nil {
		file.Close()
		return nil, err
	}
	// Recovery could have won the lock and removed the file between open
	// and lock. Never publish refs against a detached descriptor.
	if !sameReviewMarker(file) {
		file.Close()
		return nil, fmt.Errorf("review marker changed")
	}
	return file, nil
}

func sameReviewMarker(file *os.File) bool {
	info, err := file.Stat()
	current, statErr := os.Lstat(file.Name())
	return err == nil && statErr == nil && info.Mode().IsRegular() && os.SameFile(info, current)
}

func (g *GitService) newChangeRequestReview(repo string) (*changeRequestReview, error) {
	common, err := gitCommonDirPath(g.runner, repo)
	if err != nil {
		return nil, err
	}
	var id [16]byte
	rand.Read(id[:])
	handle := hex.EncodeToString(id[:])
	marker, err := lockReviewMarker(filepath.Join(common, "iofabrik-review-"+handle+".lock"), os.O_CREATE|os.O_EXCL)
	if err != nil {
		return nil, err
	}
	return &changeRequestReview{repo: repo, marker: marker, snapshot: ChangeRequestSnapshot{Handle: handle}}, nil
}

func (g *GitService) publishChangeRequestReview(review *changeRequestReview) bool {
	reviews := g.requestReviews
	reviews.Lock()
	defer reviews.Unlock()
	if reviews.open == nil {
		return false
	}
	review.merge = sync.OnceValue(func() *preparedMerge {
		return g.prepareChangeRequestTree(review.repo, review.snapshot)
	})
	reviews.open[review.snapshot.Handle] = review
	return true
}

func (g *GitService) readChangeRequestReview(repo string, snapshot ChangeRequestSnapshot) *changeRequestReview {
	reviews := g.requestReviews
	reviews.Lock()
	defer reviews.Unlock()
	review := reviews.open[snapshot.Handle]
	if review == nil || review.repo != repo || review.snapshot != snapshot {
		return nil
	}
	review.readers.Add(1)
	return review
}

// ReleaseChangeRequestReview retires only this instance's capture. The
// frontend releases it after file reads finish. A merge can still be running.
func (g *GitService) ReleaseChangeRequestReview(repoPath, handle string) OperationResult {
	reviews := g.requestReviews
	reviews.Lock()
	review := reviews.open[handle]
	if review == nil || review.repo != repoPath {
		reviews.Unlock()
		return successOp("No matching review is open.")
	}
	delete(reviews.open, handle)
	reviews.Unlock()
	return g.disposeChangeRequestReview(review)
}

func (g *GitService) disposeChangeRequestReview(review *changeRequestReview) OperationResult {
	review.readers.Wait()
	// A moved worktree's old path may already belong to a different project.
	// The locked marker lives in the common Git directory that owns the refs.
	common := filepath.Dir(review.marker.Name())
	unlock := sharedRepositoryCoordinator.lockKey(normalizeRepositoryKey(common))
	defer unlock()
	failed := failedOp("Could not remove temporary review data. Reopen the project to try again.")
	if mergeRepositoryOverridden() || !sameReviewMarker(review.marker) {
		review.marker.Close()
		return failed
	}
	prefix := changeRequestRefPrefix(review.snapshot.Handle)
	// Delete precisely the refs we own, never the target of a symbolic ref.
	batch := fmt.Sprintf("delete %[1]s/head\ndelete %[1]s/basetip\ndelete %[1]s/base\ndelete %[1]s/result\n", prefix)
	removed := g.runner.forReviewStorage().RunGitWithStdin(common, batch, "--git-dir=.", "update-ref", "--no-deref", "--stdin")
	review.marker.Close()
	if !removed.Success {
		// Leave the unlocked marker for the next recovery attempt.
		return failed
	}
	if err := os.Remove(review.marker.Name()); err != nil && !os.IsNotExist(err) {
		return failed
	}
	return successOp("Temporary review data removed.")
}

// RecoverChangeRequestReviews runs on project open. Leave unmarked refs,
// unknown marker formats and reviews held by another instance untouched.
func (g *GitService) RecoverChangeRequestReviews(repoPath string) OperationResult {
	if mergeRepositoryOverridden() {
		return failedOp(reviewEnvironmentError)
	}
	failed := failedOp("Could not check temporary review data. Reopen the project to try again.")
	if strings.TrimSpace(repoPath) == "" {
		return failed
	}
	common, err := gitCommonDirPath(g.runner, repoPath)
	if err != nil {
		return failed
	}
	files, err := os.ReadDir(common)
	if err != nil {
		return failed
	}
	result := successOp("Temporary review data checked.")
	for _, file := range files {
		match := reviewMarkerName.FindStringSubmatch(file.Name())
		if match == nil || !file.Type().IsRegular() {
			continue
		}
		marker, err := lockReviewMarker(filepath.Join(common, file.Name()), 0)
		if err != nil {
			if !previewLockBusy(err) && !os.IsNotExist(err) {
				result = failed
			}
			continue
		}
		review := &changeRequestReview{repo: repoPath, marker: marker, snapshot: ChangeRequestSnapshot{Handle: match[1]}}
		if !g.disposeChangeRequestReview(review).Success {
			result = failed
		}
	}
	return result
}

// ServiceShutdown also closes captures whose frontend disappeared before it
// could release them. A fetch completing after shutdown cannot publish.
func (g *GitService) ServiceShutdown() error {
	reviews := g.requestReviews
	reviews.Lock()
	open := reviews.open
	reviews.open = nil
	reviews.Unlock()
	var err error
	for _, review := range open {
		if result := g.disposeChangeRequestReview(review); !result.Success {
			err = fmt.Errorf("%s", result.Error)
		}
	}
	return err
}
