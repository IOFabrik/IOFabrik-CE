package services

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"iofabrik/internal/acdpair"
	"iofabrik/internal/ldsdkprotocol"
)

// ACDBuild is the result of building one project's ACD.
type ACDBuild struct {
	OperationResult
	// Differences names merged files that the new ACD does not match.
	Differences []string `json:"differences"`
	// Unchecked names content that could not be compared. The engineer checks
	// it in Studio 5000.
	Unchecked []string `json:"unchecked"`
}

// A built ACD waits in app storage until the engineer confirms it, also after
// the app restarts. Its folder depends on the exact files it was built from, so
// a changed branch or choice can never select it.
const (
	builtRecord    = "build.json"
	builtRetention = 7 * 24 * time.Hour
)

func builtDirectory(runner *CommandRunner, repo, tree, project string) (string, error) {
	common, err := gitCommonDirPath(runner, repo)
	state := previewStateDirectory()
	if err != nil || !filepath.IsAbs(state) {
		return "", errors.New("built ACD storage is unavailable")
	}
	key := sha256.Sum256([]byte(normalizeRepositoryKey(common) + "\x00" + tree + "\x00" + project))
	return filepath.Join(state, "rebuilt", fmt.Sprintf("%x", key)), nil
}

// readBuiltACD returns the unchecked content of a kept build. A missing or
// damaged build is an error, so it is built again and never opened or saved.
func readBuiltACD(dir string) ([]string, error) {
	data, err := previewReadLimited(filepath.Join(dir, builtRecord), acdpair.MaxManifestBytes)
	if err != nil {
		return nil, err
	}
	unchecked := []string{}
	if err := json.Unmarshal(data, &unchecked); err != nil {
		return nil, err
	}
	output := filepath.Join(dir, "output")
	if data, err = previewReadLimited(filepath.Join(output, acdpair.ManifestName), acdpair.MaxManifestBytes); err != nil {
		return nil, err
	}
	var manifest acdpair.Manifest
	if err := acdpair.Decode(data, &manifest); err != nil {
		return nil, err
	}
	if err := ldsdkprotocol.ValidateArtifacts(output, manifest); err != nil {
		return nil, err
	}
	hash, err := previewHashFile(filepath.Join(dir, ldsdkprotocol.RebuiltACD))
	if err == nil && hash != manifest.Source.SHA256 {
		err = errors.New("built ACD does not match its preview")
	}
	return unchecked, err
}

// BuildACD builds the ACD of one project from the files in a tree, and keeps it
// in app storage. It changes no project files. The same tree returns the ACD
// that is already built.
func (s *PreviewGenerationService) BuildACD(repoPath, tree, project, operationID string) ACDBuild {
	fail := func(message string, err error) ACDBuild {
		return ACDBuild{OperationResult: sdkFailure("BuildACD", message, err)}
	}
	done, refused, err := s.startSDKRequest(operationID, rebuildTask)
	if refused != "" {
		return fail(refused, err)
	}
	defer done()
	const unreadable = "The merged project files are unavailable. Refresh the review, then select Rebuild ACD again."
	if !acdpair.SafeSourcePath(project) || localMergeRevision(s.runner, repoPath, tree, "tree") != tree {
		return fail(unreadable, nil)
	}
	dir, err := builtDirectory(s.runner, repoPath, tree, project)
	if err != nil {
		return fail("Cannot check the project location. Reopen the project and try again.", err)
	}
	release, err := acquirePreviewLock(filepath.Join(s.stateDir, "app-operation.lock"), true)
	if err != nil {
		return fail(previewBusyMessage, nil)
	}
	defer release()
	if unchecked, err := readBuiltACD(dir); err == nil {
		return ACDBuild{OperationResult: successOp("ACD rebuilt"), Unchecked: unchecked}
	}
	s.emit(rebuildTask, operationID, "starting")
	snapshot, err := readACDTree(context.Background(), s.runner, repoPath, tree)
	if err != nil {
		return fail(unreadable, err)
	}
	result, finish, message, err := s.runSDK(rebuildTask, operationID, "", func(input string) error {
		return snapshot.writeProject(acdpair.Preview(project), input)
	})
	if message != "" {
		failed := fail(message, err)
		failed.Differences = result.Differences
		return failed
	}
	defer finish()
	if err := keepBuiltACD(dir, project, result); err != nil {
		return fail("The new ACD could not be kept. Check free disk space, close the copy in Studio 5000, and try again.", err)
	}
	return ACDBuild{OperationResult: successOp("ACD rebuilt"), Unchecked: append([]string{}, result.Unchecked...)}
}

