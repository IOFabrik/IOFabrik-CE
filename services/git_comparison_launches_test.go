package services

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"iofabrik/internal/acdpair"
)

func TestComparisonPolicyReadsOneSavedTreePerObservation(t *testing.T) {
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	name := "160000 previous.xml"
	if runtime.GOOS != "windows" {
		name = "160000 previous\tpart.xml"
	}
	writeComparisonFile(t, repo, name, "original")
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Attribute input")
	runGitCmd(t, repo, "rm", "--", name)
	read, err := NewGitService().forLocalRead(t.Context(), repo)
	if err != nil {
		t.Fatal(err)
	}
	defer read.closeLocalRead()
	trace := filepath.Join(t.TempDir(), "git-trace")
	t.Setenv("GIT_TRACE", trace)
	if err := read.captureReadPolicy(t.Context(), repo, true); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(read.runner.readPolicy.attributes, name+"\x00") || !read.comparisonPolicyUnchanged(t.Context(), repo) {
		t.Fatal("saved-only attribute path was lost or changed")
	}
	data, err := os.ReadFile(trace)
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Count(string(data), "git ls-tree "); got != 2 {
		t.Fatalf("expected one fresh tree listing in each of two observations, got %d", got)
	}
}

func TestComparisonPolicyChecksBothGitlinkSources(t *testing.T) {
	for _, staged := range []bool{false, true} {
		t.Run(fmt.Sprintf("staged=%t", staged), func(t *testing.T) {
			repo := createTestRepo(t)
			defer cleanupTestRepo(t, repo)
			runGitCmd(t, repo, "commit", "--allow-empty", "-m", "Base")
			oid := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD"))
			runGitCmd(t, repo, "update-index", "--add", "--cacheinfo", "160000,"+oid+",nested")
			if !staged {
				runGitCmd(t, repo, "commit", "-m", "Saved nested repository")
				runGitCmd(t, repo, "update-index", "--force-remove", "nested")
			}
			read, err := NewGitService().forLocalRead(t.Context(), repo)
			if err != nil {
				t.Fatal(err)
			}
			defer read.closeLocalRead()
			if err := read.captureReadPolicy(t.Context(), repo, true); !errors.Is(err, errComparisonGitlinkScope) {
				t.Fatalf("working capture accepted a gitlink: %v", err)
			}
			if err := read.captureReadPolicy(t.Context(), repo, false); err != nil {
				t.Fatalf("historical comparison rejected an unrelated gitlink: %v", err)
			}
		})
	}
}

func TestComparisonPolicyDistinguishesUnbornAndBrokenHEAD(t *testing.T) {
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	read, err := NewGitService().forLocalRead(t.Context(), repo)
	if err != nil {
		t.Fatal(err)
	}
	defer read.closeLocalRead()
	if err := read.captureReadPolicy(t.Context(), repo, true); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repo, ".git", "HEAD"), []byte(strings.Repeat("a", 40)+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := read.captureReadPolicy(t.Context(), repo, true); err == nil {
		t.Fatal("a missing commit was accepted as an unborn branch")
	}
}

func TestComparisonConfigQueriesLeavePreviewStampAlone(t *testing.T) {
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	runner := NewCommandRunner()
	common, err := gitCommonDirPath(runner, repo)
	if err != nil {
		t.Fatal(err)
	}
	stamp := func(args ...string) string {
		t.Helper()
		if !runner.RunGit(repo, append([]string{"config"}, args...)...).Success {
			t.Fatalf("config command failed: %v", args)
		}
		data, err := os.ReadFile(previewMutationStampPath(common))
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	before := stamp("--local", "core.useReplaceRefs", "true")
	for _, query := range [][]string{{"--null", "--show-origin", "--name-only", "--list"}, {"--type=bool", "--get", "core.useReplaceRefs"}} {
		if stamp(query...) != before {
			t.Errorf("config query invalidated a pending preview: %v", query)
		}
	}
	if stamp("--type=bool", "core.useReplaceRefs", "false") == before {
		t.Fatal("config write bypassed the preview guard")
	}
}

func TestComparisonHydratedLFSUsesDigestBeforeGitConversion(t *testing.T) {
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	const name = "Controller.ACD"
	// Match the CRLF pointer's length so that it exercises both checks.
	payload := strings.Repeat("x", 131)
	digest := acdpair.HashBytes([]byte(payload))
	pointer := fmt.Sprintf("version https://git-lfs.github.com/spec/v1\noid sha256:%s\nsize %d\n", digest.SHA256, digest.SizeBytes)
	crlf := strings.ReplaceAll(pointer, "\n", "\r\n")
	if len(crlf) != len(payload) {
		t.Fatal("pointer must match the test payload size")
	}
	writeComparisonFile(t, repo, ".gitattributes", "*.ACD text eol=lf -filter\n")
	writeComparisonFile(t, repo, name, pointer)
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Canonical pointer")
	oid := strings.TrimSpace(actionGit(t, repo, "rev-parse", "HEAD:"+name))
	read, err := NewGitService().forLocalRead(t.Context(), repo)
	if err != nil {
		t.Fatal(err)
	}
	defer read.closeLocalRead()
	pointers, err := read.comparisonLFSPointers(t.Context(), repo, map[string]bool{oid: true})
	if err != nil || pointers[oid].digest != digest {
		t.Fatalf("stored pointer unavailable: %v", err)
	}
	for _, tc := range []struct {
		label, data   string
		match, cancel bool
		calls         int
	}{
		{"hydrated", payload, true, false, 0},
		{"same-length edit", "y" + payload[1:], false, false, 1},
		{"pointer with CRLF", crlf, true, false, 1},
		{"cancelled", payload, false, true, 0},
	} {
		t.Run(tc.label, func(t *testing.T) {
			writeComparisonFile(t, repo, name, tc.data)
			trace := filepath.Join(t.TempDir(), "git-trace")
			t.Setenv("GIT_TRACE", trace)
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			if tc.cancel {
				cancel()
			}
			if matched := read.matchesComparisonBlob(ctx, repo, name, oid, pointers); matched != tc.match {
				t.Fatalf("matched = %v, want %v", matched, tc.match)
			}
			data, err := os.ReadFile(trace)
			if err != nil && !os.IsNotExist(err) {
				t.Fatal(err)
			}
			if got := strings.Count(string(data), "git hash-object "); got != tc.calls {
				t.Fatalf("got %d Git hash calls, want %d", got, tc.calls)
			}
		})
	}
}
