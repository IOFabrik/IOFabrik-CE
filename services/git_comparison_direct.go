package services

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync"

	"iofabrik/internal/gitread"
)

// inParallel runs independent reads together. Most of the time of a short Git
// command on Windows is the start of its process.
func inParallel(reads ...func() error) error {
	problems := make([]error, len(reads))
	var running sync.WaitGroup
	for i, read := range reads {
		running.Go(func() { problems[i] = read() })
	}
	running.Wait()
	return errors.Join(problems...)
}

// readDirectly gives read access to Git's files. An error means that Git must answer.
func readDirectly[T any](repo string, read func(*gitread.Repo) (T, error)) (T, error) {
	saved, err := gitread.Open(repo, maxViewerBytes)
	if err != nil {
		var none T
		return none, err
	}
	defer saved.Close()
	return read(saved)
}

type savedCommit struct {
	gitread.Commit
	name string
}

// readCommitDirectly accepts HEAD and full names. Other revisions need Git's rules.
func readCommitDirectly(repo, revision string) (savedCommit, error) {
	return readDirectly(repo, func(saved *gitread.Repo) (commit savedCommit, err error) {
		commit.name = revision
		if revision == "HEAD" {
			if commit.name, err = saved.Head(); err != nil {
				return commit, err
			}
		}
		commit.Commit, err = saved.Commit(commit.name)
		return commit, err
	})
}

// comparisonFileStays reports that a file exists in both versions. Git pairs
// only deleted with added files, so this file cannot be part of a rename, and its
// comparison does not depend on any other file of the project.
func comparisonFileStays(repo string, request FileComparisonRequest, old, current string) bool {
	if request.Kind == "local-merge" || request.Status == "renamed" || request.Status == "copied" ||
		request.OldPath != "" && request.OldPath != request.Path {
		return false
	}
	stays, err := readDirectly(repo, func(saved *gitread.Repo) (bool, error) {
		if _, _, err := saved.File(old, request.Path); err != nil {
			return false, err
		}
		if request.Kind != "working" {
			_, _, err := saved.File(current, request.Path)
			return err == nil, err
		}
		info, err := os.Lstat(filepath.Join(repo, filepath.FromSlash(request.Path)))
		return err == nil && info.Mode().IsRegular(), err
	})
	return err == nil && stays
}

// captureFileDirectly compares a file that stays in place without asking Git for
// the changes of the whole project. It returns false when Git must find, convert
// or explain the contents. Monitoring must have recorded the state before the
// first read, because the capture ends by confirming that state.
func (g *GitService) captureFileDirectly(ctx context.Context, repo string, request FileComparisonRequest, fence *comparisonCaptureFence, afterRead func()) (FileComparisonCapture, bool) {
	unanswered := func() (FileComparisonCapture, bool) { return FileComparisonCapture{}, false }
	if fence == nil || !fence.snapshot {
		return unanswered()
	}
	g = g.localReads()
	old, current, err := g.comparisonPair(ctx, repo, request)
	if err != nil || !comparisonFileStays(repo, request, old, current) {
		return unanswered()
	}
	conversion, config, err := g.comparisonConversion(ctx, repo, request.Path)
	if err != nil {
		return unanswered()
	}
	patches := g.localReads()
	if patches.runner.readView, err = g.newComparisonReadView(ctx, repo, config); err != nil {
		return unanswered()
	}
	defer patches.closeLocalRead()
	g.localLFSObjects, g.localLFSDependency = conversion.lfsObjects, fence.captureLFSInput
	// Files stays empty: it lists the changes that were needed to find the compared file.
	result := FileComparisonCapture{Files: []FileStatus{}}
	if result.OldRevision, err = g.directRevision(ctx, repo, request.Path, old, conversion); err != nil {
		return unanswered()
	}
	if request.Kind == "working" {
		result.NewRevision = g.comparisonRevision(ctx, repo, request.Path, "", true, false)
	} else if result.NewRevision, err = g.directRevision(ctx, repo, request.Path, current, conversion); err != nil {
		return unanswered()
	}
	if result.NewRevision.State != "present" {
		return unanswered()
	}
	fence.capturedPair(old, current)
	if request.Kind == "working" {
		fence.capturedInput("discovery", comparisonSubjectIdentity(request.Path, request.Path, "modified", false))
		fence.capturedRevision(ctx, repo, result.NewRevision)
	}
	if afterRead != nil {
		afterRead()
	}
	err = inParallel(func() error {
		result.FileDiff = patches.capturedTextPatches(ctx, []capturedPatchInput{{old: result.OldRevision, current: result.NewRevision, status: "modified"}})[0]
		return nil
	}, func() error {
		later, _, err := g.comparisonConversion(ctx, repo, request.Path)
		if err == nil && later != conversion {
			err = errComparisonChanged
		}
		return err
	})
	if checkOld, checkCurrent, pairErr := g.comparisonPair(ctx, repo, request); err != nil || pairErr != nil || checkOld != old || checkCurrent != current {
		return failedFileCapture(comparisonChangedNotice), true
	}
	return finishFileCapture(ctx, result, fence), true
}

func (g *GitService) directRevision(ctx context.Context, repo, name, version string, conversion checkoutConversion) (ComparisonRevision, error) {
	result := ComparisonRevision{State: "present", Path: name, Revision: version}
	data, err := readDirectly(repo, func(saved *gitread.Repo) ([]byte, error) {
		mode, object, err := saved.File(version, name)
		if err != nil {
			return nil, err
		}
		result.gitMode = mode
		return saved.Blob(object)
	})
	if err != nil {
		return result, err
	}
	data, result.SourceKind, err = g.comparisonPayload(ctx, repo, conversion.apply(data))
	if err == nil && damagedL5X(name, data) {
		err = gitread.ErrAskGit
	}
	result.Content = string(data)
	return result, err
}
