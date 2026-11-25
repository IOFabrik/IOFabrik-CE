//go:build !windows

package services

import (
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"iofabrik/internal/acdpair"
)

// Gate the real Git metadata commands, keeping native delivery delayed. The
// ignored sibling is deliberately absent from the changed-file list: only the
// actual owner/safety discovery predicates can reject this stale capture.
func TestComparisonDiscoveryBindsActualPredicatesAcrossCapture(t *testing.T) {
	for _, mode := range []string{"owner-recovery", "sibling-B-A-B"} {
		t.Run(mode, func(t *testing.T) {
			repo, preview := acdComparisonFixture(t)
			source, err := os.ReadFile(filepath.Join(repo, filepath.FromSlash(browseACD)))
			if err != nil {
				t.Fatal(err)
			}
			alias := strings.TrimSuffix(browseACD, ".ACD") + ".acd"
			if mode == "sibling-B-A-B" {
				if _, err := os.Stat(filepath.Join(repo, filepath.FromSlash(alias))); err == nil {
					t.Skip("separate case-variant entries require a case-sensitive filesystem")
				}
			}
			ignored := alias
			if mode == "owner-recovery" {
				ignored = browseACD
				runGitCmd(t, repo, "rm", browseACD)
			}
			writeComparisonFile(t, repo, ".gitignore", "/"+ignored+"\n")
			runGitCmd(t, repo, "add", ".gitignore")
			runGitCmd(t, repo, "commit", "-m", "Controlled ignored discovery sibling")
			selected := acdpair.Preview(browseACD) + "/" + acdpair.ContentRoot + "/Routine.xml"
			writeActionFile(t, preview, acdpair.ContentRoot+"/Routine.xml", []byte("controlled changed XML\n"))
			comparisonWatchResignACDFixture(t, preview, browseACD)
			git, watcher := comparisonWatchACDServices(t)
			requestPath := selected
			if mode == "sibling-B-A-B" {
				requestPath = browseACD
			}
			request := comparisonWatchAcquireACD(t, watcher, repo, FileComparisonRequest{Kind: "working", Path: requestPath})
			delivered, allowNative := make(chan struct{}, 1), make(chan struct{})
			watcher.comparisonEmit = func(ComparisonWatchState) {
				select {
				case delivered <- struct{}{}:
				default:
				}
				<-allowNative
			}
			var once sync.Once
			unblock := func() { once.Do(func() { close(allowNative) }) }
			defer unblock()
			physical := filepath.Join(repo, filepath.FromSlash(selected))
			bytes, err := os.ReadFile(physical)
			if err != nil {
				t.Fatal(err)
			}
			info, err := os.Stat(physical)
			if err != nil {
				t.Fatal(err)
			}
			if err = os.WriteFile(physical, bytes, 0600); err != nil {
				t.Fatal(err)
			}
			if err = os.Chtimes(physical, info.ModTime(), info.ModTime()); err != nil {
				t.Fatal(err)
			}
			select {
			case <-delivered:
			case <-time.After(3 * time.Second):
				t.Fatal("native delivery gate")
			}
			directory := t.TempDir()
			gate := func(name string) string { return filepath.Join(directory, name) }
			entered, resume := gate("start"), gate("resume-start")
			reading, resumeRead := gate("reading"), gate("resume-reading")
			final, resumeFinal, armed, count := gate("final"), gate("resume-final"), gate("armed"), gate("count")
			wrapper := gate("git")
			realGit := GitPath()
			// Raw-tree integrity batches precede the watch fence. Gate the first
			// blob batch after its metadata marker to keep the discovery race.
			script := "#!/bin/sh\ncase \"$*\" in\n*'rev-parse --path-format=absolute --show-toplevel --git-dir --git-common-dir'*)\nif test ! -e '" + entered + "'; then : > '" + entered + "'; while test ! -e '" + resume + "'; do sleep 0.01; done\nelif test -e '" + armed + "'; then n=0; if test -e '" + count + "'; then n=$(cat '" + count + "'); fi; n=$((n+1)); echo \"$n\" > '" + count + "'; if test \"$n\" = 3; then : > '" + final + "'; while test ! -e '" + resumeFinal + "'; do sleep 0.01; done; fi; fi ;;\n*'cat-file --batch'*) if test -e '" + entered + "' && test ! -e '" + reading + "'; then : > '" + reading + "'; while test ! -e '" + resumeRead + "'; do sleep 0.01; done; fi ;;\n*'diff --no-index'*) : > '" + armed + "' ;;\nesac\nexec '" + realGit + "' \"$@\"\n"
			if err = os.WriteFile(wrapper, []byte(script), 0700); err != nil {
				t.Fatal(err)
			}
			saved := resolvedGit
			resolvedGit = wrapper
			defer func() {
				unblock()
				os.WriteFile(resume, nil, 0600)
				os.WriteFile(resumeRead, nil, 0600)
				os.WriteFile(resumeFinal, nil, 0600)
				watcher.ServiceShutdown()
				resolvedGit = saved
			}()
			result := make(chan ACDComparisonCapture, 1)
			go func() { result <- git.CaptureACDComparison(t.Context(), repo, request) }()
			waitGate := func(name string) {
				t.Helper()
				deadline := time.Now().Add(5 * time.Second)
				for {
					if _, err := os.Stat(name); err == nil {
						return
					}
					if time.Now().After(deadline) {
						t.Fatal("capture command gate was not reached", filepath.Base(name))
					}
					time.Sleep(time.Millisecond)
				}
			}
			waitGate(entered)
			sibling := filepath.Join(repo, filepath.FromSlash(ignored))
			if err = os.WriteFile(sibling, source, 0600); err != nil {
				t.Fatal(err)
			}
			if err = os.WriteFile(resume, nil, 0600); err != nil {
				t.Fatal(err)
			}
			var captured ACDComparisonCapture
			readPassed := false
			deadline := time.Now().Add(8 * time.Second)
			for {
				select {
				case captured = <-result:
					goto completed
				default:
				}
				if !readPassed {
					if _, err := os.Stat(reading); err == nil {
						if mode == "sibling-B-A-B" {
							if err = os.Remove(sibling); err != nil {
								t.Fatal(err)
							}
						}
						if err = os.WriteFile(resumeRead, nil, 0600); err != nil {
							t.Fatal(err)
						}
						readPassed = true
					}
				}
				if _, err := os.Stat(final); err == nil {
					if err = os.WriteFile(sibling, source, 0600); err != nil {
						t.Fatal(err)
					}
					if err = os.WriteFile(resumeFinal, nil, 0600); err != nil {
						t.Fatal(err)
					}
					captured = <-result
					goto completed
				}
				if time.Now().After(deadline) {
					t.Fatal("capture did not finish or reach final discovery barrier")
				}
				time.Sleep(time.Millisecond)
			}
		completed:
			if err = os.WriteFile(sibling, source, 0600); err != nil {
				t.Fatal(err)
			}
			unblock()
			if !captured.HasError || captured.WatchBaseline != nil {
				t.Fatalf("uncaptured discovery predicate received a baseline: status=%s owner=%q", captured.NewRevision.Status, captured.NewRevision.SourcePath)
			}
		})
	}
}
