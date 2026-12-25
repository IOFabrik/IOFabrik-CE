package services

import (
	"encoding/base64"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"iofabrik/internal/acdpair"
)

func TestViewerByteBoundary(t *testing.T) {
	for _, size := range []int64{-1, 0, 149_999_999, 150_000_000, 150_000_001} {
		want := size >= 0 && size <= 150_000_000
		if viewerSizeAllowed(size) != want || previewSizeFits(size, 0) != want {
			t.Fatalf("unexpected viewer policy for %d bytes", size)
		}
	}
	for _, size := range []int64{2, 4, maxViewerBytes + 1} {
		if got, err := readViewerBytes(strings.NewReader("abc"), size); err == nil || got != nil {
			t.Fatalf("inconsistent read of %d bytes delivered partial content", size)
		}
	}
}

func TestOversizedViewerSourcesWithholdBytes(t *testing.T) {
	root := t.TempDir()
	for _, ext := range []string{"txt", "L5X", "ACD", "xml", "pdf", "png", "step"} {
		name := filepath.Join(root, "preview."+ext)
		if err := os.WriteFile(name, nil, 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.Truncate(name, 150_000_001); err != nil {
			t.Fatal(err)
		}
		svc := NewFileSystemService()
		if got := svc.ReadTextFile(name); got.Success || !got.TooLarge || got.Content != "" {
			t.Fatalf("oversized %s text delivered", ext)
		}
		if got := svc.ReadFileBase64(name); got.Success || got.Error != errViewerTooLarge.Error() || got.Data != "" {
			t.Fatalf("oversized %s binary delivered", ext)
		}
	}
}

func TestReadTextFileReportsDamagedL5X(t *testing.T) {
	root, damaged, valid := t.TempDir(), "<Tag Name=\"Pump\xff\"/>", "<Tag Name=\"Größe\"/>"
	svc := NewFileSystemService()
	read := func(name, content string) ReadTextFileResult {
		if err := os.WriteFile(filepath.Join(root, name), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
		return svc.ReadTextFile(filepath.Join(root, name))
	}
	for _, name := range []string{"Main.L5X", "main.l5x"} {
		if got := read(name, damaged); got.Success || !got.UnsupportedEncoding || got.Error != unsupportedTextEncoding || got.Content != "" {
			t.Fatalf("damaged %s was delivered: %#v", name, got)
		}
		if got := read(name, valid); !got.Success || got.UnsupportedEncoding || got.Content != valid {
			t.Fatalf("valid %s was not delivered: %#v", name, got)
		}
	}
	for _, name := range []string{"notes.txt", "export.xml"} {
		if got := read(name, damaged); !got.Success || got.Content != damaged {
			t.Fatalf("%s no longer reads as before: %#v", name, got)
		}
	}
}

func TestOversizedViewerPointerStopsBeforeDownload(t *testing.T) {
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	name := "preview.pdf"
	writeComparisonFile(t, repo, name, fmt.Sprintf("version https://git-lfs.github.com/spec/v1\noid sha256:%s\nsize 150000001\n", strings.Repeat("a", 64)))
	runGitCmd(t, repo, "add", name)
	runGitCmd(t, repo, "commit", "-m", "Record oversized pointer")
	trace := filepath.Join(t.TempDir(), "trace")
	t.Setenv("GIT_TRACE", trace)
	svc := NewGitService()
	if got := svc.ReadFileAtRevisionLarge(repo, name, "HEAD"); !got.TooLarge || got.Content != "" {
		t.Fatal("oversized pointer reached the text viewer")
	}
	if got := svc.GetFileAtRevisionBase64(repo, name, "HEAD"); got.Error != errViewerTooLarge.Error() || got.Data != "" {
		t.Fatal("oversized pointer reached the media viewer")
	}
	assertComparisonNoTransfer(t, trace)
}

// Keep real allocations opt-in and sequential. Samples cover the Go heap,
// excluding Git child processes and the native WebView.
func TestViewerQualification(t *testing.T) {
	requireViewerQualification(t)
	run := func(name string, check func(*testing.T)) {
		t.Run(name, func(t *testing.T) {
			runtime.GC()
			stop := make(chan struct{})
			peak := make(chan uint64)
			go func() {
				ticker := time.NewTicker(10 * time.Millisecond)
				defer ticker.Stop()
				var stats runtime.MemStats
				var high uint64
				for {
					runtime.ReadMemStats(&stats)
					high = max(high, stats.HeapAlloc)
					select {
					case <-ticker.C:
					case <-stop:
						peak <- high
						return
					}
				}
			}()
			defer func() {
				close(stop)
				high := <-peak
				runtime.GC()
				var after runtime.MemStats
				runtime.ReadMemStats(&after)
				t.Logf("sampled peak Go heap %d bytes, after release %d bytes", high, after.HeapAlloc)
			}()
			check(t)
		})
	}
	// Sparse fixtures test full byte delivery without retaining an extra
	// input copy. Format parsing and rendering have separate viewer tests.
	path := filepath.Join(t.TempDir(), "source")
	if err := os.WriteFile(path, nil, 0600); err != nil {
		t.Fatal(err)
	}
	for _, size := range []int{149_999_999, 150_000_000, 150_000_001} {
		if err := os.Truncate(path, int64(size)); err != nil {
			t.Fatal(err)
		}
		for _, ext := range []string{"png", "pdf", "step", "ACD", "xml"} {
			run(fmt.Sprintf("%s-%d", ext, size), func(t *testing.T) {
				source := filepath.Join(t.TempDir(), "source."+ext)
				if err := os.Link(path, source); err != nil {
					t.Fatal(err)
				}
				got := NewFileSystemService().ReadFileBase64(source)
				if size > maxViewerBytes {
					if got.Success || got.Data != "" || got.Error != errViewerTooLarge.Error() {
						t.Fatal("oversized media delivered")
					}
				} else if !got.Success || got.Size != int64(size) || len(got.Data) != base64.StdEncoding.EncodedLen(size) {
					t.Fatal("incomplete media payload")
				}
			})
		}
		run(fmt.Sprintf("patch-%d", size), func(t *testing.T) {
			svc := NewGitService()
			header, err := svc.createRawAddedFileDiff("new.txt", "")
			if err != nil {
				t.Fatal(err)
			}
			patch, err := svc.createRawAddedFileDiff("new.txt", strings.Repeat("x", size-len(header)))
			if size > maxViewerBytes {
				if err != errViewerTooLarge || patch != "" {
					t.Fatal("oversized patch delivered")
				}
			} else if err != nil || len(patch) != size {
				t.Fatal("incomplete patch")
			}
		})
		if size > maxViewerBytes {
			continue
		}
		run(fmt.Sprintf("LFS-%d", size), func(t *testing.T) {
			fixture := cachedComparisonLFSFixture(t, "default")
			f, err := os.Open(path)
			if err != nil {
				t.Fatal(err)
			}
			digest, err := acdpair.Hash(f)
			f.Close()
			if err != nil {
				t.Fatal(err)
			}
			root := filepath.Dir(filepath.Dir(filepath.Dir(fixture.objects[fixture.oldRef])))
			dir := filepath.Join(root, digest.SHA256[:2], digest.SHA256[2:4])
			if err := os.MkdirAll(dir, 0700); err != nil {
				t.Fatal(err)
			}
			// Verified cache entries must not have hard links.
			object := filepath.Join(dir, digest.SHA256)
			if err := os.WriteFile(object, nil, 0600); err != nil {
				t.Fatal(err)
			}
			if err := os.Truncate(object, int64(size)); err != nil {
				t.Fatal(err)
			}
			got, err := NewGitService().comparisonLocalLFSPayload(t.Context(), fixture.repo, digest)
			if err != nil || len(got) != size {
				t.Fatalf("cached payload returned %d bytes, %v", len(got), err)
			}
		})
		if size == maxViewerBytes {
			for _, count := range []int{2, 3} {
				run(fmt.Sprintf("%d-sides", count), func(t *testing.T) {
					sides := make([][]byte, count)
					for i := range sides {
						var err error
						sides[i], err = readViewerFile(path)
						if err != nil || len(sides[i]) != size {
							t.Fatalf("incomplete side %d", i)
						}
					}
					runtime.KeepAlive(sides)
				})
			}
		}
	}
}

func TestRawViewerRejectsTinyPatchForOversizedPointer(t *testing.T) {
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	const before, after = "original[1].txt", "renamed[1].txt"
	pointer := "version https://git-lfs.github.com/spec/v1\noid sha256:" + strings.Repeat("a", 64) + "\nsize "
	writeComparisonFile(t, repo, before, pointer+"150000001\n")
	base := commitHistoryFixture(t, repo, "Oversized source")
	runGitCmd(t, repo, "mv", "--", before, after)
	writeComparisonFile(t, repo, after, pointer+"150000000\n")
	svc := NewGitService()
	check := func(got RawDiffResult) {
		t.Helper()
		if !got.HasError || got.Error != errViewerTooLarge.Error() || got.RawDiff != "" {
			t.Fatalf("oversized side admitted: status=%q error=%q patch bytes=%d", got.Status, got.Error, len(got.RawDiff))
		}
	}
	trace := filepath.Join(t.TempDir(), "trace")
	t.Setenv("GIT_TRACE", trace)
	check(svc.DiffWorkingRaw(repo, after))
	head := commitHistoryFixture(t, repo, "Rename and change one size line")
	check(svc.DiffCommitFileRaw(repo, head, after))
	check(svc.DiffMergeReviewFileRaw(repo, base+"^{commit}", head+"^{commit}", after))
	check(svc.DiffMergeReviewFileRaw(repo, head+"^{commit}", base+"^{commit}", after))
	writeComparisonFile(t, repo, after, pointer+"150000001\n")
	check(svc.DiffWorkingRaw(repo, after))
	assertComparisonNoTransfer(t, trace)
	commands, err := os.ReadFile(trace)
	if err != nil || strings.Contains(string(commands), " --textconv ") {
		t.Fatal("oversized side reached text conversion")
	}
}

func TestReviewPatchUsesCapturedExecutableModes(t *testing.T) {
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	svc := NewGitService()
	writeActionFile(t, repo, "base", []byte("base\n"))
	base := commitHistoryFixture(t, repo, "base")
	const script = "build.sh"
	writeActionFile(t, repo, script, []byte("echo test\n"))
	runGitCmd(t, repo, "add", "--chmod=+x", "--", script)
	runGitCmd(t, repo, "commit", "-m", "executable")
	executable := revParse(t, repo, "HEAD")
	runGitCmd(t, repo, "update-index", "--chmod=-x", "--", script)
	runGitCmd(t, repo, "commit", "-m", "non-executable")
	regular := revParse(t, repo, "HEAD")
	for _, tc := range []struct{ old, current, status, header string }{
		{base, executable, "added", "new file mode 100755"},
		{executable, base, "deleted", "deleted file mode 100755"},
		{regular, executable, "modified", "old mode 100644\nnew mode 100755"},
		{executable, regular, "modified", "old mode 100755\nnew mode 100644"},
	} {
		capture := svc.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{
			Kind: "local-merge", Path: script, OldRef: tc.old, NewRef: tc.current, Status: tc.status,
		})
		if capture.HasError || capture.FileDiff.HasError || !strings.Contains(capture.FileDiff.RawDiff, tc.header) {
			t.Errorf("%s: expected %q, got %+v", tc.status, tc.header, capture.FileDiff)
		}
	}
}

func TestRawViewerFileDirectoryReplacementKeepsExactRow(t *testing.T) {
	const name = "folder/program[1]"
	const child = name + "/child.txt"
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	svc := NewGitService()
	writeActionFile(t, repo, name, []byte("parent file\n"))
	base := commitHistoryFixture(t, repo, "Original file")
	for _, step := range []struct{ status, marker string }{{"deleted", "-parent file"}, {"added", "+parent file"}} {
		if step.status == "deleted" {
			if err := os.Remove(filepath.Join(repo, name)); err != nil {
				t.Fatal(err)
			}
			writeActionFile(t, repo, child, []byte("unrelated child\n"))
		} else {
			if err := os.Remove(filepath.Join(repo, child)); err != nil {
				t.Fatal(err)
			}
			if err := os.Remove(filepath.Join(repo, name)); err != nil {
				t.Fatal(err)
			}
			writeActionFile(t, repo, name, []byte("parent file\n"))
		}
		runGitCmd(t, repo, "add", "--all")
		working := svc.DiffWorkingRaw(repo, name)
		head := commitHistoryFixture(t, repo, "Parent file "+step.status)
		capture := svc.CaptureFileComparison(t.Context(), repo, FileComparisonRequest{
			Kind: "local-merge", Path: name, OldRef: base, NewRef: head, Status: step.status,
		})
		for _, got := range []RawDiffResult{capture.FileDiff, working, svc.DiffCommitFileRaw(repo, head, name), svc.DiffMergeReviewFileRaw(repo, base+"^{commit}", head+"^{commit}", name)} {
			if got.HasError || got.Path != name || got.Status != step.status ||
				!strings.Contains(got.RawDiff, step.marker) || strings.Contains(got.RawDiff, "child") {
				t.Fatalf("expected only the %s parent file, got %+v", step.status, got)
			}
		}
		base = head
	}
}

func TestRawViewerRenameAcrossDirectoryBoundary(t *testing.T) {
	const parent = "project/mixer[1]"
	const child = parent + "/part.txt"
	const sibling = parent + "/unrelated.txt"
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	svc := NewGitService()
	writeActionFile(t, repo, child, []byte("keep this\n"))
	writeActionFile(t, repo, sibling, []byte("other change\n"))
	base := commitHistoryFixture(t, repo, "Original directory")
	for _, step := range []struct{ from, to string }{{child, parent}, {parent, child}} {
		runGitCmd(t, repo, "rm", "-r", "--", ":(literal)"+parent)
		writeActionFile(t, repo, step.to, []byte("keep this\n"))
		if step.to == child {
			writeActionFile(t, repo, sibling, []byte("other change\n"))
		}
		runGitCmd(t, repo, "add", "--all")
		working := svc.DiffWorkingRaw(repo, step.to)
		head := commitHistoryFixture(t, repo, "Move file")
		for _, got := range []RawDiffResult{working, svc.DiffCommitFileRaw(repo, head, step.to), svc.DiffMergeReviewFileRaw(repo, base+"^{commit}", head+"^{commit}", step.to)} {
			if got.HasError || got.Path != step.to || got.OldPath != step.from || got.Status != "renamed" ||
				!strings.Contains(got.RawDiff, "rename from "+step.from) || strings.Contains(got.RawDiff, "unrelated") {
				t.Fatalf("expected one exact rename, got %+v", got)
			}
		}
		base = head
	}
}

func TestRawViewerRejectsTinyPatchForOversizedBlob(t *testing.T) {
	requireViewerQualification(t)
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	const name = "program.txt"
	f, err := os.Create(filepath.Join(repo, name))
	if err != nil {
		t.Fatal(err)
	}
	chunk := strings.Repeat(strings.Repeat("x", 999)+"\n", 1000)
	for range 150 {
		if _, err := f.WriteString(chunk); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := f.WriteString("a"); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	base := commitHistoryFixture(t, repo, "150000001-byte original")
	if err := os.Truncate(filepath.Join(repo, name), maxViewerBytes); err != nil {
		t.Fatal(err)
	}
	svc := NewGitService()
	working := svc.DiffWorkingRaw(repo, name)
	head := commitHistoryFixture(t, repo, "Remove the final one-byte line")
	patch := runGitOutput(t, repo, "diff", "--no-textconv", base, head, "--", name)
	if len(patch) > 8192 || !strings.Contains(patch, "\n-a\n") {
		t.Fatal("expected a tiny one-line patch")
	}
	for _, got := range []RawDiffResult{working, svc.DiffCommitFileRaw(repo, head, name), svc.DiffMergeReviewFileRaw(repo, base+"^{commit}", head+"^{commit}", name)} {
		if !got.HasError || got.Error != errViewerTooLarge.Error() || got.RawDiff != "" {
			t.Fatalf("oversized blob admitted: error=%q patch bytes=%d", got.Error, len(got.RawDiff))
		}
	}
}

func TestHistoryLFSFetchFailureLeavesCheckoutAlone(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX Git LFS fixture")
	}
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	runGitCmd(t, repo, "remote", "add", "origin", t.TempDir())
	pointer := "version https://git-lfs.github.com/spec/v1\noid sha256:" + strings.Repeat("a", 64) + "\nsize 7\n"
	writeComparisonFile(t, repo, "file.txt", pointer)
	head := commitHistoryFixture(t, repo, "LFS pointer")
	bin := t.TempDir()
	script := `#!/bin/sh
case "$1" in
    version) exit 0 ;;
    fetch) touch "$GIT_EXEC_PATH/fetched"; exit 1 ;;
    pull) echo overwritten >file.txt ;;
esac
`
	if err := os.WriteFile(filepath.Join(bin, "git-lfs"), []byte(script), 0755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GIT_EXEC_PATH", bin)
	result := NewGitService().DiffCommitFileRaw(repo, head, "file.txt")
	if _, err := os.Stat(filepath.Join(bin, "fetched")); err != nil || !result.HasError {
		t.Fatalf("expected a failed LFS fetch, got %+v (%v)", result, err)
	}
	if data, err := os.ReadFile(filepath.Join(repo, "file.txt")); err != nil || string(data) != pointer {
		t.Fatal("reading History changed the working file after an LFS fetch failure")
	}
}

func TestRawViewerRecoversRenamedLFSAtEachSavedPath(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX LFS and text conversion fixtures")
	}
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	bin := t.TempDir()
	trace := filepath.Join(bin, "requests")
	// Model an already cached incoming object. The original remains a pointer
	// until the client requests its actual path at the previous revision.
	for name, script := range map[string]string{
		"git-lfs": `#!/bin/sh
printf '%s\n' "$*" >> "$VIEWER_REQUESTS"
`,
		"viewer-textconv": `#!/bin/sh
if ! grep -q '^size 7$' "$1"; then
    echo incoming
elif grep -Fqx "fetch --include=old.txt origin $VIEWER_BASE" "$VIEWER_REQUESTS"; then
    echo previous
else
    cat "$1"
fi
`,
	} {
		if err := os.WriteFile(filepath.Join(bin, name), []byte(script), 0755); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("GIT_EXEC_PATH", bin)
	t.Setenv("VIEWER_REQUESTS", trace)
	runGitCmd(t, repo, "remote", "add", "origin", t.TempDir())
	runGitCmd(t, repo, "config", "diff.viewer.textconv", "viewer-textconv")
	writeComparisonFile(t, repo, ".gitattributes", "*.txt diff=viewer\n")
	pointer := "version https://git-lfs.github.com/spec/v1\noid sha256:" + strings.Repeat("a", 64) + "\nsize "
	writeComparisonFile(t, repo, "old.txt", pointer+"7\n")
	base := commitHistoryFixture(t, repo, "Original")
	t.Setenv("VIEWER_BASE", base)
	runGitCmd(t, repo, "mv", "old.txt", "new.txt")
	writeComparisonFile(t, repo, "new.txt", pointer+"8\n")
	svc := NewGitService()
	check := func(head string, diff func() RawDiffResult) {
		t.Helper()
		if err := os.WriteFile(trace, nil, 0600); err != nil {
			t.Fatal(err)
		}
		got := diff()
		requests, err := os.ReadFile(trace)
		if err != nil || got.HasError || got.OldPath != "old.txt" || got.Path != "new.txt" ||
			!strings.Contains(got.RawDiff, "-previous\n+incoming\n") {
			t.Fatalf("rename recovery failed: %+v, requests %q, err %v", got, requests, err)
		}
		if head != "" && !strings.Contains(string(requests), "fetch --include=new.txt origin "+head+"\n") {
			t.Fatalf("incoming revision was not requested at its own path: %q", requests)
		}
	}
	check("", func() RawDiffResult { return svc.DiffWorkingRaw(repo, "new.txt") })
	head := commitHistoryFixture(t, repo, "Rename")
	check(head, func() RawDiffResult { return svc.DiffCommitFileRaw(repo, head, "new.txt") })
	check(head, func() RawDiffResult {
		return svc.DiffMergeReviewFileRaw(repo, base+"^{commit}", head+"^{commit}", "old.txt")
	})
}
