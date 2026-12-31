package services

import (
	"archive/zip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"iofabrik/internal/ldsdkprotocol"
)

func TestPreviewHelperUpgradeIgnoresPreviousVersionCache(t *testing.T) {
	cache := t.TempDir()
	t.Setenv("LOCALAPPDATA", cache)
	t.Setenv("XDG_CACHE_HOME", cache)
	old := filepath.Join(LocalBinRootPath(), "ldsdk", "0.3.1")
	if err := os.MkdirAll(old, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(old, "LDSDK.Helper.exe"), []byte("previous helper"), 0600); err != nil {
		t.Fatal(err)
	}
	current := filepath.Join(LocalBinRootPath(), "ldsdk", ldsdkprotocol.HelperVersion)
	installTestPreviewHelper(t, current)
	installTestSDKPackage(t, map[string]string{"FtspAdapter/FtspAdapter.exe": "adapter bytes"})
	resolved, err := resolvePreviewHelper()
	if err != nil || resolved != filepath.Join(current, "LDSDK.Helper.exe") {
		t.Fatalf("new helper was blocked by previous version cache: %q %v", resolved, err)
	}
	if data, err := os.ReadFile(filepath.Join(old, "LDSDK.Helper.exe")); err != nil || string(data) != "previous helper" {
		t.Fatalf("previous helper was modified: %q %v", data, err)
	}
}

// Without this match IOFabrik refuses every helper, and no preview or ACD can be
// generated. Pin the release of the helper version that the app requires.
func TestPinnedPreviewHelperIsTheRequiredVersion(t *testing.T) {
	var pinned previewHelperPayload
	if err := json.Unmarshal(previewHelperManifest, &pinned); err != nil {
		t.Fatal(err)
	}
	if pinned.Version != ldsdkprotocol.HelperVersion {
		t.Fatalf("preview-helper-manifest.json pins helper %s, but the app requires %s", pinned.Version, ldsdkprotocol.HelperVersion)
	}
}

// The mark keeps a file out of the installer. IOFabrik must not ship these files.
func TestPinnedPreviewHelperMarksEveryRockwellFile(t *testing.T) {
	var pinned previewHelperPayload
	if err := json.Unmarshal(previewHelperManifest, &pinned); err != nil {
		t.Fatal(err)
	}
	marked := 0
	for _, file := range pinned.Files {
		if file.Path == "FtspAdapter.exe" || strings.HasPrefix(file.Path, "RockwellAutomation.") {
			marked++
			if file.SDKPath == "" {
				t.Errorf("%s has no sdkPath", file.Path)
			}
		}
	}
	if marked != 2 || pinned.SDK.Package == "" || pinned.SDK.Version == "" {
		t.Fatalf("found %d Rockwell files from SDK %+v", marked, pinned.SDK)
	}
}

func TestPreviewHelperTakesRockwellFilesFromTheSDK(t *testing.T) {
	root := t.TempDir()
	installTestPreviewHelper(t, root)
	installTestSDKPackage(t, map[string]string{"FtspAdapter/FtspAdapter.exe": "adapter bytes"})
	adapter := filepath.Join(root, "FtspAdapter.exe")
	for _, before := range []string{"", "adapter of another SDK"} {
		if err := os.Remove(adapter); err != nil && !os.IsNotExist(err) {
			t.Fatal(err)
		}
		if before != "" {
			if err := os.WriteFile(adapter, []byte(before), 0600); err != nil {
				t.Fatal(err)
			}
		}
		if err := preparePreviewHelper(root); err != nil {
			t.Fatal(err)
		}
		if data, err := os.ReadFile(adapter); err != nil || string(data) != "adapter bytes" {
			t.Fatalf("adapter was not taken from the SDK: %q %v", data, err)
		}
	}
	// A complete helper does not need the SDK package.
	previewSDKPackageDirectory = func() string { return t.TempDir() }
	if err := preparePreviewHelper(root); err != nil {
		t.Fatal(err)
	}
}

func TestPreviewHelperKeepsSDKFilesInsideItsFolder(t *testing.T) {
	root := filepath.Join(t.TempDir(), "helper")
	installTestPreviewHelper(t, root)
	installTestSDKPackage(t, map[string]string{"FtspAdapter/FtspAdapter.exe": "adapter bytes"})
	previewHelperManifest = []byte(strings.Replace(string(previewHelperManifest), `"path":"FtspAdapter.exe"`, `"path":"../FtspAdapter.exe"`, 1))
	if err := preparePreviewHelper(root); err == nil {
		t.Fatal("unsafe path accepted")
	}
	if _, err := os.Stat(filepath.Join(root, "..", "FtspAdapter.exe")); !os.IsNotExist(err) {
		t.Fatal("wrote outside the helper folder", err)
	}
}

