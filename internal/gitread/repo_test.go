package gitread

import (
	"bytes"
	"compress/zlib"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

const testLimit = 10_000_000

func git(t *testing.T, directory string, args ...string) string {
	t.Helper()
	command := exec.Command("git", args...)
	command.Dir = directory
	command.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL="+os.DevNull, "GIT_CONFIG_NOSYSTEM=1",
		"GIT_AUTHOR_NAME=Test", "GIT_AUTHOR_EMAIL=test@example.invalid", "GIT_COMMITTER_NAME=Test", "GIT_COMMITTER_EMAIL=test@example.invalid")
	var problem bytes.Buffer
	command.Stderr = &problem
	output, err := command.Output()
	if err != nil {
		t.Fatalf("git %s: %v\n%s", strings.Join(args, " "), err, problem.String())
	}
	return string(output)
}

func write(t *testing.T, repo, name, contents string) {
	t.Helper()
	file := filepath.Join(repo, filepath.FromSlash(name))
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte(contents), 0o644); err != nil {
		t.Fatal(err)
	}
}

func commit(t *testing.T, repo, message string) {
	t.Helper()
	git(t, repo, "add", "-A")
	git(t, repo, "commit", "-q", "-m", message)
}

// The large file changes a little in each version, so that a pack stores it as
// a chain of deltas with copies of more than 64 KiB.
func project(t *testing.T, options ...string) string {
	t.Helper()
	repo := filepath.Join(t.TempDir(), "project")
	git(t, "", append(append([]string{"init", "-q", "-b", "main"}, options...), repo)...)
	git(t, repo, "config", "core.autocrlf", "false")
	var lines []string
	for i := range 20_000 {
		lines = append(lines, fmt.Sprintf("rung %d %x", i, i*7919))
	}
	for version := range 6 {
		lines[version*3000] = fmt.Sprintf("changed in version %d", version)
		write(t, repo, "Large.L5X", strings.Join(lines, "\n"))
		write(t, repo, "Line 1/Tänk/Pump.L5X", fmt.Sprintf("version %d\r\n", version))
		write(t, repo, "empty.txt", "")
		commit(t, repo, fmt.Sprint("Version ", version))
	}
	return repo
}

func open(t *testing.T, repo string) *Repo {
	t.Helper()
	saved, err := Open(repo, testLimit)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(saved.Close)
	return saved
}