// keepBuiltACD moves the helper output into app storage. The record comes last,
// so an interrupted move is never used.
func keepBuiltACD(dir, project string, result ldsdkprotocol.Result) error {
	// Drop older builds first. Their projects can always be built again.
	folders, _ := os.ReadDir(filepath.Dir(dir))
	for _, folder := range folders {
		if info, err := folder.Info(); err == nil && time.Since(info.ModTime()) > builtRetention {
			_ = os.RemoveAll(filepath.Join(filepath.Dir(dir), folder.Name()))
		}
	}
	if err := os.RemoveAll(dir); err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	manifest := *result.Manifest
	manifest.Source.Path = project
	if err := previewWriteJSON(filepath.Join(result.OutputRoot, acdpair.ManifestName), manifest); err != nil {
		return err
	}
	for _, name := range []string{filepath.Base(result.OutputRoot), ldsdkprotocol.RebuiltACD} {
		if err := os.Rename(filepath.Join(filepath.Dir(result.OutputRoot), name), filepath.Join(dir, name)); err != nil {
			return err
		}
	}
	return previewWriteJSON(filepath.Join(dir, builtRecord), append([]string{}, result.Unchecked...))
}

// writeProject writes one project's files for the helper, without checkout
// filters, because the inventory describes the stored bytes.
func (s *gitACDSnapshot) writeProject(root, destination string) error {
	const batchBytes = 32 << 20
	paths := make(map[string][]string)
	sizes := make(map[string]int64)
	for name, oid := range s.objects {
		relative, inside := strings.CutPrefix(name, root+"/")
		if !inside || !strings.HasPrefix(relative, acdpair.ContentRoot+"/") {
			continue
		}
		entry := s.files[name]
		if !acdpair.SafePath(relative) || entry.Mode != "100644" && entry.Mode != "100755" || entry.Size < 0 {
			return fmt.Errorf("%s: unsupported project file", name)
		}
		paths[oid] = append(paths[oid], relative)
		sizes[oid] = entry.Size
	}
	// Keep only one batch in memory.
	batch, captured, size := make(map[string]int64), make(map[string][]byte), int64(0)
	for oid := range paths {
		batch[oid], captured[oid] = sizes[oid], nil
		size += sizes[oid]
		delete(sizes, oid)
		if size < batchBytes && len(sizes) != 0 {
			continue
		}
		ctx, cancel := context.WithTimeout(s.ctx, s.runner.Timeout)
		_, err := s.hashBlobs(ctx, batch, captured)
		cancel()
		if err != nil {
			return err
		}
		for oid, data := range captured {
			for _, name := range paths[oid] {
				target := filepath.Join(destination, filepath.FromSlash(name))
				if err := os.MkdirAll(filepath.Dir(target), 0700); err != nil {
					return err
				}
				if err := writeNewFile(target, bytes.NewReader(data)); err != nil {
					return err
				}
			}
		}
		clear(batch)
		clear(captured)
		size = 0
	}
	return nil
}

// writeNewFile never replaces an existing file.
func writeNewFile(name string, content io.Reader) error {
	file, err := os.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	_, err = io.Copy(file, content)
	if err = errors.Join(err, file.Close()); err != nil {
		_ = os.Remove(name)
	}
	return err
}

func copyNewFile(source, destination string) error {
	input, err := os.Open(source)
	if err != nil {
		return err
	}
	defer input.Close()
	return writeNewFile(destination, input)
}

