package services

import (
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"iofabrik/internal/acdpair"
)

const (
	mergedNotice   = "These merged files are not checked against an ACD yet."
	conflictNotice = " Files with a conflict are shown without the incoming changes."
)

func reviewRequest(file LocalMergeFile) FileComparisonRequest {
	return FileComparisonRequest{Kind: "local-merge", Path: file.Path, Status: file.Status,
		OldRef: file.Current.Ref, NewRef: file.Merged.Ref, MergedFrom: file.Incoming.Ref}
}

func revisionText(t *testing.T, revision ACDComparisonRevision, name string) string {
	t.Helper()
	for _, file := range revision.Files {
		if file.Path == acdpair.ContentRoot+"/"+name {
			data, err := base64.StdEncoding.DecodeString(file.ContentBase64)
			if err != nil {
				t.Fatal(err)
			}
			return string(data)
		}
	}
	return ""
}

func requireRefused(t *testing.T, repo string, request FileComparisonRequest) {
	t.Helper()
	capture := NewGitService().CaptureACDComparison(t.Context(), repo, request)
	if capture.HasError || capture.NewRevision.State != "unavailable" || capture.NewRevision.Status != ACDPreviewInvalid ||
		capture.NewRevision.Error == mergedNotice || len(capture.FileDiffs) == 0 {
		t.Fatalf("unverified files were not refused with their originals: %s %s %q", capture.NewRevision.State, capture.NewRevision.Status, capture.NewRevision.Error)
	}
}

func TestMergeReviewsShowMergedProjectFiles(t *testing.T) {
	speed, level, old := tagXML("Speed", "1"), tagXML("Level", "1"), tagXML("Old", "1")
	base := map[string]string{"Tags/Speed.xml": speed, "Tags/Level.xml": level, "Tags/Old.xml": old}
	target := map[string]string{"Tags/Speed.xml": tagXML("Speed", "2"), "Tags/Level.xml": level, "Tags/Old.xml": old}
	source := map[string]string{"Tags/Speed.xml": speed, "Tags/Level.xml": tagXML("Level", "2"), "Tags/New.xml": tagXML("New", "1")}
	reviews := map[string]func(t *testing.T) (string, []LocalMergeFile){
		"Local Merge": func(t *testing.T) (string, []LocalMergeFile) {
			repo := newProjectRepo(t, base, target, source)
			return repo, newTestIntegrationService(t).PrepareLocalMergeReview(repo, "feature", "main").Files
		},
		"Sync": func(t *testing.T) (string, []LocalMergeFile) {
			service := newTestIntegrationService(t)
			fixture := newDefaultSyncFixture(t, true)
			saveProject(t, fixture.local, "base ACD", base)
			runGitCmd(t, fixture.local, "push", "company", "HEAD:release")
			runGitCmd(t, fixture.peer, "pull", "--ff-only")
			saveProject(t, fixture.local, "local ACD", target)
			saveProject(t, fixture.peer, "peer ACD", source)
			runGitCmd(t, fixture.peer, "push", "origin", "release")
			NewProgressService(service).syncCurrentBranch(fixture.local, "sync")
			files := []LocalMergeFile{}
			for _, file := range service.GetProjectSession(fixture.local).Review.Files {
				files = append(files, LocalMergeFile{Path: file.Path, Status: file.Status, Current: file.Current, Incoming: file.Incoming, Merged: file.Merged})
			}
			return fixture.local, files
		},
	}
	for name, review := range reviews {
		t.Run(name, func(t *testing.T) {
			repo, files := review(t)
			statuses := map[string]bool{}
			for _, file := range files {
				statuses[file.Status] = true
				capture := NewGitService().CaptureACDComparison(t.Context(), repo, reviewRequest(file))
				merged := capture.NewRevision
				if capture.HasError || capture.OldRevision.Status != ACDPreviewVerified ||
					merged.State != "present" || merged.Status != ACDPreviewMerged || merged.Error != mergedNotice {
					t.Fatalf("%s: %q %s %s %q", file.Path, capture.Error, merged.State, merged.Status, merged.Error)
				}
				for name, want := range map[string]string{
					"Tags/Speed.xml": target["Tags/Speed.xml"], "Tags/Level.xml": source["Tags/Level.xml"], "Tags/New.xml": source["Tags/New.xml"], "Tags/Old.xml": "",
				} {
					if got := revisionText(t, merged, name); got != want {
						t.Fatalf("%s = %q, want %q", name, got, want)
					}
				}
				unmarked := reviewRequest(file)
				unmarked.MergedFrom = ""
				requireRefused(t, repo, unmarked)
			}
			if len(files) != 3 || !statuses["modified"] || !statuses["added"] || !statuses["deleted"] {
				t.Fatalf("unexpected review files: %+v", files)
			}
		})
	}
}

