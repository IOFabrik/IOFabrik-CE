package services

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"iofabrik/internal/acdpair"
)

func outOfDate(files ...string) []OutOfDateACD {
	return []OutOfDateACD{{Project: rebuildACD, Files: files}}
}

func savedMarks(t *testing.T, git *GitService, repo string) []OutOfDateACD {
	t.Helper()
	marked, err := git.GetOutOfDateACDs(repo)
	if err != nil {
		t.Fatal(err)
	}
	return marked
}

func TestOutOfDateMarkFollowsTheSavedMerge(t *testing.T) {
	builder, repo := rebuildTestService(t), changedOnBoth(t)
	s, git := newTestIntegrationService(t), NewGitService()
	for _, branch := range []string{"main", "feature"} {
		runGitCmd(t, repo, "switch", branch)
		if got := savedMarks(t, git, repo); len(got) != 0 {
			t.Fatalf("a matching project on %s was marked: %+v", branch, got)
		}
	}
	base := revParse(t, repo, "main")
	review, plan := planRebuild(t, s, repo)
	if result := s.ApplyLocalMergeReview(repo, review.ID, nil); result.State != "applied" {
		t.Fatal(result)
	}
	runGitCmd(t, repo, "switch", "main")
	want := outOfDate("RSLogix5000Content/Tags/Level.xml")
	if got := savedMarks(t, git, repo); !reflect.DeepEqual(got, want) {
		t.Fatalf("merge without the ACD was not marked: %+v", got)
	}
	// Another computer, and a new session, read the same saved files.
	clone := filepath.Join(t.TempDir(), "teammate")
	runGitCmd(t, repo, "clone", "--quiet", repo, clone)
	if got := savedMarks(t, NewGitService(), clone); !reflect.DeepEqual(got, want) {
		t.Fatalf("a teammate sees %+v", got)
	}
	// A rebuild makes the saved ACD and preview match again.
	runGitCmd(t, repo, "switch", "feature")
	runGitCmd(t, repo, "branch", "-f", "main", base)
	review, plan = planRebuild(t, s, repo)
	if built := builder.BuildACD(repo, plan.Tree, rebuildACD, newPreviewOperationID()); !built.Success {
		t.Fatal(built)
	}
	if result := s.ApplyLocalMergeReview(repo, review.ID, nil, rebuildACD); result.State != "applied" {
		t.Fatal(result)
	}
	runGitCmd(t, repo, "switch", "main")
	if got := savedMarks(t, git, repo); len(got) != 0 {
		t.Fatalf("a rebuilt project is still marked: %+v", got)
	}
}

func TestOutOfDateMarkNamesEachKindOfDifference(t *testing.T) {
	repo := newProjectRepo(t, map[string]string{"Tags/Speed.xml": tagXML("Speed", "1"), "Tags/Level.xml": tagXML("Level", "1")}, nil, nil)
	git := NewGitService()
	commitFileAt(t, repo, "notes.txt", "notes", "unrelated save")
	commitFileAt(t, repo, rebuildACD, "later save", "save a newer ACD without a preview")
	if got := savedMarks(t, git, repo); len(got) != 0 {
		t.Fatalf("a newer ACD was marked as older than its files: %+v", got)
	}
	// Unsaved files belong to one computer only.
	writeActionFile(t, repo, rebuildContent+"Tags/Speed.xml", []byte("not saved"))
	if got := savedMarks(t, git, repo); len(got) != 0 {
		t.Fatalf("unsaved files were marked: %+v", got)
	}
	writeActionFile(t, repo, rebuildContent+"Tags/New.xml", []byte(tagXML("New", "1")))
	if err := os.Remove(filepath.Join(repo, filepath.FromSlash(rebuildContent+"Tags/Level.xml"))); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, repo, "add", "-A")
	runGitCmd(t, repo, "commit", "-m", "change project files")
	want := outOfDate("RSLogix5000Content/Tags/Level.xml", "RSLogix5000Content/Tags/New.xml", "RSLogix5000Content/Tags/Speed.xml")
	want[0].newer = true // The ACD was saved without a preview above.
	if got := savedMarks(t, git, repo); !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v", got)
	}
	commitFileAt(t, repo, "Line.preview/manifest.json", "{}", "replace the record")
	if got := savedMarks(t, git, repo); len(got) != 0 {
		t.Fatalf("an invalid record was trusted: %+v", got)
	}
}

func TestOutOfDateMarkFollowsAMovedProject(t *testing.T) {
	for name, moved := range map[string]string{"moved": "Plant/Moved.ACD", "extension case": "Line.acd"} {
		t.Run(name, func(t *testing.T) {
			repo := newProjectRepo(t, map[string]string{"Tags/Speed.xml": tagXML("Speed", "1")}, nil, nil)
			commitFileAt(t, repo, rebuildContent+"Tags/Speed.xml", tagXML("Speed", "2"), "change project files")
			if err := os.MkdirAll(filepath.Join(repo, "Plant"), 0700); err != nil {
				t.Fatal(err)
			}
			runGitCmd(t, repo, "mv", rebuildACD, moved)
			if preview := acdpair.Preview(moved); preview != "Line.preview" {
				runGitCmd(t, repo, "mv", "Line.preview", preview)
			}
			runGitCmd(t, repo, "commit", "-m", "move project")
			want := []OutOfDateACD{{Project: moved, Files: []string{"RSLogix5000Content/Tags/Speed.xml"}}}
			if got := savedMarks(t, NewGitService(), repo); !reflect.DeepEqual(got, want) {
				t.Fatalf("got %+v", got)
			}
		})
	}
}

func TestOutOfDateCheckReportsWhatItCannotRead(t *testing.T) {
	empty := t.TempDir()
	runGitCmd(t, empty, "init", "--quiet")
	if marked := savedMarks(t, NewGitService(), empty); len(marked) != 0 {
		t.Fatalf("a project without saves was marked: %+v", marked)
	}
	repo := newProjectRepo(t, map[string]string{"Tags/Speed.xml": tagXML("Speed", "1")}, nil, nil)
	object := revParse(t, repo, "HEAD:"+rebuildContent+"Tags/Speed.xml")
	if err := os.Remove(filepath.Join(repo, ".git", "objects", object[:2], object[2:])); err != nil {
		t.Fatal(err)
	}
	for _, unreadable := range []string{repo, t.TempDir()} {
		if marked, err := NewGitService().GetOutOfDateACDs(unreadable); err == nil {
			t.Fatalf("an unreadable project was reported as up to date: %+v", marked)
		}
	}
}
