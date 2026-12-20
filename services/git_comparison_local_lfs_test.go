package services

import (
	"bytes"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"iofabrik/internal/acdpair"
)

type comparisonLFSFixture struct {
	repo, oldRef, newRef string
	oldBody, newBody     []byte
	objects              map[string]string
}

// Real git-lfs creates these canonical pointers and cache files. Query assertions
// below start after fixture setup and require zero external LFS/filter processes.
func cachedComparisonLFSFixture(t *testing.T, layout string) comparisonLFSFixture {
	t.Helper()
	repo := createTestRepo(t)
	t.Cleanup(func() { cleanupTestRepo(t, repo) })
	if !NewCommandRunner().RunGit(repo, "lfs", "version").Success {
		t.Skip("git-lfs is required to create the independent cache fixture")
	}
	runGitCmd(t, repo, "lfs", "install", "--local")
	switch layout {
	case "relative-storage":
		runGitCmd(t, repo, "config", "lfs.storage", "relative-lfs-cache")
	case "absolute-storage":
		runGitCmd(t, repo, "config", "lfs.storage", filepath.Join(t.TempDir(), "absolute-lfs-cache"))
	}
	writeComparisonFile(t, repo, ".gitattributes", "*.L5X filter=lfs diff=lfs merge=lfs -text\n")
	oldBody := []byte("\xef\xbb\xbfcontrolled previous original\r\n")
	newBody := []byte("\xef\xbb\xbfcontrolled current original\r\n")
	writeActionFile(t, repo, "Controller.L5X", oldBody)
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Controlled cached previous source")
	oldRef := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	writeActionFile(t, repo, "Controller.L5X", newBody)
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Controlled cached current source")
	newRef := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
	if layout == "separate-git-dir" {
		runGitCmd(t, repo, "init", "--separate-git-dir", filepath.Join(t.TempDir(), "administration"))
	}
	if layout == "linked-worktree" {
		worktree := filepath.Join(t.TempDir(), "linked")
		runGitCmd(t, repo, "worktree", "add", "--detach", worktree, newRef)
		repo = worktree
	}
	media := ""
	for _, line := range strings.Split(actionGit(t, repo, "lfs", "env"), "\n") {
		if value, ok := strings.CutPrefix(line, "LocalMediaDir="); ok {
			media = value
		}
	}
	if media == "" || !filepath.IsAbs(media) {
		t.Fatal("independent git-lfs cache location unavailable")
	}
	objects := map[string]string{}
	for ref, want := range map[string][]byte{oldRef: oldBody, newRef: newBody} {
		pointer := []byte(actionGit(t, repo, "show", ref+":Controller.L5X"))
		digest, ok, err := acdpair.LFSPointer(pointer)
		if !ok || err != nil {
			t.Fatal("fixture did not store a canonical pointer")
		}
		object := filepath.Join(media, digest.SHA256[:2], digest.SHA256[2:4], digest.SHA256)
		actual, err := os.ReadFile(object)
		if err != nil || !bytes.Equal(actual, want) {
			t.Fatal("independent local cache original differs")
		}
		objects[ref] = object
	}
	return comparisonLFSFixture{repo, oldRef, newRef, oldBody, newBody, objects}
}

func TestCaptureFileComparisonReadsVerifiedLocalLFSOriginals(t *testing.T) {
	for _, layout := range []string{"default", "linked-worktree", "separate-git-dir", "relative-storage", "absolute-storage"} {
		t.Run(layout, func(t *testing.T) {
			fixture := cachedComparisonLFSFixture(t, layout)
			working := []byte("\xef\xbb\xbfcontrolled working original\r\n")
			writeActionFile(t, fixture.repo, "Controller.L5X", working)
			trace := filepath.Join(t.TempDir(), "trace")
			t.Setenv("GIT_TRACE", trace)
			for _, kind := range []string{"working", "commit", "refs", "local-merge"} {
				t.Run(kind, func(t *testing.T) {
					request := FileComparisonRequest{Kind: kind, Path: "Controller.L5X", OldRef: fixture.oldRef, NewRef: fixture.newRef}
					oldBody, newBody := fixture.oldBody, fixture.newBody
					if kind == "working" {
						request.OldRef = ""
						request.NewRef = ""
						oldBody, newBody = fixture.newBody, working
					}
					got := NewGitService().CaptureFileComparison(t.Context(), fixture.repo, request)
					if got.HasError || got.OldRevision.State != "present" || got.NewRevision.State != "present" || got.OldRevision.Content != string(oldBody) || got.NewRevision.Content != string(newBody) || got.FileDiff.HasError {
						t.Fatalf("%s lost exact already-local originals: captureError=%v old=%s new=%s patchError=%v", kind, got.HasError, got.OldRevision.State, got.NewRevision.State, got.FileDiff.HasError)
					}
					if len(got.Files) != 1 || got.Files[0].Path != "Controller.L5X" || got.Files[0].Status != "modified" {
						t.Fatal("cached hydration changed authoritative Git scope")
					}
				})
			}
			assertComparisonNoTransfer(t, trace)
		})
	}
}

