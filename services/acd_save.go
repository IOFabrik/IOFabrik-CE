package services

import (
	"fmt"
	"iofabrik/internal/acdpair"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
)

type acdSaveError struct {
	message string
	cause   error
}

func (e acdSaveError) Error() string { return fmt.Sprintf("%s: %v", e.message, e.cause) }

func acdSaveFailure(message string, err error) error { return acdSaveError{message, err} }

func knownACDSources(runner *CommandRunner, repo string, changes []FileStatus) ([]string, error) {
	set := map[string]bool{}
	head := runner.RunGit(repo, "rev-parse", "--verify", "HEAD")
	if head.Success {
		tree, err := readACDTree(runner, repo, strings.TrimSpace(head.Stdout))
		if err != nil {
			return nil, err
		}
		for p := range tree.files {
			if acdpair.Eligible(path.Base(p)) {
				set[p] = true
			}
		}
	}
	for _, file := range changes {
		if strings.HasSuffix(file.Path, ".preview/"+acdpair.ManifestName) {
			data, err := os.ReadFile(filepath.Join(repo, filepath.FromSlash(file.Path)))
			var m acdpair.Manifest
			if err == nil && acdpair.Decode(data, &m) == nil && acdpair.SafePath(m.Source.Path) && acdpair.Preview(m.Source.Path)+"/"+acdpair.ManifestName == file.Path {
				set[m.Source.Path] = true
			}
		}
		if acdpair.Eligible(path.Base(file.Path)) {
			set[file.Path] = true
		}
		if file.OldPath != "" && acdpair.Eligible(path.Base(file.OldPath)) {
			set[file.OldPath] = true
		}
	}
	sources := make([]string, 0, len(set))
	for p := range set {
		sources = append(sources, p)
	}
	sort.Strings(sources)
	return sources, nil
}

func acdGroupFor(p string, sources []string) string {
	for _, source := range sources {
		if p == source || strings.HasPrefix(p, acdpair.Preview(source)+"/") && acdpair.Owned(strings.TrimPrefix(p, acdpair.Preview(source)+"/")) {
			return source
		}
	}
	return ""
}

