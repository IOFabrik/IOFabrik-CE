# Preview format

Each generated preview has a `manifest.json` that identifies the ACD and every
preview file by SHA-256 and size, including Git LFS payloads. The app compares
these values with the actual bytes. It needs no SDK, license provider, key or
server for this check.

This format applies to explicit generation results and diagnostic verification.
Git operations do not require preview metadata.

## What the hashes show

A match shows that the preview files are complete and unchanged, and that they
belong to this ACD. It does not show who created them. A person who edits a
preview file and also writes its new hash into the manifest passes the check.
Generate the preview again from the ACD if its origin matters.

## Manifest fields

`manifest.json` contains:

| Field | Contents |
| --- | --- |
| `schemaVersion` | Manifest schema version, `2` |
| `source` | `path`, `sha256`, `sizeBytes` |
| `generator` | `helperVersion`, `vendorRevision`, `formatVersion`, `configurationSha256` |
| `files` | Sorted entries with `path`, `sha256`, `sizeBytes` |

Helpers before 0.4.0 also wrote a `signature` field. The app ignores it, so
previews saved with those helpers still open.

The helper returns an empty `source.path`. The app writes the path of the ACD when
it publishes the preview, and checks it only then. Later the path is a record: an
intact ACD and preview pair can move, be renamed or be copied without SDK work.
The preview folder must still be next to the ACD and have its name, and
`source.sha256` must match the ACD.

The file inventory includes the complete `RSLogix5000Content/` subtree and the
prescribed `.gitattributes`. It excludes `manifest.json` itself. The helper writes
the attributes, and publication copies them. The app independently checks their
exact bytes and effective Git rules.

Inventory paths use `/`, are strictly increasing by UTF-8 bytes, and must pass
the safe-path and case-collision checks. Source and inventory digests are 64
lowercase hexadecimal SHA-256 characters. Sizes are nonnegative signed 64-bit
integers. Configuration identity is the digest of
`RSLogix5000Content/export-options.yaml`.

Before validation, reject unknown or duplicate JSON fields, malformed UTF-8,
invalid values and trailing JSON. Limit documents to 8 MiB.

`internal/acdpair/testdata/signed-manifest.json` is a record from an earlier
helper. It includes Unicode paths and the ignored `signature` field.

## Validation and regeneration

Explicit generation verifies the source identity, required options and
attributes, complete inventory, physical paths and actual bytes. It rechecks
staged artifacts before publication. The standalone diagnostic verifier uses the
same manifest verifier.

Save and other Git operations do not invoke the verifier or regenerate previews.
Regeneration requires an explicit request on Windows with the complete supported
preview tools. It replaces the entire destination folder, including old files
outside the inventory. Existing manifest validity does not grant or restrict
that replacement.

New generation results using schema 1 or older helper protocols are rejected.
There is no metadata migration. Existing previews with absent, invalid or older
metadata can still be saved or replaced through explicit regeneration. Source
changes after the helper's capture are separate snapshots and do not match the
earlier manifest.

Working-copy preview verification permits Studio's idle writable handle. It
compares two complete source reads and rechecks the named tree before returning
the captured preview bytes. Observed source changes require a fresh check.
Matching reads are a best-effort consistency check and do not prove that Studio
has completed a save or that unsaved editor changes are included.