func TestAgreesWithGit(t *testing.T) {
	packed := func(t *testing.T) string {
		repo := project(t)
		git(t, repo, "gc", "-q", "--aggressive", "--prune=now")
		return repo
	}
	beside := func(repo string) string { return filepath.Join(filepath.Dir(repo), "other") }
	layouts := map[string]func(*testing.T) string{
		"loose objects": func(t *testing.T) string { return project(t) },
		"pack":          packed,
		"pack with named delta bases": func(t *testing.T) string {
			repo := project(t)
			git(t, repo, "-c", "repack.useDeltaBaseOffset=false", "repack", "-q", "-a", "-d", "-f")
			return repo
		},
		"pack with 8-byte offsets": func(t *testing.T) string {
			repo := packed(t)
			packs, err := filepath.Glob(filepath.Join(repo, ".git", "objects", "pack", "*.pack"))
			if err != nil || len(packs) != 1 {
				t.Fatal(packs, err)
			}
			index := strings.TrimSuffix(packs[0], ".pack") + ".idx"
			if err := os.Remove(index); err != nil {
				t.Fatal(err)
			}
			git(t, repo, "index-pack", "--index-version=2,0x40", "-o", index, packs[0])
			return repo
		},
		"multi-pack index and commit graph": func(t *testing.T) string {
			repo := packed(t)
			git(t, repo, "multi-pack-index", "write")
			git(t, repo, "commit-graph", "write", "--reachable")
			return repo
		},
		"new version after packing": func(t *testing.T) string {
			repo := packed(t)
			write(t, repo, "Line 1/Tänk/Pump.L5X", "newest\n")
			commit(t, repo, "Newest")
			return repo
		},
		"detached HEAD": func(t *testing.T) string {
			repo := packed(t)
			git(t, repo, "checkout", "-q", "HEAD~2")
			return repo
		},
		"branch in folders": func(t *testing.T) string {
			repo := packed(t)
			git(t, repo, "checkout", "-q", "-b", "feat/line-1/pump")
			return repo
		},
		"linked worktree": func(t *testing.T) string {
			repo := packed(t)
			git(t, repo, "worktree", "add", "-q", "-b", "linked", beside(repo), "HEAD~1")
			return beside(repo)
		},
		"borrowed objects": func(t *testing.T) string {
			repo := packed(t)
			git(t, "", "clone", "-q", "--shared", repo, beside(repo))
			return beside(repo)
		},
		"shallow clone": func(t *testing.T) string {
			repo := packed(t)
			git(t, "", "clone", "-q", "--depth", "1", "file://"+filepath.ToSlash(repo), beside(repo))
			return beside(repo)
		},
		"linked parent folder": func(t *testing.T) string {
			repo := packed(t)
			link := filepath.Join(t.TempDir(), "link")
			if err := os.Symlink(filepath.Dir(repo), link); err != nil {
				t.Skip("links are unavailable:", err)
			}
			return filepath.Join(link, filepath.Base(repo))
		},
		"separate Git folder": func(t *testing.T) string {
			repo := packed(t)
			git(t, repo, "init", "-q", "--separate-git-dir", beside(repo))
			return repo
		},
	}
	for name, prepare := range layouts {
		t.Run(name, func(t *testing.T) {
			repo := prepare(t)
			saved := open(t, repo)
			folders := strings.Join([]string{saved.WorkTree, saved.GitDir, saved.CommonDir}, "\n")
			if want := git(t, repo, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir"); filepath.ToSlash(folders)+"\n" != want {
				t.Fatalf("the folders are\n%s\nGit says\n%s", folders, want)
			}
			head, err := saved.Head()
			if want := strings.TrimSpace(git(t, repo, "rev-parse", "HEAD")); err != nil || head != want {
				t.Fatalf("HEAD is %q, %v. Git says %q", head, err, want)
			}
			branch, err := saved.Branch()
			if want := strings.TrimSpace(git(t, repo, "rev-parse", "--symbolic-full-name", "HEAD")); err != nil || branch != want && (branch != "" || want != "HEAD") {
				t.Fatalf("the branch is %q, %v. Git says %q", branch, err, want)
			}
			// A pack keeps the newest contents whole and stores older ones as deltas.
			for _, version := range strings.Fields(git(t, repo, "rev-list", "HEAD")) {
				agreesInVersion(t, saved, repo, version)
			}
		})
	}
}

func agreesInVersion(t *testing.T, saved *Repo, repo, version string) {
	t.Helper()
	read, err := saved.Commit(version)
	want := "tree " + read.Tree + "\n"
	if read.Parent != "" {
		want += "parent " + read.Parent + "\n"
	}
	if text := git(t, repo, "cat-file", "-p", version); err != nil || !strings.HasPrefix(text, want+"author ") {
		t.Fatalf("read %+v, %v from\n%s", read, err, text)
	}
	files := strings.Split(strings.TrimSuffix(git(t, repo, "ls-tree", "-r", "-z", version), "\x00"), "\x00")
	if len(files) != 3 {
		t.Fatalf("test project has %d files", len(files))
	}
	for _, record := range files {
		header, path, _ := strings.Cut(record, "\t")
		mode, object, err := saved.File(version, path)
		if err != nil || mode+" blob "+object != header {
			t.Fatalf("%s is %s %s, %v. Git says %s", path, mode, object, err, header)
		}
		data, err := saved.Blob(object)
		if err != nil || string(data) != git(t, repo, "cat-file", "blob", object) {
			t.Fatalf("%s has other contents than in Git: %v", path, err)
		}
	}
}

