// Package ldsdkprotocol defines the public interface to the private Windows
// conversion helper. It performs no conversion, process execution or publication.
package ldsdkprotocol

import (
	"bufio"
	"bytes"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"iofabrik/internal/acdpair"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

const (
	Version        = 4
	HelperVersion  = "0.4.0"
	FormatVersion  = 2
	VendorRevision = "923a9675a53637515c8a5088ff7eed41a9b3eb82"
	maxResultBytes = acdpair.MaxManifestBytes

	// OperationExport generates a preview from an ACD. OperationRebuild builds
	// an ACD from project files that the app placed in InputDirectory.
	OperationExport  = "exportExplode"
	OperationRebuild = "rebuild"
	InputDirectory   = "input"
	RebuiltACD       = "rebuilt.ACD"
	// UncheckedSafetyLock marks a safety lock or signature in Result.Unchecked.
	UncheckedSafetyLock = "safetyLock"
)

// Request is written to request.json in a fresh, private operation directory.
type Request struct {
	ProtocolVersion int    `json:"protocolVersion"`
	OperationID     string `json:"operationId"`
	Operation       string `json:"operation"`
	SourcePath      string `json:"sourcePath"`
	WorkDirectory   string `json:"workDirectory"`
}

// Result is accepted only alongside the process result and validated artifacts.
// DiagnosticReference names a private log; it must never be rendered as UI copy.
type Result struct {
	ProtocolVersion     int               `json:"protocolVersion"`
	OperationID         string            `json:"operationId"`
	Success             bool              `json:"success"`
	OutputRoot          string            `json:"outputRoot"`
	FailureCode         string            `json:"failureCode"`
	DiagnosticReference string            `json:"diagnosticReference"`
	SDKCleanupConfirmed bool              `json:"sdkCleanupConfirmed"`
	Manifest            *acdpair.Manifest `json:"manifest"`
	// Differences names the files that made a rebuild fail its comparison.
	Differences []string `json:"differences"`
	// Unchecked names content in a rebuilt ACD that could not be compared.
	Unchecked []string `json:"unchecked"`
}

// Progress identifies stages without claiming percentage accuracy. Publication
// is an app-owned stage and is never reported by the conversion helper.
type Progress struct {
	ProtocolVersion int    `json:"protocolVersion"`
	OperationID     string `json:"operationId"`
	Stage           string `json:"stage"`
}

// ValidateResult rejects truncated, mismatched or contradictory results. It does
// not authorize publication: unchanged repository/source/destination context
// and effective Git attributes must still be established by the app.
func ValidateResult(data []byte, request Request, processSucceeded bool) (Result, error) {
	var result Result
	if len(data) == 0 || len(data) > maxResultBytes {
		return result, errors.New("invalid helper result size")
	}
	// Pointers distinguish explicit false from a missing required boolean.
	var wire struct {
		ProtocolVersion     int               `json:"protocolVersion"`
		OperationID         string            `json:"operationId"`
		Success             *bool             `json:"success"`
		OutputRoot          string            `json:"outputRoot"`
		FailureCode         string            `json:"failureCode"`
		DiagnosticReference string            `json:"diagnosticReference"`
		SDKCleanupConfirmed *bool             `json:"sdkCleanupConfirmed"`
		Manifest            *acdpair.Manifest `json:"manifest"`
		Differences         []string          `json:"differences"`
		Unchecked           []string          `json:"unchecked"`
	}

	if err := acdpair.Decode(data, &wire); err != nil {
		return result, fmt.Errorf("decode helper result: %w", err)
	}
	if wire.Success == nil || wire.SDKCleanupConfirmed == nil {
		return result, errors.New("incomplete helper result")
	}
	if request.ProtocolVersion != Version || request.OperationID == "" ||
		request.Operation != OperationExport && request.Operation != OperationRebuild ||
		wire.ProtocolVersion != Version || wire.OperationID != request.OperationID {
		return result, errors.New("incompatible helper result identity")
	}
	result = Result{wire.ProtocolVersion, wire.OperationID, *wire.Success, wire.OutputRoot,
		wire.FailureCode, wire.DiagnosticReference, *wire.SDKCleanupConfirmed, wire.Manifest, wire.Differences, wire.Unchecked}
	for _, name := range result.Unchecked {
		if name != UncheckedSafetyLock && !acdpair.SafePath(name) {
			return Result{}, errors.New("unsafe helper result path")
		}
	}
	for _, name := range result.Differences {
		if !acdpair.SafePath(name) {
			return Result{}, errors.New("unsafe helper result path")
		}
	}

	if result.Success != processSucceeded {
		return Result{}, errors.New("helper result contradicts process exit")
	}
	if !result.Success {
		if result.FailureCode == "" || result.OutputRoot != "" || result.Manifest != nil ||
			len(result.Unchecked) != 0 || len(result.Differences) != 0 && result.FailureCode != "contentDiffers" ||
			(result.DiagnosticReference != "" && result.DiagnosticReference != "diagnostics.log") {
			return Result{}, errors.New("invalid helper failure result")
		}
		return result, nil
	}
	if !result.SDKCleanupConfirmed || result.FailureCode != "" || len(result.Differences) != 0 ||
		len(result.Unchecked) != 0 && request.Operation != OperationRebuild || result.DiagnosticReference != "" ||
		!filepath.IsAbs(request.WorkDirectory) ||
		!samePath(result.OutputRoot, filepath.Join(request.WorkDirectory, "output")) {
		return Result{}, errors.New("invalid helper success result")
	}
	if err := validateOutput(result.OutputRoot); err != nil {
		return Result{}, err
	}
	if result.Manifest == nil || result.Manifest.Source.Path != "" ||
		result.Manifest.Generator.HelperVersion != HelperVersion || result.Manifest.Generator.VendorRevision != VendorRevision {
		return Result{}, errors.New("missing or incompatible signed generation record")
	}
	if err := ValidateArtifacts(result.OutputRoot, *result.Manifest); err != nil {
		return Result{}, err
	}
	if request.Operation == OperationRebuild {
		name := filepath.Join(request.WorkDirectory, RebuiltACD)
		if err := requirePhysicalPath(name); err != nil {
			return Result{}, err
		}
		file, err := os.Open(name)
		if err != nil {
			return Result{}, err
		}
		defer file.Close()
		if digest, err := acdpair.Hash(file); err != nil || digest != result.Manifest.Source.Digest || digest.SizeBytes == 0 {
			return Result{}, errors.New("rebuilt ACD does not match its signed preview")
		}
	}

	return result, nil
}

// ValidateArtifacts rechecks the signed generated bytes after copying them into
// private publication staging. The app replaces the entire destination folder.
func ValidateArtifacts(root string, manifest acdpair.Manifest) error {
	if err := acdpair.VerifyManifest(manifest); err != nil {
		return err
	}
	if err := requirePhysicalPath(root); err != nil {
		return err
	}
	if err := ValidateContent(filepath.Join(root, acdpair.ContentRoot)); err != nil {
		return err
	}
	return validateInventory(root, manifest.Files)
}

func validateInventory(root string, files []acdpair.File) error {
	expected := map[string]acdpair.Digest{}
	for _, file := range files {
		expected[file.Path] = file.Digest
	}

	err := filepath.WalkDir(root, func(path string, entry os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			if path != root && filepath.Dir(path) == root && entry.Name() != acdpair.ContentRoot {
				return filepath.SkipDir
			}
			return nil
		}
		relative, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		if relative == acdpair.ManifestName || !acdpair.Owned(filepath.ToSlash(relative)) {
			return nil
		}
		if !entry.Type().IsRegular() {
			return errors.New("generated artifact is not a regular file")
		}
		want, ok := expected[filepath.ToSlash(relative)]
		if !ok {
			return errors.New("unexpected helper artifact")
		}
		file, err := os.Open(path)
		if err != nil {
			return err
		}
		got, err := acdpair.Hash(file)
		file.Close()
		if err != nil {
			return err
		}
		if got != want {
			return errors.New("helper artifact hash mismatch")
		}
		delete(expected, filepath.ToSlash(relative))
		return nil
	})
	if err != nil {
		return err
	}
	if len(expected) != 0 {
		return errors.New("missing helper artifact")
	}
	return nil
}

