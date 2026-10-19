// Package acdpairtest supplies public test-vector credentials to test binaries.
// Only *_test.go files may import it; no product build trusts this key.
package acdpairtest

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"iofabrik/internal/acdpair"
)

// RFC 8032 test vector 1; this is published test data, not a product secret.
const Seed = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"

func Key() (string, acdpair.VerificationKey) {
	seed, _ := hex.DecodeString(Seed)
	public := ed25519.NewKeyFromSeed(seed).Public().(ed25519.PublicKey)
	id := sha256.Sum256(public)
	return hex.EncodeToString(id[:]), acdpair.VerificationKey{PublicKey: hex.EncodeToString(public)}
}

func Install() {
	id, key := Key()
	acdpair.TrustedKeys[id] = key
}

func Sign(m *acdpair.Manifest) {
	seed, _ := hex.DecodeString(Seed)
	id, _ := Key()
	m.Signature = acdpair.Signature{Algorithm: "Ed25519", KeyID: id}
	m.Signature.Value = base64.StdEncoding.EncodeToString(ed25519.Sign(ed25519.NewKeyFromSeed(seed), acdpair.SigningBytes(*m)))
}
