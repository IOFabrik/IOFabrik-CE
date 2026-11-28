package services

import (
	"fmt"
	"reflect"
	"runtime"
	"strings"
	"testing"
)

func TestCommitGraphIgnoresSignatureDisplayConfiguration(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	actionGit(t, repo, "config", "commit.gpgsign", "false")
	actionGit(t, repo, "config", "core.hooksPath", t.TempDir())
	actionGit(t, repo, "config", "log.showSignature", "true")
	tree := strings.TrimSpace(actionGit(t, repo, "write-tree"))
	// A synthetic signature header exercises Git's signature-display path
	// without a private key, a signing tool, or a trusted keyring.
	commit := fmt.Sprintf("tree %s\nauthor Native | QA <native@example.invalid> 1580697306 +0130\n"+
		"committer Native | QA <native@example.invalid> 1580697306 +0130\n"+
		"gpgsig -----BEGIN PGP SIGNATURE-----\n \n dGVzdA==\n -----END PGP SIGNATURE-----\n\n"+
		"Signed | subject\n", tree)
	written := NewCommandRunner().RunGitWithStdin(repo, commit, "hash-object", "-t", "commit", "-w", "--stdin")
	if !written.Success {
		t.Fatalf("cannot write signed fixture: %s", written.Stderr)
	}
	oid := strings.TrimSpace(written.Stdout)
	actionGit(t, repo, "update-ref", "refs/heads/main", oid)
	graph := NewGitService().GetCommitGraph(repo, 10)
	if graph.HasError || len(graph.Commits) != 1 {
		t.Fatalf("cannot read signed fixture: %+v", graph)
	}
	selected := graph.Commits[0]
	if selected.Hash != oid || selected.Message != "Signed | subject" || selected.Author != "Native | QA" {
		t.Fatalf("signature display corrupted machine-readable metadata: %+v", selected)
	}
}

func TestCommitGraphPreservesLiteralMetadata(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	actionGit(t, repo, "config", "commit.gpgsign", "false")
	actionGit(t, repo, "config", "core.hooksPath", t.TempDir())
	t.Setenv("GIT_AUTHOR_DATE", "2020-02-03T04:05:06+01:30")
	t.Setenv("GIT_COMMITTER_DATE", "2020-02-03T04:05:06+01:30")

	tests := []struct {
		name, subject, author, email string
	}{
		{"ordinary", "Ordinary subject", "Ordinary Author", "ordinary@example.invalid"},
		{"subject pipe", "Changed | timer preset | review", "Ordinary Author", "ordinary@example.invalid"},
		{"author pipe", "Ordinary subject after pipe", "Native | QA", "native@example.invalid"},
		{"combined", "Changed | literal metadata", "Native | QA", "native|qa@example.invalid"},
	}
	var previous string
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			actionGit(t, repo, "commit", "--allow-empty", "--author", tt.author+" <"+tt.email+">", "-m", tt.subject,
				"-m", "Body line one | body-only metadata\nBody line two")
			oid := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
			graph := NewGitService().GetCommitGraph(repo, 10)
			if graph.HasError {
				t.Fatalf("cannot load graph: %+v", graph)
			}
			var selected *GraphCommit
			for i := range graph.Commits {
				if graph.Commits[i].Hash == oid {
					selected = &graph.Commits[i]
				}
			}
			if selected == nil {
				t.Fatalf("missing selected commit %s: %+v", oid, graph.Commits)
			}
			if selected.Message != tt.subject || selected.Author != tt.author || selected.AuthorEmail != tt.email {
				t.Errorf("literal metadata changed: got subject=%q author=%q email=%q; want subject=%q author=%q email=%q",
					selected.Message, selected.Author, selected.AuthorEmail, tt.subject, tt.author, tt.email)
			}
			if selected.Date != "2020-02-03 04:05:06 +0130" {
				t.Errorf("invalid commit date: %q", selected.Date)
			}
			if want := strings.TrimSpace(actionGit(t, repo, "log", "-1", "--format=%cr", oid)); selected.RelativeDate != want {
				t.Errorf("relative date changed: got %q, want %q", selected.RelativeDate, want)
			}
			if want := strings.TrimSpace(actionGit(t, repo, "rev-parse", "--short", oid)); selected.ShortHash != want {
				t.Errorf("short hash changed: got %q, want %q", selected.ShortHash, want)
			}
			if previous == "" {
				if len(selected.Parents) != 0 {
					t.Errorf("root commit gained parents: %v", selected.Parents)
				}
			} else if !reflect.DeepEqual(selected.Parents, []string{previous}) {
				t.Errorf("parent changed: got %v, want %s", selected.Parents, previous)
			}
			previous = oid
		})
	}
	if graph := NewGitService().GetCommitGraph(repo, 2); graph.HasError || len(graph.Commits) != 2 {
		t.Fatalf("graph limit changed: %+v", graph)
	}
}

func TestCommitGraphPreservesMergeParentsAndRefMetadata(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	actionGit(t, repo, "config", "commit.gpgsign", "false")
	actionGit(t, repo, "config", "core.hooksPath", t.TempDir())
	// Git permits pipes in refs, but Windows cannot create their loose filenames.
	feature, tag, remote := "feature/control", "release/2026", "upstream/topic"
	if runtime.GOOS != "windows" {
		feature, tag, remote = "feature|pipe", "release|2026", "upstream/topic|pipe"
	}
	actionGit(t, repo, "config", "tag.gpgsign", "false")
	actionGit(t, repo, "commit", "--allow-empty", "-m", "Root")
	actionGit(t, repo, "switch", "-c", feature)
	actionGit(t, repo, "commit", "--allow-empty", "-m", "Feature | subject")
	secondParent := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	actionGit(t, repo, "switch", "main")
	actionGit(t, repo, "commit", "--allow-empty", "-m", "Main")
	firstParent := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	actionGit(t, repo, "merge", "--no-ff", feature, "-m", "Merge | native changes")
	merge := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	actionGit(t, repo, "tag", tag)
	actionGit(t, repo, "update-ref", "refs/remotes/"+remote, merge)

	graph := NewGitService().GetCommitGraph(repo, 10)
	if graph.HasError || len(graph.Commits) != 4 {
		t.Fatalf("unexpected merge graph: %+v", graph)
	}
	var selected *GraphCommit
	for i := range graph.Commits {
		if graph.Commits[i].Hash == merge {
			selected = &graph.Commits[i]
		}
	}
	if selected == nil || !reflect.DeepEqual(selected.Parents, []string{firstParent, secondParent}) {
		t.Fatalf("merge parent order changed: %+v", selected)
	}
	if selected.Message != "Merge | native changes" {
		t.Errorf("merge subject changed: %q", selected.Message)
	}
	refs := make(map[string]bool)
	for _, ref := range selected.Refs {
		refs[ref] = true
	}
	for _, ref := range []string{"refs/heads/main", "refs/tags/" + tag, "refs/remotes/" + remote} {
		if !refs[ref] {
			t.Errorf("missing merge ref %q: %v", ref, selected.Refs)
		}
	}
	if graph.Branches[feature] != secondParent || graph.Branches[remote] != merge {
		t.Errorf("branch map changed ref names: %v", graph.Branches)
	}
	if graph.Tags[tag] != merge {
		t.Errorf("tag map changed ref names: %v", graph.Tags)
	}
}
