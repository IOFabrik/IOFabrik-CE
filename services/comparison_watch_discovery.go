package services

import (
	"context"
	"fmt"
	"io/fs"
	"path/filepath"
	"strings"

	"iofabrik/internal/acdpair"
)

func comparisonSubjectIdentity(previous, current, status string, ambiguous bool) string {
	return fmt.Sprintf("%q:%q:%q:%t", previous, current, status, ambiguous)
}

// Reuse capture's machine-readable diff and ownership resolution. Only the
// selected resolution enters the fingerprint, never the whole changed-file list.
func (g *GitService) comparisonDiscoveryInputs(ctx context.Context, repo string, request FileComparisonRequest, old string, acd bool) (map[string]string, error) {
	if !acd && comparisonFileStays(repo, request, old, "") {
		return map[string]string{"discovery": comparisonSubjectIdentity(request.Path, request.Path, "modified", false)}, nil
	}
	read, err := g.forLocalRead(ctx, repo)
	if err != nil {
		return nil, err
	}
	defer read.closeLocalRead()
	if err = read.captureReadPolicy(ctx, repo, true, request.Path, request.OldPath); err != nil {
		return nil, err
	}
	files, err := read.comparisonFiles(ctx, repo, old, "")
	if err != nil {
		return nil, err
	}
	if !acd {
		current, ambiguous := comparisonOutgoingWorkingRename(request.Path, files)
		if !comparisonWorkingPathAbsent(ctx, repo, request.Path) {
			current = request.Path
		}
		previous, status := request.Path, "modified"
		for _, file := range files {
			if file.Path == current {
				status = file.Status
				if file.OldPath != "" {
					previous = file.OldPath
				}
				break
			}
		}
		if comparisonUsesExplicitSource(request, files) {
			previous, status = request.OldPath, request.Status
		}
		return map[string]string{"discovery": comparisonSubjectIdentity(previous, current, status, ambiguous)}, nil
	}
	var tree *gitACDSnapshot
	if old != "" {
		tree, err = readACDTree(ctx, read.runner, repo, old)
		if err != nil {
			return nil, err
		}
	}
	selection, files, err := read.acdComparisonDiscovery(ctx, repo, request, files, tree, nil)
	if err != nil {
		return nil, err
	}
	records := map[string]string{"discovery": selection.identity(request.Path, files)}
	if !selection.newUnknown {
		records["siblings:"+selection.newSource] = comparisonACDSiblings(ctx, repo, selection.newSource)
	}
	return records, nil
}

func comparisonACDSiblings(ctx context.Context, repo, source string) string {
	root, status := openWorkingPreviewProject(repo, source)
	if root != nil {
		status = scanPreviewSiblings(ctx, root, source, map[string]fs.FileInfo{})
		root.Close()
	}
	return string(status)
}

// Ancestor sentinels already own the parent watch. Accept only source/preview
// basename families whose names participate in ACD discovery or sibling safety.
func comparisonACDSiblingHint(repo string, scopes []comparisonWatchScope, name string) bool {
	for _, scope := range scopes {
		if scope.admin {
			continue
		}
		relative, err := filepath.Rel(repo, scope.path)
		if err != nil {
			continue
		}
		relative = filepath.ToSlash(relative)
		if acdpair.SafeSourcePath(relative) {
			if filepath.Dir(name) == filepath.Dir(scope.path) && (strings.EqualFold(filepath.Base(name), filepath.Base(scope.path)) || strings.EqualFold(filepath.Base(name), filepath.Base(acdpair.Preview(relative)))) {
				return true
			}
		} else if scope.recursive && strings.HasSuffix(relative, ".preview") && filepath.Dir(name) == filepath.Dir(scope.path) {
			candidate, err := filepath.Rel(repo, name)
			if err == nil && acdpair.SafeSourcePath(filepath.ToSlash(candidate)) && acdpair.Preview(filepath.ToSlash(candidate)) == relative {
				return true
			}
		}
	}
	return false
}
