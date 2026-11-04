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
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"iofabrik/internal/acdpair"
	"iofabrik/internal/ldsdkprotocol"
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
	helperTimeout    time.Duration
	runHelper        func(context.Context, string, io.Writer, io.Writer, string, ...string) CommandResult
	publicationFault func(string) error
	onProgress       func(ProgressUpdate)
	fileWatcher      *FileWatcherService
}

func NewPreviewGenerationService(watchers ...*FileWatcherService) *PreviewGenerationService {
	runner := NewCommandRunner()
	runner.previewOwner = true
	s := &PreviewGenerationService{runner: runner, stateDir: previewStateDirectory(),
		platformReady: previewPlatformReady, resolveHelper: resolvePreviewHelper, helperTimeout: 5 * time.Minute,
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

func (s *PreviewGenerationService) emit(id, stage string) {
	messages := map[string]string{"starting": "Checking the project and preview tools…", "copy": "Copying the selected ACD…",
		"export": "Exporting the copied project with Logix Designer…", "explode": "Generating project files…", "publish": "Publishing the complete preview…"}
	update := ProgressUpdate{OperationID: id, Phase: stage, Percent: -1, Message: messages[stage]}
	if s.onProgress != nil {
		s.onProgress(update)
	}
	if s.app != nil {
		s.app.Event.Emit("preview-progress", update)
	}
}

// The app lock serializes app instances. Standalone and orphaned helpers also
// hold sdk.lock with FileShare.None, so acquire it before touching legacy state.
// Release it before launching the helper, which takes its own lock atomically.
func (s *PreviewGenerationService) recoverSDKWork() error {
	release, err := acquirePreviewLock(filepath.Join(s.stateDir, "sdk.lock"), true)
	if err != nil {
		return err
	}
	defer release()
	if err := previewPhysicalPath(s.stateDir); err != nil {
		return err
	}
	// Pinned v3 helpers refuse a stale marker and create the temporary file
	// exclusively. A forced exit can leave either one behind.
	for _, name := range []string{"sdk-interrupted.json", "sdk-interrupted.json.tmp"} {
		if err := os.Remove(filepath.Join(s.stateDir, name)); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	// Only reclaim work named by the app's own record. Standalone helpers
	// can retain separate operations in this directory.
	path := filepath.Join(s.stateDir, "app-inflight.json")
	if err := previewPhysicalPath(path); err == nil {
		var prior struct {
			OperationID string `json:"operationId"`
		}
		if data, err := previewReadLimited(path, 4096); err == nil && json.Unmarshal(data, &prior) == nil && validPreviewOperationID(prior.OperationID) {
			work := filepath.Join(s.stateDir, "operations", prior.OperationID)
			if previewPhysicalPath(work) == nil {
				if err := os.RemoveAll(work); err != nil {
					GetDebugLogger().Log(LogLevelError, LogCategoryError, "PreviewGenerationService.Recover", "Could not remove temporary preview files.", LogDetails{Error: err.Error()}, 0)
				}
			}
		}
	}
	return nil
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
	if !licensedLDSDK() {
		return failedOp("LDSDK features are disabled. A valid application license is required to generate previews.")
	}
	s.mu.Lock()
	if s.closing {
		s.mu.Unlock()
		return failedOp("The app is closing. Reopen it to generate a preview.")
	}
	s.active.Add(1)
	s.mu.Unlock()
	defer s.active.Done()
	fail := func(message string, err error) OperationResult {
		if err != nil {
			GetDebugLogger().Log(LogLevelError, LogCategoryError, "PreviewGenerationService.GeneratePreview", message, LogDetails{Error: err.Error()}, 0)
		}
		return failedOp(message)
	}
	if !validPreviewOperationID(operationID) {
		return fail("This preview request is invalid. Select Generate preview again.", nil)
	}
	if !filepath.IsAbs(s.stateDir) {
		return fail("Cannot locate Windows app storage. Check your Windows profile and reopen the app.", nil)
	}
	if runtime.GOOS != "windows" && s.platformReady == nil {
		return fail("Preview generation requires Windows x64 with Logix Designer SDK installed.", nil)
	}
	if err := s.platformReady(); err != nil {
		return fail("Preview generation requires Windows x64.", err)
	}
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
	s.emit(operationID, "starting")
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
	helper, err := s.resolveHelper()
	if err != nil {
		return fail("The preview tools are missing or changed. Reinstall the complete app build, including its helper folder, then try again.", err)
	}
	if err := s.recoverSDKWork(); err != nil {
		if previewLockBusy(err) {
			return fail(previewBusyMessage, err)
		}
		return fail("Cannot prepare temporary preview files. Check app storage permissions and try again.", err)
	}
	work := filepath.Join(s.stateDir, "operations", operationID)
	if err := os.MkdirAll(filepath.Dir(work), 0700); err != nil {
		return fail("Cannot prepare the preview. Check free disk space and app folder permissions.", err)
	}
	if err := os.Mkdir(work, 0700); err != nil {
		return fail("Cannot prepare this request. Select Generate preview again and check free disk space.", err)
	}
	if err := previewPhysicalPath(work); err != nil {
		return fail("App storage contains an unsupported link. Reinstall the app in a regular folder.", err)
	}
	request := ldsdkprotocol.Request{ProtocolVersion: ldsdkprotocol.Version, OperationID: operationID, Operation: "exportExplode", SourceACDPath: sourcePath, WorkDirectory: work}
	requestPath := filepath.Join(work, "request.json")
	if err := previewWriteJSON(requestPath, request); err != nil {
		return fail("Cannot write the preview request. Check free disk space and try again.", err)
	}
	appRecord := filepath.Join(s.stateDir, "app-inflight.json")
	// Older app versions require a nonempty bootId to migrate this record.
	if err := previewWriteJSON(appRecord, map[string]string{"operationId": operationID, "bootId": "helper-lock-v1"}); err != nil {
		return fail("Cannot record the preview request. Check app storage permissions and try again.", err)
	}
	stdout := &previewProgressWriter{id: operationID, emit: s.emit}
	stderr := &previewLimitedWriter{limit: 8192}
	// The verified samples took 26–57 seconds. Give this SDK operation five
	// minutes, without changing the ordinary CommandRunner timeout.
	ctx, cancel := context.WithTimeout(context.Background(), s.helperTimeout)
	defer cancel()
	process := s.runHelper(ctx, work, stdout, stderr, helper, "--request", requestPath)
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return fail("The preview timed out waiting for Logix Designer SDK. Select Generate preview to try again.", ctx.Err())
	}
	data, readErr := previewReadLimited(filepath.Join(work, "result.json"), acdpair.MaxManifestBytes)
	if readErr != nil {
		return fail("The preview helper stopped without returning a result. Select Generate preview to try again.", fmt.Errorf("helper: %s; %s; result: %v", process.Error, stderr.String(), readErr))
	}
	result, resultErr := ldsdkprotocol.ValidateResult(data, request, process.Success)
	if resultErr != nil || stdout.invalid || stdout.buffer.Len() != 0 {
		return fail("The preview helper returned an incomplete result. Try again. If this continues, reinstall the complete app build.", resultErr)
	}
	if !result.Success {
		// Keep this attempt's diagnostics until the next request. Never show
		// arbitrary log text, which can contain paths and authentication data.
		diagnostics, _ := previewReadLimited(filepath.Join(work, "diagnostics.log"), 16384)
		message := previewFailureMessage(result.FailureCode)
		if result.FailureCode == "exportFailed" {
			if match := missingLogixVersion.FindSubmatch(diagnostics); match != nil {
				message = fmt.Sprintf("Logix Designer version %s is not installed. Use that version or select a compatible ACD.", match[1])
			}
		}
		return fail(message, fmt.Errorf("helper failure %s; diagnostics: %s; %s", result.FailureCode, diagnostics, stderr.String()))
	}
	defer os.Remove(appRecord)
	defer os.RemoveAll(work)
	manifest := *result.Manifest
	if manifest.Source.SHA256 != before.SourceHash {
		return fail("The ACD changed during generation. Generate the preview again for the current file.", nil)
	}
	manifest.Source.Path = filepath.ToSlash(relativeSource)

	if err := previewWriteJSON(filepath.Join(result.OutputRoot, acdpair.ManifestName), manifest); err != nil {
		return fail("The preview could not be recorded. Check free disk space and try again.", err)
	}
	s.emit(operationID, "publish")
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

var missingLogixVersion = regexp.MustCompile(`OperationFailedException: Required Logix Designer version: ([0-9]{1,3}(?:\.[0-9]{1,3}){0,3}) is not installed\.`)

func previewFailureMessage(code string) string {
	switch code {
	case "busy":
		return "Another SDK preview is running. Wait for it to finish, then try again."
	case "sdkCleanupRequired":
		return "The SDK helper could not start this attempt. Select Generate preview to try again."
	case "sourceChanged":
		return "The copied ACD changed during export. Wait for Studio to finish saving, then generate the preview again."
	case "copyFailed":
		return "The ACD could not be copied. Close programs locking the file, check free disk space, and try again."
	case "exportFailed", "invalidExport":
		return "Logix Designer SDK could not export this ACD. Check its version and SDK activation, then try again."
	case "explodeFailed", "invalidOutput":
		return "The export could not be turned into a preview. Check SDK support for this project's protected content and try again."
	default:
		return "The preview could not be generated. Check the selected ACD and the complete app installation, then try again."
	}
}

type previewProgressWriter struct {
	id      string
	buffer  bytes.Buffer
	invalid bool
	emit    func(string, string)
}

func (w *previewProgressWriter) Write(p []byte) (int, error) {
	if w.buffer.Len()+len(p) > 65536 {
		w.invalid = true
		return len(p), nil
	}
	w.buffer.Write(p)
	for {
		line, err := w.buffer.ReadString('\n')
		if err != nil {
			w.buffer.WriteString(line)
			break
		}
		var update ldsdkprotocol.Progress
		if json.Unmarshal([]byte(line), &update) != nil || update.ProtocolVersion != ldsdkprotocol.Version || update.OperationID != w.id {
			w.invalid = true
			continue
		}
		switch update.Stage {
		case "copy", "export", "explode":
			w.emit(w.id, update.Stage)
		default:
			w.invalid = true
		}
	}
	return len(p), nil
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
