package services

import (
	"bytes"
	"fmt"
	"os/exec"
	"runtime"
	"strings"
	"testing"
)

// Compare the conversion with Git for every combination of settings, attributes and contents.
func TestCheckoutLineEndingsAgreeWithGit(t *testing.T) {
	repo := createTestRepo(t)
	t.Cleanup(func() { cleanupTestRepo(t, repo) })
	attributes := []string{"", "text", "-text", "text=auto", "text=input", "text=other", "crlf", "-crlf", "crlf=auto", "crlf=input",
		"-text crlf", "text=auto crlf", "text=other -crlf", "binary"}
	for _, text := range attributes[:len(attributes):len(attributes)] {
		attributes = append(attributes, text+" eol=lf", text+" eol=crlf", text+" eol=other")
	}
	contents := []string{"", "a", "\n", "a\nb\n", "a\r\nb\r\n", "a\r\nb\n", "a\rb\n", "\r\r\n\n", "\n\r\n\r", "a\x00\n",
		"a\x01\n", strings.Repeat("a", 127) + "\x01\n", strings.Repeat("a", 128) + "\x01\n", strings.Repeat("a", 128) + "\x01\x7f\n",
		"a\n\x1a", "\x1a\n", "\b\t\f\x1b\n", "\xff\xfeA\x00\n\x00", "\xef\xbb\xbfT\xc3\xa4nk\n"}
	name := func(attribute, content int) string { return fmt.Sprintf("%d/%d.L5X", attribute, content) }
	var rules, questions strings.Builder
	for i, attribute := range attributes {
		fmt.Fprintf(&rules, "/%d/* %s\n", i, attribute)
	}
	writeComparisonFile(t, repo, ".gitattributes", rules.String())
	for i, content := range contents {
		writeComparisonFile(t, repo, fmt.Sprintf("contents/%d", i), content)
	}
	runGitCmd(t, repo, "-c", "core.autocrlf=false", "add", "contents")
	runGitCmd(t, repo, "commit", "-m", "Contents")
	for i := range contents {
		object := strings.TrimSpace(runGitOutput(t, repo, "rev-parse", fmt.Sprintf("HEAD:contents/%d", i)))
		for attribute := range attributes {
			fmt.Fprintf(&questions, "%s %s\n", object, name(attribute, i))
		}
	}

	g, converted := NewGitService().localReads(), 0
	for _, autocrlf := range []string{"", "true", "false", "input", "Yes", "0", "2"} {
		for _, eol := range []string{"", "lf", "crlf", "native", "other"} {
			for key, value := range map[string]string{"core.autocrlf": autocrlf, "core.eol": eol} {
				if g.runner.RunGit(repo, "config", "--unset", key); value != "" {
					runGitCmd(t, repo, "config", key, value)
				}
			}
			command := exec.Command("git", "cat-file", "--batch", "--filters")
			command.Dir, command.Stdin = repo, strings.NewReader(questions.String())
			answers, err := command.Output()
			if err != nil {
				t.Fatal(err)
			}
			_, config, err := g.comparisonConfig(t.Context(), repo)
			if err != nil {
				t.Fatal(err)
			}
			for _, content := range contents {
				for attribute := range attributes {
					// The size in the header is that of the saved object, so compare the bytes that follow.
					_, rest, _ := bytes.Cut(answers, []byte("\n"))
					rule, err := checkoutLineEndings(checkedAttributes(t, attributes[attribute]), config, runtime.GOOS == "windows")
					if err != nil {
						t.Fatal(err)
					}
					got := checkoutConversion{lineEndings: rule}.apply([]byte(content))
					if !bytes.HasPrefix(rest, append(bytes.Clone(got), '\n')) {
						t.Fatalf("core.autocrlf=%q core.eol=%q attributes %q: %q becomes %q, Git gives %q", autocrlf, eol, attributes[attribute], content, got, rest[:min(len(rest), len(got)+20)])
					}
					if string(got) != content {
						converted++
					}
					answers = rest[len(got)+1:]
				}
			}
			if len(answers) != 0 {
				t.Fatalf("Git gave %d more bytes", len(answers))
			}
		}
	}
	if converted == 0 {
		t.Fatal("no combination converted anything")
	}
}

// checkedAttributes gives the words that git check-attr prints for a rule.
func checkedAttributes(t *testing.T, rule string) map[string]string {
	t.Helper()
	result := map[string]string{"text": "unspecified", "crlf": "unspecified", "eol": "unspecified"}
	for _, attribute := range strings.Fields(strings.ReplaceAll(rule, "binary", "-diff -merge -text")) {
		name, value, assigned := strings.Cut(attribute, "=")
		switch {
		case assigned:
			result[name] = value
		case strings.HasPrefix(name, "-"):
			result[name[1:]] = "unset"
		default:
			result[name] = "set"
		}
	}
	return result
}
