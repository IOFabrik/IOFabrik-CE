package services

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestOfflineGitGuardsAreOperationLocal(t *testing.T) {
	t.Setenv("GIT_NO_LAZY_FETCH", "0")
	t.Setenv("GIT_ALLOW_PROTOCOL", "file:https")
	for _, offline := range []bool{false, true} {
		runner := NewCommandRunner()
		runner.offlineGit = offline
		command, cleanup := runner.prepare(t.Context(), "", GitPath(), []string{"cat-file", "--batch"})
		defer cleanup()
		option := false
		for _, argument := range command.Args[1:] {
			option = option || argument == "--no-lazy-fetch"
		}
		if option != offline {
			t.Fatalf("offline=%v, no-lazy-fetch flag=%v", offline, option)
		}
		wantFetch, wantProtocols := "0", "file:https"
		if offline {
			wantFetch, wantProtocols = "1", ""
		}
		values := make(map[string]string)
		for _, entry := range command.Env {
			key, value, _ := strings.Cut(entry, "=")
			values[strings.ToUpper(key)] = value
		}
		if values["GIT_NO_LAZY_FETCH"] != wantFetch || values["GIT_ALLOW_PROTOCOL"] != wantProtocols {
			t.Fatalf("offline=%v, fetch/protocol guards=%q/%q", offline, values["GIT_NO_LAZY_FETCH"], values["GIT_ALLOW_PROTOCOL"])
		}
	}
	if os.Getenv("GIT_NO_LAZY_FETCH") != "0" || os.Getenv("GIT_ALLOW_PROTOCOL") != "file:https" {
		t.Fatal("offline guards changed the application's environment")
	}
}

func TestOfflineGitDeniesTransportsWithoutChangingOnlineOperations(t *testing.T) {
	project, remote := t.TempDir(), t.TempDir()
	actionGit(t, project, "init")
	actionGit(t, remote, "init", "--bare")
	actionGit(t, project, "remote", "add", "origin", filepath.ToSlash(remote))
	actionGit(t, project, "config", "protocol.file.allow", "always")
	t.Setenv("GIT_ALLOW_PROTOCOL", "file")
	runner := NewCommandRunner()
	runner.offlineGit = true
	if result := runner.RunGit(project, "ls-remote", "origin"); result.Success || !strings.Contains(result.Stderr, "not allowed") {
		t.Fatalf("offline runner did not deny a configured local transport: %+v", result)
	}
	if result := NewCommandRunner().RunGit(project, "ls-remote", "origin"); !result.Success {
		t.Fatalf("offline denial changed ordinary online Git: %+v", result)
	}
}

// These wrappers emulate the two relevant compatibility behaviors. They do not
// claim that an older Git binary was installed or executed by this test.
func TestGitACDPreviewOfflineCompatibilityEmulation(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX wrapper compatibility emulation")
	}
	for _, behavior := range []string{"ignores environment guard", "rejects unsupported option"} {
		t.Run(behavior, func(t *testing.T) {
			realGit := GitPath()
			wrapper := filepath.Join(t.TempDir(), "compatibility-git")
			script := "#!/bin/sh\nunset GIT_NO_LAZY_FETCH\n"
			if behavior == "rejects unsupported option" {
				script += "for argument do\n  if [ \"$argument\" = --no-lazy-fetch ]; then\n    echo 'unknown option: --no-lazy-fetch' >&2\n    exit 129\n  fi\ndone\n"
			}
			script += "exec '" + strings.ReplaceAll(realGit, "'", "'\\''") + "' \"$@\"\n"
			if err := os.WriteFile(wrapper, []byte(script), 0755); err != nil {
				t.Fatal(err)
			}
			resolveMu.Lock()
			saved := resolvedGit
			resolvedGit = wrapper
			resolveMu.Unlock()
			t.Cleanup(func() { resolveMu.Lock(); resolvedGit = saved; resolveMu.Unlock() })
			if behavior == "rejects unsupported option" {
				project, _, tree := adversarialGitPreview(t)
				trace := filepath.Join(t.TempDir(), "git-trace.jsonl")
				t.Setenv("GIT_TRACE2_EVENT", trace)
				capture := NewFileSystemService().ReadGitACDPreview(t.Context(), project, browseACD, tree)
				if capture.Status != ACDPreviewUnavailable || capture.SnapshotID != "" || len(capture.Files) != 0 {
					t.Fatalf("unsupported offline option did not fail closed: %+v", capture)
				}
				if _, err := os.Stat(trace); !os.IsNotExist(err) {
					t.Fatalf("unsupported option reached the real Git executable: %v", err)
				}
				return
			}
			// The existing real-service test constructs a missing promisor blob,
			// expects unavailable, and rejects any fetch child in Trace2 output.
			TestGitACDPreviewNeverFetchesMissingPromisorBlobs(t)
		})
	}
}
