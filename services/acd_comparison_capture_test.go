package services

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"

	"iofabrik/internal/acdpair"
	"iofabrik/internal/acdpairtest"
)

// Public bridge-contract shapes keep the initial missing-query failure runnable.
type acdCaptureContract struct {
	Identity    string              `json:"identity"`
	OldRevision acdRevisionContract `json:"oldRevision"`
	NewRevision acdRevisionContract `json:"newRevision"`
	Files       []FileStatus        `json:"files"`
	FileDiffs   []struct {
		File                               FileStatus `json:"file"`
		OldRevision, NewRevision           ComparisonRevision
		FileDiff                           RawDiffResult `json:"fileDiff"`
		OldContentBase64, NewContentBase64 string
	} `json:"fileDiffs"`
	HasError bool   `json:"hasError"`
	Error    string `json:"error"`
}
type acdRevisionContract struct {
	State, Revision, SourcePath, PreviewPath, SourceSha256, ManifestSha256, Error string
	Status                                                                        ACDPreviewStatus
	SourceSizeBytes                                                               int64
	Files                                                                         []struct {
		Path          string
		Size          int64
		ContentBase64 string
	}
}

func captureACDContract(t *testing.T, ctx context.Context, service *GitService, repo string, request FileComparisonRequest) acdCaptureContract {
	t.Helper()
	data, err := json.Marshal(service.CaptureACDComparison(ctx, repo, request))
	if err != nil {
		t.Fatal(err)
	}
	var result acdCaptureContract
	if err := json.Unmarshal(data, &result); err != nil {
		t.Fatal(err)
	}
	return result
}
func acdComparisonFixture(t *testing.T) (string, string) {
	t.Helper()
	repo, preview, _ := browsePreviewFixture(t)
	runGitCmd(t, repo, "init")
	runGitCmd(t, repo, "config", "user.name", "Test")
	runGitCmd(t, repo, "config", "user.email", "test@example.com")
	runGitCmd(t, repo, "config", "core.autocrlf", "false")
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Original signed project")
	return repo, preview
}
func updateACDComparisonFixture(t *testing.T, repo, preview, value string) {
	t.Helper()
	source := []byte("ACD source " + value)
	writeActionFile(t, repo, browseACD, source)
	writeActionFile(t, preview, acdpair.ContentRoot+"/Routine.xml", []byte("\xef\xbb\xbf"+value+"\r\n"))
	writeActionFile(t, preview, acdpair.ContentRoot+"/Empty.st", []byte{})
	writeActionFile(t, preview, acdpair.ContentRoot+"/Logic.st", []byte("Value := "+value+";\r\n"))
	var manifest acdpair.Manifest
	data, err := os.ReadFile(filepath.Join(preview, acdpair.ManifestName))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, &manifest); err != nil {
		t.Fatal(err)
	}
	manifest.Source.Digest = acdpair.HashBytes(source)
	manifest.Files = nil
	for _, entry := range previewFixtureInventory(t, preview) {
		if entry.Path != acdpair.ManifestName {
			manifest.Files = append(manifest.Files, entry)
		}
	}
	acdpairtest.Sign(&manifest)
	writeBrowseManifest(t, preview, manifest)
}
func assertACDRevisionBytes(t *testing.T, revision acdRevisionContract, wanted map[string][]byte) {
	t.Helper()
	got := map[string][]byte{}
	for _, file := range revision.Files {
		data, err := base64.StdEncoding.DecodeString(file.ContentBase64)
		if err != nil || int64(len(data)) != file.Size {
			t.Fatalf("incorrect captured bytes for %q", file.Path)
		}
		got[file.Path] = data
	}
	if !reflect.DeepEqual(got, wanted) {
		t.Fatalf("capture omitted or changed original bytes: got %d files, want %d", len(got), len(wanted))
	}
}
func acdFixtureBytes(t *testing.T, preview string) map[string][]byte {
	t.Helper()
	files := map[string][]byte{}
	err := filepath.WalkDir(preview, func(name string, entry os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			return nil
		}
		relative, err := filepath.Rel(preview, name)
		if err != nil {
			return err
		}
		data, err := os.ReadFile(name)
		if err == nil {
			files[filepath.ToSlash(relative)] = data
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return files
}

func TestCaptureACDComparisonWorkingOwnsFullPair(t *testing.T) {
	repo, preview := acdComparisonFixture(t)
	original := acdFixtureBytes(t, preview)
	old := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	updateACDComparisonFixture(t, repo, preview, "B")
	runGitCmd(t, repo, "add", ".")
	updateACDComparisonFixture(t, repo, preview, "C")
	current := acdFixtureBytes(t, preview)
	service := NewGitService()
	got := captureACDContract(t, t.Context(), service, repo, FileComparisonRequest{Kind: "working", Path: browseACD})
	if got.HasError || got.Identity == "" || got.OldRevision.Status != ACDPreviewVerified || got.NewRevision.Status != ACDPreviewVerified || got.OldRevision.Revision != old {
		t.Fatalf("wrong captured pair: %+v", got)
	}
	assertACDRevisionBytes(t, got.OldRevision, original)
	assertACDRevisionBytes(t, got.NewRevision, current)
	if got.OldRevision.SourcePath != browseACD || got.NewRevision.PreviewPath != acdpair.Preview(browseACD) || got.NewRevision.SourceSha256 != acdpair.HashBytes([]byte("ACD source C")).SHA256 {
		t.Fatal("source provenance lost")
	}
	if len(got.FileDiffs) != len(got.Files) {
		t.Fatal("selected project's changed files were not captured together")
	}
	for _, file := range got.FileDiffs {
		if file.OldContentBase64 != "" || file.NewContentBase64 != "" || file.OldRevision.Content != "" || file.NewRevision.Content != "" {
			t.Fatalf("verified revision originals were duplicated in the wire record for %q", file.File.Path)
		}
		if strings.HasSuffix(file.File.Path, "/Logic.st") && (!strings.Contains(file.FileDiff.RawDiff, "+Value := C;\r") || strings.Contains(file.FileDiff.RawDiff, "B;")) {
			t.Fatal("Raw disagrees with captured A/C pair")
		}
		if strings.HasSuffix(file.File.Path, "/Empty.st") && (file.NewRevision.State != "present" || file.NewRevision.Content != "") {
			t.Fatal("empty file became unavailable or absent")
		}
	}
	updateACDComparisonFixture(t, repo, preview, "D")
	reopened := captureACDContract(t, t.Context(), service, repo, FileComparisonRequest{Kind: "working", Path: browseACD})
	if reopened.Identity == got.Identity {
		t.Fatal("reopened capture reused old bytes")
	}
	assertACDRevisionBytes(t, got.NewRevision, current)
}

func TestCaptureACDComparisonImmutableSurfacesAndPhysicalSelection(t *testing.T) {
	repo, preview := acdComparisonFixture(t)
	old := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	original := acdFixtureBytes(t, preview)
	updateACDComparisonFixture(t, repo, preview, "2")
	current := acdFixtureBytes(t, preview)
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Second signed project")
	next := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	updateACDComparisonFixture(t, repo, preview, "3")
	for _, kind := range []string{"commit", "refs"} {
		for _, selected := range []string{browseACD, acdpair.Preview(browseACD) + "/" + acdpair.ContentRoot + "/Logic.st"} {
			got := captureACDContract(t, t.Context(), NewGitService(), repo, FileComparisonRequest{Kind: kind, Path: selected, OldRef: old, NewRef: next})
			if got.HasError || got.NewRevision.Revision != next {
				t.Fatalf("%s/%s capture failed: %s", kind, selected, got.Error)
			}
			assertACDRevisionBytes(t, got.OldRevision, original)
			assertACDRevisionBytes(t, got.NewRevision, current)
		}
	}
	root := captureACDContract(t, t.Context(), NewGitService(), repo, FileComparisonRequest{Kind: "commit", Path: browseACD, NewRef: old})
	if root.OldRevision.State != "absent" || root.NewRevision.State != "present" {
		t.Fatal("actual root/source absence lost")
	}
}

func TestCaptureACDComparisonMissingPreviewIsNotAbsence(t *testing.T) {
	repo, preview := acdComparisonFixture(t)
	if err := os.RemoveAll(preview); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Preview missing from source revision")
	missing := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	// Restore the actual signed old preview; this is a controlled repository copy.
	runGitCmd(t, repo, "restore", "--source=HEAD^", "--", acdpair.Preview(browseACD))
	got := captureACDContract(t, t.Context(), NewGitService(), repo, FileComparisonRequest{Kind: "working", Path: browseACD})
	if got.HasError || got.OldRevision.Revision != missing || got.OldRevision.State != "unavailable" || got.OldRevision.Status != ACDPreviewMissing || got.NewRevision.Status != ACDPreviewVerified {
		t.Fatalf("missing history invented absence: %+v", got)
	}
	if strings.Contains(got.OldRevision.Error, "Generate") {
		t.Fatal("historical recovery offered current preview generation as a history repair")
	}
}

func TestCaptureACDComparisonRetainsRawForVerificationFailures(t *testing.T) {
	for _, kind := range []string{"stale", "unsigned", "manifest", "payload", "missing-manifest", "oversized", "pointer"} {
		t.Run(kind, func(t *testing.T) {
			repo, preview := acdComparisonFixture(t)
			wanted := ACDPreviewInvalid
			switch kind {
			case "stale":
				writeActionFile(t, repo, browseACD, []byte("changed source"))
				wanted = ACDPreviewStale
			case "unsigned":
				data, _ := os.ReadFile(filepath.Join(preview, acdpair.ManifestName))
				var m acdpair.Manifest
				_ = json.Unmarshal(data, &m)
				m.Signature = acdpair.Signature{}
				writeBrowseManifest(t, preview, m)
				wanted = ACDPreviewUntrusted
			case "manifest":
				writeActionFile(t, preview, acdpair.ManifestName, []byte("{}"))
			case "payload":
				writeActionFile(t, preview, acdpair.ContentRoot+"/Routine.xml", []byte("broken but readable"))
			case "missing-manifest":
				_ = os.Remove(filepath.Join(preview, acdpair.ManifestName))
				wanted = ACDPreviewMissing
			case "oversized":
				writeActionFile(t, preview, acdpair.ContentRoot+"/Big.st", nil)
				if err := os.Truncate(filepath.Join(preview, acdpair.ContentRoot, "Big.st"), maxViewerBytes+1); err != nil {
					t.Fatal(err)
				}
				wanted = ACDPreviewOversized
			case "pointer":
				writeActionFile(t, repo, browseACD, []byte("version https://git-lfs.github.com/spec/v1\noid sha256:"+strings.Repeat("a", 64)+"\nsize 42\n"))
				wanted = ACDPreviewStale
			}
			got := captureACDContract(t, t.Context(), NewGitService(), repo, FileComparisonRequest{Kind: "working", Path: browseACD})
			if got.HasError || got.NewRevision.State != "unavailable" || got.NewRevision.Status != wanted || got.NewRevision.Error == "" {
				t.Fatalf("verification failure became valid context: %+v", got)
			}
			if kind == "pointer" && !strings.Contains(got.NewRevision.Error, "Download") {
				t.Fatal("unhydrated source lacks download recovery")
			}
			if kind == "payload" {
				found := false
				for _, f := range got.FileDiffs {
					if strings.HasSuffix(f.File.Path, "/Routine.xml") {
						found = true
						if f.NewRevision.Content != "broken but readable" || f.NewRevision.State != "present" {
							t.Fatal("safe Raw bytes lost")
						}
					}
				}
				if !found {
					t.Fatal("changed Raw source omitted")
				}
			}
		})
	}
}

func TestCaptureACDComparisonExplicitSourcesFollowTheResolvedSurface(t *testing.T) {
	repo, _ := acdComparisonFixture(t)
	head := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	for _, status := range []string{"renamed", "copied"} {
		request := FileComparisonRequest{Kind: "working", Path: browseACD, OldPath: "Missing.ACD", Status: status}
		current := NewGitService().CaptureACDComparison(t.Context(), repo, request)
		if current.HasError || current.Identity == "" || current.OldRevision.SourcePath != browseACD || current.NewRevision.SourcePath != browseACD || current.OldRevision.Status != ACDPreviewVerified || current.NewRevision.Status != ACDPreviewVerified || len(current.Files) != 0 {
			t.Fatal("stale working row replaced the proven current source")
		}
		request.Kind = "refs"
		request.OldRef = head
		request.NewRef = head
		immutable := NewGitService().CaptureACDComparison(t.Context(), repo, request)
		if !immutable.HasError || immutable.Identity != "" || len(immutable.FileDiffs) != 0 {
			t.Fatal("immutable explicit evidence invented a missing source")
		}
	}
}

func TestCaptureACDComparisonAbsentSourceRetainsPhysicalRaw(t *testing.T) {
	repo, preview := acdComparisonFixture(t)
	if err := os.Remove(filepath.Join(repo, filepath.FromSlash(browseACD))); err != nil {
		t.Fatal(err)
	}
	value := []byte("orphaned but readable original source\r\n")
	writeActionFile(t, preview, acdpair.ContentRoot+"/Routine.xml", value)
	for _, kind := range []string{"working", "refs"} {
		request := FileComparisonRequest{Kind: kind, Path: browseACD}
		if kind == "refs" {
			old := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
			runGitCmd(t, repo, "add", ".")
			runGitCmd(t, repo, "commit", "-m", "Controlled source deletion with remaining source file")
			request.OldRef = old
			request.NewRef = strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
		}
		got := captureACDContract(t, t.Context(), NewGitService(), repo, request)
		if got.HasError || got.NewRevision.State != "absent" {
			t.Fatal("actual source deletion lost its proven absence")
		}
		found := false
		for _, file := range got.FileDiffs {
			if strings.HasSuffix(file.File.Path, "/Routine.xml") {
				found = true
				decoded, err := base64.StdEncoding.DecodeString(file.NewContentBase64)
				if err != nil || !bytes.Equal(decoded, value) || file.NewRevision.State != "present" {
					t.Fatal("readable physical Raw disappeared with source project")
				}
			}
		}
		if !found {
			t.Fatal("remaining changed physical file was omitted")
		}
	}
}

func TestCaptureACDComparisonCanOutlastOneCommand(t *testing.T) {
	repo, preview := acdComparisonFixture(t)
	updateACDComparisonFixture(t, repo, preview, "current")
	g, w := comparisonWatchACDServices(t)
	g.runner.Timeout = 2 * time.Second
	request := comparisonWatchAcquireACD(t, w, repo, FileComparisonRequest{Kind: "working", Path: browseACD, Status: "modified"})

	// Let one command's budget elapse between reading the pair and verifying it.
	got := g.captureACDComparison(t.Context(), repo, request, func() {
		time.Sleep(g.runner.Timeout)
	})
	if got.HasError || got.WatchBaseline == nil || got.OldRevision.Status != ACDPreviewVerified || got.NewRevision.Status != ACDPreviewVerified {
		t.Fatalf("expected a verified comparison after multiple commands, got %q", got.Error)
	}
}

func TestCaptureACDComparisonCancellationAndInvalidScope(t *testing.T) {
	repo, _ := acdComparisonFixture(t)
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	for _, request := range []FileComparisonRequest{{Kind: "working", Path: browseACD}, {Kind: "working", Path: "../outside.ACD"}, {Kind: "refs", Path: browseACD, OldRef: "missing", NewRef: "missing"}} {
		got := captureACDContract(t, ctx, NewGitService(), repo, request)
		if !got.HasError || got.Identity != "" || len(got.NewRevision.Files) != 0 || len(got.OldRevision.Files) != 0 || len(got.FileDiffs) != 0 {
			t.Fatal("failed/cancelled query leaked a partial capture")
		}
	}
}

func TestCaptureACDComparisonRenamedRootsKeepExactGitPaths(t *testing.T) {
	repo, preview := acdComparisonFixture(t)
	old := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	nextSource := "Projects/Renamed.ACD"
	nextPreview := acdpair.Preview(nextSource)
	runGitCmd(t, repo, "mv", browseACD, nextSource)
	runGitCmd(t, repo, "mv", acdpair.Preview(browseACD), nextPreview)
	data, _ := os.ReadFile(filepath.Join(repo, filepath.FromSlash(nextPreview), acdpair.ManifestName))
	var m acdpair.Manifest
	_ = json.Unmarshal(data, &m)
	m.Source.Path = nextSource
	writeBrowseManifest(t, filepath.Join(repo, filepath.FromSlash(nextPreview)), m)
	writeActionFile(t, repo, nextPreview+"/"+acdpair.ContentRoot+"/Routine.xml", []byte("a different physical source"))
	got := captureACDContract(t, t.Context(), NewGitService(), repo, FileComparisonRequest{Kind: "working", Path: nextSource, OldPath: browseACD, Status: "renamed"})
	if got.HasError || got.OldRevision.SourcePath != browseACD || got.NewRevision.SourcePath != nextSource || got.OldRevision.Revision != old {
		t.Fatalf("source root rename lost: %+v", got)
	}
	found := false
	for _, f := range got.FileDiffs {
		if f.File.Path == nextPreview+"/"+acdpair.ContentRoot+"/Routine.xml" && f.File.Status == "added" {
			found = true
			if f.OldRevision.State != "absent" || f.OldRevision.Path != f.File.Path {
				t.Fatal("added source borrowed same-relative old-root bytes")
			}
		}
	}
	if !found {
		t.Fatal("controlled changed physical file was not an added Git subject")
	}
	_ = preview
}

func TestCaptureACDComparisonSelectedPhysicalPathUsesRenamedProjectContext(t *testing.T) {
	for _, surface := range []string{"working", "working moved parent", "commit", "refs", "reverse refs"} {
		t.Run(surface, func(t *testing.T) {
			repo, _ := acdComparisonFixture(t)
			oldOID := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
			newSource := "Projects/Renamed.ACD"
			if surface == "working moved parent" {
				newSource = "Moved/Renamed.ACD"
				if err := os.Mkdir(filepath.Join(repo, "Moved"), 0700); err != nil {
					t.Fatal(err)
				}
			}
			oldRoot, newRoot := acdpair.Preview(browseACD), acdpair.Preview(newSource)
			runGitCmd(t, repo, "mv", browseACD, newSource)
			runGitCmd(t, repo, "mv", oldRoot, newRoot)
			if surface == "working moved parent" {
				if err := os.Remove(filepath.Join(repo, "Projects")); err != nil {
					t.Fatal(err)
				}
			}
			directory := filepath.Join(repo, filepath.FromSlash(newRoot))
			data, err := os.ReadFile(filepath.Join(directory, acdpair.ManifestName))
			if err != nil {
				t.Fatal(err)
			}
			var manifest acdpair.Manifest
			if err := json.Unmarshal(data, &manifest); err != nil {
				t.Fatal(err)
			}
			manifest.Source.Path = newSource
			writeActionFile(t, directory, acdpair.ContentRoot+"/Routine.xml", []byte(strings.Repeat("changed source body\r\n", 30)))
			manifest.Files = nil
			for _, file := range previewFixtureInventory(t, directory) {
				if file.Path != acdpair.ManifestName {
					manifest.Files = append(manifest.Files, file)
				}
			}
			acdpairtest.Sign(&manifest)
			writeBrowseManifest(t, directory, manifest)
			oldSource, currentSource := browseACD, newSource
			request := FileComparisonRequest{Kind: surface, OldRef: oldOID}
			if surface == "working moved parent" {
				request.Kind = "working"
			}
			if request.Kind != "working" {
				runGitCmd(t, repo, "add", ".")
				runGitCmd(t, repo, "commit", "-m", "Controlled complete project rename")
				request.NewRef = strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
				if surface == "reverse refs" {
					request.Kind = "refs"
					request.OldRef, request.NewRef = request.NewRef, request.OldRef
					oldSource, currentSource = currentSource, oldSource
					oldRoot, newRoot = newRoot, oldRoot
				}
			}
			deletedPath, addedPath := oldRoot+"/"+acdpair.ContentRoot+"/Routine.xml", newRoot+"/"+acdpair.ContentRoot+"/Routine.xml"
			args := []string{"diff", "--name-status", "-z", "-M", request.OldRef}
			if request.NewRef != "" {
				args = append(args, request.NewRef)
			}
			args = append(args, "--")
			gitRecords := actionGit(t, repo, args...)
			if !strings.Contains(gitRecords, "R100\x00"+oldSource+"\x00"+currentSource+"\x00") || !strings.Contains(gitRecords, "D\x00"+deletedPath+"\x00") || !strings.Contains(gitRecords, "A\x00"+addedPath+"\x00") {
				t.Fatal("controlled Git source rename and physical additions/deletions were not established")
			}
			for _, selected := range []string{deletedPath, addedPath, oldSource, currentSource} {
				request.Path = selected
				got := captureACDContract(t, t.Context(), NewGitService(), repo, request)
				if got.HasError {
					t.Fatalf("%s selection could not load the Git-associated context: %s", selected, got.Error)
				}
				var sourceRenamed, selectedDeleted, selectedAdded bool
				for _, file := range got.Files {
					sourceRenamed = sourceRenamed || file.Path == currentSource && file.OldPath == oldSource && file.Status == "renamed"
					selectedDeleted = selectedDeleted || file.Path == deletedPath && file.Status == "deleted"
					selectedAdded = selectedAdded || file.Path == addedPath && file.Status == "added"
				}
				if !sourceRenamed || !selectedDeleted || !selectedAdded {
					t.Fatal("independent Git records did not establish the source rename and physical addition/deletion")
				}
				if got.HasError || got.OldRevision.SourcePath != oldSource || got.NewRevision.SourcePath != currentSource || got.OldRevision.Status != ACDPreviewVerified || got.NewRevision.Status != ACDPreviewVerified {
					t.Fatalf("%s selection lost complete Git-associated project contexts: old=%s/%s current=%s/%s", selected, got.OldRevision.SourcePath, got.OldRevision.Status, got.NewRevision.SourcePath, got.NewRevision.Status)
				}
				var deletedFound, addedFound bool
				for _, file := range got.FileDiffs {
					if file.File.Path == deletedPath {
						deletedFound = true
						if file.OldRevision.State != "present" || file.NewRevision.State != "absent" || file.NewRevision.Path != deletedPath || file.NewContentBase64 != "" {
							t.Fatal("deleted physical Raw borrowed bytes from the renamed root")
						}
					}
					if file.File.Path == addedPath {
						addedFound = true
						if file.OldRevision.State != "absent" || file.OldRevision.Path != addedPath || file.NewRevision.State != "present" || file.OldContentBase64 != "" {
							t.Fatal("added physical Raw borrowed bytes from the previous root")
						}
					}
				}
				if !deletedFound || !addedFound {
					t.Fatal("complete associated contexts omitted one physical Git subject")
				}
			}
		})
	}
}

func TestACDComparisonSourceEdgesStayUniqueAndDirectional(t *testing.T) {
	const oldSource, newSource, otherSource = "Old.ACD", "New.ACD", "Other.ACD"
	edge := func(old, current, status string) FileStatus {
		return FileStatus{Path: current, OldPath: old, Status: status}
	}
	for _, tc := range []struct {
		name                       string
		files                      []FileStatus
		old, current               string
		exists                     bool
		wantOld, wantCurrent       string
		oldAmbiguous, newAmbiguous bool
	}{
		{"incoming rename", []FileStatus{edge(oldSource, newSource, "renamed")}, newSource, newSource, true, oldSource, newSource, false, false},
		{"outgoing rename", []FileStatus{edge(oldSource, newSource, "renamed")}, oldSource, oldSource, false, oldSource, newSource, false, false},
		{"incoming copy", []FileStatus{edge(oldSource, newSource, "copied")}, newSource, newSource, true, oldSource, newSource, false, false},
		{"retained copy source", []FileStatus{edge(oldSource, newSource, "copied")}, oldSource, oldSource, true, oldSource, oldSource, false, false},
		{"multiple copied destinations", []FileStatus{edge(oldSource, newSource, "copied"), edge(oldSource, otherSource, "copied")}, oldSource, oldSource, false, oldSource, oldSource, false, true},
		{"multiple source candidates", []FileStatus{edge(oldSource, newSource, "renamed"), edge(otherSource, newSource, "copied")}, newSource, newSource, true, newSource, newSource, true, false},
		{"repeated same edge", []FileStatus{edge(oldSource, newSource, "copied"), edge(oldSource, newSource, "copied")}, oldSource, oldSource, false, oldSource, newSource, false, false},
		{"unrelated family", []FileStatus{edge("Old.xml", newSource, "renamed")}, oldSource, oldSource, false, oldSource, oldSource, false, false},
		{"no invented source edge", []FileStatus{edge(oldSource, newSource, "added")}, oldSource, oldSource, false, oldSource, oldSource, false, false},
		{"physical file owner pair", []FileStatus{edge(oldSource, otherSource, "renamed")}, oldSource, newSource, false, oldSource, newSource, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			old, current, oldAmbiguous, newAmbiguous := resolveACDComparisonSources(tc.files, tc.old, tc.current, func(string) bool { return tc.exists })
			if old != tc.wantOld || current != tc.wantCurrent || oldAmbiguous != tc.oldAmbiguous || newAmbiguous != tc.newAmbiguous {
				t.Fatalf("source edge mismatch: %s -> %s, uncertain=%t/%t", old, current, oldAmbiguous, newAmbiguous)
			}
		})
	}
}

func TestCaptureACDComparisonHistoricalLFSPointerIsOfflineIdentity(t *testing.T) {
	repo, preview := acdComparisonFixture(t)
	data, _ := os.ReadFile(filepath.Join(preview, acdpair.ManifestName))
	var m acdpair.Manifest
	_ = json.Unmarshal(data, &m)
	pointer := fmt.Sprintf("version https://git-lfs.github.com/spec/v1\noid sha256:%s\nsize %d\n", m.Source.SHA256, m.Source.SizeBytes)
	writeActionFile(t, repo, browseACD, []byte(pointer))
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Canonical source identity stored as pointer")
	revision := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	got := captureACDContract(t, t.Context(), NewGitService(), repo, FileComparisonRequest{Kind: "refs", Path: browseACD, OldRef: revision, NewRef: revision})
	if got.HasError || got.OldRevision.Status != ACDPreviewVerified || got.NewRevision.SourceSha256 != m.Source.SHA256 {
		t.Fatal("historical pointer did not establish offline signed source identity")
	}
}

func TestCaptureACDComparisonAtomicBarrier(t *testing.T) {
	for _, mutation := range []string{"source", "preview", "HEAD", "cancel"} {
		t.Run(mutation, func(t *testing.T) {
			repo, preview := acdComparisonFixture(t)
			updateACDComparisonFixture(t, repo, preview, "C")
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			got := NewGitService().captureACDComparison(ctx, repo, FileComparisonRequest{Kind: "working", Path: browseACD}, func() {
				switch mutation {
				case "source":
					writeActionFile(t, repo, browseACD, []byte("another source"))
				case "preview":
					writeActionFile(t, preview, acdpair.ContentRoot+"/Logic.st", []byte("another source"))
				case "HEAD":
					runGitCmd(t, repo, "add", ".")
					runGitCmd(t, repo, "commit", "-m", "Concurrent save")
				case "cancel":
					cancel()
				}
			})
			if !got.HasError || got.Identity != "" || len(got.OldRevision.Files) != 0 || len(got.NewRevision.Files) != 0 || len(got.FileDiffs) != 0 {
				t.Fatal("atomic barrier published mixed or canceled bytes")
			}
		})
	}
}

func TestCaptureACDComparisonRejectsUnsafeWorkingEntries(t *testing.T) {
	for _, variant := range []string{"case", "hardlink", "symlink"} {
		t.Run(variant, func(t *testing.T) {
			repo, preview := acdComparisonFixture(t)
			source := filepath.Join(preview, acdpair.ContentRoot, "Routine.xml")
			switch variant {
			case "case":
				writeActionFile(t, preview, acdpair.ContentRoot+"/ROUTINE.XML", []byte("collision"))
			case "hardlink":
				if err := os.Link(source, filepath.Join(preview, acdpair.ContentRoot, "Linked.xml")); err != nil {
					t.Skip(err)
				}
			case "symlink":
				if err := os.Symlink(source, filepath.Join(preview, acdpair.ContentRoot, "Linked.xml")); err != nil {
					t.Skip(err)
				}
			}
			got := captureACDContract(t, t.Context(), NewGitService(), repo, FileComparisonRequest{Kind: "working", Path: browseACD})
			if got.HasError || got.NewRevision.Status != ACDPreviewUnsafe || got.NewRevision.State != "unavailable" {
				t.Fatal("unsafe context became a valid or empty project")
			}
		})
	}
}

func TestCaptureACDComparisonHistoricalSourceCaseCollision(t *testing.T) {
	repo, _ := acdComparisonFixture(t)
	writeActionFile(t, repo, "Projects/controller.ACD", []byte("ambiguous source"))
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Controlled ambiguous project spelling")
	revision := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	got := captureACDContract(t, t.Context(), NewGitService(), repo, FileComparisonRequest{Kind: "refs", Path: browseACD, OldRef: revision, NewRef: revision})
	if got.HasError || got.NewRevision.Status != ACDPreviewUnsafe || got.NewRevision.State != "unavailable" {
		t.Fatal("ambiguous historical source spelling became trusted")
	}
}

func TestCaptureACDComparisonHistoricalUnicodeAlias(t *testing.T) {
	repo, preview := acdComparisonFixture(t)
	for _, name := range []string{"LongS.st", "Longſ.st"} {
		writeActionFile(t, preview, acdpair.ContentRoot+"/"+name, []byte("same"))
	}
	data, _ := os.ReadFile(filepath.Join(preview, acdpair.ManifestName))
	var manifest acdpair.Manifest
	_ = json.Unmarshal(data, &manifest)
	manifest.Files = nil
	for _, file := range previewFixtureInventory(t, preview) {
		if file.Path != acdpair.ManifestName {
			manifest.Files = append(manifest.Files, file)
		}
	}
	acdpairtest.Sign(&manifest)
	writeBrowseManifest(t, preview, manifest)
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Controlled portable-name collision")
	revision := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	got := captureACDContract(t, t.Context(), NewGitService(), repo, FileComparisonRequest{Kind: "refs", Path: browseACD, OldRef: revision, NewRef: revision})
	if got.HasError || got.NewRevision.Status != ACDPreviewUnsafe {
		t.Fatal("historical capture accepted an alias rejected by working capture")
	}
}

func TestCaptureACDComparisonHistoricalLimitsCountDuplicateObjects(t *testing.T) {
	repo, preview := acdComparisonFixture(t)
	for i := 0; i < maxWorkingPreviewFiles+2; i++ {
		writeActionFile(t, preview, fmt.Sprintf("%s/Repeated%05d.st", acdpair.ContentRoot, i), []byte("same"))
	}
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Controlled oversized inventory of shared objects")
	revision := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	got := captureACDContract(t, t.Context(), NewGitService(), repo, FileComparisonRequest{Kind: "refs", Path: browseACD, OldRef: revision, NewRef: revision})
	if got.HasError || got.NewRevision.Status != ACDPreviewOversized || len(got.NewRevision.Files) > maxWorkingPreviewFiles {
		t.Fatal("shared blob identities bypassed the per-file limit")
	}
}

func TestCaptureACDComparisonReadsOnlySelectedObjects(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell interception is covered on Unix; native runner cancellation has separate Windows tests")
	}
	repo, _ := acdComparisonFixture(t)
	writeActionFile(t, repo, "Other.ACD", []byte("unrelated project payload"))
	writeActionFile(t, repo, "Other.preview/RSLogix5000Content/Other.xml", []byte("unrelated preview payload"))
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Independent project")
	revision := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	unrelated := strings.TrimSpace(actionGit(t, repo, "rev-parse", revision+":Other.ACD"))
	realGit := GitPath()
	directory := t.TempDir()
	log := filepath.Join(directory, "objects")
	wrapper := filepath.Join(directory, "git")
	t.Setenv("IOFABRIK_CAPTURE_REAL_GIT", realGit)
	t.Setenv("IOFABRIK_CAPTURE_OID_LOG", log)
	script := `#!/bin/sh
inspect() {
while :; do
 case "$1" in
  -c) shift 2 ;;
  --config-env=*) shift ;;
  *) break ;;
 esac
done
if [ "$1" = "cat-file" ] && [ "$2" = "--batch" ]; then
  input=$(cat)
  printf '%s\n' "$input" >> "$IOFABRIK_CAPTURE_OID_LOG"
  printf '%s\n' "$input" | "$IOFABRIK_CAPTURE_REAL_GIT" "$@"
  exit $?
fi
if [ "$1" = "lfs" ] || [ "$2" = "--filters" ]; then exit 91; fi
return 0
}
inspect "$@"
exec "$IOFABRIK_CAPTURE_REAL_GIT" "$@"
`
	if err := os.WriteFile(wrapper, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	resolveMu.Lock()
	resolvedGit = wrapper
	resolveMu.Unlock()
	t.Cleanup(RefreshCLIPaths)
	got := captureACDContract(t, t.Context(), NewGitService(), repo, FileComparisonRequest{Kind: "refs", Path: browseACD, OldRef: revision, NewRef: revision})
	data, err := os.ReadFile(log)
	if err != nil {
		t.Fatal(err)
	}
	if got.HasError || got.NewRevision.Status != ACDPreviewVerified || strings.Contains(string(data), unrelated) {
		t.Fatal("capture read an unrelated project or used filtered/network content")
	}
}

func TestCaptureACDComparisonCancelsEverySubprocessPhase(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix process wrapper; Windows runner process-tree tests remain separate")
	}
	for _, phase := range []string{"rev-parse", "ls-tree", "cat-file", "patch"} {
		t.Run(phase, func(t *testing.T) {
			repo, preview := acdComparisonFixture(t)
			updateACDComparisonFixture(t, repo, preview, "C")
			directory := t.TempDir()
			marker := filepath.Join(directory, "started")
			survived := filepath.Join(directory, "survived")
			t.Setenv("IOFABRIK_QUERY_GIT", GitPath())
			t.Setenv("IOFABRIK_QUERY_PHASE", phase)
			t.Setenv("IOFABRIK_QUERY_STARTED", marker)
			t.Setenv("IOFABRIK_QUERY_SURVIVED", survived)
			contextLog := filepath.Join(directory, "read-contexts")
			t.Setenv("IOFABRIK_QUERY_CONTEXT_LOG", contextLog)
			script := `#!/bin/sh
if [ -n "$GIT_DIR" ] && [ -n "$IOFABRIK_QUERY_CONTEXT_LOG" ]; then printf '%s\n' "$GIT_DIR" >> "$IOFABRIK_QUERY_CONTEXT_LOG"; fi
inspect() {
while :; do
 case "$1" in
  -c) shift 2 ;;
  --config-env=*) shift ;;
  *) break ;;
 esac
done
phase="$1"
if [ "$1" = diff ] && [ "$2" = --no-index ]; then phase=patch; fi
if [ "$phase" = "$IOFABRIK_QUERY_PHASE" ]; then
 touch "$IOFABRIK_QUERY_STARTED"
 sleep 1
 touch "$IOFABRIK_QUERY_SURVIVED"
fi
}
inspect "$@"
exec "$IOFABRIK_QUERY_GIT" "$@"
`
			wrapper := filepath.Join(directory, "git")
			if err := os.WriteFile(wrapper, []byte(script), 0700); err != nil {
				t.Fatal(err)
			}
			resolveMu.Lock()
			resolvedGit = wrapper
			resolveMu.Unlock()
			t.Cleanup(RefreshCLIPaths)
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			finished := make(chan ACDComparisonCapture, 1)
			go func() {
				finished <- NewGitService().CaptureACDComparison(ctx, repo, FileComparisonRequest{Kind: "working", Path: browseACD})
			}()
			deadline := time.After(5 * time.Second)
			ticker := time.NewTicker(10 * time.Millisecond)
			defer ticker.Stop()
		waitForPhase:
			for {
				select {
				case <-deadline:
					t.Fatal("query never reached the controlled subprocess phase")
				case got := <-finished:
					t.Fatalf("query exited before the controlled phase: %s", got.Error)
				case <-ticker.C:
					if _, err := os.Stat(marker); err == nil {
						break waitForPhase
					}
				}
			}
			cancel()
			select {
			case got := <-finished:
				if !got.HasError || got.Identity != "" || len(got.NewRevision.Files) != 0 || len(got.FileDiffs) != 0 {
					t.Fatal("canceled subprocess published partial bytes")
				}
			case <-time.After(2 * time.Second):
				t.Fatal("query subprocess ignored caller cancellation")
			}
			time.Sleep(1100 * time.Millisecond)
			if _, err := os.Stat(survived); !os.IsNotExist(err) {
				t.Fatal("canceled subprocess descendant outlived the query")
			}
			contexts, readErr := os.ReadFile(contextLog)
			if phase != "rev-parse" && (readErr != nil || len(contexts) == 0) {
				t.Fatal("controlled query did not record its private context")
			}
			if readErr != nil && !os.IsNotExist(readErr) {
				t.Fatal(readErr)
			}
			for _, name := range strings.Split(strings.TrimSpace(string(contexts)), "\n") {
				if name == "" {
					continue
				}
				if !strings.HasPrefix(filepath.Base(name), "iofabrik-git-read-") {
					t.Fatal("unexpected private read directory")
				}
				if _, err := os.Stat(name); !os.IsNotExist(err) {
					t.Fatal("canceled query retained its private Git context")
				}
			}
		})
	}
}

