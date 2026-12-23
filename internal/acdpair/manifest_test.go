package acdpair_test

import (
	"encoding/json"
	"fmt"
	. "iofabrik/internal/acdpair"
	"os"
	"sort"
	"strings"
	"testing"
)

type memorySnapshot map[string][]byte

func (s memorySnapshot) Entries() map[string]Entry {
	out := map[string]Entry{}
	for p, b := range s {
		out[p] = Entry{"100644", int64(len(b))}
	}
	return out
}
func (s memorySnapshot) Read(p string) ([]byte, error) {
	b, ok := s[p]
	if !ok {
		return nil, fmt.Errorf("missing %s", p)
	}
	return b, nil
}
func (s memorySnapshot) Digest(p string) (Digest, error) { b, e := s.Read(p); return HashBytes(b), e }
func fixture(t *testing.T) (memorySnapshot, Manifest) {
	t.Helper()
	s := memorySnapshot{"Line.1/Controller.ACD": []byte("binary\x00bytes")}
	root := "Line.1/Controller.preview/"
	files := map[string][]byte{".gitattributes": []byte(Attributes), RootPath: []byte("xml\r\n"), OptionsPath: []byte("options\n"), ContentRoot + "/Routine.st": []byte("logic\r\n")}
	m := Manifest{SchemaVersion: SchemaVersion, Source: File{Path: "Line.1/Controller.ACD", Digest: HashBytes(s["Line.1/Controller.ACD"])}, Generator: Generator{"0.3.0", strings.Repeat("a", 40), 2, HashBytes(files[OptionsPath]).SHA256}}
	for p, b := range files {
		s[root+p] = b
		m.Files = append(m.Files, File{Path: p, Digest: HashBytes(b)})
	}
	sort.Slice(m.Files, func(i, j int) bool { return m.Files[i].Path < m.Files[j].Path })
	b, _ := json.Marshal(m)
	s[root+ManifestName] = b
	return s, m
}
func TestPairingSnapshots(t *testing.T) {
	cases := []struct {
		name   string
		change func(memorySnapshot, *Manifest)
		valid  bool
	}{
		{"valid", func(s memorySnapshot, m *Manifest) {}, true},
		{"unrelated wrapper", func(s memorySnapshot, m *Manifest) { s[Preview(m.Source.Path)+"/notes.txt"] = []byte("notes") }, true},
		{"LFS", func(s memorySnapshot, m *Manifest) {
			s[m.Source.Path] = []byte(fmt.Sprintf("version https://git-lfs.github.com/spec/v1\noid sha256:%s\nsize %d\n", m.Source.SHA256, m.Source.SizeBytes))
		}, true},
		{"source change", func(s memorySnapshot, m *Manifest) { s[m.Source.Path] = []byte("different") }, false},
		{"source deletion", func(s memorySnapshot, m *Manifest) { delete(s, m.Source.Path) }, false},
		{"manifest deletion", func(s memorySnapshot, m *Manifest) { delete(s, Preview(m.Source.Path)+"/"+ManifestName) }, false},
		{"missing", func(s memorySnapshot, m *Manifest) { delete(s, Preview(m.Source.Path)+"/"+RootPath) }, false},
		{"modified", func(s memorySnapshot, m *Manifest) { s[Preview(m.Source.Path)+"/"+RootPath] = []byte("changed") }, false},
		{"extra", func(s memorySnapshot, m *Manifest) {
			s[Preview(m.Source.Path)+"/"+ContentRoot+"/extra.xml"] = []byte("extra")
		}, false},
		{"case collision", func(s memorySnapshot, m *Manifest) {
			s[Preview(m.Source.Path)+"/"+ContentRoot+"/routine.st"] = []byte("extra")
		}, false},
		{"duplicate manifest key", func(s memorySnapshot, m *Manifest) {
			p := Preview(m.Source.Path) + "/" + ManifestName
			s[p] = []byte(strings.Replace(string(s[p]), `"sha256":`, `"SHA256":"ignored","sha256":`, 1))
		}, false},
		{"overlapping sources", func(s memorySnapshot, m *Manifest) { s["Line.1/Controller.acd"] = s[m.Source.Path] }, false},
		{"invalid pointer", func(s memorySnapshot, m *Manifest) {
			s[m.Source.Path] = []byte("version https://git-lfs.github.com/spec/v1\noid sha256:wrong\nsize 10\n")
		}, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			s, m := fixture(t)
			c.change(s, &m)
			_, err := Validate(s)
			if (err == nil) != c.valid {
				t.Fatalf("valid=%v: %v", c.valid, err)
			}
		})
	}
}
func TestDeletedOwnership(t *testing.T) {
	s, m := fixture(t)
	for p := range s {
		if p != Preview(m.Source.Path)+"/.gitattributes" {
			delete(s, p)
		}
	}
	if ValidateTransition(s, []Manifest{m}) == nil {
		t.Fatal("left owned attributes behind")
	}
	delete(s, Preview(m.Source.Path)+"/.gitattributes")
	s[Preview(m.Source.Path)+"/notes.txt"] = []byte("retained")
	if err := ValidateTransition(s, []Manifest{m}); err != nil {
		t.Fatal(err)
	}
}
func TestPathsAndEligibility(t *testing.T) {
	for _, p := range []string{"../escape", "/root", "a/../b", "x\\y", "x/.git/a", "CON.xml", "x:stream", "trailing.", "trailing "} {
		if SafePath(p) {
			t.Errorf("unsafe path %q", p)
		}
	}
	for _, p := range []string{".ACD", "Controller.BAK042.ACD", "Controller.something.acd"} {
		if Eligible(p) {
			t.Error(p)
		}
	}
	if !Eligible("Controller.AcD") {
		t.Fatal("case-insensitive extension")
	}
	for _, p := range []string{"Controller.preview/Other.ACD", "Controller.PREVIEW/nested/Other.ACD", "Controller.preview/RSLogix5000Content/Other.ACD"} {
		if SafeSourcePath(p) {
			t.Errorf("source inside disposable preview: %q", p)
		}
	}
	if !SafeSourcePath("Line.1/Controller.AcD") {
		t.Fatal("ordinary nested source rejected")
	}
}

