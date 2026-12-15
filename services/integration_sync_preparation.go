package services

import (
	"fmt"
	"path"

	"iofabrik/internal/acdpair"
)

// Persist only the evidence needed to check an interrupted save. The shared
// preparation owns Git's private worktree, automatic changes and rename groups.
type syncPreparation struct {
	Tree        string               `json:"tree"`
	Stages      []string             `json:"stages,omitempty"`
	Renames     map[string][3]string `json:"renames,omitempty"`
	FastForward bool                 `json:"fastForward,omitempty"`
}

const syncLocations = "Sync cannot resolve these file locations. Check the names and folders on both branches, then try again."

func prepareSyncMerge(runner *CommandRunner, repo, target, source string) (*preparedMerge, error) {
	merge, err := prepareMergeTree(runner, repo, target, source)
	if err == errMergeLocations || err == nil && merge.HasPathConflicts {
		return nil, fmt.Errorf(syncLocations)
	}
	if err != nil || len(merge.Bases) != 1 {
		return nil, fmt.Errorf("Sync could not prepare these changes safely. Check the project history and try again.")
	}
	return merge, nil
}

func syncPlan(merge *preparedMerge) (*syncPreparation, error) {
	plan := &syncPreparation{Tree: merge.Tree, Stages: merge.Stages}
	for name, conflict := range merge.Conflicts {
		if len(conflict.paths) == 1 && conflict.paths[0] == name {
			continue
		}
		// A rename/edit has one output path. Never silently combine two
		// output locations or move a generated preview between ACDs.
		file := conflict.file
		old := file.Base.Path
		if len(conflict.paths) != 2 || old == "" || old == name || file.Status != "renamed" ||
			acdpair.Eligible(path.Base(old)) || acdpair.Eligible(path.Base(name)) ||
			!(file.Current.Path == name && file.Incoming.Path == old || file.Incoming.Path == name && file.Current.Path == old) {
			return nil, fmt.Errorf(syncLocations)
		}
		if plan.Renames == nil {
			plan.Renames = make(map[string][3]string)
		}
		plan.Renames[name] = [3]string{old, file.Current.Path, file.Incoming.Path}
	}
	return plan, nil
}
