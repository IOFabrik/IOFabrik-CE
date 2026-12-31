package services

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"

	"iofabrik/internal/gitread"
)

type comparisonReadMetadata struct {
	name    string
	present bool
	content []byte
	resolve func() (string, error)
}

// A private administrative directory closes the configuration used by reads
// that can otherwise launch conversion tools. It also holds a copy of the index.
// Objects remain at their actual Git-resolved location; refs and LFS queries use
// the original repo.
type comparisonReadView struct {
	directory    string
	repo         string
	gitDir       string
	commonDir    string
	index        string
	objects      string
	metadata     []comparisonReadMetadata
	closeOnce    sync.Once
	replacements comparisonReplacementState
}

// comparisonGitPaths returns the Git folder, the shared Git folder, the objects, the
// index, the local attributes, ignore rules and shallow boundaries, and the project
// folder. A bare repository has no project folder.
func (g *GitService) comparisonGitPaths(ctx context.Context, repo string, config map[string]string) ([]string, error) {
	if _, moved := config["core.worktree"]; !moved {
		paths, err := readDirectly(repo, func(saved *gitread.Repo) ([]string, error) {
			shared, information := saved.CommonDir, filepath.Join(saved.CommonDir, "info")
			return []string{saved.GitDir, shared, filepath.Join(shared, "objects"), filepath.Join(saved.GitDir, "index"),
				filepath.Join(information, "attributes"), filepath.Join(information, "exclude"), filepath.Join(shared, "shallow"), saved.WorkTree}, nil
		})
		if err == nil {
			return paths, nil
		}
	}
	resolved := g.comparisonGit(ctx, repo, "rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir", "--git-path", "objects", "--git-path", "index", "--git-path", "info/attributes", "--git-path", "info/exclude", "--git-path", "shallow", "--show-toplevel")
	paths := strings.Split(strings.TrimSuffix(resolved.Stdout, "\n"), "\n")
	// Git prints the other paths before it reports that a bare repository has no top level.
	if len(paths) != 8 && (resolved.Success || len(paths) != 7) {
		return nil, fmt.Errorf("project folders are unavailable")
	}
	for _, name := range paths {
		if !filepath.IsAbs(name) || strings.ContainsAny(name, "\r\n\x00") {
			return nil, fmt.Errorf("project folders are unavailable")
		}
	}
	return paths, nil
}

