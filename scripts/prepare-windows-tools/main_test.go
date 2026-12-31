package main

import (
	"archive/zip"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func TestOfflineArchiveRequiresMatchingChecksum(t *testing.T) {
	path := filepath.Join(t.TempDir(), "archive.zip")
	content := []byte("verified archive")
	a := artifact{URL: "https://invalid.example/never-contact", SHA256: fmt.Sprintf("%x", sha256.Sum256(content))}
	if err := fetchArchive(a, path, true); err == nil {
		t.Fatal("missing archive accepted")
	}
	if err := os.WriteFile(path, content, 0644); err != nil {
		t.Fatal(err)
	}
	if err := fetchArchive(a, path, true); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("corrupt"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := fetchArchive(a, path, true); err == nil {
		t.Fatal("corrupt archive accepted")
	}
}

func TestExtractionRejectsEscapingEntries(t *testing.T) {
	for _, name := range []string{"../escape.exe", `..\escape.exe`, "/absolute.exe", "C:/absolute.exe"} {
		t.Run(name, func(t *testing.T) {
			root := t.TempDir()
			path := filepath.Join(root, "archive.zip")
			f, err := os.Create(path)
			if err != nil {
				t.Fatal(err)
			}
			w := zip.NewWriter(f)
			entry, err := w.Create(name)
			if err != nil {
				t.Fatal(err)
			}
			entry.Write([]byte("payload"))
			w.Close()
			f.Close()
			if err := extractArchive(path, filepath.Join(root, "output")); err == nil {
				t.Fatal("unsafe entry accepted")
			}
			if _, err := os.Stat(filepath.Join(root, "escape.exe")); !os.IsNotExist(err) {
				t.Fatal("escaped extraction")
			}
		})
	}
}

func TestIncompleteBundleRejected(t *testing.T) {
	root := t.TempDir()
	for _, rel := range []string{"git/cmd/git.exe", "git/usr/bin/sh.exe", "lfs/git-lfs.exe"} {
		if err := validateBundle(root); err == nil {
			t.Fatalf("bundle accepted before %s", rel)
		}
		path := filepath.Join(root, filepath.FromSlash(rel))
		os.MkdirAll(filepath.Dir(path), 0755)
		os.WriteFile(path, []byte("exe"), 0644)
	}
	if err := validateBundle(root); err != nil {
		t.Fatal(err)
	}
}

func TestHelperMustMatchThePinWithoutRockwellFiles(t *testing.T) {
	sum := func(data string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(data))) }
	pin := fmt.Sprintf(`{"version":"1.2.3","files":[
		{"path":"LDSDK.Helper.exe","sha256":%q},
		{"path":"notices/LICENSE.txt","sha256":%q},
		{"path":"FtspAdapter.exe","sha256":%q,"sdkPath":"FtspAdapter/FtspAdapter.exe"}]}`,
		sum("helper"), sum("license"), sum("adapter"))
	for _, test := range []struct {
		name, path, data string // A file to change. Without data, the file is removed.
		valid            bool
	}{
		{name: "complete", path: "1.2.3/LDSDK.Helper.exe", data: "helper", valid: true},
		{name: "changed", path: "1.2.3/LDSDK.Helper.exe", data: "other build"},
		{name: "missing", path: "1.2.3/notices/LICENSE.txt"},
		{name: "missing notices", path: "THIRD-PARTY-NOTICES.txt"},
		{name: "extra", path: "1.2.3/extra.dll", data: "extra"},
		{name: "Rockwell file", path: "1.2.3/FtspAdapter.exe", data: "adapter"},
		{name: "renamed Rockwell file", path: "adapter.bin", data: "adapter"},
		{name: "another version", path: "1.2.4/LDSDK.Helper.exe", data: "helper"},
	} {
		t.Run(test.name, func(t *testing.T) {
			files := map[string]string{"1.2.3/LDSDK.Helper.exe": "helper", "1.2.3/notices/LICENSE.txt": "license", "THIRD-PARTY-NOTICES.txt": "notices"}
			files[test.path] = test.data
			root := t.TempDir()
			for name, data := range files {
				if data == "" {
					continue
				}
				path := filepath.Join(root, filepath.FromSlash(name))
				if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(path, []byte(data), 0644); err != nil {
					t.Fatal(err)
				}
			}
			version, err := checkHelper(root, []byte(pin))
			if (err == nil) != test.valid || test.valid && version != "1.2.3" {
				t.Fatalf("version %q, error %v", version, err)
			}
		})
	}
}
