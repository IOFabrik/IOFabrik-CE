package services

import (
	"context"
	"encoding/hex"
	"errors"
	"io"
	"strconv"
	"strings"
	"sync"
)

// ShowCommit reads one resolved snapshot and its changes from its actual first
// parent. Stored parent headers distinguish a shallow boundary from a root.
func (g *GitService) ShowCommit(repoPath string, hash string) CommitDetail {
	done := LogMethod("GitService.ShowCommit", map[string]interface{}{"repoPath": repoPath, "hash": hash})
	defer func() { done(nil, nil) }()
	result := CommitDetail{Files: []CommitFileInfo{}}
	if hash == "" {
		result.HasError, result.Error = true, "Commit hash is required"
		return result
	}
	ctx, cancel := context.WithTimeout(context.Background(), g.runner.Timeout)
	defer cancel()
	oid, parents, err := g.historyCommitIdentity(ctx, repoPath, hash)
	result.Hash, result.ParentHashes = oid, parents
	if err != nil {
		result.HasError, result.Error = true, err.Error()
		return result
	}
	var wg sync.WaitGroup
	var metadata, stats, names CommandResult
	wg.Add(3)
	go func() {
		defer wg.Done()
		format := "%H%x00%h%x00%s%x00%b%x00%an%x00%ae%x00%ci%x00%cr"
		metadata = g.historyGit(ctx, repoPath, "show", "-s", "--no-show-signature", "--pretty=format:"+format, oid)
	}()
	diffArgs := func(mode string) []string {
		if len(parents) == 0 {
			return []string{"diff-tree", "--root", "--no-commit-id", "-r", "--no-ext-diff", "--no-textconv", "--no-color", "-M", mode, "-z", oid, "--"}
		}
		return []string{"diff", "--no-ext-diff", "--no-textconv", "--no-color", "-M", mode, "-z", parents[0], oid, "--"}
	}
	go func() { defer wg.Done(); stats = g.historyGit(ctx, repoPath, diffArgs("--numstat")...) }()
	go func() { defer wg.Done(); names = g.historyGit(ctx, repoPath, diffArgs("--name-status")...) }()
	wg.Wait()
	parts := strings.Split(metadata.Stdout, "\x00")
	if !metadata.Success || len(parts) != 8 || parts[0] != oid {
		result.HasError, result.Error = true, "This saved snapshot could not be read. Restore the missing history and retry."
		return result
	}
	result.ShortHash, result.Message = parts[1], parts[2]
	result.Body, result.Author, result.AuthorEmail = strings.TrimSpace(parts[3]), parts[4], parts[5]
	result.Date, result.RelativeDate = parts[6], parts[7]
	if !stats.Success || !names.Success {
		result.HasError, result.Error = true, "This saved snapshot or its previous version is unavailable offline. Restore the missing history and retry."
		return result
	}
	files, err := historyCommitFiles(names.Stdout, stats.Stdout)
	if err != nil {
		result.HasError, result.Error = true, "This snapshot's changed files could not be read. Retry after restoring the missing history."
		return result
	}
	result.Files = files
	for _, file := range files {
		result.Stats.FilesChanged++
		result.Stats.Additions += file.Additions
		result.Stats.Deletions += file.Deletions
	}
	return result
}

// These queries never fetch promised objects, launch diff drivers, or allow
// unbounded commit metadata/file inventories to fill memory. Git's effective
// replacement controls remain in force rather than bypassing the project view.
func (g *GitService) historyGit(ctx context.Context, repo string, args ...string) CommandResult {
	return g.historyGitLimited(ctx, repo, maxComparisonMetadataBytes, args...)
}

func (g *GitService) historyGitLimited(ctx context.Context, repo string, limit int, args ...string) CommandResult {
	read := *g.runner
	read.localRead = true
	var output, diagnostic comparisonPolicyBuffer
	output.limit, diagnostic.limit = limit, limit
	// Expose Write alone so os/exec cannot use the embedded bytes.Buffer's
	// ReadFrom method and bypass the output limit.
	result := read.runWithWriters(ctx, repo, struct{ io.Writer }{&output}, struct{ io.Writer }{&diagnostic}, GitPath(), args...)
	result.Stdout, result.Stderr = output.String(), diagnostic.String()
	return result
}