func (g *GitService) prepareACDSave(repo string, paths []string) ([]string, error) {
	if ready := g.requireSaveBranch(repo); !ready.Success {
		return nil, acdSaveFailure(ready.Error, nil)
	}
	state := g.GetMergeState(repo)
	if state.InMerge || state.InSquashMerge || state.InCherryPick || state.InRevert || state.InRebase || state.InAM || state.HasConflicts {
		return nil, acdSaveFailure("Finish or cancel the pending operation before saving selected files.", nil)
	}
	status := g.runner.RunGit(repo, "status", "--porcelain=v1", "-z", "--untracked-files=all")
	if !status.Success {
		return nil, fmt.Errorf("cannot inspect selected changes")
	}
	changes := parseFileChanges(status.Stdout)
	sources, err := knownACDSources(g.runner, repo, changes)
	if err != nil {
		return nil, err
	}
	groups := map[string]bool{}
	selected := map[string]bool{}
	renames := map[string]string{}
	changed := map[string]bool{}
	for _, file := range changes {
		changed[file.Path] = true
	}
	for _, p := range paths {
		if !changed[p] {
			return nil, acdSaveFailure("The selected files have changed. Refresh the project and select the files again.", nil)
		}
		selected[p] = true
		if source := acdGroupFor(p, sources); source != "" {
			groups[source] = true
		}
	}
	for _, file := range changes {
		if selected[file.Path] && file.OldPath != "" && acdpair.Eligible(path.Base(file.Path)) && acdpair.Eligible(path.Base(file.OldPath)) {
			renames[file.Path] = file.OldPath
			groups[file.OldPath] = true
			groups[file.Path] = true
		}
	}
	preview := g.preview
	if preview == nil {
		preview = NewPreviewGenerationService()
	}
	for _, source := range sources {
		if !groups[source] {
			continue
		}
		if !acdpair.SafeSourcePath(source) {
			return nil, acdSaveFailure("An ACD is inside generated output or has an unsupported path. Move it to its own project location before saving.", nil)
		}
		if old := renames[source]; old != "" {
			// Both the new binary and the old complete generated set must match.
			if err := g.relocateACDPreview(preview, repo, old, source); err != nil {
				return nil, acdSaveFailure("The project preview could not be moved safely. Check both project locations and try again.", err)
			}
		}
		if _, err := os.Lstat(filepath.Join(repo, filepath.FromSlash(source))); os.IsNotExist(err) {
			// A renamed source is cleaned only after its destination is published.
			isRenameSource := false
			for _, old := range renames {
				if source == old {
					isRenameSource = true
				}
			}
			if !isRenameSource {
				if err := removeACDOutput(repo, source); err != nil {
					return nil, err
				}
			}
			continue
		}
		sourcePath := filepath.Join(repo, filepath.FromSlash(source))
		if info, err := os.Stat(sourcePath); err == nil && info.Size() <= 1024 {
			data, err := os.ReadFile(sourcePath)
			if err != nil {
				return nil, err
			}
			if _, pointer, _ := acdpair.LFSPointer(data); pointer {
				return nil, acdSaveFailure("Download this ACD's Git LFS content before saving its project.", nil)
			}
		}
		snapshot, readErr := workingACDGroup(repo, source)
		var manifest acdpair.Manifest
		if readErr == nil {
			manifest, readErr = acdpair.ValidateGroup(snapshot, source)
		}
		if readErr != nil {
			result := preview.generatePreview(repo, source, newPreviewOperationID(), true)
			if !result.Success {
				return nil, acdSaveFailure(result.Error, nil)
			}
			snapshot, readErr = workingACDGroup(repo, source)
			if readErr == nil {
				manifest, readErr = acdpair.ValidateGroup(snapshot, source)
			}
			if readErr != nil {
				return nil, acdSaveFailure("The ACD changed while its preview was being generated. Your changes are still available; save again when Studio has finished saving.", readErr)
			}
		}
		destination := filepath.Join(repo, filepath.FromSlash(acdpair.Preview(source)))
		if err := verifyPreviewAttributes(g.runner, repo, destination, destination, ""); err != nil {
			return nil, acdSaveFailure("Project rules change the generated files. Restore their byte-preserving attributes, then save again.", err)
		}
		required := []string{source, acdpair.Preview(source) + "/" + acdpair.ManifestName}
		for _, file := range manifest.Files {
			required = append(required, acdpair.Preview(source)+"/"+file.Path)
		}
		ignored := g.runner.RunGitWithStdin(repo, strings.Join(required, "\x00")+"\x00", "check-ignore", "-z", "--stdin")
		if ignored.Success || ignored.ExitCode != 1 {
			return nil, acdSaveFailure("The ACD or required generated files are ignored. Update this project's ignore rules, then save the complete project again.", nil)
		}
	}
	status = g.runner.RunGit(repo, "status", "--porcelain=v1", "-z", "--untracked-files=all")
	if !status.Success {
		return nil, fmt.Errorf("cannot inspect generated changes")
	}
	var prepared []string
	for _, file := range parseFileChanges(status.Stdout) {
		if selected[file.Path] || groups[acdGroupFor(file.Path, sources)] || file.OldPath != "" && groups[acdGroupFor(file.OldPath, sources)] {
			prepared = append(prepared, file.Path)
		}
	}
	return prepared, nil
}

func removeACDOutput(repo, source string) error {
	root := filepath.Join(repo, filepath.FromSlash(acdpair.Preview(source)))
	if _, err := os.Lstat(root); os.IsNotExist(err) {
		return nil
	}
	if err := previewPhysicalPath(root); err != nil {
		return err
	}
	if err := validatePreviewDestination(NewCommandRunner(), repo, root); err != nil {
		return fmt.Errorf("cannot establish ownership of %s: %w", root, err)
	}
	// The vendor subtree is wholly owned, while wrapper siblings are not.
	content := filepath.Join(root, acdpair.ContentRoot)
	if err := filepath.WalkDir(content, func(p string, entry os.DirEntry, err error) error {
		if os.IsNotExist(err) {
			return nil
		}
		if err != nil {
			return err
		}
		return previewPhysicalPath(p)
	}); err != nil {
		return err
	}
	if err := os.RemoveAll(content); err != nil {
		return err
	}
	for _, name := range []string{acdpair.ManifestName, ".gitattributes"} {
		p := filepath.Join(root, name)
		if _, err := os.Lstat(p); os.IsNotExist(err) {
			continue
		}
		if err := previewPhysicalPath(p); err != nil {
			return err
		}
		if err := os.Remove(p); err != nil {
			return err
		}
	}
	_ = os.Remove(root) // Nonempty wrappers retain their unrelated files.
	return nil
}

