//go:build !windows

package services

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"iofabrik/internal/acdpair"
)

func TestComparisonDiscoveryModeOnlyDoesNotChangeInputs(t *testing.T) {
	repo, _ := acdComparisonFixture(t)
	relative := acdpair.Preview(browseACD) + "/" + acdpair.ContentRoot + "/Routine.xml"
	filename := filepath.Join(repo, filepath.FromSlash(relative))
	if err := os.Chmod(filename, 0644); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, repo, "config", "core.filemode", "true")
	runGitCmd(t, repo, "add", relative)
	runGitCmd(t, repo, "commit", "--allow-empty", "-m", "Mode control baseline")
	git, watcher := comparisonWatchACDServices(t)
	request := comparisonWatchAcquireACD(t, watcher, repo, FileComparisonRequest{Kind: "working", Path: browseACD})
	first := git.CaptureACDComparison(t.Context(), repo, request)
	if first.HasError || first.WatchBaseline == nil || first.NewRevision.Status != ACDPreviewVerified {
		t.Fatal(first.Error)
	}
	before := watcher.CheckComparisonWatch(t.Context(), request.WatchLeaseID)
	if err := os.Chmod(filename, 0755); err != nil {
		t.Fatal(err)
	}
	awaitComparisonInvalidation(t, watcher, before)
	raw := git.comparisonGit(t.Context(), repo, "diff", "--no-ext-diff", "--name-status", "-z", "HEAD", "--", relative)
	if !raw.Success || !strings.HasPrefix(raw.Stdout, "M\x00") {
		t.Fatal("fixture did not produce a mode-only Git modification", raw.Stdout)
	}
	old, _, err := git.comparisonPair(t.Context(), repo, request)
	if err != nil {
		t.Fatal(err)
	}
	normalized, err := git.comparisonFiles(t.Context(), repo, old, "")
	if err != nil || len(normalized) != 0 {
		t.Fatal("matching byte originals were not normalized out", normalized, err)
	}
	t.Logf("raw Git reports M; normalized selected correspondence is empty")
	after := watcher.CheckComparisonWatch(t.Context(), request.WatchLeaseID)
	fresh := git.CaptureACDComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: browseACD})
	if fresh.HasError || !reflect.DeepEqual(first.NewRevision, fresh.NewRevision) {
		t.Fatal("mode control changed captured paths/bytes/status", fresh.Error)
	}
	if after.Changed {
		t.Fatalf("mode-only activity claimed changed inputs: %#v", after)
	}
}
