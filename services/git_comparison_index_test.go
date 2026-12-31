package services

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// A program can write a project file again with the same contents. The comparison
// must load at the first try, show the same files, and leave the project's index alone.
func TestComparisonLoadsWhenOnlyTheTimeOfAFileChanged(t *testing.T) {
	for _, load := range comparisonLoads() {
		if load.request.Kind != "working" {
			continue
		}
		t.Run(load.name, func(t *testing.T) {
			repo := load.prepare(t)
			writeComparisonFile(t, repo, "Notes.txt", "The same notes\n")
			runGitCmd(t, repo, "add", "Notes.txt")
			runGitCmd(t, repo, "commit", "-m", "Notes", "--", "Notes.txt")
			git, watcher := comparisonWatchACDServices(t)
			compare := func() string {
				t.Helper()
				request := comparisonWatchAcquireACD(t, watcher, repo, load.request)
				identity, baseline, failed := load.capture(t, git, repo, request, nil)
				if failed || baseline == nil {
					t.Fatal("the comparison did not load")
				}
				return identity
			}
			want := compare()

			earlier := time.Now().Add(-24 * time.Hour)
			if err := os.Chtimes(filepath.Join(repo, "Notes.txt"), earlier, earlier); err != nil {
				t.Fatal(err)
			}
			index := filepath.Join(repo, ".git", "index")
			before, err := os.Stat(index)
			if err != nil {
				t.Fatal(err)
			}
			if compare() != want {
				t.Error("the comparison differs although no contents changed")
			}
			after, err := os.Stat(index)
			if err != nil || !os.SameFile(before, after) || !before.ModTime().Equal(after.ModTime()) {
				t.Errorf("the comparison replaced the index of the project: %v", err)
			}
		})
	}
}

// Git reads a file again if it is as new as the index. With a newer index, it would
// miss a change of the same size made in the same second as the last save.
func TestComparisonIndexKeepsItsTime(t *testing.T) {
	repo := comparisonLoads()[0].prepare(t)
	saved := time.Now().Add(-time.Hour).Truncate(time.Second)
	index := filepath.Join(repo, ".git", "index")
	if err := os.Chtimes(index, saved, saved); err != nil {
		t.Fatal(err)
	}
	git, _ := comparisonWatchACDServices(t)
	read, err := git.forLocalRead(t.Context(), repo)
	if err != nil {
		t.Fatal(err)
	}
	defer read.closeLocalRead()
	info, err := os.Stat(read.runner.readView.index)
	if err != nil {
		t.Fatal(err)
	}
	if !info.ModTime().Equal(saved) {
		t.Fatalf("the copied index has the time %v, want %v", info.ModTime(), saved)
	}
}