func (g *GitService) historyCommitIdentity(ctx context.Context, repo, revision string) (string, []string, error) {
	resolved := g.historyGit(ctx, repo, "rev-parse", "--verify", "--end-of-options", revision+"^{commit}")
	oid := strings.TrimSpace(resolved.Stdout)
	if !resolved.Success || !historyObjectID(oid) {
		return "", nil, errors.New("This saved snapshot is unavailable offline. Restore the missing history and retry.")
	}
	commit := g.historyGit(ctx, repo, "cat-file", "commit", oid)
	parents, err := historyCommitParents(commit.Stdout)
	if !commit.Success || err != nil {
		return oid, nil, errors.New("This saved snapshot could not be read. Restore the missing history and retry.")
	}
	return oid, parents, nil
}

func historyObjectID(oid string) bool {
	if len(oid) != 40 && len(oid) != 64 {
		return false
	}
	_, err := hex.DecodeString(oid)
	return err == nil
}

func historyCommitParents(content string) ([]string, error) {
	end := strings.Index(content, "\n\n")
	if end < 0 {
		return nil, errors.New("commit header is incomplete")
	}
	lines := strings.Split(content[:end], "\n")
	if len(lines) == 0 || !strings.HasPrefix(lines[0], "tree ") || !historyObjectID(strings.TrimPrefix(lines[0], "tree ")) {
		return nil, errors.New("commit tree identity is invalid")
	}
	parents := []string{}
	for _, line := range lines[1:] {
		if strings.HasPrefix(line, "parent ") {
			parent := strings.TrimPrefix(line, "parent ")
			if !historyObjectID(parent) {
				return nil, errors.New("commit parent identity is invalid")
			}
			parents = append(parents, parent)
		}
	}
	return parents, nil
}

func historyNULFields(output string) ([]string, error) {
	if output == "" {
		return nil, nil
	}
	if !strings.HasSuffix(output, "\x00") {
		return nil, errors.New("changed-file output is incomplete")
	}
	return strings.Split(output[:len(output)-1], "\x00"), nil
}

// Git's NUL formats preserve literal spaces, tabs and rename paths. Both
// streams must describe the same files before the query publishes any list.
func historyCommitFiles(nameStatus, numstat string) ([]CommitFileInfo, error) {
	names, err := historyNULFields(nameStatus)
	if err != nil {
		return nil, err
	}
	stats, err := historyNULFields(numstat)
	if err != nil {
		return nil, err
	}
	files := []CommitFileInfo{}
	byPath := map[string]int{}
	for i := 0; i < len(names); {
		if names[i] == "" || i+1 >= len(names) {
			return nil, errors.New("changed-file status is incomplete")
		}
		code, path := names[i][0], names[i+1]
		file := CommitFileInfo{Path: path}
		i += 2
		switch code {
		case 'A':
			file.Status = "added"
		case 'D':
			file.Status = "deleted"
		case 'M', 'T':
			file.Status = "modified"
		case 'R', 'C':
			if i >= len(names) {
				return nil, errors.New("changed-file rename is incomplete")
			}
			file.OldPath, file.Path = path, names[i]
			i++
			file.Status = "renamed"
			if code == 'C' {
				file.Status = "copied"
			}
		default:
			return nil, errors.New("changed-file status is unsupported")
		}
		if _, duplicate := byPath[file.Path]; duplicate || file.Path == "" {
			return nil, errors.New("changed-file identity is ambiguous")
		}
		byPath[file.Path] = len(files)
		files = append(files, file)
	}
	seen := map[string]bool{}
	for i := 0; i < len(stats); i++ {
		parts := strings.SplitN(stats[i], "\t", 3)
		if len(parts) != 3 {
			return nil, errors.New("changed-file counts are incomplete")
		}
		path, oldPath := parts[2], ""
		if path == "" {
			if i+2 >= len(stats) {
				return nil, errors.New("changed-file rename counts are incomplete")
			}
			oldPath, path = stats[i+1], stats[i+2]
			i += 2
		}
		position, ok := byPath[path]
		if !ok || seen[path] || files[position].OldPath != oldPath {
			return nil, errors.New("changed-file streams disagree")
		}
		seen[path] = true
		if parts[0] == "-" && parts[1] == "-" {
			continue
		}
		added, addedErr := strconv.Atoi(parts[0])
		removed, removedErr := strconv.Atoi(parts[1])
		if addedErr != nil || removedErr != nil || added < 0 || removed < 0 {
			return nil, errors.New("changed-file counts are invalid")
		}
		files[position].Additions, files[position].Deletions = added, removed
	}
	if len(seen) != len(files) {
		return nil, errors.New("changed-file counts are unavailable")
	}
	return files, nil
}
