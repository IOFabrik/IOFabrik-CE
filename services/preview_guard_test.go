package services

import (
	"strings"
	"testing"
)

// A command that only reads must not record a change, because a recorded
// change discards the ACD preview that is being generated.
func TestOnlyWritingCommandsRecordAProjectChange(t *testing.T) {
	_, root, _ := previewTestService(t)
	common, err := gitCommonDirPath(NewCommandRunner(), root)
	if err != nil {
		t.Fatal(err)
	}
	records := func(runner *CommandRunner, workDir string, args ...string) bool {
		t.Helper()
		before, err := previewMutationID(common)
		if err != nil {
			t.Fatal(err)
		}
		release, err := runner.previewCommandLease(workDir, "git", args)
		if err != nil {
			t.Fatal(err)
		}
		release()
		after, err := previewMutationID(common)
		if err != nil {
			t.Fatal(err)
		}
		return before != after
	}
	for command, writes := range map[string]bool{
		"diff-tree -r --no-renames HEAD~1 HEAD":                      false,
		"config user.name":                                           false,
		"config --local user.name":                                   false,
		"config --global user.name":                                  false,
		"config --get remote.origin.url":                             false,
		"config --bool --get-all remote.origin.mirror":               false,
		"config --null --get-all remote.origin.fetch":                false,
		"config --null --show-origin --name-only --list":             false,
		"config --null --get-regexp ^branch":                         false,
		"config user.name Engineer":                                  true,
		"config --local user.name Engineer":                          true,
		"config --local user.name --get":                             true,
		"config --local --unset user.name":                           true,
		"config --unset-all remote.origin.push":                      true,
		"config --local --remove-section branch.work":                true,
		"config --file other user.name":                              true,
		"remote":                                                     false,
		"remote get-url --push --all origin":                         false,
		"remote set-url origin https://example.com/project.git":      true,
		"remote add origin https://example.com/project.git":          true,
		"symbolic-ref -q HEAD":                                       false,
		"symbolic-ref --quiet --no-recurse refs/remotes/origin/main": false,
		"symbolic-ref HEAD refs/heads/work":                          true,
		"symbolic-ref --delete refs/remotes/origin/HEAD":             true,
		"symbolic-ref -d refs/remotes/origin/HEAD":                   true,
		"symbolic-ref -m reason HEAD refs/heads/work":                true,
		"branch work":    true,
		"tag v1":         true,
		"commit -m Save": true,
	} {
		if got := records(NewCommandRunner(), root, strings.Fields(command)...); got != writes {
			t.Errorf("%q recorded a change: %v, want %v", command, got, writes)
		}
	}

	// One operation records its change once, when it reserves the project.
	g := NewGitService()
	before, _ := previewMutationID(common)
	operation, release, err := g.reserveProject(root)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	if after, _ := previewMutationID(common); after == before {
		t.Error("a reserved operation did not record its change")
	}
	if records(operation.runner, root, "commit", "-m", "Save") {
		t.Error("a command inside a reserved operation recorded another change")
	}
	if !records(g.runner, root, "commit", "-m", "Save") {
		t.Error("the reservation leaked into other operations")
	}
}