func samePath(left, right string) bool {
	if !filepath.IsAbs(left) || filepath.Clean(left) != left {
		return false
	}
	if runtime.GOOS == "windows" {
		return strings.EqualFold(left, right)
	}
	return left == right
}

func requirePhysicalPath(path string) error {
	for part := path; ; part = filepath.Dir(part) {
		info, err := os.Lstat(part)
		if err != nil {
			return err
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return errors.New("helper artifact path contains a link")
		}
		parent := filepath.Dir(part)
		if parent == part {
			return nil
		}
	}
}

func validateOutput(root string) error {
	if err := requirePhysicalPath(root); err != nil {
		return err
	}
	entries, err := os.ReadDir(root)
	if err != nil || len(entries) != 2 {
		return errors.New("unexpected helper output layout")
	}
	for _, entry := range entries {
		if entry.Name() == acdpair.ContentRoot && entry.IsDir() {
			continue
		}
		if entry.Name() == ".gitattributes" && entry.Type().IsRegular() {
			continue
		}
		return errors.New("unexpected helper output layout")
	}

	return nil
}

// ValidateContent recognizes compatible vendor content. The app owns replacement
// of the complete preview folder, including files outside this content subtree.
func ValidateContent(content string) error {
	if err := requirePhysicalPath(content); err != nil {
		return err
	}
	err := filepath.WalkDir(content, func(path string, entry os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.Type()&os.ModeSymlink != 0 || (!entry.IsDir() && !entry.Type().IsRegular()) {
			return errors.New("helper output contains a link or special file")
		}
		return nil
	})
	if err != nil {
		return err
	}
	document, err := os.Open(filepath.Join(content, "RSLogix5000Content.xml"))
	if err != nil {
		return err
	}
	defer document.Close()
	info, err := document.Stat()
	if err != nil || info.Size() > 16*1024*1024 {
		return errors.New("helper root document exceeds validation limit")
	}
	reader := bufio.NewReader(io.LimitReader(document, 16*1024*1024))
	// XmlWriter's pinned vendor defaults emit a UTF-8 BOM. Accept it without
	// rewriting the generated document or treating it as document content.
	if prefix, _ := reader.Peek(3); bytes.Equal(prefix, []byte{0xef, 0xbb, 0xbf}) {
		_, _ = reader.Discard(3)
	}
	decoder := xml.NewDecoder(reader)
	var startSeen bool
	depth := 0
	for {
		token, err := decoder.Token()
		if err == io.EOF && startSeen {
			break
		}
		if err != nil {
			return errors.New("incomplete helper root document")
		}
		switch element := token.(type) {
		case xml.StartElement:
			if depth == 0 && (startSeen || element.Name.Local != "RSLogix5000Content") {
				return errors.New("invalid helper root document")
			}
			startSeen = true
			depth++
		case xml.EndElement:
			depth--
		case xml.CharData:
			if depth == 0 && strings.TrimSpace(string(element)) != "" {
				return errors.New("unexpected text outside helper root document")
			}
		}
	}
	options, err := os.ReadFile(filepath.Join(content, "export-options.yaml"))
	if err != nil || len(options) > 4096 {
		return errors.New("missing or invalid vendor options")
	}
	// The pinned vendor emits a flat mapping. Accept exactly its selected
	// defaults, without YAML coercion, migration or rewriting generated bytes.
	want := map[string]string{"schema_version": "2", "serialization_format": "Xml",
		"xml_attribute_per_line": "false", "omit_export_date": "true", "unsafe_skip_dependency_check": "false"}
	for _, line := range strings.Split(strings.TrimSpace(string(options)), "\n") {
		key, value, ok := strings.Cut(strings.TrimSpace(line), ":")
		expected, exists := want[key]
		if !ok || !exists || strings.TrimSpace(value) != expected {
			return errors.New("incompatible vendor options")
		}
		delete(want, key)
	}
	if len(want) != 0 {
		return errors.New("incomplete vendor options")
	}
	return nil
}
