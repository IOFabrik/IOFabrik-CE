package services

import (
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"sync"
)

// Access managed entries through the selected project handle, including during
// creation and replacement. Root prevents escape during path resolution. We
// also reject links within the project so other project files stay untouched.
func openSettingsDirectory(parent *os.Root, name string) (*os.Root, error) {
	before, err := parent.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !before.IsDir() || previewSnapshotReparse(before) {
		return nil, os.ErrInvalid
	}
	dir, err := parent.OpenRoot(name)
	if err != nil {
		return nil, err
	}
	opened, err := dir.Lstat(".")
	if err != nil || !os.SameFile(before, opened) || previewSnapshotReparse(opened) {
		dir.Close()
		return nil, os.ErrInvalid
	}
	return dir, nil
}

// Never truncate on open. Check the actual handle before writing, including
// the link count because a hard link can reference a file outside the root.
func openSettingsFile(dir *os.Root, name string, flags int) (*os.File, error) {
	before, err := dir.Lstat(name)
	if errors.Is(err, os.ErrNotExist) && flags&os.O_CREATE != 0 {
		return dir.OpenFile(name, flags|os.O_EXCL, 0644)
	}
	if err != nil {
		return nil, err
	}
	if !before.Mode().IsRegular() || previewSnapshotReparse(before) {
		return nil, os.ErrInvalid
	}
	file, err := dir.OpenFile(name, flags&^os.O_CREATE|previewSnapshotReadFlags, 0)
	if err != nil {
		return nil, err
	}
	opened, err := file.Stat()
	if err != nil || !opened.Mode().IsRegular() || previewSnapshotReparse(opened) || !os.SameFile(before, opened) {
		file.Close()
		return nil, os.ErrInvalid
	}
	if linked, err := previewSnapshotHardlink(file, opened); err != nil || linked {
		file.Close()
		return nil, os.ErrInvalid
	}
	return file, nil
}

func readSettingsFile(dir *os.Root, name string) ([]byte, error) {
	file, err := openSettingsFile(dir, name, os.O_RDONLY)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	return io.ReadAll(file)
}

func readProjectConfig(repoPath, name string) ([]byte, error) {
	repo, err := os.OpenRoot(repoPath)
	if err != nil {
		return nil, err
	}
	defer repo.Close()
	for _, folder := range []string{iofabrikDir, legacyProjectConfigDir} {
		dir, err := openSettingsDirectory(repo, folder)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, err
		}
		data, err := readSettingsFile(dir, name)
		dir.Close()
		if !errors.Is(err, os.ErrNotExist) {
			return data, err
		}
	}
	return nil, os.ErrNotExist
}

var iofabrikDirectoryMu sync.Mutex

// Only hide newly created directories. Serialize creation until the attribute
// change succeeds or the new, still-empty directory has been removed.
func createIOFabrikDirectory(repo *os.Root, hide func(*os.Root) error) (*os.Root, error) {
	iofabrikDirectoryMu.Lock()
	defer iofabrikDirectoryMu.Unlock()
	err := repo.Mkdir(iofabrikDir, 0755)
	if errors.Is(err, os.ErrExist) {
		return openSettingsDirectory(repo, iofabrikDir)
	}
	if err != nil {
		return nil, err
	}
	dir, err := openSettingsDirectory(repo, iofabrikDir)
	if err != nil {
		return nil, err
	}
	if err := hide(dir); err != nil {
		dir.Close()
		if cleanupErr := repo.Remove(iofabrikDir); cleanupErr != nil {
			return nil, fmt.Errorf("hide project settings: %w (cleanup: %v)", err, cleanupErr)
		}
		return nil, err
	}
	return dir, nil
}

func withProjectSettings(repoPath, message string, apply func(repo, dir *os.Root) error) OperationResult {
	repo, err := os.OpenRoot(repoPath)
	if err != nil {
		return iofabrikDirectoryFailure(err)
	}
	defer repo.Close()
	dir, err := createIOFabrikDirectory(repo, hideIOFabrikDirectory)
	if err != nil {
		return iofabrikDirectoryFailure(err)
	}
	defer dir.Close()
	if err := apply(repo, dir); err != nil {
		GetDebugLogger().Log(LogLevelError, LogCategoryError, "RepositorySettingsService",
			"Could not save project settings", LogDetails{Error: err.Error()}, -1)
		return failedOp("Could not save project settings. Check the project's links and permissions, then try again.")
	}
	return successOp(message)
}

// writeSettingsFileAtomic replaces a file in the project's settings folder in one
// step. The mode applies to a new file. An existing file keeps its own.
func writeSettingsFileAtomic(dir *os.Root, name string, mode os.FileMode, data []byte, replace func(string, string) error) error {
	// Reject an existing link even though rename would replace the link itself.
	existing, err := openSettingsFile(dir, name, os.O_RDONLY)
	if err == nil {
		if info, statErr := existing.Stat(); statErr == nil {
			mode = info.Mode().Perm()
		}
		existing.Close()
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	temp := strings.Replace(personalConfigTempPattern, "*", rand.Text(), 1)
	file, err := dir.OpenFile(temp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	if _, err = file.Write(data); err == nil {
		err = file.Chmod(mode)
	}
	if err == nil {
		err = file.Sync()
	}
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		err = replace(temp, name)
	}
	if err != nil {
		dir.Remove(temp)
	}
	return err
}

// Preparation, preference refresh and template application can all append to
// the same ignore file. Keep the read and append together for these callers.
var projectIgnoreMu sync.Mutex

func appendProjectIgnoreRules(repo *os.Root, header string, rules []string) (bool, error) {
	projectIgnoreMu.Lock()
	defer projectIgnoreMu.Unlock()
	const name = ".gitignore"
	current, err := readSettingsFile(repo, name)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return false, err
	}
	present := make(map[string]bool)
	for _, line := range strings.Split(string(current), "\n") {
		present[strings.TrimSpace(line)] = true
	}
	var missing []string
	for _, rule := range rules {
		rule = strings.TrimSpace(rule)
		if rule != "" && !present[rule] {
			missing = append(missing, rule)
			present[rule] = true
		}
	}
	if len(missing) == 0 {
		return false, nil
	}
	var addition strings.Builder
	if len(current) > 0 && current[len(current)-1] != '\n' {
		addition.WriteByte('\n')
	}
	if header != "" {
		addition.WriteString("\n# IOFabrik template: " + header + "\n")
	}
	addition.WriteString(strings.Join(missing, "\n") + "\n")
	file, err := openSettingsFile(repo, name, os.O_APPEND|os.O_CREATE|os.O_WRONLY)
	if err != nil {
		return false, err
	}
	_, err = file.WriteString(addition.String())
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	return err == nil, err
}

func ensurePersonalConfigIgnored(repo *os.Root) error {
	_, err := appendProjectIgnoreRules(repo, "", []string{
		iofabrikDir + "/" + personalConfigFile, iofabrikDir + "/" + personalConfigTempPattern,
	})
	return err
}