func TestLeavesTheRestToGit(t *testing.T) {
	read := func(repo, path string) ([]byte, error) {
		saved, err := Open(repo, testLimit)
		if err != nil {
			return nil, err
		}
		defer saved.Close()
		head, err := saved.Head()
		if err != nil {
			return nil, err
		}
		_, object, err := saved.File(head, path)
		if err != nil {
			return nil, err
		}
		return saved.Blob(object)
	}
	cases := map[string]func(*testing.T) (repo, path string){
		"no repository": func(t *testing.T) (string, string) { return t.TempDir(), "Large.L5X" },
		"no version yet": func(t *testing.T) (string, string) {
			repo := t.TempDir()
			git(t, repo, "init", "-q", "-b", "main")
			return repo, "Large.L5X"
		},
		"reftable": func(t *testing.T) (string, string) { return project(t, "--ref-format=reftable"), "Large.L5X" },
		"SHA-256":  func(t *testing.T) (string, string) { return project(t, "--object-format=sha256"), "Large.L5X" },
		"replacement": func(t *testing.T) (string, string) {
			repo := project(t)
			git(t, repo, "replace", "HEAD", "HEAD~1")
			return repo, "Large.L5X"
		},
		"packed replacement": func(t *testing.T) (string, string) {
			repo := project(t)
			git(t, repo, "replace", "HEAD", "HEAD~1")
			git(t, repo, "pack-refs", "--all")
			return repo, "Large.L5X"
		},
		"contents that were not downloaded": func(t *testing.T) (string, string) {
			repo := project(t)
			git(t, repo, "config", "uploadpack.allowFilter", "true")
			partial := filepath.Join(filepath.Dir(repo), "partial")
			git(t, "", "clone", "-q", "--no-checkout", "--filter=blob:none", "file://"+filepath.ToSlash(repo), partial)
			return partial, "Large.L5X"
		},
		"other contents under the same name": func(t *testing.T) (string, string) {
			repo := project(t)
			object := strings.TrimSpace(git(t, repo, "rev-parse", "HEAD:Large.L5X"))
			var other bytes.Buffer
			deflated := zlib.NewWriter(&other)
			fmt.Fprint(deflated, "blob 6\x00other\n")
			deflated.Close()
			replaceFile(t, filepath.Join(repo, ".git", "objects", object[:2], object[2:]), other.Bytes())
			return repo, "Large.L5X"
		},
		"absent file":    func(t *testing.T) (string, string) { return project(t), "Other.L5X" },
		"file as folder": func(t *testing.T) (string, string) { return project(t), "Large.L5X/Other.L5X" },
		"folder":         func(t *testing.T) (string, string) { return project(t), "Line 1" },
		"other case":     func(t *testing.T) (string, string) { return project(t), "large.l5x" },
		"link":           func(t *testing.T) (string, string) { return withEntry(t, "120000"), "Entry" },
		"nested project": func(t *testing.T) (string, string) { return withEntry(t, "160000"), "Entry" },
		"redirected data": func(t *testing.T) (string, string) {
			repo := project(t)
			t.Setenv("GIT_OBJECT_DIRECTORY", t.TempDir())
			return repo, "Large.L5X"
		},
	}
	for name, prepare := range cases {
		t.Run(name, func(t *testing.T) {
			repo, path := prepare(t)
			if data, err := read(repo, path); !errors.Is(err, ErrAskGit) || data != nil {
				t.Fatalf("got %d bytes, %v", len(data), err)
			}
		})
	}
	t.Run("larger than the limit", func(t *testing.T) {
		for _, packed := range []bool{false, true} {
			repo := project(t)
			if packed {
				git(t, repo, "gc", "-q")
			}
			saved, err := Open(repo, 100_000)
			if err != nil {
				t.Fatal(err)
			}
			defer saved.Close()
			head, _ := saved.Head()
			_, object, err := saved.File(head, "Large.L5X")
			if err != nil {
				t.Fatal(err)
			}
			if data, err := saved.Blob(object); !errors.Is(err, ErrAskGit) || data != nil {
				t.Fatalf("got %d bytes, %v", len(data), err)
			}
		}
	})
}

func withEntry(t *testing.T, mode string) string {
	t.Helper()
	repo := project(t)
	object := strings.TrimSpace(git(t, repo, "rev-parse", map[string]string{"120000": "HEAD:empty.txt", "160000": "HEAD"}[mode]))
	git(t, repo, "update-index", "--add", "--cacheinfo", mode+","+object+",Entry")
	git(t, repo, "commit", "-q", "-m", "Entry")
	return repo
}