func (g *GitService) relocateACDPreview(s *PreviewGenerationService, repo, old, source string) error {
	oldRoot := filepath.Join(repo, filepath.FromSlash(acdpair.Preview(old)))
	if _, err := os.Lstat(oldRoot); os.IsNotExist(err) {
		return nil
	}
	destination := filepath.Join(repo, filepath.FromSlash(acdpair.Preview(source)))
	sameDestination := destination == oldRoot
	if info, err := os.Stat(destination); err == nil {
		oldInfo, oldErr := os.Stat(oldRoot)
		sameDestination = oldErr == nil && os.SameFile(info, oldInfo)
		if !sameDestination {
			return fmt.Errorf("rename destination already exists")
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	regenerate := func() error {
		// Keep the old output until the renamed source has a complete preview.
		result := s.generatePreview(repo, source, newPreviewOperationID(), true)
		if !result.Success {
			return fmt.Errorf("%s", result.Error)
		}
		if sameDestination {
			return nil
		}
		return removeACDOutput(repo, old)
	}
	data, err := os.ReadFile(filepath.Join(oldRoot, acdpair.ManifestName))
	if os.IsNotExist(err) {
		// Missing provenance cannot be reused. Establish ownership before
		// regenerating from the renamed ACD.
		if err := validatePreviewDestination(g.runner, repo, oldRoot); err != nil {
			return err
		}
		return regenerate()
	}
	if err != nil {
		return err
	}
	var manifest acdpair.Manifest
	if err := acdpair.Decode(data, &manifest); err != nil {
		return err
	}
	if manifest.Source.Path != old {
		return fmt.Errorf("preview ownership changed")
	}
	if err := acdpair.VerifyManifest(manifest); err != nil {
		return regenerate()
	}
	// Hash the actual new source; rename detection alone is not provenance.
	file, err := os.Open(filepath.Join(repo, filepath.FromSlash(source)))
	if err != nil {
		return err
	}
	digest, err := acdpair.Hash(file)
	file.Close()
	if err != nil {
		return err
	}
	if digest != manifest.Source.Digest {
		return regenerate()
	}
	for _, entry := range manifest.Files {
		if !acdpair.SafePath(entry.Path) || !acdpair.Owned(entry.Path) {
			return fmt.Errorf("invalid preview ownership")
		}
		p := filepath.Join(oldRoot, filepath.FromSlash(entry.Path))
		if err := previewPhysicalPath(p); err != nil {
			return err
		}
		f, err := os.Open(p)
		if err != nil {
			return err
		}
		actual, err := acdpair.Hash(f)
		f.Close()
		if err != nil || actual != entry.Digest {
			return fmt.Errorf("preview changed during rename")
		}
	}
	temporary, err := os.MkdirTemp("", "iofabrik-acd-rename-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(temporary)
	if err := copyPreviewTree(filepath.Join(oldRoot, acdpair.ContentRoot), filepath.Join(temporary, acdpair.ContentRoot)); err != nil {
		return err
	}
	if err := copyFile(filepath.Join(oldRoot, ".gitattributes"), filepath.Join(temporary, ".gitattributes")); err != nil {
		return err
	}
	manifest.Source.Path = source
	if err := previewWriteJSON(filepath.Join(temporary, acdpair.ManifestName), manifest); err != nil {
		return err
	}
	before, err := capturePreviewContext(s.runner, repo, destination)
	if err != nil {
		return err
	}
	if err := s.publishPreview(before, temporary, newPreviewOperationID()); err != nil {
		return err
	}
	if sameDestination {
		return nil
	}
	return removeACDOutput(repo, old)
}
