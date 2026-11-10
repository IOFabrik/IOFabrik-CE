package acdpair

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
)

var ErrUntrustedManifest = errors.New("untrusted manifest")

type Signature struct {
	Algorithm string `json:"algorithm"`
	KeyID     string `json:"keyId"`
	Value     string `json:"value"`
}

type VerificationKey struct {
	PublicKey string
	Revoked   bool
}

// TrustedKeys is compiled public policy, never populated from a manifest, user
// settings or the environment. Tests install their fixture key before running;
// application builds contain only the product keys below. Retain retired keys
// for history, and set Revoked when a key is compromised.
var TrustedKeys = map[string]VerificationKey{
	"e3458de63a89403a96aa22fb127b2ae5401a38b2dea6bc23b305bb3ae32d371e": {
		PublicKey: "e50a1a83a596858e90f91f9e80762a87530a530f7e4397c22c6cef25fa30c03f",
	},
	"d360eda778bed420363ace2d972f02f59f513a82cca7df2400a4b26aedd25ed1": {
		PublicKey: "9a8f131dcf62fd7f54d4eb831eaa6d11dbd469b99c5013512fd28b7d62072bbd",
	},
}

// SigningBytes is the canonical v2 signing message, independent of JSON layout.
// The mutable source path is intentionally excluded; ValidateGroup checks it
// against the actual source and preview location. See Signed Preview Format.md.
func SigningBytes(m Manifest) []byte {
	var b bytes.Buffer
	b.WriteString("IOFabrik.LDSDK.Manifest\x00v2\x00")
	write := func(value any) { _ = binary.Write(&b, binary.LittleEndian, value) }
	text := func(value string) { write(uint32(len(value))); b.WriteString(value) }
	digest := func(d Digest) { text(d.SHA256); write(d.SizeBytes) }
	write(int32(m.SchemaVersion))
	text(m.Signature.Algorithm)
	text(m.Signature.KeyID)
	digest(m.Source.Digest)
	text(m.Generator.HelperVersion)
	text(m.Generator.VendorRevision)
	write(int32(m.Generator.FormatVersion))
	text(m.Generator.ConfigurationSHA256)
	write(uint32(len(m.Files)))
	for _, f := range m.Files {
		text(f.Path)
		digest(f.Digest)
	}
	return b.Bytes()
}

// VerifyManifest validates the authenticated record without an SDK, filesystem,
// license provider or server. Callers must also compare its complete inventory
// and source identity with the actual bytes they intend to accept.
func VerifyManifest(m Manifest) error {
	if m.SchemaVersion != SchemaVersion || !m.Source.Digest.Valid() || m.Generator.FormatVersion != 2 ||
		m.Generator.HelperVersion == "" || !validHash(m.Generator.ConfigurationSHA256) ||
		len(m.Generator.VendorRevision) != 40 || !validHash(m.Generator.VendorRevision+strings.Repeat("0", 24)) {
		return fmt.Errorf("incompatible signed manifest")
	}
	previous := ""
	seen := map[string]bool{}
	required := map[string]bool{RootPath: false, OptionsPath: false, ".gitattributes": false}
	for _, f := range m.Files {
		if !SafePath(f.Path) || !Owned(f.Path) || f.Path == ManifestName || !f.Digest.Valid() || f.Path <= previous || seen[strings.ToLower(f.Path)] {
			return fmt.Errorf("invalid or unsorted signed inventory")
		}
		previous = f.Path
		seen[strings.ToLower(f.Path)] = true
		if _, ok := required[f.Path]; ok {
			required[f.Path] = true
		}
		if f.Path == OptionsPath && f.SHA256 != m.Generator.ConfigurationSHA256 {
			return fmt.Errorf("signed options identity does not match inventory")
		}
		if f.Path == ".gitattributes" && f.Digest != HashBytes([]byte(Attributes)) {
			return fmt.Errorf("signed byte-preservation policy is incompatible")
		}
	}
	if !required[RootPath] || !required[OptionsPath] || !required[".gitattributes"] {
		return fmt.Errorf("signed inventory is incomplete")
	}
	key, ok := TrustedKeys[m.Signature.KeyID]
	if !ok || key.Revoked || m.Signature.Algorithm != "Ed25519" {
		return fmt.Errorf("%w: unknown or revoked signing key or algorithm", ErrUntrustedManifest)
	}
	public, err := hex.DecodeString(key.PublicKey)
	id := sha256.Sum256(public)
	if err != nil || len(public) != ed25519.PublicKeySize || hex.EncodeToString(id[:]) != m.Signature.KeyID {
		return fmt.Errorf("%w: invalid trust configuration", ErrUntrustedManifest)
	}
	signature, err := base64.StdEncoding.Strict().DecodeString(m.Signature.Value)
	if err != nil || len(signature) != ed25519.SignatureSize || base64.StdEncoding.EncodeToString(signature) != m.Signature.Value ||
		!ed25519.Verify(public, SigningBytes(m), signature) {
		return fmt.Errorf("%w: invalid signature", ErrUntrustedManifest)
	}
	return nil
}
