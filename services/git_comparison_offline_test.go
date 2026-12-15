package services

import (
	"bytes"
	"context"
	"encoding/base64"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"iofabrik/internal/acdpair"
)

func comparisonPartialClone(t *testing.T, repo string) string {
	t.Helper()
	runGitCmd(t, repo, "config", "uploadpack.allowFilter", "true")
	clone := filepath.Join(t.TempDir(), "partial")
	runGitCmd(t, repo, "clone", "--filter=blob:none", "--no-checkout", "--no-local", "file://"+repo, clone)
	if !strings.Contains(actionGit(t, clone, "rev-list", "--objects", "--all", "--missing=print"), "\n?") {
		t.Fatal("fixture must retain missing promised blobs")
	}
	return clone
}

func assertComparisonNoTransfer(t *testing.T, trace string) {
	t.Helper()
	data, err := os.ReadFile(trace)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), " fetch ") || strings.Contains(string(data), "git-upload-pack") || strings.Contains(string(data), "git-lfs") {
		t.Fatal("local comparison started a transfer or LFS process")
	}
}

func TestComparisonQueriesDoNotFetchPromisedBlobs(t *testing.T) {
	for _, surface := range []string{"ACD", "L5X", "LocalStatus"} {
		t.Run(surface, func(t *testing.T) {
			repo, _ := acdComparisonFixture(t)
			selected := acdpair.Preview(browseACD) + "/" + acdpair.ContentRoot + "/Offline.st"
			writeActionFile(t, repo, selected, []byte("saved physical source\r\n"))
			runGitCmd(t, repo, "add", ".")
			runGitCmd(t, repo, "commit", "-m", "Controlled offline comparison source")
			clone := comparisonPartialClone(t, repo)
			revision := strings.TrimSpace(actionGit(t, clone, "rev-parse", "HEAD"))
			trace := filepath.Join(t.TempDir(), "trace")
			t.Setenv("GIT_TRACE", trace)
			// An inherited permissive protocol setting must not weaken the query policy.
			t.Setenv("GIT_ALLOW_PROTOCOL", "file:https:ssh")
			request := FileComparisonRequest{Kind: "refs", Path: selected, OldRef: revision, NewRef: revision}
			svc := NewGitService()
			switch surface {
			case "ACD":
				got := svc.CaptureACDComparison(t.Context(), clone, request)
				if !got.HasError && (got.OldRevision.State == "present" || got.NewRevision.State == "present") {
					t.Error("missing project objects became verified context")
				}
			case "L5X":
				got := svc.CaptureFileComparison(t.Context(), clone, request)
				if !got.HasError && (got.OldRevision.State != "unavailable" || got.NewRevision.State != "unavailable" || !got.FileDiff.HasError) {
					t.Error("missing source objects became readable text")
				}
			case "LocalStatus":
				svc.LocalStatus(clone)
			}
			assertComparisonNoTransfer(t, trace)
			t.Setenv("GIT_TRACE", "")
			if !strings.Contains(actionGit(t, clone, "rev-list", "--objects", "--all", "--missing=print"), "\n?") {
				t.Fatal("query hydrated the partial clone")
			}
		})
	}
}

func TestComparisonQueriesDoNotRunCleanFilters(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix filter fixture; runner environment policy is also tested directly")
	}
	for _, surface := range []string{"ACD", "L5X", "LocalStatus"} {
		for _, removed := range []bool{false, true} {
			t.Run(surface+map[bool]string{false: "/tracked", true: "/removed-from-index"}[removed], func(t *testing.T) {
				repo, _ := acdComparisonFixture(t)
				dir := t.TempDir()
				marker, filter := filepath.Join(dir, "ran"), filepath.Join(dir, "clean")
				t.Setenv("IOFABRIK_OFFLINE_FILTER_MARKER", marker)
				if err := os.WriteFile(filter, []byte("#!/bin/sh\nprintf 'clean\n' >> \"$IOFABRIK_OFFLINE_FILTER_MARKER\"\ncat\n"), 0700); err != nil {
					t.Fatal(err)
				}
				runGitCmd(t, repo, "config", "filter.offline=literal.clean", filter)
				runGitCmd(t, repo, "config", "filter.offline=literal.required", "true")
				selected := "Unrelated.offline"
				if removed {
					selected = browseACD
				}
				writeActionFile(t, repo, ".gitattributes", []byte(selected+" filter=offline=literal\n"))
				if !removed {
					writeActionFile(t, repo, selected, []byte("previous source\n"))
				}
				runGitCmd(t, repo, "add", ".")
				runGitCmd(t, repo, "commit", "-m", "Controlled clean filter fixture")
				if removed {
					runGitCmd(t, repo, "rm", "--cached", "--", selected)
				} else {
					writeActionFile(t, repo, selected, []byte("changed source with different size\n"))
				}
				if err := os.Remove(marker); err != nil && !os.IsNotExist(err) {
					t.Fatal(err)
				}
				svc := NewGitService()
				switch surface {
				case "ACD":
					if got := svc.CaptureACDComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: browseACD}); !got.HasError || got.Identity != "" {
						t.Error("unknown conversion must make authoritative context scope unavailable")
					}
				case "L5X":
					if got := svc.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: selected}); !got.HasError || got.Identity != "" {
						t.Error("unknown conversion must make authoritative file scope unavailable")
					}
				case "LocalStatus":
					if got := svc.LocalStatus(repo); !got.HasError {
						t.Error("unknown conversion must make authoritative status scope unavailable")
					}
				}
				if data, err := os.ReadFile(marker); err == nil && len(data) > 0 {
					t.Fatal("query executed a configured clean filter")
				} else if err != nil && !os.IsNotExist(err) {
					t.Fatal(err)
				}
			})
		}
	}
}