func TestCaptureFileComparisonRejectsUnverifiedLocalLFSOriginals(t *testing.T) {
	for _, failure := range []string{"missing", "wrong-digest", "wrong-size", "linked-object", "linked-directory", "different-storage"} {
		t.Run(failure, func(t *testing.T) {
			if runtime.GOOS == "windows" && strings.HasPrefix(failure, "linked-") {
				t.Skip("Windows symlink creation needs an enabled platform capability")
			}
			fixture := cachedComparisonLFSFixture(t, "default")
			object := fixture.objects[fixture.oldRef]
			switch failure {
			case "missing":
				if err := os.Remove(object); err != nil {
					t.Fatal(err)
				}
			case "wrong-digest":
				bad := append([]byte{}, fixture.oldBody...)
				bad[3] ^= 1
				if err := os.WriteFile(object, bad, 0600); err != nil {
					t.Fatal(err)
				}
			case "wrong-size":
				if err := os.WriteFile(object, fixture.oldBody[:len(fixture.oldBody)-1], 0600); err != nil {
					t.Fatal(err)
				}
			case "linked-object":
				target := filepath.Join(t.TempDir(), "exact-payload")
				if err := os.WriteFile(target, fixture.oldBody, 0600); err != nil {
					t.Fatal(err)
				}
				if err := os.Remove(object); err != nil {
					t.Fatal(err)
				}
				if err := os.Symlink(target, object); err != nil {
					t.Fatal(err)
				}
			case "linked-directory":
				directory := filepath.Dir(object)
				target := filepath.Join(t.TempDir(), "redirected")
				if err := os.Rename(directory, target); err != nil {
					t.Fatal(err)
				}
				if err := os.Symlink(target, directory); err != nil {
					t.Fatal(err)
				}
			case "different-storage":
				runGitCmd(t, fixture.repo, "config", "lfs.storage", filepath.Join(t.TempDir(), "missing-selected-storage"))
			}
			trace := filepath.Join(t.TempDir(), "trace")
			t.Setenv("GIT_TRACE", trace)
			got := NewGitService().CaptureFileComparison(t.Context(), fixture.repo, FileComparisonRequest{Kind: "refs", Path: "Controller.L5X", OldRef: fixture.oldRef, NewRef: fixture.newRef})
			if got.HasError || got.OldRevision.State != "unavailable" || got.OldRevision.Content != "" || !got.FileDiff.HasError || got.FileDiff.RawDiff != "" {
				t.Fatal("unverified local payload became a readable original or empty supported patch")
			}
			if failure != "different-storage" && (got.NewRevision.State != "present" || got.NewRevision.Content != string(fixture.newBody)) {
				t.Fatal("invalid old payload discarded the healthy current cached original")
			}
			assertComparisonNoTransfer(t, trace)
		})
	}
}

func TestComparisonQueriesRefuseUnknownActiveFilterScope(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix transforming filter fixture")
	}
	for _, driver := range []string{"prefix", "prefix=literal", "lfs"} {
		t.Run(driver, func(t *testing.T) {
			t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
			t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
			repo := createTestRepo(t)
			t.Cleanup(func() { cleanupTestRepo(t, repo) })
			directory := t.TempDir()
			filter, marker := filepath.Join(directory, "prefix-clean"), filepath.Join(directory, "ran")
			t.Setenv("IOFABRIK_SCOPE_FILTER_MARKER", marker)
			if err := os.WriteFile(filter, []byte("#!/bin/sh\nprintf x >> \"$IOFABRIK_SCOPE_FILTER_MARKER\"\nsed 's/^/prefix:/'\n"), 0700); err != nil {
				t.Fatal(err)
			}
			runGitCmd(t, repo, "config", "filter."+driver+".clean", filter)
			runGitCmd(t, repo, "config", "filter."+driver+".required", "true")
			writeComparisonFile(t, repo, ".gitattributes", "Controller.L5X filter="+driver+"\n")
			writeComparisonFile(t, repo, "Controller.L5X", "one\n")
			runGitCmd(t, repo, "add", ".")
			runGitCmd(t, repo, "commit", "-m", "Controlled transforming filter")
			if actionGit(t, repo, "show", "HEAD:Controller.L5X") != "prefix:one\n" {
				t.Fatal("independent saved canonical source differs")
			}
			writeComparisonFile(t, repo, "Controller.L5X", "prefix:one\n")
			if !strings.Contains(actionGit(t, repo, "diff", "--name-status", "HEAD", "--"), "Controller.L5X") {
				t.Fatal("ordinary Git did not establish the controlled change")
			}
			if err := os.Remove(marker); err != nil {
				t.Fatal(err)
			}
			trace := filepath.Join(t.TempDir(), "trace")
			t.Setenv("GIT_TRACE", trace)
			service := NewGitService()
			status := service.Status(repo)
			got := service.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{Kind: "working", Path: "Controller.L5X"})
			if !status.HasError || !got.HasError || got.Identity != "" || got.OldRevision.State != "unavailable" || got.NewRevision.State != "unavailable" {
				t.Fatal("unknown conversion silently certified unchanged source or authoritative scope")
			}
			if _, err := os.Stat(marker); !os.IsNotExist(err) {
				t.Fatal("query executed the unsupported configured filter")
			}
			assertComparisonNoTransfer(t, trace)
		})
	}
}

