//go:build windows

package services

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"
)

// The real SDK builds each ACD here, and Git LFS stores it. Two branches add one
// tag each. Rebuilding on each branch, Sync and Local Merge then use the same
// files, so three builds cover all of them.
func TestRebuildWindowsSDKIntegration(t *testing.T) {
	builder, source := windowsSDKService(t)
	service, git := newTestIntegrationService(t), NewGitService()
	remote := filepath.Join(t.TempDir(), "company.git")
	repo := createTestRepo(t)
	t.Cleanup(func() { cleanupTestRepo(t, repo) })
	runGitCmd(t, repo, "init", "--bare", "-b", "main", remote)
	runGitCmd(t, repo, "lfs", "install", "--local")
	writeActionFile(t, repo, ".gitattributes", []byte("*.ACD filter=lfs diff=lfs merge=lfs -text\n"))
	if err := copyFile(source, filepath.Join(repo, rebuildACD)); err != nil {
		t.Fatal(err)
	}
	requirePreviewSuccess(t, generateTestPreview(t, builder, repo, filepath.Join(repo, rebuildACD)))
	runGitCmd(t, repo, "add", "-A")
	runGitCmd(t, repo, "commit", "-m", "base project")
	runGitCmd(t, repo, "branch", "-M", "main")
	runGitCmd(t, repo, "branch", "feature")
	requireSavedPair(t, repo, "HEAD")

	tags, err := filepath.Glob(filepath.Join(repo, "Line.preview", "RSLogix5000Content", "Programs", "*", "Tags", "*.xml"))
	if err != nil || len(tags) == 0 {
		t.Fatal("use a test project with program tags", err)
	}
	template, err := os.ReadFile(tags[0])
	if err != nil {
		t.Fatal(err)
	}
	build := func(tree string) {
		t.Helper()
		started := time.Now()
		if built := builder.BuildACD(repo, tree, rebuildACD, newPreviewOperationID()); !built.Success {
			t.Fatalf("%+v", built)
		}
		t.Logf("built from %s in %s", tree, time.Since(started).Round(time.Second))
	}
	addTag := func(branch, name string) string {
		t.Helper()
		runGitCmd(t, repo, "switch", branch)
		content := regexp.MustCompile(` Name="[^"]*"`).ReplaceAll(template, []byte(` Name="`+name+`"`))
		if err := os.WriteFile(filepath.Join(filepath.Dir(tags[0]), name+".xml"), content, 0600); err != nil {
			t.Fatal(err)
		}
		runGitCmd(t, repo, "add", "-A")
		runGitCmd(t, repo, "commit", "-m", "add "+name)
		plan := git.PlanSavedRebuild(repo, rebuildACD)
		if !plan.Success {
			t.Fatalf("%+v", plan)
		}
		build(plan.Tree)
		if result := git.SaveRebuiltACD(repo, plan.Tree, rebuildACD); !result.Success {
			t.Fatal(result)
		}
		requireSavedPair(t, repo, "HEAD")
		return revParse(t, repo, "HEAD")
	}
	addTag("feature", "IOFabrikFeature")
	local := addTag("main", "IOFabrikMain")
	bothTags := func(revision string) {
		t.Helper()
		requireSavedPair(t, repo, revision)
		files := runGitOutput(t, repo, "ls-tree", "-r", "--name-only", revision)
		if !strings.Contains(files, "IOFabrikFeature.xml") || !strings.Contains(files, "IOFabrikMain.xml") {
			t.Fatalf("%s does not contain both changes", revision)
		}
	}

	// The shared branch contains the other change, so Sync has to merge.
	runGitCmd(t, repo, "remote", "add", "origin", remote)
	runGitCmd(t, repo, "push", "origin", "feature:main")
	runGitCmd(t, repo, "fetch", "origin")
	runGitCmd(t, repo, "branch", "--set-upstream-to", "origin/main", "main")
	if result := NewProgressService(service).syncCurrentBranch(repo, "sync"); result.Outcome != syncOutcomeNeedsDecisions {
		t.Fatalf("Sync did not wait for the ACD: %+v", result)
	}
	session := service.GetProjectSession(repo)
	plan := planSync(t, service, session)
	build(plan.Tree)
	// Studio 5000 keeps its project open for writing and lets others read it.
	studio, err := os.OpenFile(filepath.Join(repo, rebuildACD), os.O_RDWR, 0)
	if err != nil {
		t.Fatal(err)
	}
	refused := service.FinishRebuiltSession(session.SessionID, []string{rebuildACD})
	_ = studio.Close()
	if refused.Success || !strings.Contains(refused.Error, "is open in another program") || strings.TrimSpace(runGitOutput(t, repo, "status", "--porcelain")) != "" {
		t.Fatalf("an open ACD did not stop the save before it changed files: %+v", refused)
	}
	if result := service.FinishRebuiltSession(session.SessionID, []string{rebuildACD}); !result.Success {
		t.Fatal(result)
	}
	bothTags("main")
	if result := service.ShareSession(session.SessionID); !result.Success || revParse(t, repo, "main") != revParse(t, remote, "main") {
		t.Fatalf("the saved merge was not shared: %+v", result)
	}

	// Local Merge produces the same files, so the kept build is used again.
	runGitCmd(t, repo, "branch", "release", local)
	runGitCmd(t, repo, "switch", "feature")
	review := service.PrepareLocalMergeReview(repo, "feature", "release")
	merge := service.PlanLocalMergeRebuild(repo, review.ID, nil)
	if !merge.Success || merge.Tree != plan.Tree {
		t.Fatalf("unexpected local merge plan: %+v", merge)
	}
	if result := service.ApplyLocalMergeReview(repo, review.ID, nil, rebuildACD); result.State != "applied" {
		t.Fatal(result)
	}
	bothTags("release")

	// A new download gets the ACD from Git LFS and shows no mark.
	clone := filepath.Join(t.TempDir(), "teammate")
	runGitCmd(t, repo, "clone", "--quiet", remote, clone)
	if marked := NewGitService().GetOutOfDateACDs(clone); len(marked) != 0 {
		t.Fatalf("a teammate sees an out-of-date ACD: %+v", marked)
	}
}
