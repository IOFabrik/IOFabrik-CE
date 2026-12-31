package services

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"

	"iofabrik/internal/acdpair"
	"iofabrik/internal/ldsdkprotocol"
)

// sdkTask holds the user-facing words of one helper operation.
type sdkTask struct {
	operation, name, action, purpose string
	timeout                          time.Duration
	stages                           map[string]string
	failure                          func(string) string
}

var previewTask = sdkTask{
	operation: ldsdkprotocol.OperationExport, name: "preview", action: "Generate preview", purpose: "generate previews",
	// The verified samples took 26–57 seconds. Give this SDK operation five
	// minutes, without changing the ordinary CommandRunner timeout.
	timeout: 5 * time.Minute,
	stages: map[string]string{"starting": "Checking the project and preview tools…", "copy": "Copying the selected ACD…",
		"export": "Exporting the copied project with Logix Designer…", "explode": "Generating project files…", "publish": "Publishing the complete preview…"},
	failure: previewFailureMessage,
}

var rebuildTask = sdkTask{
	operation: ldsdkprotocol.OperationRebuild, name: "rebuild", action: "Rebuild ACD", purpose: "rebuild ACD files",
	// A rebuild opens the project twice.
	timeout: 10 * time.Minute,
	stages: map[string]string{"starting": "Checking the project and preview tools…", "reconstruct": "Preparing the merged project files…",
		"build": "Building the ACD with Logix Designer…", "export": "Reading the new ACD with Logix Designer…", "explode": "Comparing the new ACD with the merged files…"},
	failure: rebuildFailureMessage,
}

// startSDKRequest admits one request. Call done when it finishes. Otherwise,
// refused explains why the request cannot start.
func (s *PreviewGenerationService) startSDKRequest(operationID string, task sdkTask) (done func(), refused string, err error) {
	if !licensedLDSDK() {
		return nil, "LDSDK features are disabled. A valid application license is required to " + task.purpose + ".", nil
	}
	s.mu.Lock()
	if s.closing {
		s.mu.Unlock()
		return nil, "The app is closing. Reopen it, then select " + task.action + " again.", nil
	}
	s.active.Add(1)
	s.mu.Unlock()
	switch {
	case !validPreviewOperationID(operationID):
		refused = "This request is invalid. Select " + task.action + " again."
	case !filepath.IsAbs(s.stateDir):
		refused = "Cannot locate Windows app storage. Check your Windows profile and reopen the app."
	case runtime.GOOS != "windows" && s.platformReady == nil:
		refused = "Windows x64 with Logix Designer SDK is required to " + task.purpose + "."
	default:
		if err = s.platformReady(); err != nil {
			refused = "Windows x64 is required to " + task.purpose + "."
		}
	}
	if refused != "" {
		s.active.Done()
		return nil, refused, err
	}
	return s.active.Done, "", nil
}

func sdkFailure(method, message string, err error) OperationResult {
	if err != nil {
		GetDebugLogger().Log(LogLevelError, LogCategoryError, "PreviewGenerationService."+method, message, LogDetails{Error: err.Error()}, 0)
	}
	return failedOp(message)
}