func TestComparisonQueriesRefuseConfiguredLFSExtensionScope(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix extension fixture")
	}
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	fixture := cachedComparisonLFSFixture(t, "default")
	directory := t.TempDir()
	clean, smudge, marker := filepath.Join(directory, "extension-clean"), filepath.Join(directory, "extension-smudge"), filepath.Join(directory, "ran")
	t.Setenv("IOFABRIK_SCOPE_FILTER_MARKER", marker)
	if err := os.WriteFile(clean, []byte("#!/bin/sh\nprintf x >> \"$IOFABRIK_SCOPE_FILTER_MARKER\"\nsed 's/^/prefix:/'\n"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(smudge, []byte("#!/bin/sh\nsed 's/^prefix://'\n"), 0700); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, fixture.repo, "config", "lfs.extension.prefix.clean", clean)
	runGitCmd(t, fixture.repo, "config", "lfs.extension.prefix.smudge", smudge)
	runGitCmd(t, fixture.repo, "config", "lfs.extension.prefix.priority", "0")
	// Force Git to recheck the file with the newly configured filter even
	// when its cached stat entry predates the index timestamp.
	stamp := time.Unix(1_600_000_000, 0)
	if err := os.Chtimes(filepath.Join(fixture.repo, "Controller.L5X"), stamp, stamp); err != nil {
		t.Fatal(err)
	}
	// The unmodified physical bytes have an ordinary saved pointer identity, but
	// the real configured extension now produces a different canonical value.
	oracle := actionGit(t, fixture.repo, "diff", "--name-status", "HEAD", "--")
	if !strings.Contains(oracle, "Controller.L5X") {
		t.Fatal("actual Git LFS extension did not establish changed canonical identity")
	}
	if err := os.Remove(marker); err != nil {
		t.Fatal("actual extension oracle did not run")
	}
	trace := filepath.Join(t.TempDir(), "trace")
	t.Setenv("GIT_TRACE", trace)
	svc := NewGitService()
	status := svc.Status(fixture.repo)
	got := svc.CaptureFileComparison(t.Context(), fixture.repo, FileComparisonRequest{Kind: "working", Path: "Controller.L5X"})
	if !status.HasError || !got.HasError || got.Identity != "" {
		t.Fatal("standard filter command names silently blessed unsupported extension conversion")
	}
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatal("capture executed a configured extension")
	}
	assertComparisonNoTransfer(t, trace)
}

func TestCaptureFileComparisonDoesNotDeliverExtendedLFSPayloadAsOriginal(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix extension fixture")
	}
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	fixture := cachedComparisonLFSFixture(t, "default")
	directory := t.TempDir()
	clean, smudge := filepath.Join(directory, "extension-clean"), filepath.Join(directory, "extension-smudge")
	if err := os.WriteFile(clean, []byte("#!/bin/sh\nsed 's/^/prefix:/'\n"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(smudge, []byte("#!/bin/sh\nsed 's/^prefix://'\n"), 0700); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, fixture.repo, "config", "lfs.extension.prefix.clean", clean)
	runGitCmd(t, fixture.repo, "config", "lfs.extension.prefix.smudge", smudge)
	runGitCmd(t, fixture.repo, "config", "lfs.extension.prefix.priority", "0")
	// The bytes are unchanged. Reapply the new clean filter even when Git
	// can reuse a cached index entry on a slower filesystem.
	runGitCmd(t, fixture.repo, "add", "--renormalize", "Controller.L5X")
	runGitCmd(t, fixture.repo, "commit", "-m", "Controlled extended pointer representation")
	pointer := actionGit(t, fixture.repo, "show", "HEAD:Controller.L5X")
	if !strings.Contains(pointer, "\next-0-prefix sha256:") {
		t.Fatal("actual LFS fixture did not store extension metadata")
	}
	ref := strings.TrimSpace(actionGit(t, fixture.repo, "rev-parse", "HEAD"))
	trace := filepath.Join(t.TempDir(), "trace")
	t.Setenv("GIT_TRACE", trace)
	for _, kind := range []string{"refs", "local-merge"} {
		got := NewGitService().CaptureFileComparison(t.Context(), fixture.repo, FileComparisonRequest{Kind: kind, Path: "Controller.L5X", OldRef: ref, NewRef: ref})
		if got.HasError || got.OldRevision.State != "unavailable" || got.NewRevision.State != "unavailable" || got.OldRevision.Content != "" || got.NewRevision.Content != "" || !got.FileDiff.HasError || got.FileDiff.RawDiff != "" {
			t.Fatalf("%s accepted the extended cache representation as the original without conversion evidence", kind)
		}
	}
	assertComparisonNoTransfer(t, trace)
}
