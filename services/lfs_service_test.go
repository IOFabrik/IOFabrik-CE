package services

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
)

func TestNewLFSService(t *testing.T) {
	svc := NewLFSService()
	if svc == nil {
		t.Error("Expected non-nil LFSService")
	}
	if svc.runner == nil {
		t.Error("Expected non-nil runner")
	}
}

func TestIsLFSInstalled(t *testing.T) {
	svc := NewLFSService()
	result := svc.IsLFSInstalled()

	// Verify it returns a consistent result (cached via sync.Once)
	result2 := svc.IsLFSInstalled()
	if result != result2 {
		t.Error("IsLFSInstalled should return consistent results")
	}

	// Log result for debugging
	t.Logf("LFS installed: %v", result)
}

func TestGetLFSVersion(t *testing.T) {
	svc := NewLFSService()

	if !svc.IsLFSInstalled() {
		t.Skip("Git LFS is not installed, skipping version test")
	}

	version, err := svc.GetLFSVersion()
	if err != nil {
		t.Errorf("Expected no error, got: %v", err)
	}
	if version == "" {
		t.Error("Expected non-empty version string")
	}
	// Version should start with "git-lfs/"
	if !strings.HasPrefix(version, "git-lfs/") {
		t.Errorf("Expected version to start with 'git-lfs/', got '%s'", version)
	}
}

func TestIsLFSEnabled_NoGitattributes(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewLFSService()

	if !svc.IsLFSInstalled() {
		t.Skip("Git LFS is not installed")
	}

	info := svc.IsLFSEnabled(repoPath)

	if info.HasError {
		t.Errorf("Expected no error, got: %s", info.Error)
	}
	if info.Enabled {
		t.Error("Expected LFS to not be enabled without .gitattributes")
	}
}

func TestIsLFSEnabled_WithLFSTracking(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewLFSService()

	if !svc.IsLFSInstalled() {
		t.Skip("Git LFS is not installed")
	}

	// Create a .gitattributes with LFS tracking
	gitattributes := filepath.Join(repoPath, ".gitattributes")
	content := "*.bin filter=lfs diff=lfs merge=lfs -text\n"
	if err := os.WriteFile(gitattributes, []byte(content), 0644); err != nil {
		t.Fatalf("Failed to create .gitattributes: %v", err)
	}

	info := svc.IsLFSEnabled(repoPath)

	if info.HasError {
		t.Errorf("Expected no error, got: %s", info.Error)
	}
	if !info.Enabled {
		t.Error("Expected LFS to be enabled with LFS tracking in .gitattributes")
	}
}

func TestGetTrackedPatterns_Empty(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewLFSService()

	patterns, err := svc.GetTrackedPatterns(repoPath)
	if err != nil {
		t.Errorf("Expected no error, got: %v", err)
	}
	if len(patterns) != 0 {
		t.Errorf("Expected 0 patterns, got %d", len(patterns))
	}
}

func TestGetTrackedPatterns_WithPatterns(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewLFSService()

	// Create a .gitattributes with multiple LFS patterns
	gitattributes := filepath.Join(repoPath, ".gitattributes")
	content := `# LFS tracked files
*.bin filter=lfs diff=lfs merge=lfs -text
*.acd filter=lfs diff=lfs merge=lfs -text
*.psd filter=lfs diff=lfs merge=lfs -text
# Non-LFS entry
*.txt text
`
	if err := os.WriteFile(gitattributes, []byte(content), 0644); err != nil {
		t.Fatalf("Failed to create .gitattributes: %v", err)
	}

	patterns, err := svc.GetTrackedPatterns(repoPath)
	if err != nil {
		t.Errorf("Expected no error, got: %v", err)
	}
	if len(patterns) != 3 {
		t.Errorf("Expected 3 patterns, got %d", len(patterns))
	}

	// Check that we have the expected patterns
	expectedPatterns := map[string]bool{"*.bin": false, "*.acd": false, "*.psd": false}
	for _, p := range patterns {
		if _, ok := expectedPatterns[p.Pattern]; ok {
			expectedPatterns[p.Pattern] = true
		}
	}
	for pattern, found := range expectedPatterns {
		if !found {
			t.Errorf("Expected to find pattern '%s'", pattern)
		}
	}
}

func TestTrackPattern_Success(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewLFSService()

	if !svc.IsLFSInstalled() {
		t.Skip("Git LFS is not installed")
	}

	// Initialize LFS first
	svc.InitializeLFS(repoPath)

	// Track a pattern
	result := svc.TrackPattern(repoPath, "*.bin")

	if !result.Success {
		t.Errorf("Expected success, got error: %s", result.Error)
	}

	// Verify pattern is tracked
	patterns, _ := svc.GetTrackedPatterns(repoPath)
	found := false
	for _, p := range patterns {
		if p.Pattern == "*.bin" {
			found = true
			break
		}
	}
	if !found {
		t.Error("Expected '*.bin' to be tracked")
	}
}