func (g *GitService) newComparisonReadView(ctx context.Context, repo string, values map[string]string) (*comparisonReadView, error) {
	unavailable := func() (*comparisonReadView, error) { return nil, fmt.Errorf("comparison read context is unavailable") }
	if ctx.Err() != nil {
		return unavailable()
	}
	replacements, err := g.comparisonReplacements(ctx, repo)
	if err != nil {
		return unavailable()
	}
	absolute, err := filepath.Abs(repo)
	if err != nil {
		return unavailable()
	}
	paths, err := g.comparisonGitPaths(ctx, repo, values)
	if err != nil {
		return unavailable()
	}
	if len(paths) == 8 {
		selected, e1 := os.Stat(absolute)
		working, e2 := os.Stat(paths[7])
		if e1 != nil || e2 != nil || !selected.IsDir() || !os.SameFile(selected, working) {
			return unavailable()
		}
	} else {
		bare := g.comparisonGit(ctx, repo, "rev-parse", "--is-bare-repository")
		if !bare.Success || strings.TrimSpace(bare.Stdout) != "true" {
			return unavailable()
		}
	}
	head, err := g.comparisonCommit(ctx, repo, "HEAD")
	headText := head + "\n"
	if err != nil {
		symbolic := g.comparisonGit(ctx, repo, "symbolic-ref", "-q", "HEAD")
		branch := strings.TrimSuffix(symbolic.Stdout, "\n")
		if !symbolic.Success || !strings.HasPrefix(branch, "refs/heads/") || strings.ContainsAny(branch, "\r\n\x00") {
			return unavailable()
		}
		exists := g.comparisonGit(ctx, repo, "show-ref", "--verify", "--quiet", branch)
		if exists.ExitCode != 1 {
			return unavailable()
		}
		headText = "ref: refs/heads/comparison-unborn\n"
	}
	configValues := map[string]string{}
	for key, value := range values {
		key = strings.ToLower(key)
		if before, ok := configValues[key]; ok && before != value {
			return unavailable()
		}
		configValues[key] = value
	}
	format := configValues["extensions.objectformat"]
	if format != "" && format != "sha1" && format != "sha256" {
		return unavailable()
	}
	if compatibility := configValues["extensions.compatobjectformat"]; compatibility != "" && compatibility != "sha1" && compatibility != "sha256" {
		return unavailable()
	}
	directory, err := os.MkdirTemp("", "iofabrik-git-read-")
	if err != nil {
		return unavailable()
	}
	view := &comparisonReadView{directory: directory, repo: absolute, gitDir: paths[0], commonDir: paths[1], objects: paths[2], index: filepath.Join(directory, "project-index"), replacements: replacements}
	complete := false
	defer func() {
		if !complete {
			view.close()
		}
	}()
	for _, name := range []string{"refs", "info"} {
		if err := os.Mkdir(filepath.Join(directory, name), 0700); err != nil {
			return unavailable()
		}
	}
	if err := os.WriteFile(filepath.Join(directory, "HEAD"), []byte(headText), 0600); err != nil {
		return unavailable()
	}
	if err := replacements.write(directory); err != nil {
		return unavailable()
	}
	if err := copyGitIndex(paths[3], view.index); err != nil {
		return unavailable()
	}
	var total int
	snapshot := func(resolve func() (string, error), target string, always bool) error {
		name, err := resolve()
		if err != nil {
			return err
		}
		content, present, err := readComparisonMetadata(ctx, name)
		if err != nil {
			return err
		}
		total += len(content)
		if total > maxComparisonMetadataBytes {
			return fmt.Errorf("comparison metadata exceeds size limit")
		}
		view.metadata = append(view.metadata, comparisonReadMetadata{name: name, present: present, content: content, resolve: resolve})
		if present || always {
			return os.WriteFile(filepath.Join(directory, target), content, 0600)
		}
		return nil
	}
	// Merge preparation must stop traversal at the same shallow boundaries.
	for i, target := range []string{"info/attributes", "info/exclude", "shallow"} {
		name := paths[4+i]
		if err := snapshot(func() (string, error) { return name, nil }, target, false); err != nil {
			return unavailable()
		}
	}
	for key, target := range map[string]string{"core.attributesfile": "global-attributes", "core.excludesfile": "global-excludes"} {
		value, explicit := configValues[key]
		resolve := func() (string, error) { return comparisonMetadataPath(absolute, key, value, explicit) }
		if err := snapshot(resolve, target, true); err != nil {
			return unavailable()
		}
		configValues[key] = filepath.Join(directory, target)
	}
	safe := map[string]bool{
		"core.usereplacerefs": true,
		"core.autocrlf":       true, "core.eol": true, "core.safecrlf": true, "core.ignorecase": true, "core.filemode": true, "core.symlinks": true, "core.precomposeunicode": true, "core.sparsecheckout": true, "core.sparsecheckoutcone": true, "core.checkroundtripencoding": true,
		"extensions.objectformat": true, "extensions.compatobjectformat": true,
		"diff.renames": true, "diff.renamelimit": true, "diff.algorithm": true, "status.renames": true, "status.renamelimit": true, "index.version": true, "index.sparse": true,
		"core.attributesfile": true, "core.excludesfile": true,
	}
	version := "0"
	if format != "" || configValues["extensions.compatobjectformat"] != "" {
		version = "1"
	}
	var config strings.Builder
	fmt.Fprintf(&config, "[core]\n\tbare = false\n\trepositoryformatversion = %s\n[diff]\n\tignoreSubmodules = all\n", version)
	keys := []string{}
	for key := range configValues {
		if safe[key] {
			keys = append(keys, key)
		}
	}
	sort.Strings(keys)
	for _, key := range keys {
		value := configValues[key]
		if strings.ContainsAny(value, "\r\n\x00") {
			return unavailable()
		}
		section, property, _ := strings.Cut(key, ".")
		quoted := strings.NewReplacer("\\", "\\\\", "\"", "\\\"", "\t", "\\t", "\b", "\\b").Replace(value)
		fmt.Fprintf(&config, "[%s]\n\t%s = \"%s\"\n", section, property, quoted)
	}
	if ctx.Err() != nil {
		return unavailable()
	}
	if err := os.WriteFile(filepath.Join(directory, "config"), []byte(config.String()), 0600); err != nil {
		return unavailable()
	}
	complete = true
	return view, nil
}