// runSDK starts the helper in its own work folder and returns a validated
// result. The caller holds app-operation.lock, and calls release after it has
// taken the output. A nonempty message reports a failure. Its work folder stays
// for diagnostics until the next request. input writes the project files for a
// rebuild; a preview reads source instead.
func (s *PreviewGenerationService) runSDK(task sdkTask, operationID, source string, input func(string) error) (result ldsdkprotocol.Result, release func(), message string, err error) {
	failed := func(message string, err error) (ldsdkprotocol.Result, func(), string, error) {
		return result, nil, message, err
	}
	helper, err := s.resolveHelper()
	var sdk *previewSDKFilesError
	if errors.As(err, &sdk) {
		return failed("Cannot find the Logix Designer SDK files that IOFabrik needs. Install Logix Designer SDK "+sdk.version+", then try again.", err)
	}
	if err != nil {
		return failed("The preview tools are missing or changed. Run the IOFabrik installer again, then try again.", err)
	}
	if err := s.recoverSDKWork(); err != nil {
		if previewLockBusy(err) {
			return failed(previewBusyMessage, err)
		}
		return failed("Cannot prepare temporary "+task.name+" files. Check app storage permissions and try again.", err)
	}
	work := filepath.Join(s.stateDir, "operations", operationID)
	if err := os.MkdirAll(filepath.Dir(work), 0700); err != nil {
		return failed("Cannot prepare the "+task.name+". Check free disk space and app folder permissions.", err)
	}
	if err := os.Mkdir(work, 0700); err != nil {
		return failed("Cannot prepare this request. Select "+task.action+" again and check free disk space.", err)
	}
	workID, err := sdkWorkspaceIdentity(work)
	if err != nil {
		return failed("App storage contains an unsupported link. Reinstall the app in a regular folder.", err)
	}
	// Record ownership before the helper can copy private project data.
	appRecord := filepath.Join(s.stateDir, "app-work", operationID)
	if err := previewWriteJSON(appRecord, workID); err != nil {
		_ = os.Remove(work) // still empty
		return failed("Cannot record the "+task.name+" request. Check app storage permissions and try again.", err)
	}
	if input != nil {
		source = filepath.Join(work, ldsdkprotocol.InputDirectory)
		if err := input(source); err != nil {
			return failed("The merged project files could not be prepared. Check free disk space, then select "+task.action+" again.", err)
		}
	}
	request := ldsdkprotocol.Request{ProtocolVersion: ldsdkprotocol.Version, OperationID: operationID, Operation: task.operation, SourcePath: source, WorkDirectory: work}
	requestPath := filepath.Join(work, "request.json")
	if err := previewWriteJSON(requestPath, request); err != nil {
		return failed("Cannot write the "+task.name+" request. Check free disk space and try again.", err)
	}
	stdout := &previewProgressWriter{id: operationID, task: task, emit: s.emit}
	stderr := &previewLimitedWriter{limit: 8192}
	ctx, cancel := context.WithTimeout(context.Background(), cmp.Or(s.helperTimeout, task.timeout))
	defer cancel()
	process := s.runHelper(ctx, work, stdout, stderr, helper, "--request", requestPath)
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return failed("The "+task.name+" timed out waiting for Logix Designer SDK. Select "+task.action+" to try again.", ctx.Err())
	}
	data, readErr := previewReadLimited(filepath.Join(work, "result.json"), acdpair.MaxManifestBytes)
	if readErr != nil {
		message := "The preview helper stopped without returning a result. Try again. If this continues, check the .NET 10 and Logix Designer SDK installations."
		if !os.IsNotExist(readErr) {
			message = "The " + task.name + " result could not be read. Check app storage and try again."
		} else if strings.Contains(stderr.String(), "You must install or update .NET") || strings.Contains(stderr.String(), "You must install .NET") {
			message = "The preview helper requires the .NET 10 x64 runtime. Install it, then select " + task.action + " again."
		}
		return failed(message, fmt.Errorf("helper: %s; %s; result: %v", process.Error, stderr.String(), readErr))
	}
	validated, resultErr := ldsdkprotocol.ValidateResult(data, request, process.Success)
	if resultErr != nil || stdout.invalid || stdout.buffer.Len() != 0 {
		return failed("The preview helper returned an incomplete result. Try again. If this continues, reinstall the complete app build.", resultErr)
	}
	result = validated
	if !result.Success {
		// Never show arbitrary log text, which can contain paths and
		// authentication data.
		diagnostics, _ := previewReadLimited(filepath.Join(work, "diagnostics.log"), 16384)
		message := task.failure(result.FailureCode)
		if result.FailureCode == "exportFailed" || result.FailureCode == "buildFailed" || result.FailureCode == "versionUnavailable" {
			if match := missingLogixVersion.FindSubmatch(diagnostics); match != nil {
				message = fmt.Sprintf("Logix Designer version %s is not installed. Use that version or select a compatible ACD.", match[1])
				if task.operation == ldsdkprotocol.OperationRebuild {
					message = fmt.Sprintf("Logix Designer version %s is not installed. Install that version to rebuild this ACD.", match[1])
				}
			} else if detail := previewSDKServiceProblem(); detail != "" {
				message = detail
			}
		}
		return failed(message, fmt.Errorf("helper failure %s; diagnostics: %s; %s", result.FailureCode, diagnostics, stderr.String()))
	}
	return result, func() { s.cleanupSDKWork(appRecord) }, "", nil
}

var missingLogixVersion = regexp.MustCompile(`Required Logix Designer version: ([0-9]{1,3}(?:\.[0-9]{1,3}){0,3}) is not installed\.`)

func previewFailureMessage(code string) string {
	switch code {
	case "busy":
		return "Another SDK preview is running. Wait for it to finish, then try again."
	case "sourceChanged":
		return "The ACD changed while preparing the preview. Wait for Studio to finish saving, then generate the preview again."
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

func rebuildFailureMessage(code string) string {
	switch code {
	case "busy":
		return "Another SDK operation is running. Wait for it to finish, then try again."
	case "invalidInput":
		return "The merged project files are incomplete or cannot be read. Go back to the review and check your choices."
	case "buildFailed", "invalidBuild":
		return "Logix Designer could not build an ACD from the merged files. Go back to the review and check your choices."
	case "versionUnavailable":
		return "The Logix Designer version of this project is not installed. Install that version to rebuild this ACD."
	case "exportFailed", "invalidExport":
		return "Logix Designer SDK could not read the new ACD. Check its version and SDK activation, then try again."
	case "contentDiffers":
		return "The new ACD does not match the merged files, so IOFabrik did not keep it."
	default:
		return "The ACD could not be rebuilt. Check the complete app installation, then try again."
	}
}

type previewProgressWriter struct {
	id      string
	task    sdkTask
	buffer  bytes.Buffer
	invalid bool
	emit    func(sdkTask, string, string)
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
		if _, known := w.task.stages[update.Stage]; !known || update.Stage == "starting" || update.Stage == "publish" {
			w.invalid = true
			continue
		}
		w.emit(w.task, w.id, update.Stage)
	}
	return len(p), nil
}
