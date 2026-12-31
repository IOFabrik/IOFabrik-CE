package services

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLargeFileDownloadAsksOnlyForNamesThatCanExist(t *testing.T) {
	repo := createSaveTestRepo(t)
	defer cleanupTestRepo(t, repo)
	pointer := "version https://git-lfs.github.com/spec/v1\noid sha256:" + strings.Repeat("4", 64) + "\nsize 12\n"
	commitFileAt(t, repo, ".gitattributes", "*.bin filter=lfs diff=lfs merge=lfs -text\n", "attributes")
	saved := commitFileAt(t, repo, "asset.bin", pointer, "large file")
	runGitCmd(t, repo, "remote", "add", "origin", filepath.Join(t.TempDir(), "missing.git"))
	runGitCmd(t, repo, "config", "lfs.url", "http://127.0.0.1:1/lfs")
	runGitCmd(t, repo, "config", "lfs.transfer.maxretries", "1")

	for _, test := range []struct {
		ref   string
		tried int
	}{
		{saved, 2},         // The commit, then everything the remote has.
		{"origin/main", 5}, // Also the branch names that it can stand for.
	} {
		trace := filepath.Join(t.TempDir(), "trace")
		t.Setenv("GIT_TRACE", trace)
		if NewGitService().tryFetchLFSForFile(repo, "asset.bin", test.ref) {
			t.Fatal("a download without a server succeeded")
		}
		data, err := os.ReadFile(trace)
		if err != nil {
			t.Fatal(err)
		}
		if tried := strings.Count(string(data), "exec: git-lfs fetch "); tried != test.tried {
			t.Errorf("%s: %d downloads, want %d", test.ref, tried, test.tried)
		}
	}
}