// A diff updates the index when only the time of a file changed, even without
// optional locks. In the project, that would look like a change by someone else.
// The copy keeps the time of the index: Git compares it with the time of each file
// to find changes made in the same second.
func copyGitIndex(from, to string) error {
	// Git can replace an index on Windows while it is open through os.Root.
	root, err := os.OpenRoot(filepath.Dir(from))
	if err != nil {
		return err
	}
	defer root.Close()
	index, err := root.Open(filepath.Base(from))
	if errors.Is(err, fs.ErrNotExist) {
		return nil // Nothing was added or saved yet.
	}
	if err != nil {
		return err
	}
	defer index.Close()
	info, err := index.Stat()
	if err != nil {
		return err
	}
	target, err := os.OpenFile(to, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	_, err = io.Copy(target, index)
	if closed := target.Close(); err == nil {
		err = closed
	}
	if err != nil {
		return err
	}
	return os.Chtimes(to, info.ModTime(), info.ModTime())
}

// Unspecified global attributes/ignore files use Git's XDG/HOME defaults.
// Explicit paths are resolved from the actual working directory, never the
// temporary administrative directory. Unsupported home-user expansion fails.
func comparisonMetadataPath(repo, key, value string, explicit bool) (string, error) {
	if !explicit {
		directory := os.Getenv("XDG_CONFIG_HOME")
		if directory == "" {
			home, err := comparisonReadHome()
			if err != nil {
				return "", err
			}
			directory = filepath.Join(home, ".config")
		}
		name := "attributes"
		if key == "core.excludesfile" {
			name = "ignore"
		}
		value = filepath.Join(directory, "git", name)
	} else if value == "" {
		return "", nil
	}
	if strings.ContainsAny(value, "\r\n\x00") {
		return "", fmt.Errorf("comparison metadata path is unavailable")
	}
	if value == "~" || strings.HasPrefix(value, "~/") || strings.HasPrefix(value, "~\\") {
		home, err := comparisonReadHome()
		if err != nil {
			return "", err
		}
		if value == "~" {
			value = home
		} else {
			value = filepath.Join(home, value[2:])
		}
	} else if strings.HasPrefix(value, "~") || strings.HasPrefix(value, "%(prefix)") {
		return "", fmt.Errorf("comparison metadata path is unavailable")
	}
	if !filepath.IsAbs(value) {
		if filepath.VolumeName(value) != "" {
			return "", fmt.Errorf("comparison metadata path is unavailable")
		}
		value = filepath.Join(repo, value)
	}
	return filepath.Clean(value), nil
}

func comparisonReadHome() (string, error) {
	if home := os.Getenv("HOME"); home != "" {
		return home, nil
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return "", fmt.Errorf("comparison home directory is unavailable")
	}
	return home, nil
}

func readComparisonMetadata(ctx context.Context, name string) ([]byte, bool, error) {
	unavailable := func() ([]byte, bool, error) { return nil, false, fmt.Errorf("comparison metadata is unavailable") }
	if ctx.Err() != nil {
		return unavailable()
	}
	if name == "" {
		return nil, false, nil
	}
	root, status := openPreviewProjectRoot(filepath.Dir(name))
	if root == nil {
		if status == ACDPreviewMissing {
			return nil, false, nil
		}
		return unavailable()
	}
	defer root.Close()
	base := filepath.Base(name)
	before, err := root.Lstat(base)
	if comparisonPathAbsent(err) {
		return nil, false, nil
	}
	if err != nil || !before.Mode().IsRegular() || previewSnapshotReparse(before) || before.Size() > maxComparisonMetadataBytes {
		return unavailable()
	}
	file, err := openObservedPreviewFile(root, base, before)
	if err != nil {
		return unavailable()
	}
	defer file.Close()
	content, err := io.ReadAll(io.LimitReader(previewContextReader{ctx: ctx, r: file}, maxComparisonMetadataBytes+1))
	if err != nil || ctx.Err() != nil || len(content) > maxComparisonMetadataBytes || int64(len(content)) != before.Size() {
		return unavailable()
	}
	after, err := file.Stat()
	if err != nil || !samePreviewEntry(before, after) {
		return unavailable()
	}
	after, err = root.Lstat(base)
	if err != nil || !samePreviewEntry(before, after) {
		return unavailable()
	}
	confirmed, status := openPreviewProjectRoot(filepath.Dir(name))
	if confirmed == nil || status != ACDPreviewVerified {
		return unavailable()
	}
	defer confirmed.Close()
	if !sameWorkingPreviewRoot(root, confirmed) || ctx.Err() != nil {
		return unavailable()
	}
	return content, true, nil
}

func (v *comparisonReadView) environment(env []string) []string {
	result := make([]string, 0, len(env)+7)
	for _, entry := range env {
		key, _, _ := strings.Cut(entry, "=")
		key = strings.ToUpper(key)
		if strings.HasPrefix(key, "GIT_CONFIG_") || key == "GIT_CONFIG" || key == "GIT_DIR" || key == "GIT_COMMON_DIR" || key == "GIT_WORK_TREE" || key == "GIT_INDEX_FILE" || key == "GIT_OBJECT_DIRECTORY" {
			continue
		}
		result = append(result, entry)
	}
	for key, value := range map[string]string{"GIT_DIR": v.directory, "GIT_WORK_TREE": v.repo, "GIT_INDEX_FILE": v.index, "GIT_OBJECT_DIRECTORY": v.objects, "GIT_CONFIG_GLOBAL": os.DevNull, "GIT_CONFIG_SYSTEM": os.DevNull, "GIT_CONFIG_NOSYSTEM": "1"} {
		result = append(result, key+"="+value)
	}
	return v.replacements.environment(result)
}

func (v *comparisonReadView) close() {
	if v != nil {
		v.closeOnce.Do(func() { _ = os.RemoveAll(v.directory) })
	}
}

func (v *comparisonReadView) sameMetadata(ctx context.Context) bool {
	if v == nil || ctx.Err() != nil {
		return false
	}
	var total int
	for _, before := range v.metadata {
		name, err := before.resolve()
		if err != nil || name != before.name {
			return false
		}
		content, present, err := readComparisonMetadata(ctx, name)
		total += len(content)
		if err != nil || total > maxComparisonMetadataBytes || present != before.present || !bytes.Equal(content, before.content) {
			return false
		}
	}
	return ctx.Err() == nil
}