// OpenBuiltACD opens a new copy each time. Nothing saved in Studio 5000 can
// change the ACD that IOFabrik checked, or be mistaken for it later.
func (s *PreviewGenerationService) OpenBuiltACD(repoPath, tree, project string) OperationResult {
	dir, err := builtDirectory(s.runner, repoPath, tree, project)
	if err == nil {
		_, err = readBuiltACD(dir)
	}
	if err != nil {
		return sdkFailure("OpenBuiltACD", "The new ACD is no longer available. Select Rebuild ACD again.", err)
	}
	copies := filepath.Join(dir, "copy")
	_ = os.RemoveAll(copies) // A copy that is still open in Studio 5000 stays.
	err = os.MkdirAll(copies, 0700)
	folder := ""
	if err == nil {
		folder, err = os.MkdirTemp(copies, "")
	}
	name := filepath.Join(folder, path.Base(project))
	if err == nil {
		err = copyNewFile(filepath.Join(dir, ldsdkprotocol.RebuiltACD), name)
	}
	if err != nil {
		return sdkFailure("OpenBuiltACD", "The copy could not be created. Check free disk space and try again.", err)
	}
	if err := s.openFile(name); err != nil {
		return sdkFailure("OpenBuiltACD", "Studio 5000 could not open the copy. Check that ACD files open in Studio 5000, then try again.", err)
	}
	return successOp("Copy opened")
}

// addBuiltACDs adds the confirmed ACDs and their previews to the exact tree they
// were built from. Projects that keep their ACD outside Git get only the
// preview, and are returned so the caller can save the ACD beside the old one.
func addBuiltACDs(runner *CommandRunner, repo, tree string, projects []string) (string, map[string]string, string) {
	const unavailable = "The new ACD is no longer available. Select Rebuild ACD again before you save."
	outside := make(map[string]string)
	if len(projects) == 0 {
		return tree, outside, ""
	}
	entries, ok := readLocalMergeTree(runner, repo, tree)
	if !ok {
		return "", nil, unreadableACD
	}
	expected := make(map[string]localMergeEntry)
	for _, project := range projects {
		dir, err := builtDirectory(runner, repo, tree, project)
		if err == nil {
			_, err = readBuiltACD(dir)
		}
		if err != nil {
			return "", nil, unavailable
		}
		root := acdpair.Preview(project)
		for name := range entries {
			if relative, inside := strings.CutPrefix(name, root+"/"); inside && acdpair.Owned(relative) {
				expected[name] = localMergeEntry{}
			}
		}
		files, err := storeFiles(runner, repo, filepath.Join(dir, "output"))
		if err != nil {
			return "", nil, unavailable
		}
		for name, oid := range files {
			expected[root+"/"+name] = localMergeEntry{mode: "100644", oid: oid}
		}
		acd := filepath.Join(dir, ldsdkprotocol.RebuiltACD)
		saved, inGit := entries[project]
		if !inGit {
			outside[project] = acd
			continue
		}
		if saved.oid, err = storeACD(runner, repo, saved.oid, acd); err != nil {
			return "", nil, "The new ACD could not be added to Git. Check free disk space and that Git LFS is installed, then try again."
		}
		expected[project] = saved
	}
	result, failure := writeReviewedTree(runner, repo, tree, expected)
	if failure != "" {
		return "", nil, failure
	}
	// Prove from the saved objects that each ACD, preview, and record match.
	snapshot, err := readACDTree(context.Background(), runner, repo, result)
	if err != nil {
		return "", nil, unreadableACD
	}
	for _, project := range projects {
		if _, err := acdpair.ValidateGroup(snapshot, project); err != nil && (outside[project] == "" || !errors.Is(err, acdpair.ErrSourceMissing)) {
			return "", nil, unavailable
		}
	}
	return result, outside, ""
}

// storeFiles writes a folder to Git exactly as it is on disk.
func storeFiles(runner *CommandRunner, repo, folder string) (map[string]string, error) {
	var names []string
	var input strings.Builder
	err := filepath.WalkDir(folder, func(name string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		if !entry.Type().IsRegular() {
			return fmt.Errorf("unsupported generated file")
		}
		relative, err := filepath.Rel(folder, name)
		names = append(names, filepath.ToSlash(relative))
		input.WriteString(name + "\n")
		return err
	})
	if err != nil {
		return nil, err
	}
	written := runner.RunGitWithStdin(repo, input.String(), "-c", "core.longpaths=true", "hash-object", "-w", "--no-filters", "--stdin-paths")
	oids := strings.Fields(written.Stdout)
	if !written.Success || len(oids) != len(names) {
		return nil, errors.New("generated files could not be stored")
	}
	files := make(map[string]string, len(names))
	for i, name := range names {
		files[name] = oids[i]
	}
	return files, nil
}

