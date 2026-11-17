package services

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func comparisonIdentityFixture(t *testing.T) (string, *GitService, FileComparisonRequest) {
	t.Helper()
	repo := createTestRepo(t)
	t.Cleanup(func() { cleanupTestRepo(t, repo) })
	writeComparisonFile(t, repo, "Controller.L5X", "native source\n")
	runGitCmd(t, repo, "add", ".")
	runGitCmd(t, repo, "commit", "-m", "Controlled identity baseline")
	return repo, NewGitService(), FileComparisonRequest{Kind: "working", Path: "Controller.L5X"}
}
func readComparisonIdentity(t *testing.T, g *GitService, repo string, request FileComparisonRequest) (string, []string) {
	t.Helper()
	identity, paths, err := g.comparisonWatchGitIdentity(t.Context(), repo, request)
	if err != nil || identity == "" {
		t.Fatalf("identity unavailable: %v", err)
	}
	return identity, paths
}
func TestComparisonWatchGitIdentitySameBranchAndDetachedHEAD(t *testing.T) {
	repo, g, request := comparisonIdentityFixture(t)
	baseline, paths := readComparisonIdentity(t, g, repo, request)
	if !slices.Contains(paths, filepath.Join(repo, ".git")) {
		t.Fatal("actual admin root omitted")
	}
	again, _ := readComparisonIdentity(t, g, repo, request)
	if again != baseline {
		t.Fatal("unchanged metadata identity is unstable")
	}
	branch := strings.TrimSpace(runGitOutput(t, repo, "symbolic-ref", "HEAD"))
	runGitCmd(t, repo, "commit", "--allow-empty", "-m", "Controlled same branch movement")
	moved, _ := readComparisonIdentity(t, g, repo, request)
	if moved == baseline || strings.TrimSpace(runGitOutput(t, repo, "symbolic-ref", "HEAD")) != branch {
		t.Fatal("same-name branch movement was missed")
	}
	runGitCmd(t, repo, "checkout", "--detach", "HEAD")
	detached, _ := readComparisonIdentity(t, g, repo, request)
	if detached == moved {
		t.Fatal("detached HEAD identity was lost")
	}
}
func TestComparisonWatchGitIdentityTracksRequestedMutableRefs(t *testing.T) {
	repo, g, request := comparisonIdentityFixture(t)
	old := strings.TrimSpace(runGitOutput(t, repo, "rev-parse", "HEAD"))
	runGitCmd(t, repo, "branch", "review-target")
	request.Kind = "refs"
	request.OldRef = old
	request.NewRef = "review-target"
	baseline, _ := readComparisonIdentity(t, g, repo, request)
	runGitCmd(t, repo, "commit", "--allow-empty", "-m", "Controlled next target")
	next := strings.TrimSpace(runGitOutput(t, repo, "rev-parse", "HEAD"))
	runGitCmd(t, repo, "update-ref", "refs/heads/review-target", next)
	moved, _ := readComparisonIdentity(t, g, repo, request)
	if moved == baseline {
		t.Fatal("requested ref changed without changing metadata identity")
	}
}
func TestComparisonWatchGitIdentityKeepsLinkedWorktreeIdentity(t *testing.T) {
	repo, g, request := comparisonIdentityFixture(t)
	linked := filepath.Join(t.TempDir(), "linked")
	runGitCmd(t, repo, "worktree", "add", "-b", "independent-review", linked)
	t.Cleanup(func() { runGitCmd(t, repo, "worktree", "remove", "--force", linked) })
	parent, parentPaths := readComparisonIdentity(t, g, repo, request)
	other, paths := readComparisonIdentity(t, g, linked, request)
	gitDir := strings.TrimSpace(runGitOutput(t, linked, "rev-parse", "--path-format=absolute", "--git-dir"))
	common := strings.TrimSpace(runGitOutput(t, linked, "rev-parse", "--path-format=absolute", "--git-common-dir"))
	if parent == other || gitDir == common || !slices.Contains(paths, gitDir) || !slices.Contains(paths, common) || !slices.Contains(parentPaths, common) {
		t.Fatal("linked worktree was collapsed to common repository")
	}
}
func TestComparisonWatchGitIdentityIncludesReplacementPolicy(t *testing.T) {
	for _, custom := range []bool{false, true} {
		t.Run(map[bool]string{false: "default", true: "custom"}[custom], func(t *testing.T) {
			unsetComparisonEnv(t, "GIT_NO_REPLACE_OBJECTS")
			unsetComparisonEnv(t, "GIT_REPLACE_REF_BASE")
			unsetComparisonEnv(t, "GIT_NAMESPACE")
			repo, original, target, _ := comparisonReplacementFixture(t, "blob")
			g := NewGitService()
			request := FileComparisonRequest{Kind: "working", Path: "Controller.L5X"}
			if custom {
				t.Setenv("GIT_REPLACE_REF_BASE", "refs/review-replacement/")
			}
			baseline, _ := readComparisonIdentity(t, g, repo, request)
			base := "refs/replace/"
			if custom {
				base = "refs/review-replacement/"
			}
			runGitCmd(t, repo, "update-ref", base+original, target)
			replaced, _ := readComparisonIdentity(t, g, repo, request)
			if replaced == baseline {
				t.Fatal("replacement ref semantics were missed with unchanged HEAD")
			}
			t.Setenv("GIT_NO_REPLACE_OBJECTS", "0")
			disabled, _ := readComparisonIdentity(t, g, repo, request)
			if disabled == replaced {
				t.Fatal("effective replacement control presence was missed")
			}
		})
	}
}
func TestComparisonWatchGitIdentityConversionAndExternalInputs(t *testing.T) {
	repo, g, request := comparisonIdentityFixture(t)
	external := t.TempDir()
	attributes := filepath.Join(external, "attributes")
	included := filepath.Join(external, "included.config")
	if err := os.WriteFile(attributes, []byte("*.L5X text\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(included, []byte("[core]\n\teol = lf\n"), 0600); err != nil {
		t.Fatal(err)
	}
	runGitCmd(t, repo, "config", "core.attributesFile", attributes)
	runGitCmd(t, repo, "config", "include.path", included)
	baseline, paths := readComparisonIdentity(t, g, repo, request)
	if !slices.Contains(paths, attributes) || !slices.Contains(paths, included) {
		t.Fatal("external conversion inputs are not armed")
	}
	if err := os.WriteFile(included, []byte("[core]\n\teol = crlf\n"), 0600); err != nil {
		t.Fatal(err)
	}
	changed, _ := readComparisonIdentity(t, g, repo, request)
	if changed == baseline {
		t.Fatal("effective included conversion policy was missed")
	}
	marker := filepath.Join(external, "filter-must-not-run")
	runGitCmd(t, repo, "config", "filter.review.clean", "touch '"+marker+"'; cat")
	configured, _ := readComparisonIdentity(t, g, repo, request)
	if configured == changed {
		t.Fatal("active conversion configuration was missed")
	}
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatal("identity query executed a configured tool")
	}
	if err := os.WriteFile(attributes, []byte("*.L5X -text\n"), 0600); err != nil {
		t.Fatal(err)
	}
	attrChanged, _ := readComparisonIdentity(t, g, repo, request)
	if attrChanged == configured {
		t.Fatal("external attributes metadata change missed")
	}
}
func TestComparisonWatchGitIdentityDoesNotReadPLCOrDeliverComparison(t *testing.T) {
	repo, g, request := comparisonIdentityFixture(t)
	trace := filepath.Join(t.TempDir(), "identity-trace")
	t.Setenv("GIT_TRACE", trace)
	readComparisonIdentity(t, g, repo, request)
	data, err := os.ReadFile(trace)
	if err != nil {
		t.Fatal(err)
	}
	for _, forbidden := range []string{"git diff ", "git status ", "git ls-tree ", "git hash-object ", "git cat-file ", "git-lfs", "fetch"} {
		if strings.Contains(string(data), forbidden) {
			t.Fatalf("focus metadata query performed delivery or body work: %s", forbidden)
		}
	}
}
func TestComparisonWatchGitIdentityCanceledAndInvalidContexts(t *testing.T) {
	repo, g, request := comparisonIdentityFixture(t)
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if identity, _, err := g.comparisonWatchGitIdentity(ctx, repo, request); err == nil || identity != "" {
		t.Fatal("canceled query returned healthy identity")
	}
	if identity, _, err := g.comparisonWatchGitIdentity(t.Context(), t.TempDir(), request); err == nil || identity != "" {
		t.Fatal("non-repository context returned healthy identity")
	}
	request.Kind = "refs"
	request.OldRef = "missing"
	request.NewRef = "HEAD"
	if identity, _, err := g.comparisonWatchGitIdentity(t.Context(), repo, request); err == nil || identity != "" {
		t.Fatal("missing pair was treated as a healthy context")
	}
}