func TestComparisonQueriesKeepHydratedLFSIdentityWithoutFilters(t *testing.T) {
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	if !NewCommandRunner().RunGit(repo, "lfs", "version").Success {
		t.Skip("git-lfs is required to create the standard pointer fixture")
	}
	runGitCmd(t, repo, "lfs", "install", "--local")
	writeComparisonFile(t, repo, ".gitattributes", "*.L5X filter=lfs diff=lfs merge=lfs -text\n")
	body := []byte("unchanged hydrated original\r\n")
	writeActionFile(t, repo, "Controller.L5X", body)
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Controlled hydrated LFS fixture")
	if _, pointer, err := acdpair.LFSPointer([]byte(actionGit(t, repo, "show", "HEAD:Controller.L5X"))); !pointer || err != nil {
		t.Fatal("fixture must store a canonical LFS pointer")
	}
	runGitCmd(t, repo, "rm", "--cached", "--", "Controller.L5X")
	trace := filepath.Join(t.TempDir(), "trace")
	t.Setenv("GIT_TRACE", trace)
	svc := NewGitService()
	status := svc.LocalStatus(repo)
	got := svc.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "Controller.L5X"})
	if status.HasError || status.HasChanges || len(status.ChangedFiles) != 0 || got.HasError || len(got.Files) != 0 {
		t.Error("unchanged hydrated content must not become an edit")
	}
	if got.NewRevision.State != "present" || !bytes.Equal([]byte(got.NewRevision.Content), body) {
		t.Fatal("hydrated working original changed")
	}
	assertComparisonNoTransfer(t, trace)
}

func TestLocalReadRunnerPolicyRemainsOperationLocal(t *testing.T) {
	repo, _ := acdComparisonFixture(t)
	svc := NewGitService()
	read, err := svc.forLocalRead(context.Background(), repo)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(read.closeLocalRead)
	if read == svc || read.runner == svc.runner || svc.runner.localRead || svc.runner.readView != nil {
		t.Fatal("query changed the shared runner")
	}
	remote := "file://" + repo
	if got := read.runner.RunGit(repo, "ls-remote", remote, "HEAD"); got.Success {
		t.Fatal("local read permitted an explicit file transport")
	}
	if got := svc.runner.RunGit(repo, "ls-remote", remote, "HEAD"); !got.Success {
		t.Fatal("ordinary user operations inherited query restrictions")
	}
}

func TestComparisonLFSRenameUsesCurrentPhysicalPaths(t *testing.T) {
	for _, next := range []string{"Projects/Renamed.ACD", "Projects/" + strings.Repeat("Long", 35) + ".ACD"} {
		t.Run(filepath.Base(next), func(t *testing.T) {
			repo, _ := acdComparisonFixture(t)
			if !NewCommandRunner().RunGit(repo, "lfs", "version").Success {
				t.Skip("git-lfs required for pointer fixture")
			}
			runGitCmd(t, repo, "lfs", "install", "--local")
			writeComparisonFile(t, repo, ".gitattributes", "*.ACD filter=lfs diff=lfs merge=lfs -text\n")
			runGitCmd(t, repo, "add", "--renormalize", ".")
			runGitCmd(t, repo, "add", ".")
			runGitCmd(t, repo, "commit", "-m", "Controlled standard LFS source")
			runGitCmd(t, repo, "mv", browseACD, next)
			runGitCmd(t, repo, "mv", acdpair.Preview(browseACD), acdpair.Preview(next))
			resignPhysicalPreview(t, repo, next)
			// Remove all index hints. The comparison is HEAD versus current bytes.
			runGitCmd(t, repo, "reset", "HEAD", "--", ".")
			trace := filepath.Join(t.TempDir(), "trace")
			t.Setenv("GIT_TRACE", trace)
			got := NewGitService().CaptureACDComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: browseACD})
			if got.HasError || got.OldRevision.SourcePath != browseACD || got.NewRevision.SourcePath != next || got.OldRevision.Status != ACDPreviewVerified || got.NewRevision.Status != ACDPreviewVerified {
				t.Fatal("canonical LFS source rename lost the actual project pair")
			}
			found := false
			for _, file := range got.Files {
				if file.Path == next && file.OldPath == browseACD && file.Status == "renamed" {
					found = true
				}
			}
			if !found {
				t.Fatal("canonical LFS identity did not retain Git rename evidence")
			}
			assertComparisonNoTransfer(t, trace)
		})
	}
}