// storeACD keeps the storage of the saved ACD: Git LFS if that version is a
// pointer, and plain Git otherwise.
func storeACD(runner *CommandRunner, repo, saved, acd string) (string, error) {
	pointers, err := (&GitService{runner: runner}).comparisonLFSPointers(context.Background(), repo, map[string]bool{saved: true})
	if err != nil {
		return "", err
	}
	file, err := os.Open(acd)
	if err != nil {
		return "", err
	}
	defer file.Close()
	content := io.Reader(file)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	if _, tracked := pointers[saved]; tracked {
		var pointer, diagnostics bytes.Buffer
		if cleaned := runner.runWithInput(ctx, repo, file, &pointer, &diagnostics, GitPath(), "lfs", "clean"); !cleaned.Success {
			return "", fmt.Errorf("git lfs clean: %s; %s", cleaned.Error, diagnostics.String())
		}
		content = &pointer
	}
	var oid, diagnostics bytes.Buffer
	if written := runner.runWithInput(ctx, repo, content, &oid, &diagnostics, GitPath(), "hash-object", "-w", "--no-filters", "--stdin"); !written.Success {
		return "", fmt.Errorf("git hash-object: %s; %s", written.Error, diagnostics.String())
	}
	return strings.TrimSpace(oid.String()), nil
}

// saveOutsideGit writes each new ACD beside the project's own ACD, which Git
// does not track and IOFabrik must not replace. Call it before the commit, so
// the commit never describes an ACD that the project folder lacks, and call undo
// if the commit is refused. Sync calls it after the commit, and shares nothing
// until it succeeds. The message is a sentence for the result. After a failure,
// no new file is left.
func saveOutsideGit(root string, outside map[string]string) (message string, undo func(), failure string) {
	var created []string
	undo = func() {
		for _, name := range created {
			_ = os.Remove(name)
		}
	}
	for _, project := range slices.Sorted(maps.Keys(outside)) {
		folder := filepath.Join(root, filepath.FromSlash(path.Dir(project)))
		name, isNew, err := saveBeside(folder, project, outside[project])
		if err != nil {
			GetDebugLogger().Log(LogLevelError, LogCategoryError, "saveOutsideGit", "Could not save a rebuilt ACD.", LogDetails{Error: err.Error()}, 0)
			undo()
			return "", undo, fmt.Sprintf("The new ACD of %s could not be saved in the project folder. Check free disk space and your access to this folder, then try again.", path.Base(project))
		}
		if isNew {
			created = append(created, filepath.Join(folder, name))
		}
		message += fmt.Sprintf(" The new ACD was saved as %s in the project folder.", name)
	}
	return message, undo, ""
}

func rebuiltStem(project string) string {
	return strings.TrimSuffix(path.Base(project), path.Ext(project)) + "-rebuilt"
}

// saveBeside never replaces a file. It keeps an identical file from an earlier
// attempt, because a retry after a crash must not add a second copy.
func saveBeside(folder, project, acd string) (name string, isNew bool, err error) {
	if err := os.MkdirAll(folder, 0755); err != nil {
		return "", false, err
	}
	if err := previewPhysicalPath(folder); err != nil {
		return "", false, err
	}
	digest, err := previewHashFile(acd)
	if err != nil {
		return "", false, err
	}
	stem := rebuiltStem(project)
	name = stem + ".ACD"
	for number := 2; ; number++ {
		target := filepath.Join(folder, name)
		if err = copyNewFile(acd, target); !errors.Is(err, fs.ErrExist) || number == 1000 {
			return name, err == nil, err
		}
		if existing, err := previewHashFile(target); err == nil && existing == digest {
			return name, false, nil
		}
		name = fmt.Sprintf("%s-%d.ACD", stem, number)
	}
}
