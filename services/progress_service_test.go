package services

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// Most service tests model the user confirming the currently checked-out branch.
func (p *ProgressService) syncCurrentBranch(repo, operation string) SyncResult {
	preview := p.syncSessions.PrepareSync(repo)
	if preview.Error != "" {
		return failedSync(preview.Error)
	}
	return p.SyncWithProgress(repo, operation, preview.Revision, true)
}

func TestSyncUsesOnlyTheConfirmedBranch(t *testing.T) {
	f := newDefaultSyncFixture(t, true)
	service := newTestIntegrationService(t)
	progress := NewProgressService(service)
	remote := revParse(t, f.remote, "release")
	stale := service.PrepareSync(f.local)
	local := commitFileAt(t, f.local, "private.txt", "private\n", "local work")
	current := service.PrepareSync(f.local)
	if !current.RequiresConfirmation || current.FirstPublish || current.Destination != "company/release" || current.Error != "" {
		t.Fatal(current)
	}
	for _, request := range []struct {
		revision  string
		confirmed bool
	}{{stale.Revision, true}, {current.Revision, false}, {"", true}} {
		if r := progress.SyncWithProgress(f.local, "changed", request.revision, request.confirmed); r.Success || revParse(t, f.remote, "release") != remote {
			t.Fatalf("shared without confirming this save: %+v", r)
		}
	}
	if r := progress.SyncWithProgress(f.local, "confirmed", current.Revision, true); !r.Success || revParse(t, f.remote, "release") != local {
		t.Fatalf("confirmed Sync failed: %+v", r)
	}
}

func TestGitProgressOutputStreamsPartialAndCarriageReturnOutput(t *testing.T) {
	var updates []ProgressUpdate
	output := &gitProgressOutput{
		operationID: "sync-fixture",
		emit:        func(update ProgressUpdate) { updates = append(updates, update) },
	}
	stdout := &gitProgressWriter{output: output}
	stderr := &gitProgressWriter{output: output, stderr: true}
	write := func(writer *gitProgressWriter, text string) {
		t.Helper()
		if n, err := writer.Write([]byte(text)); n != len(text) || err != nil {
			t.Fatalf("Write returned (%d, %v), want (%d, nil)", n, err, len(text))
		}
	}

	// A live update must not wait for Git to write a newline.
	write(stderr, "Updating files: 10% (1/10)\r")
	output.flush()
	if len(updates) != 1 || updates[0].Percent != 10 || updates[0].Output != "Updating files: 10% (1/10)\r" {
		t.Fatalf("carriage-return progress was not streamed: %+v", updates)
	}

	// Several command writes are batched without losing earlier output, even
	// when a progress line spans writes or stdout has no final newline.
	write(stderr, "Updating files: 20% (2/10)\rUpdating files: ")
	write(stderr, "30% (3/10)\r\n")
	write(stdout, "download summary\nfinal stdout")
	output.flush()
	write(stderr, "final stderr")
	output.flush()
	output.flush()
	if len(updates) != 3 {
		t.Fatalf("got %d updates, want 3 with no duplicate empty flush", len(updates))
	}
	if updates[1].Phase != "updating files" || updates[1].Percent != 30 {
		t.Fatalf("latest carriage-return progress was not parsed: %+v", updates[1])
	}
	if updates[2].Output != "final stderr" || updates[2].Message != "final stderr" {
		t.Fatalf("final partial stderr was dropped: %+v", updates[2])
	}
	var combined strings.Builder
	for _, update := range updates {
		if update.OperationID != "sync-fixture" || update.IsComplete {
			t.Fatalf("output update changed operation identity or completed it: %+v", update)
		}
		combined.WriteString(update.Output)
	}
	wantStderr := "Updating files: 10% (1/10)\rUpdating files: 20% (2/10)\rUpdating files: 30% (3/10)\r\nfinal stderr"
	wantStdout := "download summary\nfinal stdout"
	wantCombined := strings.TrimSuffix(wantStderr, "final stderr") + wantStdout + "final stderr"
	if got := combined.String(); got != wantCombined {
		t.Fatalf("streamed output = %q, want %q", got, wantCombined)
	}
	if got := output.transcript.String(); got != wantCombined {
		t.Fatalf("final transcript = %q, want %q", got, wantCombined)
	}
	if output.stdout.String() != wantStdout || output.stderr.String() != wantStderr {
		t.Fatal("streaming changed the stdout or stderr command result")
	}
}

