package services

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestDiscardFileChangesOnlyTheChosenFile(t *testing.T) {
	for _, test := range []struct{ name, chosen, other string }{
		{"brackets", "Line [1]/a[1].txt", "Line 1/a1.txt"},
		{"star", "a*.txt", "ab.txt"},
		{"question mark", "a?.txt", "ab.txt"},
		{"pathspec keyword", ":(top)a.txt", "a.txt"},
		{"exclusion", ":!a.txt", "a.txt"},
	} {
		t.Run(test.name, func(t *testing.T) {
			if runtime.GOOS == "windows" && test.name != "brackets" {
				t.Skip("Windows does not allow this file name")
			}
			for state, change := range map[string]func(*discardProject){
				"changed": func(p *discardProject) { p.write(test.chosen, "new") },
				"staged": func(p *discardProject) {
					p.write(test.chosen, "new")
					p.git("add", "-A")
				},
				"staged and changed again": func(p *discardProject) {
					p.write(test.chosen, "new")
					p.git("add", "-A")
					p.write(test.chosen, "newer")
				},
				"deleted": func(p *discardProject) { p.remove(test.chosen) },
				"deletion staged": func(p *discardProject) {
					p.remove(test.chosen)
					p.git("add", "-A")
				},
			} {
				t.Run(state, func(t *testing.T) {
					p := newDiscardProject(t)
					p.write(test.chosen, "saved")
					p.write(test.other, "saved")
					p.git("add", "-A")
					p.git("commit", "-qm", "save")
					p.write(test.other, "unsaved work")
					change(p)
					otherBefore := p.git("--literal-pathspecs", "status", "--porcelain", "-z", "--", test.other)
					p.discard(test.chosen)
					p.expect(test.chosen, "saved")
					p.expect(test.other, "unsaved work")
					if now := p.git("status", "--porcelain", "-z"); now != otherBefore {
						t.Errorf("status is %q, want %q", now, otherBefore)
					}
				})
			}
		})
	}
}

func TestDiscardFileRemovesANewFile(t *testing.T) {
	for state, change := range map[string]func(*discardProject){
		"not staged": func(*discardProject) {},
		"staged":     func(p *discardProject) { p.git("add", "-A") },
		"staged and changed again": func(p *discardProject) {
			p.git("add", "-A")
			p.write("new [1].txt", "newer")
		},
		"staged and deleted": func(p *discardProject) {
			p.git("add", "-A")
			p.remove("new [1].txt")
		},
		"renamed": func(p *discardProject) {
			p.git("mv", "saved.txt", "moved.txt")
			p.git("add", "-A")
			p.discard("moved.txt")
			p.discard("saved.txt")
			p.expect("saved.txt", "saved")
		},
	} {
		t.Run(state, func(t *testing.T) {
			p := newDiscardProject(t)
			p.write("saved.txt", "saved")
			p.git("add", "-A")
			p.git("commit", "-qm", "save")
			p.write("new [1].txt", "new")
			p.write("new 1.txt", "keep")
			change(p)
			p.discard("new [1].txt")
			p.expect("new [1].txt", "")
			p.expect("new 1.txt", "keep")
		})
	}
	t.Run("project without a saved version", func(t *testing.T) {
		p := newDiscardProject(t)
		p.write("staged.txt", "new")
		p.git("add", "-A")
		p.write("other.txt", "keep")
		p.discard("staged.txt")
		p.expect("staged.txt", "")
		p.expect("other.txt", "keep")
	})
}

func TestDiscardReportsFilesThatRemain(t *testing.T) {
	if runtime.GOOS == "windows" || os.Getuid() == 0 {
		t.Skip("needs a folder that refuses changes")
	}
	p := newDiscardProject(t)
	p.write("saved.txt", "saved")
	p.git("add", "-A")
	p.git("commit", "-qm", "save")
	p.write("saved.txt", "changed")
	p.write("locked/new.txt", "new")
	folder := filepath.Join(p.root, "locked")
	if err := os.Chmod(folder, 0o555); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(folder, 0o755) })
	service := NewGitService()
	for name, result := range map[string]OperationResult{
		"one file":  service.DiscardFile(p.root, "locked/new.txt", true),
		"all files": service.ResetHardHead(p.root, true),
	} {
		if result.Success || !strings.Contains(result.Error, "other programs") || strings.Contains(result.Error, "denied") {
			t.Errorf("%s: %+v", name, result)
		}
	}
	p.expect("saved.txt", "saved")
	p.expect("locked/new.txt", "new")
}

func TestTextAboutBinaryFilesStaysText(t *testing.T) {
	p := newDiscardProject(t)
	text := "Binary files a/x and b/x differ\nGIT binary patch\n"
	p.write("notes.txt", text)
	p.write("picture.bin", "\x00\x01")
	p.git("add", "-A")
	p.git("commit", "-qm", "one")
	p.git("branch", "before")
	p.write("notes.txt", text+"more\n")
	p.write("picture.bin", "\x00\x02")
	service := NewGitService()
	check := func(kind string, notes, picture RawDiffResult) {
		t.Helper()
		if notes.HasError || notes.Binary || !strings.Contains(notes.RawDiff, "\n+more") {
			t.Errorf("%s: text is not shown: %+v", kind, notes)
		}
		if picture.HasError || !picture.Binary || picture.RawDiff != "" {
			t.Errorf("%s: binary file: %+v", kind, picture)
		}
	}
	check("unsaved", service.DiffWorkingRaw(p.root, "notes.txt"), service.DiffWorkingRaw(p.root, "picture.bin"))
	p.git("commit", "-qam", "two")
	head := strings.TrimSpace(p.git("rev-parse", "HEAD"))
	branch := strings.TrimSpace(p.git("branch", "--show-current"))
	check("saved", service.DiffCommitFileRaw(p.root, head, "notes.txt"), service.DiffCommitFileRaw(p.root, head, "picture.bin"))
	check("branches", service.DiffMergeReviewFileRaw(p.root, "before", branch, "notes.txt"), service.DiffMergeReviewFileRaw(p.root, "before", branch, "picture.bin"))
}

type discardProject struct {
	*testing.T
	root string
}

func newDiscardProject(t *testing.T) *discardProject {
	t.Helper()
	p := &discardProject{t, t.TempDir()}
	p.git("init", "-q")
	p.git("config", "user.name", "Test")
	p.git("config", "user.email", "test@example.com")
	return p
}

func (p *discardProject) git(args ...string) string {
	p.Helper()
	result := NewCommandRunner().RunGit(p.root, args...)
	if !result.Success {
		p.Fatalf("git %v: %s", args, result.Stderr)
	}
	return result.Stdout
}

func (p *discardProject) write(name, content string) {
	p.Helper()
	path := filepath.Join(p.root, filepath.FromSlash(name))
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		p.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		p.Fatal(err)
	}
}

func (p *discardProject) remove(name string) {
	p.Helper()
	if err := os.Remove(filepath.Join(p.root, filepath.FromSlash(name))); err != nil {
		p.Fatal(err)
	}
}

func (p *discardProject) discard(name string) {
	p.Helper()
	if result := NewGitService().DiscardFile(p.root, name, true); !result.Success {
		p.Fatalf("discard %q: %s", name, result.Error)
	}
}

// expect checks the contents of a file. An empty text means that the file is gone.
func (p *discardProject) expect(name, content string) {
	p.Helper()
	data, err := os.ReadFile(filepath.Join(p.root, filepath.FromSlash(name)))
	if string(data) != content || (err == nil) == (content == "") {
		p.Errorf("%q contains %q (%v), want %q", name, data, err, content)
	}
}