func TestMergeReviewKeepsConflictsOutOfTheMergedProject(t *testing.T) {
	speed, level := tagXML("Speed", "1"), tagXML("Level", "1")
	current := tagXML("Speed", "2")
	for name, source := range map[string]map[string]string{
		"edited on both branches":     {"Tags/Speed.xml": tagXML("Speed", "3"), "Tags/Level.xml": tagXML("Level", "2")},
		"deleted on the other branch": {"Tags/Level.xml": tagXML("Level", "2")},
	} {
		t.Run(name, func(t *testing.T) {
			repo := newProjectRepo(t, map[string]string{"Tags/Speed.xml": speed, "Tags/Level.xml": level},
				map[string]string{"Tags/Speed.xml": current, "Tags/Level.xml": level}, source)
			for _, file := range newTestIntegrationService(t).PrepareLocalMergeReview(repo, "feature", "main").Files {
				if file.Conflicted {
					continue
				}
				merged := NewGitService().CaptureACDComparison(t.Context(), repo, reviewRequest(file)).NewRevision
				if merged.Status != ACDPreviewMerged || merged.Error != mergedNotice+conflictNotice {
					t.Fatalf("the open conflict is not explained: %s %q", merged.Status, merged.Error)
				}
				if got := revisionText(t, merged, "Tags/Speed.xml"); got != current {
					t.Fatalf("a file with a conflict is shown as merged: %q", got)
				}
				if got := revisionText(t, merged, "Tags/Level.xml"); got != source["Tags/Level.xml"] {
					t.Fatalf("the merged file is missing: %q", got)
				}
				return
			}
			t.Fatal("the review has no merged file")
		})
	}
}

func TestMergeReviewRepeatsTheMergeOnce(t *testing.T) {
	speed, level, old := tagXML("Speed", "1"), tagXML("Level", "1"), tagXML("Old", "1")
	repo := newProjectRepo(t,
		map[string]string{"Tags/Speed.xml": speed, "Tags/Level.xml": level, "Tags/Old.xml": old},
		map[string]string{"Tags/Speed.xml": tagXML("Speed", "2"), "Tags/Level.xml": level, "Tags/Old.xml": old},
		map[string]string{"Tags/Speed.xml": tagXML("Speed", "3"), "Tags/Level.xml": tagXML("Level", "2")})
	requests := []FileComparisonRequest{}
	for _, file := range newTestIntegrationService(t).PrepareLocalMergeReview(repo, "feature", "main").Files {
		if !file.Conflicted {
			requests = append(requests, reviewRequest(file))
		}
	}
	if len(requests) != 2 {
		t.Fatalf("unexpected merged files: %+v", requests)
	}
	service := NewGitService()
	openFiles := func() *preparedMerge {
		t.Helper()
		var open sync.WaitGroup
		for _, request := range requests {
			open.Go(func() {
				if merged := service.CaptureACDComparison(t.Context(), repo, request).NewRevision; merged.Status != ACDPreviewMerged {
					t.Errorf("%s is not shown as merged: %s %q", request.Path, merged.Status, merged.Error)
				}
			})
		}
		open.Wait()
		return service.reviewed.merge
	}
	first := openFiles()
	if first == nil || openFiles() != first {
		t.Fatal("the files of one review do not share its merge")
	}
	// Git can remove a tree that no commit contains.
	tree := service.reviewed.tree
	if err := os.Remove(filepath.Join(repo, ".git", "objects", tree[:2], tree[2:])); err != nil {
		t.Fatal(err)
	}
	if second := openFiles(); second == nil || second == first {
		t.Fatal("a removed merge result was not restored")
	}
	other := requests[0]
	other.MergedFrom = revParse(t, repo, "feature~1")
	if merged := service.CaptureACDComparison(t.Context(), repo, other).NewRevision; merged.State != "unavailable" || merged.Status != ACDPreviewInvalid {
		t.Fatalf("the merge of another commit was accepted: %s %s", merged.State, merged.Status)
	}
}

func TestMergeReviewShowsAMatchingACDAsVerified(t *testing.T) {
	old, edited := map[string]string{"Tags/Speed.xml": tagXML("Speed", "1")}, map[string]string{"Tags/Speed.xml": tagXML("Speed", "2")}
	// The target saved a new ACD without edits, so the result is the source's project.
	repo := newProjectRepo(t, old, old, edited)
	file := newTestIntegrationService(t).PrepareLocalMergeReview(repo, "feature", "main").Files[0]
	if merged := NewGitService().CaptureACDComparison(t.Context(), repo, reviewRequest(file)).NewRevision; merged.Status != ACDPreviewVerified || merged.Error != "" {
		t.Fatalf("a matching ACD is marked: %s %q", merged.Status, merged.Error)
	}
}