func TestComparisonMissingHistoricalObjectsRetainsLocalWorkingRaw(t *testing.T) {
	repo, preview := acdComparisonFixture(t)
	selected := acdpair.Preview(browseACD) + "/" + acdpair.ContentRoot + "/Offline.st"
	previous := []byte("previous physical original\r\n")
	current := []byte("\xef\xbb\xbfcurrent physical original\r\n")
	writeActionFile(t, repo, selected, previous)
	resignPhysicalPreview(t, repo, browseACD)
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Controlled complete offline context")
	clone := comparisonPartialClone(t, repo)
	source, err := os.ReadFile(filepath.Join(repo, filepath.FromSlash(browseACD)))
	if err != nil {
		t.Fatal(err)
	}
	writeActionFile(t, clone, browseACD, source)
	for name, data := range acdFixtureBytes(t, preview) {
		writeActionFile(t, clone, acdpair.Preview(browseACD)+"/"+name, data)
	}
	writeActionFile(t, clone, selected, current)
	resignPhysicalPreview(t, clone, browseACD)
	trace := filepath.Join(t.TempDir(), "trace")
	t.Setenv("GIT_TRACE", trace)
	svc := NewGitService()
	got := svc.CaptureACDComparison(t.Context(), clone, FileComparisonRequest{Kind: "working", Path: selected})
	if got.HasError || got.OldRevision.State != "unavailable" || got.NewRevision.State != "present" || got.NewRevision.Status != ACDPreviewVerified {
		t.Fatalf("missing historical object lost healthy current context: error=%v old=%s/%s new=%s/%s notice=%s", got.HasError, got.OldRevision.State, got.OldRevision.Status, got.NewRevision.State, got.NewRevision.Status, got.Error)
	}
	found := false
	for _, file := range got.FileDiffs {
		if file.File.Path == selected {
			found = true
			if file.OldRevision.State != "unavailable" || file.NewRevision.State != "present" || !file.FileDiff.HasError || file.FileDiff.RawDiff != "" {
				t.Fatal("missing history invented absence or a supported patch")
			}
			original := verifiedACDOriginals(got.NewRevision)[file.NewRevision.Path]
			if file.NewRevision.Path != selected || original != base64.StdEncoding.EncodeToString(current) {
				t.Fatal("missing history discarded the exact local original")
			}
		}
	}
	if !found {
		t.Fatal("physical Git subject missing")
	}
	assertComparisonNoTransfer(t, trace)
}

func TestComparisonWorkingLFSPointerRenamePreservesSourceIdentity(t *testing.T) {
	repo, _ := acdComparisonFixture(t)
	if !NewCommandRunner().RunGit(repo, "lfs", "version").Success {
		t.Skip("git-lfs required for pointer fixture")
	}
	runGitCmd(t, repo, "lfs", "install", "--local")
	writeComparisonFile(t, repo, ".gitattributes", "*.ACD filter=lfs diff=lfs merge=lfs -text\n")
	runGitCmd(t, repo, "add", "--renormalize", ".")
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Controlled standard pointer source")
	pointer := []byte(actionGit(t, repo, "show", "HEAD:"+browseACD))
	next := "Projects/Pointer.ACD"
	runGitCmd(t, repo, "mv", browseACD, next)
	writeActionFile(t, repo, next, pointer)
	runGitCmd(t, repo, "reset", "HEAD", "--", ".")
	got := NewGitService().CaptureACDComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: browseACD})
	if got.HasError || got.OldRevision.SourcePath != browseACD || got.NewRevision.SourcePath != next || got.NewRevision.State != "unavailable" {
		t.Fatalf("unhydrated pointer rename lost source identity or became readable payload: error=%v old=%s new=%s state=%s", got.HasError, got.OldRevision.SourcePath, got.NewRevision.SourcePath, got.NewRevision.State)
	}
	found := false
	for _, file := range got.Files {
		if file.Path == next && file.OldPath == browseACD && file.Status == "renamed" {
			found = true
		}
	}
	if !found {
		t.Fatal("pointer text was hashed as the project payload")
	}
}
