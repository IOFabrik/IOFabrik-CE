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
	for _, name := range []string{"sdk-interrupted.json", "sdk-interrupted.json.tmp"} {
		if err := os.Remove(filepath.Join(s.stateDir, name)); err != nil && !os.IsNotExist(err) {
			// Current helpers can proceed. A pinned older helper will report
			// sdkCleanupRequired if it still needs the marker removed.
			GetDebugLogger().Log(LogLevelError, LogCategoryError, "PreviewGenerationService.Recover", "Could not retire an old SDK record.", LogDetails{Error: err.Error()}, 0)
		}
	}

	s.recoverLegacySDKWork()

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
			s.cleanupSDKWork(entry.Name(), filepath.Join(records, entry.Name()))
		}
	}
	return nil
}

// Only legacy records with both fields came from an app attempt. Retire a
// corrupt record without following its operation ID into another caller's work.
func (s *PreviewGenerationService) recoverLegacySDKWork() {
	path := filepath.Join(s.stateDir, "app-inflight.json")
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || previewPhysicalPath(path) != nil {
		return
	}
	if info.Size() <= 4096 {
		data, err := previewReadLimited(path, 4096)
		if err != nil {
			return
		}
		var prior struct {
			OperationID string `json:"operationId"`
			BootID      string `json:"bootId"`
		}
		if json.Unmarshal(data, &prior) == nil && prior.BootID != "" && validPreviewOperationID(prior.OperationID) {
			s.cleanupSDKWork(prior.OperationID, path)
			return
		}
	}
	_ = os.Remove(path)
}

func (s *PreviewGenerationService) cleanupSDKWork(id, record string) {
	work := filepath.Join(s.stateDir, "operations", id)
	err := previewPhysicalPath(work)
	if err == nil {
		err = os.RemoveAll(work)
	}
	if err == nil || os.IsNotExist(err) {
		err = os.Remove(record)
	}
	if err != nil && !os.IsNotExist(err) {
		GetDebugLogger().Log(LogLevelError, LogCategoryError, "PreviewGenerationService.Recover", "Could not remove temporary preview files.", LogDetails{Error: err.Error()}, 0)
	}
}