func replaceFile(t *testing.T, name string, data []byte) {
	t.Helper()
	if err := os.Remove(name); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(name, data, 0o644); err != nil {
		t.Fatal(err)
	}
}

// Change each byte of a small pack and its index in turn. The reader must return
// the saved contents or leave the object to Git, and must never stop the app.
func TestDamageNeverGivesOtherContents(t *testing.T) {
	repo := t.TempDir()
	git(t, repo, "init", "-q", "-b", "main")
	for version := range 3 {
		write(t, repo, "Tank.L5X", strings.Repeat("rung\n", 40)+fmt.Sprint(version))
		commit(t, repo, fmt.Sprint(version))
	}
	// The first version is stored as a delta of the last one.
	first, want := strings.TrimSpace(git(t, repo, "rev-parse", "HEAD~2")), strings.Repeat("rung\n", 40)+"0"
	git(t, repo, "gc", "-q", "--aggressive", "--prune=now")
	names, err := filepath.Glob(filepath.Join(repo, ".git", "objects", "pack", "pack-*"))
	if err != nil {
		t.Fatal(err)
	}
	proven, left := 0, 0
	for _, name := range names {
		if !strings.HasSuffix(name, ".pack") && !strings.HasSuffix(name, ".idx") {
			continue
		}
		intact, err := os.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		for at := range intact {
			damaged := bytes.Clone(intact)
			damaged[at] ^= 0xff
			replaceFile(t, name, damaged)
			saved, err := Open(repo, testLimit)
			if err != nil {
				t.Fatal(err)
			}
			_, object, err := saved.File(first, "Tank.L5X")
			var data []byte
			if err == nil {
				data, err = saved.Blob(object)
			}
			saved.Close()
			switch {
			case err == nil && string(data) == want:
				proven++
			case errors.Is(err, ErrAskGit) && data == nil:
				left++
			default:
				t.Fatalf("byte %d of %s: %q, %v", at, filepath.Ext(name), data, err)
			}
		}
		replaceFile(t, name, intact)
	}
	if proven == 0 || left == 0 {
		t.Fatalf("%d reads were proven and %d were left to Git", proven, left)
	}
}

func TestReadsAnIntactCopyOfADamagedObject(t *testing.T) {
	repo := project(t)
	object := strings.TrimSpace(git(t, repo, "rev-parse", "HEAD:Large.L5X"))
	want := git(t, repo, "cat-file", "blob", object)
	git(t, repo, "repack", "-q", "-a") // Keeps the loose objects.
	replaceFile(t, filepath.Join(repo, ".git", "objects", object[:2], object[2:]), []byte("damaged"))
	if data, err := open(t, repo).Blob(object); err != nil || string(data) != want {
		t.Fatalf("the packed copy was not used: %v", err)
	}
}

func TestRefusesMalformedDeltas(t *testing.T) {
	base := []byte("0123456789")
	repo := &Repo{limit: 100}
	if data, err := repo.applyDelta(base, []byte("\x0a\x07\x91\x02\x03\x04tail")); err != nil || string(data) != "234tail" {
		t.Fatalf("a valid delta gives %q, %v", data, err)
	}
	for name, delta := range map[string]string{
		"nothing":                  "",
		"other base size":          "\x0b\x07\x91\x02\x03\x04tail",
		"no result size":           "\x0a",
		"result above the limit":   "\x0a\x65\x91\x02\x03",
		"reserved instruction":     "\x0a\x01\x00",
		"copy after the base":      "\x0a\x03\x91\x08\x03",
		"copy longer than result":  "\x0a\x02\x91\x02\x03",
		"copy without its length":  "\x0a\x03\x91\x02",
		"insert without its bytes": "\x0a\x04\x04ab",
		"result that is too short": "\x0a\x08\x91\x02\x03\x04tail",
	} {
		if data, err := repo.applyDelta(base, []byte(delta)); err == nil {
			t.Errorf("%s: accepted as %q", name, data)
		}
	}
}
