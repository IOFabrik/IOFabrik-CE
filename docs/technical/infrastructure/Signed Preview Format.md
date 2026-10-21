# Signed preview format

Schema 2 authenticates helper-generated artifacts with Ed25519. Raw SHA-256 and byte sizes remain the content identifiers, including Git LFS payload identities. The Windows helper creates the signed record; public app and standalone verification need no SDK, license provider, signing secret, or server. This validation applies to explicit generation results and diagnostic verification. Preview metadata and validity are not conditions for Git operations.

## Manifest and ownership

`manifest.json` contains `schemaVersion`, `source` (`path`, `sha256`, `sizeBytes`), `generator` (`helperVersion`, `vendorRevision`, `formatVersion`, `configurationSha256`), sorted `files` (`path`, `sha256`, `sizeBytes`), and `signature` (`algorithm`, `keyId`, `value`). The helper returns an empty `source.path`; the app sets that mutable locator and validates it against the actual source and enclosing preview. All other fields are authenticated except the signature value itself.

Files include the complete `RSLogix5000Content/` subtree and the prescribed `.gitattributes`. The manifest excludes itself. The helper writes attributes; publication copies them and independently checks their exact bytes and effective Git rules. The entire destination wrapper is disposable: explicit regeneration replaces all old contents, including files outside the signed inventory. Inventory paths use `/`, are strictly increasing by UTF-8 bytes, and must satisfy existing safe-path and case-collision checks. Source and inventory digests are 64 lowercase hexadecimal SHA-256 characters; sizes are nonnegative signed 64-bit integers. Configuration identity is the digest of `RSLogix5000Content/export-options.yaml`.

Repository location, source filename, preview-wrapper name, operation IDs, timestamps, and machine identity are excluded from signing. An intact pair can move or be renamed without SDK work. Internal generated paths, source bytes, and all generator/configuration metadata remain bound. Identical signed fields and key produce identical signatures; this does not promise deterministic SDK exports.

## Canonical signing message

Sign the following byte sequence with **pure Ed25519** (RFC 8032), without an additional prehash. Integers use little-endian encoding. `text` is a uint32 UTF-8 byte length followed by exactly those bytes, with no BOM, terminator, Unicode normalization, or platform newline transformation. `digest` is `text(sha256)` followed by int64 `sizeBytes`.

1. Literal ASCII `IOFabrik.LDSDK.Manifest`, NUL, `v2`, NUL.
2. int32 `schemaVersion` (2).
3. `text(signature.algorithm)` (exactly `Ed25519`), then `text(signature.keyId)`.
4. Source `digest` (excluding `source.path`).
5. `text(generator.helperVersion)`, `text(generator.vendorRevision)`, int32 `generator.formatVersion`, `text(generator.configurationSha256)`.
6. uint32 inventory count, then each entry in its stored sorted order: `text(path)`, `digest`.

`keyId` is lowercase hex SHA-256 of the raw 32-byte public key. The signature is the 64-byte Ed25519 signature encoded as canonical padded standard Base64, without whitespace. The trusted public key is stored as 64 hex characters in the application's compiled trust registry. Algorithm, schema, and key ID are authenticated; unknown versions or algorithms have no fallback. JSON whitespace/escaping does not participate in signing. Reject unknown/duplicate JSON fields, malformed UTF-8, invalid values, and trailing JSON before validation. Bound documents to the existing 8 MiB limit.

`internal/acdpair/testdata/signed-manifest.json` and `.hex` are the shared Go/C# reference vector, including Unicode paths and the public RFC 8032 test credential. Product binaries never trust that test credential. Only test files import `internal/acdpairtest` and install it before tests run.

## Trust and lifecycle

The private helper uses one product signing key supplied at build time. Its build checks the approved credential fingerprint and refuses missing or different keys. Real credentials belong in a private credential store, never source, scripts, docs, logs, public app packages, or test fixtures. Signing is part of successful copy/export/explode; no command signs arbitrary caller-provided data.

The app trusts only compiled public keys in `internal/acdpair/signature.go`. Keep retired keys on routine rotation so historical records remain verifiable. Set a key's `Revoked` policy on compromise; updated apps reject every signature under that key, including history. Offline installations learn revocation through an application update. Unknown keys fail closed, and age alone does not expire signatures. Add new public trust before distributing a helper using a new key.

This prevents manual edits and independent scripts from repairing provenance by recomputing SHA-256. Extracted helper keys, determined reverse engineering, and patched verifiers are outside the threat model. Extracting the shared private key compromises its entire trust domain. Public keys in manifests, settings, or environment variables cannot extend trust.

## Validation and recovery

Explicit generation verifies the signature, source identity, required options and attributes, full inventory, physical paths, and actual bytes. It rechecks staged artifacts before publication. The standalone diagnostic verifier also uses this manifest verifier. Save and other Git operations neither invoke it nor regenerate previews. Regeneration requires an explicit request on Windows with the complete supported preview tools.

New generation results using schema 1 or older helper protocols are rejected. There is no metadata migration or unsigned helper fallback. Existing previews with absent, invalid, or older metadata can still be saved normally or replaced through explicit regeneration. Source changes after the helper's capture remain separate snapshots and cannot acquire the old signature.
