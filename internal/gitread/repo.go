// Package gitread reads saved versions from Git's own files, without starting Git.
//
// Git names an object after the hash of its contents. Every object is checked
// against its name, so a damaged or misread object is never returned. Whatever
// this package does not support or cannot prove gives ErrAskGit, and the caller
// asks Git instead. The package never writes.
package gitread

import (
	"bytes"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// ErrAskGit means that only Git can answer. It says nothing about the project.
var ErrAskGit = errors.New("git must answer")

func askGit(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrAskGit, fmt.Sprintf(format, args...))
}

// These variables move or replace the files of a repository.
var redirections = []string{"GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES",
	"GIT_NAMESPACE", "GIT_REPLACE_REF_BASE", "GIT_NO_REPLACE_OBJECTS"}

// Repo is the state of one repository for one short read. Close it soon: an open
// pack file cannot be removed on Windows.
//
// The folders are real paths, without links, as Git reports them.
type Repo struct {
	WorkTree  string
	GitDir    string // Belongs to this working folder.
	CommonDir string // Shared by all linked working folders.

	head    string // "ref: refs/heads/..." or an object name.
	limit   int64
	objects []string
	packs   []*pack
	listed  bool
}

// Open finds the repository of a working folder. Larger objects than limit are left to Git.
func Open(worktree string, limit int64) (*Repo, error) {
	for _, name := range redirections {
		if _, present := os.LookupEnv(name); present {
			return nil, askGit("%s is set", name)
		}
	}
	worktree, err := realPath(worktree)
	if err != nil {
		return nil, err
	}
	directory := filepath.Join(worktree, ".git")
	info, err := os.Lstat(directory)
	if err != nil {
		return nil, askGit("no .git in the working folder")
	}
	if !info.IsDir() {
		data, err := os.ReadFile(directory)
		target, ok := strings.CutPrefix(strings.TrimSpace(string(data)), "gitdir: ")
		if err != nil || !ok {
			return nil, askGit("unreadable .git file")
		}
		if directory, err = realPath(resolve(worktree, target)); err != nil {
			return nil, err
		}
	}
	repo := &Repo{WorkTree: worktree, GitDir: directory, CommonDir: directory, limit: limit}
	if data, err := os.ReadFile(filepath.Join(directory, "commondir")); err == nil {
		if repo.CommonDir, err = realPath(resolve(directory, strings.TrimSpace(string(data)))); err != nil {
			return nil, err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, askGit("unreadable commondir")
	}
	data, err := os.ReadFile(filepath.Join(directory, "HEAD"))
	if err != nil {
		return nil, askGit("unreadable HEAD")
	}
	repo.head = strings.TrimSpace(string(data))
	// A reftable repository keeps its refs, also the replacements, in another format.
	if _, err := os.Lstat(filepath.Join(repo.CommonDir, "reftable")); !errors.Is(err, os.ErrNotExist) {
		return nil, askGit("reftable")
	}
	if err := repo.withoutReplacements(); err != nil {
		return nil, err
	}
	repo.objects = []string{filepath.Join(repo.CommonDir, "objects")}
	return repo, nil
}

func realPath(name string) (string, error) {
	absolute, err := filepath.Abs(name)
	if err == nil {
		absolute, err = filepath.EvalSymlinks(absolute)
	}
	if err != nil {
		return "", askGit("no such folder")
	}
	return absolute, nil
}

func resolve(base, name string) string {
	name = filepath.FromSlash(name)
	if !filepath.IsAbs(name) {
		name = filepath.Join(base, name)
	}
	return filepath.Clean(name)
}

// A replacement gives an object other contents than its name says.
func (r *Repo) withoutReplacements() error {
	entries, err := os.ReadDir(filepath.Join(r.CommonDir, "refs", "replace"))
	if len(entries) > 0 || err != nil && !errors.Is(err, os.ErrNotExist) {
		return askGit("replacement refs")
	}
	packed, err := os.ReadFile(filepath.Join(r.CommonDir, "packed-refs"))
	if bytes.Contains(packed, []byte(" refs/replace/")) || err != nil && !errors.Is(err, os.ErrNotExist) {
		return askGit("replacement refs")
	}
	return nil
}

// Close releases the pack files.
func (r *Repo) Close() {
	for _, pack := range r.packs {
		pack.close()
	}
	r.packs = nil
}

// Branch returns the full ref name of the current branch, or "" for a detached HEAD.
func (r *Repo) Branch() (string, error) {
	name, symbolic := strings.CutPrefix(r.head, "ref: ")
	if !symbolic {
		if _, err := objectName(r.head); err != nil {
			return "", err
		}
		return "", nil
	}
	if !strings.HasPrefix(name, "refs/heads/") || !filepath.IsLocal(filepath.FromSlash(name)) {
		return "", askGit("unusual branch")
	}
	return name, nil
}

// Head returns the name of the current commit.
func (r *Repo) Head() (string, error) {
	branch, err := r.Branch()
	if err != nil || branch == "" {
		return r.head, err
	}
	// Git writes packed-refs before it removes the loose file, so this order finds the branch.
	data, err := os.ReadFile(filepath.Join(r.CommonDir, filepath.FromSlash(branch)))
	if err == nil {
		name := strings.TrimSpace(string(data))
		_, err := objectName(name)
		return name, err
	}
	packed, err := os.ReadFile(filepath.Join(r.CommonDir, "packed-refs"))
	if err != nil {
		return "", askGit("branch without a version")
	}
	for line := range strings.Lines(string(packed)) {
		if name, ref, ok := strings.Cut(strings.TrimSpace(line), " "); ok && ref == branch {
			_, err := objectName(name)
			return name, err
		}
	}
	return "", askGit("branch without a version")
}

// objectName accepts only the full SHA-1 form that Git prints.
func objectName(name string) ([]byte, error) {
	id, err := hex.DecodeString(name)
	if err != nil || len(id) != 20 || hex.EncodeToString(id) != name {
		return nil, askGit("no SHA-1 object name")
	}
	return id, nil
}

// Commit is the part of a commit that a comparison needs.
type Commit struct {
	Tree   string
	Parent string // The first parent, or "" for the first version of a project.
}

// Commit reads a commit by its full name.
func (r *Repo) Commit(name string) (Commit, error) {
	data, err := r.object(name, "commit")
	if err != nil {
		return Commit{}, err
	}
	var commit Commit
	header, _, _ := bytes.Cut(data, []byte("\n\n"))
	for i, line := range strings.Split(string(header), "\n") {
		key, value, _ := strings.Cut(line, " ")
		switch {
		case i == 0 && key == "tree":
			commit.Tree = value
		case i == 1 && key == "parent":
			commit.Parent = value
		}
	}
	if _, err := objectName(commit.Tree); err != nil {
		return Commit{}, err
	}
	if commit.Parent != "" {
		_, err = objectName(commit.Parent)
	}
	return commit, err
}

// File finds a regular file in a commit and returns its mode and object name.
// Folders, links, nested projects and absent files are left to Git.
func (r *Repo) File(commit, path string) (mode, name string, err error) {
	saved, err := r.Commit(commit)
	if err != nil {
		return "", "", err
	}
	mode, name = "40000", saved.Tree
	for part := range strings.SplitSeq(path, "/") {
		if mode != "40000" {
			return "", "", askGit("no such folder")
		}
		tree, err := r.object(name, "tree")
		if err != nil {
			return "", "", err
		}
		if mode, name, err = treeEntry(tree, part); err != nil {
			return "", "", err
		}
	}
	if mode != "100644" && mode != "100755" {
		return "", "", askGit("no regular file")
	}
	return mode, name, nil
}

// A tree is a list of "<mode> <name>\0<20 bytes>" records.
func treeEntry(tree []byte, want string) (mode, name string, err error) {
	for len(tree) > 0 {
		header, rest, ok := bytes.Cut(tree, []byte{0})
		mode, entry, named := strings.Cut(string(header), " ")
		if !ok || !named || len(rest) < 20 {
			return "", "", askGit("unreadable folder")
		}
		if entry == want {
			return mode, hex.EncodeToString(rest[:20]), nil
		}
		tree = rest[20:]
	}
	return "", "", askGit("no such file")
}

// Blob reads the saved contents of a file, before any conversion for the working folder.
func (r *Repo) Blob(name string) ([]byte, error) { return r.object(name, "blob") }