func TestGitProgressOutputPreservesUTF8AcrossStreams(t *testing.T) {
	var streamed strings.Builder
	output := &gitProgressOutput{emit: func(update ProgressUpdate) {
		// Events cross a JSON boundary before reaching the log view.
		encoded, err := json.Marshal(update)
		if err != nil {
			t.Fatal(err)
		}
		var received ProgressUpdate
		if err := json.Unmarshal(encoded, &received); err != nil {
			t.Fatal(err)
		}
		streamed.WriteString(received.Output)
	}}
	stdout := &gitProgressWriter{output: output}
	stderr := &gitProgressWriter{output: output, stderr: true}
	for _, chunk := range []struct {
		writer *gitProgressWriter
		data   string
	}{
		{stdout, "caf\xc3"},
		{stderr, "notice \xe2"},
		{stdout, "\xa9"},
		{stderr, "\x82\xac"},
		{stdout, "\xf0\x9f"},
		{stdout, "\xa6\x93"},
	} {
		chunk.writer.Write([]byte(chunk.data))
		output.flush()
	}
	if got, want := streamed.String(), "cafnotice é€🦓"; got != want {
		t.Fatalf("JSON event stream corrupted split UTF-8: got %q, want %q", got, want)
	}
	if output.transcript.String() != streamed.String() || output.stdout.String() != "café🦓" || output.stderr.String() != "notice €" {
		t.Fatal("UTF-8 streaming changed the final transcript or command result")
	}

	stdout.Write([]byte("\xe2\x82"))
	output.flush()
	if strings.Contains(streamed.String(), "\ufffd") {
		t.Fatal("an unfinished rune was encoded before command completion")
	}
	stdout.finish()
	stderr.finish()
	output.flush()
	if !strings.HasSuffix(streamed.String(), "\ufffd\ufffd") || !strings.HasSuffix(output.stdout.String(), "\xe2\x82") {
		t.Fatal("incomplete final UTF-8 was lost or changed the command result bytes")
	}
}

func TestGitProgressOutputConcurrentStreams(t *testing.T) {
	var streamed strings.Builder
	output := &gitProgressOutput{emit: func(update ProgressUpdate) { streamed.WriteString(update.Output) }}
	var workers sync.WaitGroup
	for _, stderr := range []bool{false, true} {
		workers.Add(1)
		go func(stderr bool) {
			defer workers.Done()
			writer := gitProgressWriter{output: output, stderr: stderr}
			for range 100 {
				if stderr {
					writer.Write([]byte("stderr\r"))
				} else {
					writer.Write([]byte("stdout\n"))
				}
				output.flush()
			}
		}(stderr)
	}
	workers.Wait()
	output.flush()
	if output.stdout.String() != strings.Repeat("stdout\n", 100) || output.stderr.String() != strings.Repeat("stderr\r", 100) {
		t.Fatal("concurrent streams corrupted command result output")
	}
	if strings.Count(streamed.String(), "stdout\n") != 100 || strings.Count(streamed.String(), "stderr\r") != 100 {
		t.Fatal("concurrent streams dropped or duplicated log output")
	}
	if output.transcript.String() != streamed.String() {
		t.Fatal("final transcript changed the order of streamed output")
	}
}