func TestTrackPattern_EmptyPattern(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewLFSService()

	result := svc.TrackPattern(repoPath, "")

	if result.Success {
		t.Error("Expected failure for empty pattern")
	}
	if !strings.Contains(result.Error, "Pattern is required") {
		t.Errorf("Expected error about pattern required, got: %s", result.Error)
	}
}

func TestUntrackPattern_Success(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewLFSService()

	if !svc.IsLFSInstalled() {
		t.Skip("Git LFS is not installed")
	}

	// Initialize LFS and track a pattern
	svc.InitializeLFS(repoPath)
	svc.TrackPattern(repoPath, "*.bin")

	// Untrack the pattern
	result := svc.UntrackPattern(repoPath, "*.bin")

	if !result.Success {
		t.Errorf("Expected success, got error: %s", result.Error)
	}

	// Verify pattern is no longer tracked
	patterns, _ := svc.GetTrackedPatterns(repoPath)
	for _, p := range patterns {
		if p.Pattern == "*.bin" {
			t.Error("Expected '*.bin' to not be tracked anymore")
		}
	}
}

func TestUntrackPattern_EmptyPattern(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewLFSService()

	result := svc.UntrackPattern(repoPath, "")

	if result.Success {
		t.Error("Expected failure for empty pattern")
	}
}

func TestGetPresetPatterns(t *testing.T) {
	svc := NewLFSService()

	patterns := svc.GetPresetPatterns()

	if len(patterns) == 0 {
		t.Error("Expected non-empty list of preset patterns")
	}

	// Verify that calling it twice returns the same slice (not allocating new memory each call)
	patterns2 := svc.GetPresetPatterns()
	if &patterns[0] != &patterns2[0] {
		t.Error("GetPresetPatterns should return the same slice reference, not allocate new memory each call")
	}

	// Check that industrial patterns are included
	hasAcd := false
	for _, p := range patterns {
		if p.Pattern == "*.acd" {
			hasAcd = true
			if p.Category != "industrial" {
				t.Errorf("Expected '*.acd' to be in 'industrial' category, got '%s'", p.Category)
			}
		}
	}

	if !hasAcd {
		t.Error("Expected '*.acd' in preset patterns (Rockwell)")
	}
}

func TestInitializeLFS_Success(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewLFSService()

	if !svc.IsLFSInstalled() {
		t.Skip("Git LFS is not installed")
	}

	result := svc.InitializeLFS(repoPath)

	if !result.Success {
		t.Errorf("Expected success, got error: %s", result.Error)
	}
}

func TestLFSLock_EmptyPath(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewLFSService()

	result := svc.LFSLock(repoPath, "")

	if result.Success {
		t.Error("Expected failure for empty path")
	}
	if !strings.Contains(result.Error, "File path is required") {
		t.Errorf("Expected error about file path required, got: %s", result.Error)
	}
}

func TestLFSUnlock_EmptyPath(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewLFSService()

	result := svc.LFSUnlock(repoPath, "", false)

	if result.Success {
		t.Error("Expected failure for empty path")
	}
	if !strings.Contains(result.Error, "File path is required") {
		t.Errorf("Expected error about file path required, got: %s", result.Error)
	}
}

func TestLFSStatus_NoLFS(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewLFSService()

	if !svc.IsLFSInstalled() {
		t.Skip("Git LFS is not installed")
	}

	files, err := svc.LFSStatus(repoPath)
	if err != nil {
		t.Errorf("Expected no error for repo without LFS, got: %v", err)
	}
	if files == nil {
		t.Error("Expected non-nil slice (possibly empty)")
	}
}

func TestLFSLocks_NoRemote(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewLFSService()

	if !svc.IsLFSInstalled() {
		t.Skip("Git LFS is not installed")
	}

	// Without a remote, lock listing should gracefully return an empty set.
	locks, err := svc.LFSLocks(repoPath)

	if err != nil {
		t.Fatalf("Expected no error for repo without remote, got: %v", err)
	}
	if locks == nil {
		t.Fatal("Expected non-nil lock slice")
	}
	if len(locks) > 0 {
		t.Error("Expected empty locks for repo without remote")
	}
}

func TestLFSLocksComeFromTheServer(t *testing.T) {
	if !NewLFSService().IsLFSInstalled() {
		t.Skip("Git LFS is not installed")
	}
	const mine = `{"id":"1","path":"a.acd","owner":{"name":"engineer-7"}}`
	const other = `{"id":"22","path":"Line [1]/Pl\u00e4nt & Tank.ACD","owner":{"name":"Barbara Long"}}`
	all := []LFSLock{{Path: "a.acd", Owner: "engineer-7", Own: true}, {Path: "Line [1]/Pl\u00e4nt & Tank.ACD", Owner: "Barbara Long"}}
	foreign := slices.Clone(all)
	foreign[0].Own = false
	for name, test := range map[string]struct {
		list, verify string
		status       int
		want         []LFSLock
		requests     int32
	}{
		"own and foreign": {`{"locks":[` + mine + `,` + other + `]}`, `{"ours":[` + mine + `],"theirs":[` + other + `]}`, 200, all, 2},
		"no write access": {`{"locks":[` + mine + `,` + other + `]}`, `{"message":"You must have push access to verify locks"}`, 403, foreign, 2},
		"none":            {`{"locks":[]}`, `{}`, 200, []LFSLock{}, 1},
	} {
		t.Run(name, func(t *testing.T) {
			var requests atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests.Add(1)
				w.Header().Set("Content-Type", "application/vnd.git-lfs+json")
				if r.Method == http.MethodPost {
					w.WriteHeader(test.status)
					_, _ = io.WriteString(w, test.verify)
					return
				}
				_, _ = io.WriteString(w, test.list)
			}))
			defer server.Close()
			repo := createTestRepo(t)
			defer cleanupTestRepo(t, repo)
			if result := NewCommandRunner().RunGit(repo, "remote", "add", "origin", server.URL+"/project.git"); !result.Success {
				t.Fatal(result.Error)
			}
			locks, err := NewLFSService().LFSLocks(repo)
			if err != nil || !reflect.DeepEqual(locks, test.want) {
				t.Errorf("locks are %+v (%v), want %+v", locks, err, test.want)
			}
			if requests.Load() != test.requests {
				t.Errorf("%d requests, want %d", requests.Load(), test.requests)
			}
		})
	}
}

