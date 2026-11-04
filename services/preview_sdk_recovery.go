package services

import (
	"encoding/json"
	"os"
	"path/filepath"
)

// The caller owns app-operation.lock. Holding sdk.lock also excludes live
// standalone helpers, including older builds that require marker removal.
func (s *PreviewGenerationService) recoverSDKWork() error {
	if err := previewPhysicalPath(s.stateDir); err != nil {
		return err
	}
	release, err := acquirePreviewLock(filepath.Join(s.stateDir, "sdk.lock"), true)
	if err != nil {
		return err
	}
	defer release()
	// Legacy records could describe a standalone helper. Retire the markers
	// themselves, but only app-work records authorize directory cleanup.
	for _, name := range []string{"app-inflight.json", "sdk-interrupted.json", "sdk-interrupted.json.tmp"} {
		if err := os.Remove(filepath.Join(s.stateDir, name)); err != nil && !os.IsNotExist(err) {
			// Current helpers can proceed. A pinned older helper will report
			// sdkCleanupRequired if it still needs the marker removed.
			GetDebugLogger().Log(LogLevelError, LogCategoryError, "PreviewGenerationService.Recover", "Could not retire an old SDK record.", LogDetails{Error: err.Error()}, 0)
		}
	}

	// Keep one record per app attempt. A locked old file remains eligible for
	// cleanup on later retries without blocking a new operation. Standalone
	// callers own their own directories and never create these records.
	records := filepath.Join(s.stateDir, "app-work")
	if err := os.MkdirAll(records, 0700); err != nil {
		return err
	}
	if err := previewPhysicalPath(records); err != nil {
		return err
	}
	entries, err := os.ReadDir(records)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if entry.Type().IsRegular() && validPreviewOperationID(entry.Name()) {
			s.cleanupSDKWork(filepath.Join(records, entry.Name()))
		}
	}
	return nil
}

// Use the same physical identity as preview publication. The operation UUID
// locates a path; it does not identify the directory currently occupying it.
func sdkWorkspaceIdentity(work string) (string, error) {
	if err := previewPhysicalPath(filepath.Dir(work)); err != nil {
		return "", err
	}
	return previewFileIdentity(work)
}

func (s *PreviewGenerationService) cleanupSDKWork(record string) {
	work := filepath.Join(s.stateDir, "operations", filepath.Base(record))
	data, err := previewReadLimited(record, 256)
	var expected string
	if err == nil && json.Unmarshal(data, &expected) == nil && expected != "" {
		var current string
		current, err = sdkWorkspaceIdentity(work)
		if err == nil && current == expected {
			err = os.RemoveAll(work)
		}
	}
	if err == nil || os.IsNotExist(err) {
		err = os.Remove(record)
	}
	if err != nil && !os.IsNotExist(err) {
		GetDebugLogger().Log(LogLevelError, LogCategoryError, "PreviewGenerationService.Recover", "Could not remove temporary preview files.", LogDetails{Error: err.Error()}, 0)
	}
}
