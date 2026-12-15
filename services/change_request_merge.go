package services

import (
	"fmt"
	"slices"
	"strings"

	"iofabrik/internal/acdpair"
)

// ChangeRequestMerge describes just the rows GitHub returned. A partial list
// does not limit conflict detection or change which tree the viewer reads.
type ChangeRequestMerge struct {
	Files         []ChangeRequestMergeFile     `json:"files"`
	ConflictCount int                          `json:"conflictCount"`
	ErrorCode     GitHubChangeRequestErrorCode `json:"errorCode,omitempty"`
}

type ChangeRequestMergeFile struct {
	Path            string             `json:"path"`
	Conflict        *LocalMergeFile    `json:"conflict,omitempty"`
	PreviewConflict bool               `json:"previewConflict,omitempty"`
	Merged          *LocalMergeVersion `json:"merged,omitempty"`
	// Fetch LFS bytes through the branch commit that supplied this exact blob.
	ContentRef  string `json:"contentRef,omitempty"`
	ContentPath string `json:"contentPath,omitempty"`
}

// PrepareChangeRequestMerge uses the same isolated merge as local review.
// A request has no checkout requirement, saved choices or apply session.
func (g *GitService) PrepareChangeRequestMerge(repoPath string, snapshot ChangeRequestSnapshot, files []GitHubChangeRequestFile) ChangeRequestMerge {
	failed := ChangeRequestMerge{Files: []ChangeRequestMergeFile{}, ErrorCode: GitHubChangeRequestErrorMergeUnavailable}
	review := g.readChangeRequestReview(repoPath, snapshot)
	if review == nil {
		return failed
	}
	defer review.readers.Done()
	draft, base := review.merge()
	if draft == nil {
		return failed
	}
	runner := (&IntegrationSessionService{git: g.runner}).localMergeRunner()
	head, target := snapshot.HeadOID, snapshot.BaseTipOID

	// The local squash lists target-to-result changes. GitHub lists changes
	// since the merge base, including edits the target already contains.
	tree := draft.mergedTree
	merged, mergedOK := readLocalMergeTree(runner, repoPath, tree)
	source, sourceOK := readLocalMergeTree(runner, repoPath, head)
	destination, targetOK := readLocalMergeTree(runner, repoPath, target)
	if !mergedOK || !sourceOK || !targetOK {
		return failed
	}
	// Follow the target's rename from the shared base. Comparing the source
	// with the result can pair the old name with an unrelated exact copy.
	renames := make(map[string]string)
	if base != "" {
		changes, err := localMergeFileChanges(runner, repoPath, base, target)
		if err != nil {
			return failed
		}
		for _, change := range changes {
			if change.Status == "renamed" && source[change.OldPath].oid != "" &&
				merged[change.OldPath].oid == "" && merged[change.Path].oid != "" {
				renames[change.OldPath] = change.Path
			}
		}
	}
	conflicts := make(map[string]*LocalMergeFile)
	for _, conflict := range draft.conflicts {
		for _, path := range conflict.paths {
			conflicts[path] = &conflict.file
		}
	}

	result := ChangeRequestMerge{Files: make([]ChangeRequestMergeFile, 0, len(files)), ConflictCount: len(draft.conflicts)}
	for _, file := range files {
		path := file.Path
		if renamed := renames[path]; renamed != "" {
			path = renamed
		}
		row := ChangeRequestMergeFile{Path: file.Path}
		for _, candidate := range []string{file.Path, file.PreviousPath, path} {
			if conflict := conflicts[candidate]; conflict != nil {
				row.Conflict = conflict
				break
			}
		}
		if row.Conflict == nil {
			version, entry := captureLocalMergeVersion(tree, path, []string{path}, merged)
			if version.State == "absent" && file.Status != "removed" && file.Status != "deleted" {
				version.State, version.Error = "unavailable", "The merged path could not be verified. Open the Change Request on GitHub."
			}
			if acdpair.SafeSourcePath(path) {
				root := acdpair.Preview(path) + "/"
				for name := range conflicts {
					if !strings.HasPrefix(name, root) {
						continue
					}
					row.PreviewConflict = true
					relative := strings.TrimPrefix(name, root)
					if relative == acdpair.ManifestName || relative == ".gitattributes" || strings.HasPrefix(relative, acdpair.ContentRoot+"/") {
						version.State, version.Error = "unavailable", "A required ACD preview file has a conflict. Resolve it on GitHub to see Merged Preview."
						break
					}
				}
			}
			if version.State == "present" {
				switch {
				case source[file.Path].oid == entry.oid:
					row.ContentRef, row.ContentPath = head, file.Path
				case destination[path].oid == entry.oid:
					row.ContentRef, row.ContentPath = target, path
				case file.PreviousPath != "" && destination[file.PreviousPath].oid == entry.oid:
					row.ContentRef, row.ContentPath = target, file.PreviousPath
				}
			}
			row.Merged = &version
		}
		result.Files = append(result.Files, row)
	}
	return result
}

// Each handle prepares a single tree. Re-reading a partial inventory changes
// only which rows we return, never the isolated merge or the refs it owns.
func (g *GitService) prepareChangeRequestTree(repoPath string, snapshot ChangeRequestSnapshot) (*localMergeDraft, string) {
	runner := (&IntegrationSessionService{git: g.runner}).localMergeRunner()
	head, target := snapshot.HeadOID, snapshot.BaseTipOID
	draft := localMergeDraft{
		repoPath: repoPath,
		review:   LocalMergeReview{SourceRevision: head, TargetRevision: target},
	}
	// A criss-cross merge can have several best ancestors. Git may synthesize
	// their base, so the shared viewer must not present one as the original.
	resultBases := runner.RunGit(repoPath, "merge-base", "--all", target, head)
	bases := strings.Fields(resultBases.Stdout)
	if !resultBases.Success || !slices.Contains(bases, snapshot.BaseOID) || !draft.capture(runner, bases) {
		return nil, ""
	}

	prefix := changeRequestRefPrefix(snapshot.Handle)
	pins := fmt.Sprintf("verify %s %s\nverify %s/basetip %s\nverify %s %s\ncreate %s/result %s\n",
		snapshot.HeadRef, head, prefix, target, snapshot.BaseRef, snapshot.BaseOID, prefix, draft.mergedTree)
	unlock := lockChangeRequestRepo(repoPath)
	defer unlock()
	if !runner.RunGitWithStdin(repoPath, pins, "update-ref", "--no-deref", "--stdin").Success {
		return nil, ""
	}
	// The GitHub inventory is independent of the local merge file list.
	draft.review.Files = nil
	if len(bases) == 1 {
		return &draft, bases[0]
	}
	return &draft, ""
}
