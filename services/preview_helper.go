package services

import (
	"archive/zip"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"iofabrik/internal/ldsdkprotocol"
)

// The manifest pins the size and checksum of each required helper file. The
// installer build reads the same file: see scripts/prepare-windows-tools.
//
//go:embed preview-helper-manifest.json
var previewHelperManifest []byte

type previewHelperPayload struct {
	Version    string `json:"version"`
	Commit     string `json:"commit"`
	CoreCommit string `json:"coreCommit,omitempty"`
	// SDK names the package in the user's Logix Designer SDK that holds the
	// files with an sdkPath.
	SDK struct {
		Version string `json:"version"`
		Package string `json:"package"`
	} `json:"sdk"`
	Files []previewHelperFile `json:"files"`
}

type previewHelperFile struct {
	Path   string `json:"path"`
	Bytes  int64  `json:"bytes"`
	SHA256 string `json:"sha256"`
	// SDKPath marks a file that belongs to Rockwell. IOFabrik must not ship it.
	SDKPath string `json:"sdkPath,omitempty"`
}

// previewSDKFilesError reports that the installed SDK does not supply the
// pinned Rockwell files.
type previewSDKFilesError struct {
	version string
	cause   error
}

func (e *previewSDKFilesError) Error() string {
	return fmt.Sprintf("Logix Designer SDK %s files: %v", e.version, e.cause)
}

var previewSDKPackageDirectory = platformPreviewSDKPackageDirectory

func resolvePreviewHelper() (string, error) {
	executable, err := os.Executable()
	if err != nil {
		return "", err
	}
	locations := []string{
		filepath.Join(LocalBinRootPath(), "ldsdk", ldsdkprotocol.HelperVersion),
		filepath.Join(filepath.Dir(executable), "helper"),
	}
	for _, location := range locations {
		if _, err := os.Stat(location); os.IsNotExist(err) {
			continue
		}
		if err := preparePreviewHelper(location); err != nil {
			return "", err
		}
		return filepath.Join(location, "LDSDK.Helper.exe"), nil
	}
	return "", fmt.Errorf("missing helper payload")
}

// preparePreviewHelper checks every pinned file and adds the Rockwell files that
// are missing. The installer replaces the managed tools folder, so the app adds
// them again after each installation. The caller holds app-operation.lock.
func preparePreviewHelper(root string) error {
	var payload previewHelperPayload
	if err := json.Unmarshal(previewHelperManifest, &payload); err != nil {
		return err
	}
	if payload.Version != ldsdkprotocol.HelperVersion || len(payload.Files) == 0 {
		return fmt.Errorf("incompatible helper manifest")
	}
	if err := previewPhysicalPath(root); err != nil {
		return err
	}
	var fromSDK []previewHelperFile
	for _, file := range payload.Files {
		if !previewWithin(root, filepath.Join(root, filepath.FromSlash(file.Path))) {
			return fmt.Errorf("unsafe helper manifest")
		}
		err := verifyPreviewHelperFile(root, file)
		if err != nil && file.SDKPath == "" {
			return err
		}
		if err != nil {
			fromSDK = append(fromSDK, file)
		}
	}
	if len(fromSDK) == 0 {
		return nil
	}
	sdkPackage, err := zip.OpenReader(filepath.Join(previewSDKPackageDirectory(), payload.SDK.Package))
	if err != nil {
		return &previewSDKFilesError{payload.SDK.Version, err}
	}
	defer sdkPackage.Close()
	for _, file := range fromSDK {
		data, err := readPreviewSDKFile(&sdkPackage.Reader, file)
		if err != nil {
			return &previewSDKFilesError{payload.SDK.Version, err}
		}
		path := filepath.Join(root, filepath.FromSlash(file.Path))
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			return err
		}
		if err := os.WriteFile(path, data, 0700); err != nil {
			return err
		}
		if err := verifyPreviewHelperFile(root, file); err != nil {
			return err
		}
	}
	return nil
}

func readPreviewSDKFile(sdkPackage *zip.Reader, file previewHelperFile) ([]byte, error) {
	source, err := sdkPackage.Open(file.SDKPath)
	if err != nil {
		return nil, err
	}
	defer source.Close()
	data, err := io.ReadAll(io.LimitReader(source, file.Bytes+1))
	if err != nil {
		return nil, err
	}
	if digest := sha256.Sum256(data); hex.EncodeToString(digest[:]) != file.SHA256 {
		return nil, fmt.Errorf("%s has another checksum", file.SDKPath)
	}
	return data, nil
}

func verifyPreviewHelperFile(root string, file previewHelperFile) error {
	path := filepath.Join(root, filepath.FromSlash(file.Path))
	if err := previewPhysicalPath(path); err != nil {
		return err
	}
	info, err := os.Stat(path)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() != file.Bytes {
		return fmt.Errorf("helper size mismatch")
	}
	hash, err := previewHashFile(path)
	if err != nil {
		return err
	}
	if hash != file.SHA256 {
		return fmt.Errorf("helper checksum mismatch")
	}
	return nil
}
