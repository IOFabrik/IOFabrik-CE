package services

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unicode/utf8"
)

// The prepared tree contains Git's automatic changes. Conflict stages belong
// to this draft, never to the user's index. Older live merges have no plan.
type syncPreparation struct {
	Tree        string   `json:"tree"`
	Stages      []string `json:"stages,omitempty"`
	FastForward bool     `json:"fastForward,omitempty"`
}

// Same private Git view as local merge preparation. Only the object database
// is shared. Load the receiving revision's attributes, including nested ones,
// without executing repository merge drivers or checkout filters.
func prepareIsolatedMerge(runner *CommandRunner, repo, target, source string) (*syncPreparation, error) {
	git := GitService{runner: runner}
	read, err := git.forLocalRead(context.Background(), repo)
	if err != nil {
		return nil, fmt.Errorf(reviewUnreadable)
	}
	defer read.closeLocalRead()
	view := read.runner.readView
	view.repo = filepath.Join(view.directory, "worktree")
	view.index = filepath.Join(view.directory, "index")
	if os.Mkdir(view.repo, 0700) != nil || !read.runner.RunGit(view.repo, "read-tree", target).Success {
		return nil, fmt.Errorf(reviewUnreadable)
	}
	attrs := read.runner.RunGit(view.repo, "ls-files", "--stage", "-z", "--", ":(glob)**/.gitattributes")
	if !attrs.Success {
		return nil, fmt.Errorf(reviewUnreadable)
	}
	var names strings.Builder
	for _, entry := range strings.Split(attrs.Stdout, "\x00") {
		if meta, name, ok := strings.Cut(entry, "\t"); ok && (strings.HasPrefix(meta, "100644 ") || strings.HasPrefix(meta, "100755 ")) {
			names.WriteString(name)
			names.WriteByte(0)
		}
	}
	if names.Len() > 0 && !read.runner.RunGitWithStdin(view.repo, names.String(), "checkout-index", "-z", "--stdin").Success {
		return nil, fmt.Errorf(reviewUnreadable)
	}
	merge := read.runner.RunGit(view.repo, "merge-tree", "--write-tree", "--messages", "-z", target, source)
	tree, rest, ok := strings.Cut(merge.Stdout, "\x00")
	if !ok || !historyObjectID(tree) || !merge.Success && merge.ExitCode != mergeTreeConflictExitCode {
		return nil, fmt.Errorf("Sync could not prepare these changes safely. Check the project history and try again.")
	}
	plan := &syncPreparation{Tree: tree}
	if merge.Success {
		return plan, nil
	}
	plan.Stages = mergeTreeConflictRecords(merge.Stdout)
	files, err := parseUnmergedEntries(plan.Stages)
	_, messages, ok := strings.Cut(rest, "\x00\x00")
	if !ok || !utf8.ValidString(rest) || err != nil || len(files) == 0 || !fileConflictsOnly(files, messages) {
		return nil, fmt.Errorf("Sync cannot resolve these file locations. Check the names and folders on both branches, then try again.")
	}
	return plan, nil
}

// Git also reports structural conflicts outside the stage list. A whole-file
// choice cannot safely resolve an unrepresented path or choose a directory.
func fileConflictsOnly(files []unmergedPath, messages string) bool {
	paths := map[string]bool{}
	for _, file := range files {
		paths[file.path] = true
	}
	fields := strings.Split(messages, "\x00")
	for len(fields) > 0 && fields[0] != "" {
		n, err := strconv.Atoi(fields[0])
		if err != nil || n < 1 || n > len(fields)-3 {
			return false
		}
		if strings.HasPrefix(fields[n+1], "CONFLICT") && (n != 1 || !paths[fields[1]]) {
			return false
		}
		fields = fields[n+3:]
	}
	return true
}
