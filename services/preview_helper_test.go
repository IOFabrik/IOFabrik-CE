package services

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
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

func TestPreviewHelperRejectsTamperedCurrentPayload(t *testing.T) {
	root := t.TempDir()
	installTestPreviewHelper(t, root)
	if err := verifyPreviewHelper(root); err != nil {
		t.Fatal("valid current helper rejected", err)
	}
	if err := os.WriteFile(filepath.Join(root, "LDSDK.Helper.exe"), []byte("tampered helper bytes"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := verifyPreviewHelper(root); err == nil {
		t.Fatal("tampered helper was trusted")
	}
}

func installTestPreviewHelper(t *testing.T, root string) {
	t.Helper()
	if err := os.MkdirAll(root, 0700); err != nil {
		t.Fatal(err)
	}
	data := []byte("current helper bytes")
	if err := os.WriteFile(filepath.Join(root, "LDSDK.Helper.exe"), data, 0600); err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256(data)
	payload := previewHelperPayload{Version: ldsdkprotocol.HelperVersion}
	payload.Files = append(payload.Files, struct {
		Path   string `json:"path"`
		Bytes  int64  `json:"bytes"`
		SHA256 string `json:"sha256"`
	}{Path: "LDSDK.Helper.exe", Bytes: int64(len(data)), SHA256: hex.EncodeToString(digest[:])})
	original := previewHelperManifest
	t.Cleanup(func() { previewHelperManifest = original })
	encoded, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	previewHelperManifest = encoded
}
