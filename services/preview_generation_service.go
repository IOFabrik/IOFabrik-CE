package services

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"iofabrik/internal/acdpair"
)

const previewBusyMessage = "Another preview is being generated. Wait for it to finish, then try again."

var previewOperationPattern = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

func validPreviewOperationID(id string) bool { return previewOperationPattern.MatchString(id) }

func newPreviewOperationID() string {
	var id [16]byte
	if _, err := rand.Read(id[:]); err != nil {
		return ""
	}
	id[6] = (id[6] & 15) | 64
	id[8] = (id[8] & 63) | 128
	return fmt.Sprintf("%x-%x-%x-%x-%x", id[:4], id[4:6], id[6:8], id[8:10], id[10:])
}

type PreviewGenerationService struct {
	app              *application.App
	runner           *CommandRunner
	stateDir         string
	mu               sync.Mutex
	closing          bool
	active           sync.WaitGroup
	platformReady    func() error
	resolveHelper    func() (string, error)
	helperTimeout    time.Duration // Overrides the limit of each task in tests.
	runHelper        func(context.Context, string, io.Writer, io.Writer, string, ...string) CommandResult
	openFile         func(string) error
	publicationFault func(string) error
	onProgress       func(ProgressUpdate)
	fileWatcher      *FileWatcherService
}

func NewPreviewGenerationService(watchers ...*FileWatcherService) *PreviewGenerationService {
	runner := NewCommandRunner()
	runner.previewOwner = true
	s := &PreviewGenerationService{runner: runner, stateDir: previewStateDirectory(),
		platformReady: previewPlatformReady, resolveHelper: resolvePreviewHelper, openFile: openAssociatedFile,
		runHelper: runner.runWithWriters}
	if len(watchers) != 0 {
		s.fileWatcher = watchers[0]
	}
	return s
}

func (s *PreviewGenerationService) SetApp(app *application.App) {
	s.app = app
	if !licensedLDSDK() {
		return
	}
	if !filepath.IsAbs(s.stateDir) {
		return
	}
	// Reconcile interrupted directory swaps before the first project is opened.
	entries, _ := os.ReadDir(filepath.Join(s.stateDir, "transactions"))
	for _, entry := range entries {
		if entry.IsDir() || filepath.Ext(entry.Name()) != ".json" {
			continue
		}
		data, err := os.ReadFile(filepath.Join(s.stateDir, "transactions", entry.Name()))
		if err != nil || len(data) > 16384 {
			continue
		}
		var record previewTransaction
		if json.Unmarshal(data, &record) != nil || !filepath.IsAbs(record.Root) {
			continue
		}
		common, err := gitCommonDirPath(s.runner, record.Root)
		if err != nil {
			continue
		}
		globalRelease, err := acquirePreviewLock(filepath.Join(s.stateDir, "app-operation.lock"), true)
		if err != nil {
			continue
		}
		release, err := acquirePreviewLock(filepath.Join(s.stateDir, "repo-locks", previewPathKey(common)+".lock"), true)
		if err == nil {
			if err := recoverPreviewPublication(s.stateDir, record.Root); err != nil {
				GetDebugLogger().Log(LogLevelError, LogCategoryError, "PreviewGenerationService.Recover", previewRecoveryMessage, LogDetails{Error: err.Error()}, 0)
			}
			release()
		}
		globalRelease()
	}
}

// Wails waits for this lifecycle method during normal exit. We deliberately do
// not cancel an SDK call merely because the user closed the window.
func (s *PreviewGenerationService) ServiceShutdown() error {
	s.mu.Lock()
	s.closing = true
	s.mu.Unlock()
	s.active.Wait()
	return nil
}

func (s *PreviewGenerationService) emit(task sdkTask, id, stage string) {
	update := ProgressUpdate{OperationID: id, Phase: stage, Percent: -1, Message: task.stages[stage]}
	if s.onProgress != nil {
		s.onProgress(update)
	}
	if s.app != nil {
		s.app.Event.Emit("preview-progress", update)
	}
}

// DiscardPreview prevents an in-flight request from publishing after the user
// closes or changes the open project. SDK cleanup finishes independently.
func (s *PreviewGenerationService) DiscardPreview(repoPath string) OperationResult {
	release, _ := previewMutationLease(repoPath)
	defer release()
	return successOp("Pending preview discarded")
}