func TestPreviewHelperReportsMissingSDKFiles(t *testing.T) {
	for name, content := range map[string]map[string]string{
		"no package":      nil,
		"no such file":    {"lib/other.dll": "adapter bytes"},
		"another version": {"FtspAdapter/FtspAdapter.exe": "adapter other"},
	} {
		t.Run(name, func(t *testing.T) {
			root := t.TempDir()
			installTestPreviewHelper(t, root)
			installTestSDKPackage(t, content)
			var missing *previewSDKFilesError
			if err := preparePreviewHelper(root); !errors.As(err, &missing) || missing.version != "2.01" {
				t.Fatalf("want an SDK error, got %v", err)
			}
			if _, err := os.Stat(filepath.Join(root, "FtspAdapter.exe")); !os.IsNotExist(err) {
				t.Fatalf("unverified SDK file was copied: %v", err)
			}
		})
	}
}

func TestPreviewHelperReportsWhatToInstall(t *testing.T) {
	for _, test := range []struct {
		name, want string
		breakSetup func(t *testing.T, root string)
	}{
		{"SDK", "Cannot find the Logix Designer SDK files that IOFabrik needs. Install Logix Designer SDK 2.01, then try again.",
			func(t *testing.T, _ string) { installTestSDKPackage(t, nil) }},
		{"helper", "The preview tools are missing or changed. Run the IOFabrik installer again, then try again.",
			func(t *testing.T, root string) {
				if err := os.Remove(filepath.Join(root, "LDSDK.Helper.exe")); err != nil {
					t.Fatal(err)
				}
			}},
	} {
		t.Run(test.name, func(t *testing.T) {
			svc, repo, source := previewTestService(t)
			root := t.TempDir()
			installTestPreviewHelper(t, root)
			installTestSDKPackage(t, map[string]string{"FtspAdapter/FtspAdapter.exe": "adapter bytes"})
			test.breakSetup(t, root)
			svc.resolveHelper = func() (string, error) { return "", preparePreviewHelper(root) }
			if result := generateTestPreview(t, svc, repo, source); result.Success || result.Error != test.want {
				t.Fatalf("got %+v", result)
			}
		})
	}
}

func TestPreviewHelperRejectsTamperedCurrentPayload(t *testing.T) {
	root := t.TempDir()
	installTestPreviewHelper(t, root)
	installTestSDKPackage(t, map[string]string{"FtspAdapter/FtspAdapter.exe": "adapter bytes"})
	if err := preparePreviewHelper(root); err != nil {
		t.Fatal("valid current helper rejected", err)
	}
	if err := os.WriteFile(filepath.Join(root, "LDSDK.Helper.exe"), []byte("tampered helper bytes"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := preparePreviewHelper(root); err == nil {
		t.Fatal("tampered helper was trusted")
	}
}

// installTestPreviewHelper writes what the installer delivers: every pinned
// file except those that come from the user's SDK.
func installTestPreviewHelper(t *testing.T, root string) {
	t.Helper()
	if err := os.MkdirAll(root, 0700); err != nil {
		t.Fatal(err)
	}
	data := "current helper bytes"
	if err := os.WriteFile(filepath.Join(root, "LDSDK.Helper.exe"), []byte(data), 0600); err != nil {
		t.Fatal(err)
	}
	pin := func(path, data, sdkPath string) previewHelperFile {
		digest := sha256.Sum256([]byte(data))
		return previewHelperFile{Path: path, Bytes: int64(len(data)), SHA256: hex.EncodeToString(digest[:]), SDKPath: sdkPath}
	}
	payload := previewHelperPayload{Version: ldsdkprotocol.HelperVersion, Files: []previewHelperFile{
		pin("LDSDK.Helper.exe", data, ""), pin("FtspAdapter.exe", "adapter bytes", "FtspAdapter/FtspAdapter.exe")}}
	payload.SDK.Version, payload.SDK.Package = "2.01", "client.nupkg"
	original := previewHelperManifest
	t.Cleanup(func() { previewHelperManifest = original })
	encoded, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	previewHelperManifest = encoded
}

// installTestSDKPackage replaces the SDK folder. Without files, it holds no package.
func installTestSDKPackage(t *testing.T, files map[string]string) {
	t.Helper()
	folder, original := t.TempDir(), previewSDKPackageDirectory
	previewSDKPackageDirectory = func() string { return folder }
	t.Cleanup(func() { previewSDKPackageDirectory = original })
	if files == nil {
		return
	}
	target, err := os.Create(filepath.Join(folder, "client.nupkg"))
	if err != nil {
		t.Fatal(err)
	}
	defer target.Close()
	archive := zip.NewWriter(target)
	for name, data := range files {
		entry, err := archive.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := entry.Write([]byte(data)); err != nil {
			t.Fatal(err)
		}
	}
	if err := archive.Close(); err != nil {
		t.Fatal(err)
	}
}