func TestUnverifiedProjectFilesStayRefused(t *testing.T) {
	speed, level := tagXML("Speed", "1"), tagXML("Level", "1")
	project := func(t *testing.T) string {
		return newProjectRepo(t,
			map[string]string{"Tags/Speed.xml": speed, "Tags/Level.xml": level},
			map[string]string{"Tags/Speed.xml": tagXML("Speed", "2"), "Tags/Level.xml": level},
			map[string]string{"Tags/Speed.xml": speed, "Tags/Level.xml": tagXML("Level", "2")})
	}
	review := func(t *testing.T, repo string) FileComparisonRequest {
		t.Helper()
		for _, file := range newTestIntegrationService(t).PrepareLocalMergeReview(repo, "feature", "main").Files {
			if file.Path == rebuildContent+"Tags/Level.xml" {
				return reviewRequest(file)
			}
		}
		t.Fatal("the merged file is not in the review")
		return FileComparisonRequest{}
	}
	for _, branch := range []string{"main", "feature"} {
		for change, name := range map[string]string{"an ACD without a new preview": rebuildACD, "an edited preview": rebuildContent + "Routine.xml"} {
			t.Run(branch+" with "+change, func(t *testing.T) {
				repo := project(t)
				runGitCmd(t, repo, "switch", branch)
				commitFileAt(t, repo, name, "later edit", "save one file")
				runGitCmd(t, repo, "switch", "feature")
				requireRefused(t, repo, review(t, repo))
			})
		}
	}
	t.Run("another merge result", func(t *testing.T) {
		repo := project(t)
		request := review(t, repo)
		commitFileAt(t, repo, "notes.txt", "notes", "unrelated save")
		request.MergedFrom = revParse(t, repo, "feature")
		requireRefused(t, repo, request)
	})
	t.Run("history and working files", func(t *testing.T) {
		repo := project(t)
		request := review(t, repo)
		runGitCmd(t, repo, "switch", "main")
		// Save the same files as a merge without a new ACD.
		commit := strings.TrimSpace(runGitOutput(t, repo, "commit-tree", request.NewRef, "-p", "main", "-p", "feature", "-m", "merge"))
		for _, kind := range []string{"commit", "refs"} {
			requireRefused(t, repo, FileComparisonRequest{Kind: kind, Path: request.Path, OldRef: request.OldRef, NewRef: commit, MergedFrom: request.MergedFrom})
		}
		runGitCmd(t, repo, "read-tree", "-u", "-m", "main", commit)
		requireRefused(t, repo, FileComparisonRequest{Kind: "working", Path: request.Path, MergedFrom: request.MergedFrom})
	})
}

func TestViewingAMergePreservesPreviewJobs(t *testing.T) {
	state := t.TempDir()
	previous := previewStateDirectory
	previewStateDirectory = func() string { return state }
	t.Cleanup(func() { previewStateDirectory = previous })
	project := func(speed, level, date string) map[string]string {
		return map[string]string{
			"Tags/Speed.xml": tagXML("Speed", speed), "Tags/Level.xml": tagXML("Level", level),
			"RSLogix5000Content.xml": "<RSLogix5000Content>\n<Controller Name=\"Line\" ProjectCreationDate=\"" + date + "\">\n</Controller>\n</RSLogix5000Content>\n",
		}
	}
	withOld := func(files map[string]string) map[string]string {
		files["Tags/Old.xml"] = tagXML("Old", "1")
		return files
	}
	// The search for deleted names finds this one in the merged files.
	mentionsOld := project("1", "Old", "Mon")
	for name, versions := range map[string][3]map[string]string{
		"with an open conflict":       {project("1", "1", "Mon"), project("2", "1", "Mon"), project("3", "2", "Mon")},
		"with a deleted item":         {withOld(project("1", "1", "Mon")), withOld(project("2", "1", "Mon")), mentionsOld},
		"with two new creation dates": {project("1", "1", "Mon"), project("2", "1", "Tue"), project("1", "2", "Wed")},
	} {
		t.Run(name, func(t *testing.T) {
			repo := newProjectRepo(t, versions[0], versions[1], versions[2])
			service := newTestIntegrationService(t)
			review := service.PrepareLocalMergeReview(repo, "feature", "main")
			common, err := gitCommonDirPath(service.git, repo)
			if err != nil {
				t.Fatal(err)
			}
			before, err := previewMutationID(common)
			if err != nil {
				t.Fatal(err)
			}
			captured, choices := false, []LocalMergeChoice{}
			for _, file := range review.Files {
				if file.Conflicted {
					choices = append(choices, LocalMergeChoice{Path: file.Path, Side: "current"})
					continue
				}
				captured = true
				if merged := NewGitService().CaptureACDComparison(t.Context(), repo, reviewRequest(file)).NewRevision; merged.Status != ACDPreviewMerged {
					t.Fatalf("the merged project is not shown: %s %q", merged.Status, merged.Error)
				}
			}
			if !captured {
				t.Fatal("the review has no merged file")
			}
			if plan := service.PlanLocalMergeRebuild(repo, review.ID, choices); !plan.Success || len(plan.Projects) != 1 {
				t.Fatalf("the rebuild was not planned: %+v", plan)
			} else if deletes := name == "with a deleted item"; deletes != (len(plan.Projects[0].Mentions) == 1) {
				t.Fatalf("unexpected mentions: %+v", plan.Projects[0])
			}
			if after, err := previewMutationID(common); err != nil || after != before {
				t.Fatalf("reviewing a merge invalidated a preview: %q -> %q, %v", before, after, err)
			}
		})
	}
}