// GeneratePreview is explicit and synchronous: a second request is refused,
// never queued. The UI supplies a UUID before subscribing to stage events.
func (s *PreviewGenerationService) GeneratePreview(repoPath, sourcePath, operationID string) OperationResult {
	if err := s.runner.projectWrite.check(repoPath); err != nil {
		return failedOp(err.Error())
	}
	fail := func(message string, err error) OperationResult { return sdkFailure("GeneratePreview", message, err) }
	done, refused, err := s.startSDKRequest(operationID, previewTask)
	if refused != "" {
		return fail(refused, err)
	}
	defer done()
	root, err := previewRoot(s.runner, repoPath)
	if err != nil {
		return fail("Open a project with tracking enabled, then generate its preview.", err)
	}
	if !filepath.IsAbs(sourcePath) {
		sourcePath = filepath.Join(root, sourcePath)
	}
	sourcePath = filepath.Clean(sourcePath)
	relativeSource, err := filepath.Rel(root, sourcePath)
	if err != nil || !previewWithin(root, sourcePath) || !acdpair.SafeSourcePath(filepath.ToSlash(relativeSource)) {
		return fail("Select an ACD file with a simple name inside the open project.", nil)
	}
	if err := previewPhysicalPath(sourcePath); err != nil {
		return fail("This ACD cannot be read safely. Choose a regular file inside the project, without links or junctions.", err)
	}
	info, err := os.Stat(sourcePath)
	if err != nil || !info.Mode().IsRegular() {
		return fail("The selected ACD is unavailable. Check the file and try again.", err)
	}
	destination := strings.TrimSuffix(sourcePath, filepath.Ext(sourcePath)) + ".preview"
	common, err := gitCommonDirPath(s.runner, root)
	if err != nil {
		return fail("Cannot check the project location. Reopen the project and try again.", err)
	}
	if previewWithin(common, sourcePath) || previewWithin(root, s.stateDir) {
		return fail("Choose an ACD in the project working folder, separate from app storage.", nil)
	}
	globalRelease, err := acquirePreviewLock(filepath.Join(s.stateDir, "app-operation.lock"), true)
	if err != nil {
		return fail(previewBusyMessage, nil)
	}
	defer globalRelease()
	repoRelease, err := acquirePreviewLock(filepath.Join(s.stateDir, "repo-locks", previewPathKey(common)+".lock"), true)
	if err != nil {
		return fail("The project is changing. Finish the current operation, then generate the preview again.", err)
	}
	recoveryErr := recoverPreviewPublication(s.stateDir, root)
	requestMutation, mutationErr := previewMutationID(common)
	repoRelease()
	if recoveryErr != nil {
		return fail("A previous preview needs recovery. Check the project and retained recovery files before generating another preview.", recoveryErr)
	}
	if mutationErr != nil {
		return fail("Cannot verify the project location. Reopen the project and try again.", mutationErr)
	}
	s.emit(previewTask, operationID, "starting")
	if err := validatePreviewDestination(destination); err != nil {
		return fail("The preview folder cannot be replaced safely. Check its permissions and remove links or special files, then select Generate preview again.", err)
	}
	before, err := capturePreviewContext(s.runner, root, destination, sourcePath)
	if err != nil {
		return fail("Cannot verify the project location. Reopen the project and try again.", err)
	}
	if before.MutationID != requestMutation {
		return fail("Preview discarded because the project changed. Generate it again for the current file.", errPreviewDiscarded)
	}
	result, release, message, err := s.runSDK(previewTask, operationID, sourcePath, nil)
	if message != "" {
		return fail(message, err)
	}
	defer release()
	manifest := *result.Manifest
	if manifest.Source.SHA256 != before.SourceHash {
		return fail("The ACD changed during generation. Generate the preview again for the current file.", nil)
	}
	manifest.Source.Path = filepath.ToSlash(relativeSource)

	if err := previewWriteJSON(filepath.Join(result.OutputRoot, acdpair.ManifestName), manifest); err != nil {
		return fail("The preview could not be recorded. Check free disk space and try again.", err)
	}
	s.emit(previewTask, operationID, "publish")
	if err := s.publishPreview(before, result.OutputRoot, operationID); err != nil {
		message := "The complete preview could not be published. Check free disk space and folder permissions, then try again."
		if errors.Is(err, errPreviewDiscarded) {
			message = "Preview discarded because the project changed. Generate it again for the current file."
		}
		if strings.Contains(err.Error(), "attribute") {
			message = "Project attributes would change the generated files. Remove overriding rules for this preview from local attributes, then try again."
		}
		return fail(message, err)
	}
	return successOp("Preview generated")
}

type previewLimitedWriter struct {
	buffer bytes.Buffer
	limit  int
}

func (w *previewLimitedWriter) Write(p []byte) (int, error) {
	size := len(p)
	remaining := w.limit - w.buffer.Len()
	if remaining > 0 {
		if len(p) > remaining {
			p = p[:remaining]
		}
		w.buffer.Write(p)
	}
	return size, nil
}
func (w *previewLimitedWriter) String() string { return w.buffer.String() }

func previewReadLimited(path string, limit int64) ([]byte, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err == nil && int64(len(data)) > limit {
		return data[:limit], fmt.Errorf("preview record exceeds size limit")
	}
	return data, err
}
