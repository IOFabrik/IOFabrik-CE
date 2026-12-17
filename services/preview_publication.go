package services

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"iofabrik/internal/acdpair"
	"iofabrik/internal/ldsdkprotocol"
)

var errPreviewDiscarded = errors.New("project changed while preview was being generated")

type previewTransaction struct {
	OperationID         string          `json:"operationId"`
	Root                string          `json:"root"`
	GitDir              string          `json:"gitDir"`
	RootID              string          `json:"rootId"`
	GitID               string          `json:"gitId"`
	RelativeDestination string          `json:"relativeDestination"`
	PreviousID          string          `json:"previousId"`
	NewID               string          `json:"newId"`
	NewHash             string          `json:"newHash,omitempty"`
	Committed           bool            `json:"committed"`
	StageInProject      bool            `json:"stageInProject,omitempty"`
	StageInGitDir       bool            `json:"stageInGitDir,omitempty"`
	Context             *previewContext `json:"context,omitempty"`
}

func previewWriteJSON(path string, value any) error {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	file, err := os.CreateTemp(filepath.Dir(path), ".preview-record-")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	if _, err = file.Write(data); err == nil {
		err = file.Sync()
	}
	closeErr := file.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(file.Name(), path)
}

func previewJournalPath(state, root string) string {
	return filepath.Join(state, "transactions", previewPathKey(root)+".json")
}

func previewStagePath(destination, id string) string {
	return filepath.Join(filepath.Dir(destination), ".iofabrik-preview-"+id)
}

func previewPrivateStagePath(gitDir, id string) string {
	return filepath.Join(gitDir, "iofabrik-previews", id)
}

// Recovery only restores the prior folder while the recorded project context
// still matches. A later user action always takes precedence over preview work.
func recoverPreviewPublication(state, root string) error {
	journal := previewJournalPath(state, root)
	data, err := os.ReadFile(journal)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	if len(data) > 16384 {
		return fmt.Errorf("invalid publication record")
	}
	var record previewTransaction
	if err := json.Unmarshal(data, &record); err != nil {
		return err
	}
	if record.Root != root || !validPreviewOperationID(record.OperationID) {
		return fmt.Errorf("invalid publication identity")
	}
	destination := filepath.Join(root, record.RelativeDestination)
	if !previewWithin(root, destination) || filepath.Ext(destination) != ".preview" {
		return fmt.Errorf("invalid publication destination")
	}
	rootID, err := previewFileIdentity(root)
	if err != nil || rootID != record.RootID {
		return fmt.Errorf("project identity changed")
	}
	gitID, err := previewFileIdentity(record.GitDir)
	if err != nil || gitID != record.GitID {
		return fmt.Errorf("project storage changed")
	}
	runner := NewCommandRunner()
	runner.previewOwner = true
	currentGitDir, err := gitDirPath(runner, root)
	if err != nil || currentGitDir != record.GitDir {
		return fmt.Errorf("project storage location changed")
	}
	// Older journals locate staging beside the project rather than inside it.
	stage := previewStagePath(root, record.OperationID)
	if record.StageInGitDir {
		stage = previewPrivateStagePath(record.GitDir, record.OperationID)
	} else if record.StageInProject {
		stage = previewStagePath(destination, record.OperationID)
	}
	if err := previewPhysicalPath(stage); err != nil && !os.IsNotExist(err) {
		return err
	}
	// Old records lack the evidence needed to distinguish an interrupted swap
	// from a later user action. Never restore them over the current destination.
	if !record.Committed && record.Context != nil {
		before := *record.Context
		if before.Root != root || before.GitDir != record.GitDir || before.Destination != destination || before.DestinationID != record.PreviousID {
			return fmt.Errorf("invalid publication context")
		}
		after, contextErr := capturePreviewContext(runner, root, destination, before.Source)
		if contextErr == nil {
			previous := filepath.Join(stage, "previous")
			oldIsLive := after.DestinationID == before.DestinationID && after.DestinationHash == before.DestinationHash
			newIsLive := record.NewID != "" && after.DestinationID == record.NewID && after.DestinationHash == record.NewHash
			liveIsAbsent := after.DestinationID == ""
			if liveIsAbsent && !oldIsLive {
				// An absent destination is an interrupted swap only while the
				// replacement is still staged. Once installed, deleting it is a
				// later user action and must never resurrect the prior folder.
				stagedNew := filepath.Join(stage, "new")
				stagedID, identityErr := previewFileIdentity(stagedNew)
				stagedHash, hashErr := previewHashTree(stagedNew)
				liveIsAbsent = identityErr == nil && hashErr == nil && stagedID == record.NewID && stagedHash == record.NewHash
			}
			previousIsIntact := before.DestinationID == ""
			if !previousIsIntact && (newIsLive || liveIsAbsent) {
				previousID, identityErr := previewFileIdentity(previous)
				previousHash, hashErr := previewHashTree(previous)
				previousIsIntact = identityErr == nil && hashErr == nil && previousID == before.DestinationID && previousHash == before.DestinationHash
			}
			if oldIsLive || ((newIsLive || liveIsAbsent) && previousIsIntact) {
				after.DestinationID, after.DestinationHash = before.DestinationID, before.DestinationHash
				if after == before && !oldIsLive {
					if newIsLive {
						if err := os.Rename(destination, filepath.Join(stage, "new")); err != nil {
							return err
						}
					}
					if before.DestinationID != "" {
						if err := os.Rename(previous, destination); err != nil {
							return err
						}
					}
				}
			}
		}
	}
	if !record.Committed {
		previous := filepath.Join(stage, "previous")
		if _, err := os.Lstat(previous); err == nil {
			// A failed generation cannot discard the old folder just because
			// a later action made automatic restoration unsafe. Keep both the
			// current user state and the private backup for manual recovery.
			return fmt.Errorf("previous preview retained for recovery at %s", previous)
		} else if !os.IsNotExist(err) {
			return err
		}
	}
	if err := os.RemoveAll(stage); err != nil {
		return err
	}
	return os.Remove(journal)
}