func TestCaptureACDComparisonRealFixtures(t *testing.T) {
	name := os.Getenv("IOFABRIK_ACD_COMPARISON_FIXTURES")
	if name == "" {
		t.Skip("external exact ACD-preview comparison fixtures are not configured")
	}
	data, err := os.ReadFile(name)
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name, RepoPath                         string
		Request                                FileComparisonRequest
		OldStatus, NewStatus                   ACDPreviewStatus
		OldSourceSha256, NewSourceSha256       string
		OldSourceSizeBytes, NewSourceSizeBytes int64
		OldManifestSha256, NewManifestSha256   string
		OldFiles, NewFiles                     []struct {
			Path   string
			Size   int64
			SHA256 string
		}
		GitFiles []FileStatus
	}
	if err = json.Unmarshal(data, &cases); err != nil || len(cases) == 0 {
		t.Fatal("invalid external fixture manifest")
	}
	for _, tc := range cases {
		t.Run(tc.Name, func(t *testing.T) {
			actual := NewGitService().CaptureACDComparison(t.Context(), tc.RepoPath, tc.Request)
			encoded, err := json.Marshal(actual)
			if err != nil {
				t.Fatal(err)
			}
			var got acdCaptureContract
			if err := json.Unmarshal(encoded, &got); err != nil {
				t.Fatal(err)
			}
			if got.HasError || got.OldRevision.Status != tc.OldStatus || got.NewRevision.Status != tc.NewStatus || got.OldRevision.SourceSha256 != tc.OldSourceSha256 || got.NewRevision.SourceSha256 != tc.NewSourceSha256 {
				t.Fatalf("external source association differs: %s (%s/%s)", got.Error, got.OldRevision.Status, got.NewRevision.Status)
			}
			if got.OldRevision.SourceSizeBytes != tc.OldSourceSizeBytes || got.NewRevision.SourceSizeBytes != tc.NewSourceSizeBytes || got.OldRevision.ManifestSha256 != tc.OldManifestSha256 || got.NewRevision.ManifestSha256 != tc.NewManifestSha256 {
				t.Fatal("source or manifest provenance differs from independent original hashes")
			}
			if !reflect.DeepEqual(got.Files, tc.GitFiles) {
				t.Fatal("captured Git records differ from the independently resolved pair")
			}
			for side, revision := range []acdRevisionContract{got.OldRevision, got.NewRevision} {
				wanted := tc.OldFiles
				if side == 1 {
					wanted = tc.NewFiles
				}
				if len(revision.Files) != len(wanted) {
					t.Fatal("complete external preview inventory was not transferred")
				}
				oracles := map[string]acdpair.Digest{}
				for _, file := range wanted {
					oracles[file.Path] = acdpair.Digest{SHA256: file.SHA256, SizeBytes: file.Size}
				}
				for _, file := range revision.Files {
					b, e := base64.StdEncoding.DecodeString(file.ContentBase64)
					if e != nil || int64(len(b)) != file.Size || acdpair.HashBytes(b) != oracles[file.Path] {
						t.Fatal("captured corpus bytes differ from an independently hashed original")
					}
				}
			}
			if directory := os.Getenv("ACD_COMPARISON_REPORT_DIR"); directory != "" {
				absolute, err := filepath.Abs(directory)
				if err != nil {
					t.Fatal(err)
				}
				checkout, err := os.Getwd()
				if err != nil {
					t.Fatal(err)
				}
				relative, err := filepath.Rel(filepath.Dir(checkout), absolute)
				if err != nil || relative == "." || relative != ".." && !strings.HasPrefix(relative, ".."+string(os.PathSeparator)) {
					t.Fatal("capture reports must stay outside the public checkout")
				}
				if filepath.Base(tc.Name) != tc.Name || tc.Name == "." || tc.Name == ".." {
					t.Fatal("invalid external report name")
				}
				if err := os.MkdirAll(absolute, 0700); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(filepath.Join(absolute, tc.Name+".json"), encoded, 0600); err != nil {
					t.Fatal(err)
				}
			}
		})
	}
}