func TestNestedProjectOwnership(t *testing.T) {
	s, outer := fixture(t)
	nested, inner := fixture(t)
	root := Preview(outer.Source.Path) + "/"
	prefix := root + ContentRoot + "/nested/"
	inner.Source.Path = prefix + inner.Source.Path
	nested["Line.1/Controller.preview/"+ManifestName], _ = json.Marshal(inner)
	for p, data := range nested {
		s[prefix+p] = data
		outer.Files = append(outer.Files, File{Path: strings.TrimPrefix(prefix+p, root), Digest: HashBytes(data)})
	}
	sort.Slice(outer.Files, func(i, j int) bool { return outer.Files[i].Path < outer.Files[j].Path })
	s[root+ManifestName], _ = json.Marshal(outer)
	if _, err := Validate(s); err == nil {
		t.Fatal("accepted an authoritative project inside another group's disposable output")
	}
}

func TestOrphanDiscoveryIgnoresPathCase(t *testing.T) {
	for _, p := range []string{"Controller.PREVIEW/MANIFEST.JSON", "Controller.preview/rslogix5000content/routine.xml"} {
		if _, err := Validate(memorySnapshot{p: []byte("orphan")}); err == nil {
			t.Errorf("accepted orphan %s", p)
		}
	}
	_, parent := fixture(t)
	s := memorySnapshot{strings.ToUpper(Preview(parent.Source.Path) + "/.gitattributes"): []byte(Attributes)}
	if err := ValidateTransition(s, []Manifest{parent}); err == nil {
		t.Fatal("case-only rename hid leftover parent attributes")
	}
}

func TestUnicodePreviewAlias(t *testing.T) {
	for _, name := range []string{"x", "MANIFEST.JSON"} {
		t.Run(name, func(t *testing.T) {
			original, m := fixture(t)
			s := memorySnapshot{}
			for p, data := range original {
				s[strings.Replace(p, "Line.1/Controller", "İİİ", 1)] = data
			}
			m.Source.Path = "İİİ.ACD"
			s[Preview(m.Source.Path)+"/"+ManifestName], _ = json.Marshal(m)
			s["iii.preview/"+name] = []byte("alias")
			_, err := Validate(s)
			if (err != nil) != (name == "MANIFEST.JSON") {
				t.Fatalf("owned alias must be rejected; ordinary wrapper sibling stays unowned: %v", err)
			}
		})
	}
}

// Helpers before 0.4.0 signed their records. Previews saved then must still open.
func earlierRecord(t *testing.T) Manifest {
	t.Helper()
	data, err := os.ReadFile("testdata/signed-manifest.json")
	if err != nil {
		t.Fatal(err)
	}
	var m Manifest
	if err := Decode(data, &m); err != nil {
		t.Fatal(err)
	}
	return m
}

func TestAcceptsEarlierSignedRecord(t *testing.T) {
	m := earlierRecord(t)
	if len(m.Signature) == 0 {
		t.Fatal("the fixture has no signature")
	}
	if err := VerifyManifest(m); err != nil {
		t.Fatal(err)
	}
}

func TestRejectsInvalidRecords(t *testing.T) {
	for _, tc := range []struct {
		name   string
		change func(*Manifest)
	}{
		{"schema", func(m *Manifest) { m.SchemaVersion-- }},
		{"source digest", func(m *Manifest) { m.Source.SHA256 = "" }},
		{"generator", func(m *Manifest) { m.Generator.HelperVersion = "" }},
		{"vendor", func(m *Manifest) { m.Generator.VendorRevision = "different" }},
		{"configuration", func(m *Manifest) { m.Generator.ConfigurationSHA256 = strings.Repeat("c", 64) }},
		{"attributes", func(m *Manifest) { m.Files[0].Digest = HashBytes([]byte("edited")) }},
		{"missing", func(m *Manifest) { m.Files = m.Files[1:] }},
		{"duplicate", func(m *Manifest) { m.Files = append(m.Files, m.Files[len(m.Files)-1]) }},
		{"traversal", func(m *Manifest) { m.Files[1].Path = "../escape" }},
		{"case collision", func(m *Manifest) { m.Files[2].Path = strings.ToUpper(m.Files[1].Path) }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := earlierRecord(t)
			tc.change(&m)
			if err := VerifyManifest(m); err == nil {
				t.Fatal("accepted an invalid record")
			}
		})
	}
}