func verifyPreviewAttributes(runner *CommandRunner, root, destination, staged, shadow string) error {
	workTree := root
	if shadow != "" {
		workTree = shadow
		if err := os.Mkdir(shadow, 0700); err != nil {
			return err
		}
		rel, err := filepath.Rel(root, destination)
		if err != nil || !previewWithin(root, destination) {
			return fmt.Errorf("invalid attribute destination")
		}
		parent, shadowParent := root, shadow
		for _, component := range strings.Split(rel, string(filepath.Separator)) {
			attrs := filepath.Join(parent, ".gitattributes")
			if _, err := os.Lstat(attrs); err == nil {
				if err := previewPhysicalPath(attrs); err != nil {
					return err
				}
				if err := copyFile(attrs, filepath.Join(shadowParent, ".gitattributes")); err != nil {
					return err
				}
			} else if !os.IsNotExist(err) {
				return err
			}
			parent, shadowParent = filepath.Join(parent, component), filepath.Join(shadowParent, component)
			if err := os.Mkdir(shadowParent, 0700); err != nil {
				return err
			}
		}
		if err := copyFile(filepath.Join(staged, ".gitattributes"), filepath.Join(shadowParent, ".gitattributes")); err != nil {
			return err
		}
	}
	relative, _ := filepath.Rel(root, destination)
	paths := []string{filepath.ToSlash(filepath.Join(relative, ".gitattributes")), filepath.ToSlash(filepath.Join(relative, acdpair.ManifestName))}
	if err := filepath.WalkDir(filepath.Join(staged, "RSLogix5000Content"), func(path string, entry os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !entry.IsDir() {
			rel, _ := filepath.Rel(staged, path)
			paths = append(paths, filepath.ToSlash(filepath.Join(relative, rel)))
		}
		return nil
	}); err != nil {
		return err
	}
	result := runner.RunGitWithStdin(root, strings.Join(paths, "\x00")+"\x00",
		"--work-tree="+workTree, "check-attr", "-z", "--stdin", "text", "eol", "filter", "working-tree-encoding", "ident", "diff")
	if !result.Success {
		return fmt.Errorf("cannot check generated attributes")
	}
	want := map[string]string{"text": "unset", "eol": "unset", "filter": "unset", "working-tree-encoding": "unset", "ident": "unset", "diff": "set"}
	fields := strings.Split(strings.TrimSuffix(result.Stdout, "\x00"), "\x00")
	if len(fields) != len(paths)*len(want)*3 {
		return fmt.Errorf("incomplete generated attribute policy")
	}
	seen := make(map[string]bool)
	allowedPaths := make(map[string]bool)
	for _, path := range paths {
		allowedPaths[path] = true
	}
	for i := 0; i < len(fields); i += 3 {
		path, attr, value := fields[i], fields[i+1], fields[i+2]
		key := path + "\x00" + attr
		if !allowedPaths[path] || seen[key] || want[attr] != value {
			return fmt.Errorf("generated attributes are overridden")
		}
		seen[key] = true
	}
	return nil
}