// The badge follows the attribute. "git lfs ls-files" misses a file that was saved before its pattern existed.
func TestLFSLsFilesListsFilesWithTheLFSAttribute(t *testing.T) {
	repo := createTestRepo(t)
	defer cleanupTestRepo(t, repo)
	for name, content := range map[string]string{
		".gitattributes":       "*.acd filter=lfs diff=lfs merge=lfs -text\nLine[[:space:]]1/** filter=lfs\nLine[[:space:]]1/*.txt -filter\n",
		"plant.acd":            "a",
		"Line 1/T\u00e4nk.pdf": "b",
		"Line 1/notes.txt":     "c",
		"notes.txt":            "d",
	} {
		path := filepath.Join(repo, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if result := NewCommandRunner().RunGit(repo, "add", "-A"); !result.Success {
		t.Fatal(result.Stderr)
	}
	files, err := NewLFSService().LFSLsFiles(repo)
	slices.Sort(files)
	if want := []string{"Line 1/T\u00e4nk.pdf", "plant.acd"}; err != nil || !slices.Equal(files, want) {
		t.Fatalf("files are %q (%v), want %q", files, err, want)
	}
	if err := os.Remove(filepath.Join(repo, ".gitattributes")); err != nil {
		t.Fatal(err)
	}
	if result := NewCommandRunner().RunGit(repo, "add", "-A"); !result.Success {
		t.Fatal(result.Stderr)
	}
	if files, err := NewLFSService().LFSLsFiles(repo); err != nil || files == nil || len(files) != 0 {
		t.Fatalf("files are %#v (%v), want an empty list", files, err)
	}
}

// TestIsLFSInstalledCaching verifies that the LFS installation check is cached
func TestIsLFSInstalledCaching(t *testing.T) {
	// Create two separate services to verify caching is per-instance
	svc1 := NewLFSService()
	svc2 := NewLFSService()

	result1a := svc1.IsLFSInstalled()
	result1b := svc1.IsLFSInstalled()
	result2 := svc2.IsLFSInstalled()

	// Same instance should return consistent results
	if result1a != result1b {
		t.Error("Same LFSService instance should return consistent IsLFSInstalled results")
	}

	// Different instances should also return consistent results (same system)
	if result1a != result2 {
		t.Error("Different LFSService instances should return same IsLFSInstalled result on same system")
	}
}

func TestGetUntrackedLargeFiles_IncludesStagedAddedFiles(t *testing.T) {
	repoPath := createTestRepo(t)
	defer cleanupTestRepo(t, repoPath)

	svc := NewLFSService()

	modelsDir := filepath.Join(repoPath, "Models")
	if err := os.MkdirAll(modelsDir, 0755); err != nil {
		t.Fatalf("failed to create Models dir: %v", err)
	}

	largeRelPath := "Models/Affinity Save with History.af"
	largeAbsPath := filepath.Join(repoPath, largeRelPath)
	largeContent := make([]byte, 2*1024*1024) // 2MB
	if err := os.WriteFile(largeAbsPath, largeContent, 0644); err != nil {
		t.Fatalf("failed to create large test file: %v", err)
	}

	// Stage file so it appears as "A " in porcelain output (not "??").
	addCmd := exec.Command("git", "add", largeRelPath)
	addCmd.Dir = repoPath
	if output, err := addCmd.CombinedOutput(); err != nil {
		t.Fatalf("failed to stage large file: %v (output: %s)", err, strings.TrimSpace(string(output)))
	}

	files, err := svc.GetUntrackedLargeFiles(repoPath, 1) // 1MB threshold
	if err != nil {
		t.Fatalf("expected no error, got: %v", err)
	}

	found := false
	for _, f := range files {
		if f.Path == largeRelPath {
			found = true
			if f.Size < 1*1024*1024 {
				t.Errorf("expected detected size >= 1MB, got %d", f.Size)
			}
			break
		}
	}

	if !found {
		t.Fatalf("expected staged large file %q to be detected, got %#v", largeRelPath, files)
	}
}
