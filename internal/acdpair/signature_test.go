package acdpair_test

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"maps"
	"os"
	"strings"
	"testing"

	. "iofabrik/internal/acdpair"
	"iofabrik/internal/acdpairtest"
)

// Captured before any test init installs the fixture key.
var productTrust = maps.Clone(TrustedKeys)

func TestProductKeyRotationPreservesHistory(t *testing.T) {
	legacy := productTrust["d360eda778bed420363ace2d972f02f59f513a82cca7df2400a4b26aedd25ed1"]
	if legacy.Revoked || legacy.PublicKey != "9a8f131dcf62fd7f54d4eb831eaa6d11dbd469b99c5013512fd28b7d62072bbd" {
		t.Fatal("routine rotation must retain the historical product key")
	}
	for id, key := range productTrust {
		public, err := hex.DecodeString(key.PublicKey)
		if err != nil || len(public) != ed25519.PublicKeySize {
			t.Fatalf("invalid product public key %s", id)
		}
		digest := sha256.Sum256(public)
		if hex.EncodeToString(digest[:]) != id {
			t.Fatalf("product key ID does not match its public key: %s", id)
		}
	}
}

func signedVector(t *testing.T) Manifest {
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

func TestCrossLanguageSignatureVector(t *testing.T) {
	m := signedVector(t)
	data, err := os.ReadFile("testdata/signed-manifest.hex")
	if err != nil {
		t.Fatal(err)
	}
	want, err := hex.DecodeString(strings.TrimSpace(string(data)))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(SigningBytes(m), want) {
		t.Fatal("canonical signing bytes changed")
	}
	if err := VerifyManifest(m); err != nil {
		t.Fatal(err)
	}
	signed := m
	acdpairtest.Sign(&signed)
	if signed.Signature != m.Signature {
		t.Fatal("signature differs from C#/Go reference vector")
	}
	m.Source.Path = "different/location/Renamed.ACD"
	if err := VerifyManifest(m); err != nil {
		t.Fatalf("locator should remain mutable: %v", err)
	}
}

func TestRejectsForgedRecords(t *testing.T) {
	for _, tc := range []struct {
		name   string
		change func(*Manifest)
	}{
		{"source digest", func(m *Manifest) { m.Source.Digest = HashBytes([]byte("edited source")) }},
		{"source size", func(m *Manifest) { m.Source.SizeBytes++ }},
		{"output digest", func(m *Manifest) { m.Files[1].Digest = HashBytes([]byte("edited output")) }},
		{"generator", func(m *Manifest) { m.Generator.HelperVersion = "0.4.0" }},
		{"vendor", func(m *Manifest) { m.Generator.VendorRevision = strings.Repeat("b", 40) }},
		{"configuration", func(m *Manifest) { m.Generator.ConfigurationSHA256 = strings.Repeat("c", 64) }},
		{"missing", func(m *Manifest) { m.Files = m.Files[:len(m.Files)-1] }},
		{"duplicate", func(m *Manifest) { m.Files = append(m.Files, m.Files[len(m.Files)-1]) }},
		{"traversal", func(m *Manifest) { m.Files[1].Path = "../escape" }},
		{"case collision", func(m *Manifest) { m.Files[2].Path = strings.ToUpper(m.Files[1].Path) }},
		{"schema", func(m *Manifest) { m.SchemaVersion-- }},
		{"algorithm", func(m *Manifest) { m.Signature.Algorithm = "HMAC-SHA256" }},
		{"key substitution", func(m *Manifest) { m.Signature.KeyID = strings.Repeat("f", 64) }},
		{"missing signature", func(m *Manifest) { m.Signature = Signature{} }},
		{"truncated signature", func(m *Manifest) { m.Signature.Value = m.Signature.Value[:10] }},
		{"noncanonical signature", func(m *Manifest) { m.Signature.Value += "\n" }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := signedVector(t)
			tc.change(&m)
			if err := VerifyManifest(m); err == nil {
				t.Fatal("accepted forged record")
			}
		})
	}
}

func TestProductionTrustAndRevocation(t *testing.T) {
	current := TrustedKeys
	defer func() { TrustedKeys = current }()
	m := signedVector(t)
	TrustedKeys = productTrust
	if err := VerifyManifest(m); err == nil {
		t.Fatal("production trusts published test credential")
	}
	TrustedKeys = maps.Clone(current)
	id, key := acdpairtest.Key()
	key.Revoked = true
	TrustedKeys[id] = key
	if err := VerifyManifest(m); err == nil {
		t.Fatal("accepted revoked key")
	}
	key.Revoked = false
	TrustedKeys[id] = key
	// A routine rotation retains the historical key without time/version expiry.
	TrustedKeys[strings.Repeat("e", 64)] = VerificationKey{PublicKey: strings.Repeat("f", 64)}
	if err := VerifyManifest(m); err != nil {
		t.Fatalf("rotation invalidated retained key: %v", err)
	}
}

func TestRecomputedHashesCannotRepairEditedSnapshot(t *testing.T) {
	s, m := fixture(t)
	p := Preview(m.Source.Path) + "/" + RootPath
	s[p] = []byte("edited generated content")
	for i := range m.Files {
		if m.Files[i].Path == RootPath {
			m.Files[i].Digest = HashBytes(s[p])
		}
	}
	s[Preview(m.Source.Path)+"/"+ManifestName], _ = json.Marshal(m)
	if _, err := Validate(s); err == nil {
		t.Fatal("recomputed hashes bypassed signature")
	}
}