func (s *PreviewGenerationService) publishPreview(before previewContext, output, id string) (err error) {
	current, err := capturePreviewContext(s.runner, before.Root, before.Destination, before.Source)
	if err != nil || current != before {
		return errPreviewDiscarded
	}
	stage := previewStagePath(before.Destination, id)
	relativeStage, _ := filepath.Rel(before.Root, stage)
	tracked := s.runner.RunGit(before.Root, "--literal-pathspecs", "ls-files", "-z", "--", filepath.ToSlash(relativeStage))
	if !tracked.Success || tracked.Stdout != "" {
		return fmt.Errorf("cannot reserve untracked preview staging")
	}
	bootstrap := stage + ".prepare"
	if err := os.Mkdir(bootstrap, 0700); err != nil {
		return err
	}
	defer os.RemoveAll(bootstrap)
	if err := previewPhysicalPath(bootstrap); err != nil {
		return err
	}
	if err := setPreviewHidden(bootstrap); err != nil {
		return err
	}
	// Git never stages reserved .git paths. The final stage appears only after
	// it has a complete self-ignoring rule, which also protects recovery backups
	// from ordinary clean. Both locations stay on the destination filesystem.
	prepared := filepath.Join(bootstrap, ".git")
	if err := os.Mkdir(prepared, 0700); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(prepared, ".gitignore"), []byte("*\n"), 0600); err != nil {
		return err
	}
	if err := setPreviewHidden(prepared); err != nil {
		return err
	}
	stageCreated := false
	journalWritten := false
	var release func()
	var resumeWatching func()
	defer func() {
		if release != nil {
			defer release()
		}
		if resumeWatching != nil {
			defer resumeWatching()
		}
		if stageCreated && !journalWritten {
			_ = os.RemoveAll(stage)
		}
		if err != nil && journalWritten {
			if recoveryErr := recoverPreviewPublication(s.stateDir, before.Root); recoveryErr != nil {
				err = fmt.Errorf("publication recovery requires attention: %w", recoveryErr)
			}
		}
	}()
	newRoot := filepath.Join(prepared, "new")
	if err := os.Mkdir(newRoot, 0700); err != nil {
		return err
	}
	if err := copyPreviewTree(filepath.Join(output, "RSLogix5000Content"), filepath.Join(newRoot, "RSLogix5000Content")); err != nil {
		return err
	}
	if err := copyFile(filepath.Join(output, ".gitattributes"), filepath.Join(newRoot, ".gitattributes")); err != nil {
		return err
	}
	if err := copyFile(filepath.Join(output, acdpair.ManifestName), filepath.Join(newRoot, acdpair.ManifestName)); err != nil {
		return err
	}
	if s.publicationFault != nil {
		if err := s.publicationFault("staged"); err != nil {
			return err
		}
	}
	data, err := previewReadLimited(filepath.Join(newRoot, acdpair.ManifestName), acdpair.MaxManifestBytes)
	var manifest acdpair.Manifest
	if err != nil {
		return err
	}
	if err := acdpair.Decode(data, &manifest); err != nil {
		return err
	}
	relativeSource, err := filepath.Rel(before.Root, before.Destination)
	if err != nil || acdpair.Preview(manifest.Source.Path) != filepath.ToSlash(relativeSource) || !acdpair.SafeSourcePath(manifest.Source.Path) {
		return fmt.Errorf("signed preview source locator does not match destination")
	}
	if err := ldsdkprotocol.ValidateArtifacts(newRoot, manifest); err != nil {
		return err
	}
	if err := verifyPreviewAttributes(s.runner, before.Root, before.Destination, newRoot, filepath.Join(prepared, "attributes")); err != nil {
		return fmt.Errorf("attribute policy: %w", err)
	}
	if err := setPreviewHidden(newRoot); err != nil {
		return err
	}
	newID, err := previewFileIdentity(newRoot)
	if err != nil {
		return err
	}
	newHash, err := previewHashTree(newRoot)
	if err != nil {
		return err
	}
	// Private preparation may take time. Only the final context check and
	// directory swap exclude ordinary project operations.
	release, err = acquirePreviewLock(filepath.Join(s.stateDir, "repo-locks", previewPathKey(before.CommonDir)+".lock"), true)
	if err != nil {
		return errPreviewDiscarded
	}
	if s.fileWatcher != nil {
		resumeWatching, err = s.fileWatcher.suspendSubtree(before.Destination)
		if err != nil {
			return err
		}
	}
	finishWrite, err := s.runner.projectWrite.begin(before.Root)
	if err != nil {
		return errPreviewDiscarded
	}
	defer finishWrite()
	after, err := capturePreviewContext(s.runner, before.Root, before.Destination, before.Source)
	if err != nil || after != before {
		return errPreviewDiscarded
	}
	if err := validatePreviewDestination(before.Destination); err != nil {
		return err
	}
	if _, err := os.Lstat(stage); !os.IsNotExist(err) {
		return fmt.Errorf("preview staging destination is unavailable")
	}
	if err := os.Rename(prepared, stage); err != nil {
		return err
	}
	stageCreated = true
	newRoot = filepath.Join(stage, "new")
	_ = os.RemoveAll(bootstrap)
	rel, _ := filepath.Rel(before.Root, before.Destination)
	record := previewTransaction{OperationID: id, Root: before.Root, GitDir: before.GitDir, RootID: before.RootID, GitID: before.GitID,
		RelativeDestination: rel, PreviousID: before.DestinationID, NewID: newID, NewHash: newHash, StageInProject: true, Context: &before}
	journal := previewJournalPath(s.stateDir, before.Root)
	if err := previewWriteJSON(journal, record); err != nil {
		return err
	}
	journalWritten = true
	if s.publicationFault != nil {
		if err := s.publicationFault("prepared"); err != nil {
			return err
		}
	}
	if before.DestinationID != "" {
		if err := os.Rename(before.Destination, filepath.Join(stage, "previous")); err != nil {
			return err
		}
	}
	if s.publicationFault != nil {
		if err := s.publicationFault("moved-previous"); err != nil {
			return err
		}
	}
	if err := os.Rename(newRoot, before.Destination); err != nil {
		return err
	}
	if s.publicationFault != nil {
		if err := s.publicationFault("installed"); err != nil {
			return err
		}
	}
	if err := setPreviewHidden(before.Destination); err != nil {
		return err
	}
	if err := verifyPreviewAttributes(s.runner, before.Root, before.Destination, before.Destination, ""); err != nil {
		return err
	}
	record.Committed = true
	if err := previewWriteJSON(journal, record); err != nil {
		return err
	}
	if cleanupErr := recoverPreviewPublication(s.stateDir, before.Root); cleanupErr != nil {
		GetDebugLogger().Log(LogLevelError, LogCategoryError, "PreviewGenerationService.Cleanup", "Preview generated; private publication cleanup will be retried.", LogDetails{Error: cleanupErr.Error()}, 0)
	}
	return nil
}
