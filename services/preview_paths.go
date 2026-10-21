package services

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"iofabrik/internal/acdpair"
)

type previewContext struct {
	Root            string
	GitDir          string
	CommonDir       string
	RootID          string
	GitID           string
	CommonID        string
	ParentID        string
	DestinationID   string
	Destination     string
	Revision        string
	IndexHash       string
	Source          string
	SourceID        string
	SourceHash      string
	DestinationHash string
	MutationID      string
}

func eligiblePreviewName(name string) bool {
	return acdpair.Eligible(name)
}

func previewWithin(root, path string) bool {
	rel, err := filepath.Rel(root, path)
	return err == nil && rel != "." && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel)
}

func previewMutationID(common string) (string, error) {
	if _, failed := previewMutationErrors.Load(normalizeRepositoryKey(common)); failed {
		return "", fmt.Errorf("preview invalidation could not be recorded")
	}
	stamp, err := previewReadLimited(previewMutationStampPath(common), 1024)
	if os.IsNotExist(err) {
		err = nil
	}
	return string(stamp), err
}

func capturePreviewContext(runner *CommandRunner, root, destination string, source ...string) (previewContext, error) {
	c := previewContext{Root: root, Destination: destination}
	var err error
	if err = previewPhysicalPath(root); err != nil {
		return c, err
	}
	if err = previewPhysicalPath(filepath.Dir(destination)); err != nil {
		return c, err
	}
	if c.GitDir, err = gitDirPath(runner, root); err != nil {
		return c, err
	}
	if c.CommonDir, err = gitCommonDirPath(runner, root); err != nil {
		return c, err
	}
	if err = previewPhysicalPath(c.GitDir); err != nil {
		return c, err
	}
	if err = previewPhysicalPath(c.CommonDir); err != nil {
		return c, err
	}
	if c.MutationID, err = previewMutationID(c.CommonDir); err != nil {
		return c, err
	}
	if c.RootID, err = previewFileIdentity(root); err != nil {
		return c, err
	}
	if c.GitID, err = previewFileIdentity(c.GitDir); err != nil {
		return c, err
	}
	if c.CommonID, err = previewFileIdentity(c.CommonDir); err != nil {
		return c, err
	}
	if c.ParentID, err = previewFileIdentity(filepath.Dir(destination)); err != nil {
		return c, err
	}
	if c.DestinationID, err = previewFileIdentity(destination); err != nil && !os.IsNotExist(err) {
		return c, err
	}
	if c.DestinationHash, err = previewHashTree(destination); err != nil {
		return c, err
	}
	if len(source) > 0 && source[0] != "" {
		c.Source = source[0]
		if err = previewPhysicalPath(c.Source); err != nil {
			return c, err
		}
		if c.SourceID, err = previewFileIdentity(c.Source); err != nil {
			return c, err
		}
		if c.SourceHash, err = previewHashFile(c.Source); err != nil {
			return c, err
		}
	}
	head := runner.RunGit(root, "rev-parse", "--verify", "HEAD")
	branch := runner.RunGit(root, "symbolic-ref", "-q", "HEAD")
	c.Revision = strings.TrimSpace(head.Stdout) + "\x00" + strings.TrimSpace(branch.Stdout)
	index, err := gitAdminPath(runner, root, "index")
	if err != nil {
		return c, err
	}
	c.IndexHash, err = previewHashFile(index)
	if os.IsNotExist(err) {
		err = nil
	}
	return c, err
}

func validatePreviewDestination(path string) error {
	info, err := os.Lstat(path)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return fmt.Errorf("destination is not a folder")
	}
	if err := previewPhysicalPath(path); err != nil {
		return err
	}
	return filepath.WalkDir(path, func(p string, entry os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !entry.IsDir() && !entry.Type().IsRegular() {
			return fmt.Errorf("destination contains a linked or special file")
		}
		return previewPhysicalPath(p)
	})
}

func previewHashFile(path string) (string, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer file.Close()
	h := sha256.New()
	if _, err := io.Copy(h, file); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// A directory identity alone misses edits and deletes inside the same folder.
// Hash names and bytes so later user changes invalidate publication/recovery.
func previewHashTree(path string) (string, error) {
	if _, err := os.Lstat(path); os.IsNotExist(err) {
		return "", nil
	} else if err != nil {
		return "", err
	}
	h := sha256.New()
	err := filepath.WalkDir(path, func(file string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if err := previewPhysicalPath(file); err != nil {
			return err
		}
		rel, err := filepath.Rel(path, file)
		if err != nil {
			return err
		}
		if entry.IsDir() {
			fmt.Fprintf(h, "d:%q\n", filepath.ToSlash(rel))
			return nil
		}
		if !entry.Type().IsRegular() {
			return fmt.Errorf("preview contains a linked or special file")
		}
		digest, err := previewHashFile(file)
		if err != nil {
			return err
		}
		fmt.Fprintf(h, "f:%q:%s\n", filepath.ToSlash(rel), digest)
		return nil
	})
	return hex.EncodeToString(h.Sum(nil)), err
}

func copyPreviewTree(source, target string) error {
	if err := previewPhysicalPath(source); err != nil {
		return err
	}
	return filepath.WalkDir(source, func(path string, entry os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if err := previewPhysicalPath(path); err != nil {
			return err
		}
		rel, err := filepath.Rel(source, path)
		if err != nil {
			return err
		}
		dest := filepath.Join(target, rel)
		if entry.IsDir() {
			return os.Mkdir(dest, 0700)
		}
		if !entry.Type().IsRegular() {
			return fmt.Errorf("not a regular generated file")
		}
		return copyFile(path, dest)
	})
}
