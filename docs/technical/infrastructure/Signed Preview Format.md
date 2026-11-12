# Signed preview format

Schema 2 uses Ed25519 signatures to authenticate helper-generated artifacts.
Raw SHA-256 digests and byte sizes identify content, including Git LFS payloads.
The Windows helper creates the signed record. The public app and standalone
verifier need no SDK, license provider, signing secret or server to verify it.

This format applies to explicit generation results and diagnostic verification.
Git operations do not require preview metadata or valid signatures.

## Manifest fields

`manifest.json` contains:

| Field | Contents |
| --- | --- |
| `schemaVersion` | Manifest schema version |
| `source` | `path`, `sha256`, `sizeBytes` |
| `generator` | `helperVersion`, `vendorRevision`, `formatVersion`, `configurationSha256` |
| `files` | Sorted entries with `path`, `sha256`, `sizeBytes` |
| `signature` | `algorithm`, `keyId`, `value` |

The helper returns an empty `source.path`. The app sets this mutable locator and
validates it against the source file and enclosing preview folder. The signature
authenticates every other field except its own `value`.

The file inventory includes the complete `RSLogix5000Content/` subtree and the
prescribed `.gitattributes`. It excludes `manifest.json` itself. The helper writes
the attributes, and publication copies them. The app independently checks their
exact bytes and effective Git rules.

Inventory paths use `/`, are strictly increasing by UTF-8 bytes, and must pass
the safe-path and case-collision checks. Source and inventory digests are 64
lowercase hexadecimal SHA-256 characters. Sizes are nonnegative signed 64-bit
integers. Configuration identity is the digest of
`RSLogix5000Content/export-options.yaml`.

Explicit regeneration replaces the entire destination folder, including old
files outside the signed inventory. Existing manifest validity does not grant
or restrict that replacement.

## Fields excluded from signing

The signature excludes repository location, source filename, preview-folder
name, operation IDs, timestamps and machine identity. An intact ACD and preview
pair can move or be renamed without SDK work. Internal generated paths, source
bytes and all generator and configuration metadata remain authenticated.

Identical signed fields and signing key produce identical signatures. This does
not promise deterministic SDK exports.

## Canonical signing message

Sign the following byte sequence with pure Ed25519 from RFC 8032, without an
additional prehash. Integers use little-endian encoding.

`text` is a uint32 UTF-8 byte length followed by exactly those bytes. It has no
BOM, terminator, Unicode normalization or platform newline transformation.
`digest` is `text(sha256)` followed by int64 `sizeBytes`.

1. Literal ASCII `IOFabrik.LDSDK.Manifest`, NUL, `v2`, NUL.
2. int32 `schemaVersion`, with value `2`.
3. `text(signature.algorithm)`, with value exactly `Ed25519`, then `text(signature.keyId)`.
4. Source `digest`, excluding `source.path`.
5. `text(generator.helperVersion)`, `text(generator.vendorRevision)`, int32 `generator.formatVersion`, `text(generator.configurationSha256)`.
6. uint32 inventory count, then each entry in its stored sorted order as `text(path)`, `digest`.

`keyId` is the lowercase hexadecimal SHA-256 digest of the raw 32-byte public
key. `signature.value` is the 64-byte Ed25519 signature encoded as canonical,
padded standard Base64 without whitespace. The compiled trust registry stores
the trusted public key as 64 hexadecimal characters.

The signature authenticates the algorithm, schema and key ID. Unknown versions
or algorithms have no fallback. JSON whitespace and escaping do not affect the
signing message. Before validation, reject unknown or duplicate JSON fields,
malformed UTF-8, invalid values and trailing JSON. Limit documents to 8 MiB.

## Reference vectors

`internal/acdpair/testdata/signed-manifest.json` and `.hex` are the shared Go/C#
reference vector. They include Unicode paths and the public RFC 8032 test
credential. Product binaries never trust that credential. Only test files import
`internal/acdpairtest` and install it before tests run.

## Signing keys and trust

The private helper uses one product signing key supplied at build time. Its
build checks the approved credential fingerprint and refuses a missing or
different key. Real credentials belong in a private credential store. Never put
them in source, scripts, documentation, logs, public app packages or test
fixtures.

Signing is part of a successful copy, export and explode operation. No command
signs arbitrary caller-provided data.

The app trusts only public keys compiled into `internal/acdpair/signature.go`.
On routine rotation, retain retired keys so historical records remain
verifiable. Add a new public key before distributing a helper that uses it.

On compromise, set the key's `Revoked` policy. Updated apps reject every signature
under that key, including historical records. Offline installations receive
revocation through an application update. Unknown keys fail closed. Age alone
does not expire a signature. Public keys in manifests, settings or environment
variables cannot extend trust.

This design prevents manual edits and independent scripts from repairing
provenance by recomputing SHA-256. Extracted helper keys, determined reverse
engineering and patched verifiers are outside the threat model. Extracting the
shared private key compromises its entire trust domain.

## Validation and regeneration

Explicit generation verifies the signature, source identity, required options
and attributes, complete inventory, physical paths and actual bytes. It rechecks
staged artifacts before publication. The standalone diagnostic verifier uses the
same manifest verifier.

Save and other Git operations do not invoke the verifier or regenerate previews.
Regeneration requires an explicit request on Windows with the complete supported
preview tools.

New generation results using schema 1 or older helper protocols are rejected.
There is no metadata migration or unsigned helper fallback. Existing previews
with absent, invalid or older metadata can still be saved or replaced through
explicit regeneration. Source changes after the helper's capture are separate
snapshots and cannot acquire the earlier signature.

Working-copy preview verification permits Studio's idle writable handle. It
compares two complete source reads and rechecks the named tree before returning
the captured preview bytes. Observed source changes require a fresh check.
Matching reads are a best-effort consistency check and do not prove that Studio
has completed a save or that unsaved editor changes are included.

## Captured Git previews

`FileSystemService.ReadGitACDPreview` resolves the requested revision once to a
tree object and uses the supplied repository-relative ACD path for that side.
All source and preview reads use raw objects from that tree. Replacement objects,
working-copy filters, LFS hydration, and automatic missing-object fetches cannot
supply comparison bytes. An LFS pointer identifies its payload by SHA-256 and
size, so verification does not require the payload on disk.

Each complete blob must also match its Git object ID before its bytes or source
identity enter the capture. A corrupt blob cannot supply a partial original.
Recovery can read healthy remaining objects in at most 16 content batches within
the original capture deadline. A proven object-ID mismatch returns `invalid`.
An unreadable or incomplete object returns `unavailable`.

The query verifies the complete selected inventory before returning `verified`.
The capture uses the same 2,048-file and 10 MiB preview limits as working-copy
browsing. Source ACD hashes stream separately from the preview byte limit.
Symlinks, submodules, unsafe paths, and case collisions cannot become readable
preview entries.

The response contains an immutable tree ID, source identity, file sizes and
SHA-256 hashes, and a snapshot handle. Captured contents remain in the bounded
Go cache. Existing ranged reads and XML projections use the handle without
resolving the revision again. Callers release the handle when its view closes.
Active captures cannot be evicted to make room for another view.

`source-missing` identifies an absent ACD. `missing` identifies an absent preview
or manifest. `unavailable` identifies missing or unreadable Git objects. These
states remain separate from integrity failures such as `stale`, `untrusted`, and
`invalid`. Safely captured originals remain readable when verification fails.
Later read failures or cache pressure do not replace a proven integrity failure.
A changed working-copy observation still requires a fresh capture.