func TestRunGitWithProgressPreservesCommandResult(t *testing.T) {
	for _, exitCode := range []int{0, 7} {
		t.Run(fmt.Sprintf("exit_%d", exitCode), func(t *testing.T) {
			alias := fmt.Sprintf(`alias.fixture-progress=!printf 'stdout\nfinal stdout'; printf 'Updating files: 50%%%% (1/2)\rUpdating files: 100%%%% (2/2)\rfinal stderr' >&2; exit %d`, exitCode)
			service := NewProgressService()
			result := service.runGitWithProgress(service.runner, t.TempDir(), "sync-fixture", []string{"-c", alias, "fixture-progress"})
			if result.Success != (exitCode == 0) || result.ExitCode != exitCode {
				t.Fatalf("command status changed: %+v", result)
			}
			if result.Stdout != "stdout\nfinal stdout" || result.Stderr != "Updating files: 50% (1/2)\rUpdating files: 100% (2/2)\rfinal stderr" {
				t.Fatalf("command output changed: stdout=%q stderr=%q", result.Stdout, result.Stderr)
			}
			if len(result.output) != len(result.Stdout)+len(result.Stderr) || strings.Count(result.output, "\r") != 2 {
				t.Fatalf("final transcript dropped command output: %q", result.output)
			}
			if exitCode != 0 && !strings.Contains(result.Error, "final stderr") {
				t.Fatalf("command failure lost stderr diagnostics: %q", result.Error)
			}
		})
	}
}

func TestSyncWithProgressReturnsTranscriptOnEveryOutcome(t *testing.T) {
	for _, outcome := range []string{"synced", "failed-pull", "failed-push", "needs-decisions"} {
		t.Run(outcome, func(t *testing.T) {
			service := newTestIntegrationService(t)
			fixture := newDefaultSyncFixture(t, false)
			if outcome == "needs-decisions" {
				fixture.createConflict(t)
			} else {
				commitFileAt(t, fixture.local, "local.txt", "local\n", "local change")
				commitFileAt(t, fixture.peer, "remote.txt", "remote\n", "remote change")
				runGitCmd(t, fixture.peer, "push", "origin", "release")
			}
			hooks := filepath.Join(t.TempDir(), "hooks")
			if err := os.Mkdir(hooks, 0700); err != nil {
				t.Fatal(err)
			}
			pushExit := 0
			if outcome == "failed-push" {
				pushExit = 1
			}
			for name, script := range map[string]string{
				"post-merge": "#!/bin/sh\nprintf 'pull stdout\\n'\nprintf 'pull stderr\\n' >&2\n",
				"pre-push":   fmt.Sprintf("#!/bin/sh\nprintf 'push stdout\\n'\nprintf 'push stderr\\n' >&2\nexit %d\n", pushExit),
			} {
				if err := os.WriteFile(filepath.Join(hooks, name), []byte(script), 0700); err != nil {
					t.Fatal(err)
				}
			}
			runGitCmd(t, fixture.local, "config", "core.hooksPath", filepath.ToSlash(hooks))
			if outcome == "failed-pull" {
				runGitCmd(t, fixture.local, "remote", "set-url", "company", filepath.Join(t.TempDir(), "unavailable.git"))
			}
			result := NewProgressService(service).syncCurrentBranch(fixture.local, "sync-fixture")
			wantOutcome := outcome
			if strings.HasPrefix(outcome, "failed-") {
				wantOutcome = syncOutcomeFailed
			}
			if result.Outcome != wantOutcome || result.Output == "" {
				t.Fatalf("Sync lost its outcome or final transcript: %+v", result)
			}
			if outcome == "synced" || outcome == "failed-push" {
				for _, marker := range []string{"pull stdout", "pull stderr", "push stdout", "push stderr"} {
					if !strings.Contains(result.Output, marker) {
						t.Fatalf("final transcript lost %q: %q", marker, result.Output)
					}
				}
				if strings.Index(result.Output, "pull stdout") > strings.Index(result.Output, "push stdout") || strings.Index(result.Output, "pull stderr") > strings.Index(result.Output, "push stderr") {
					t.Fatalf("final transcript reordered pull and push output: %q", result.Output)
				}
			}
		})
	}
}
