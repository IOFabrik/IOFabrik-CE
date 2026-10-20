# ACD pairing

When `SettingsService.GetFeatures().ldsdk.enabled` is true, Save treats each eligible ACD and its generated output as one selection. It generates missing/stale output and reuses complete matching output without an SDK call. Every accepted candidate tree must contain a valid group for every eligible ACD, including unchanged tracked sources. An untouched inconsistent group blocks Save; it is not silently enrolled. Ignored required files fail without force-adding them or changing ignore/LFS rules.

## Feature policy

LDSDK features are enabled by default when no application-license provider is registered. `SetLDSDKLicenseProvider` lets a native application-license validator override this default. A registered provider controls access through its return value and must return false for missing, unavailable, or invalid entitlement. It has no Wails binding, environment override, or writable settings field. The provider owns validity and offline policy. Preview generation still requires Windows x64 and the compatible SDK helper.

The frontend reads `GetFeatures` at startup and operation transitions. Backend operations capture the effective policy; changing entitlement during generation does not stop SDK cleanup or bypass the final Save gate. With the feature disabled, normal Git, existing files, and generic L5X/text viewing remain available. Pairing is not enforced. The standalone verifier is independent of entitlement.

## Stored contract

For `Projects/Controller.ACD`, the group owns `Projects/Controller.preview/manifest.json`, `.gitattributes`, and the whole `RSLogix5000Content/` subtree. Other wrapper siblings remain ordinary files. Basenames must contain exactly one dot and a nonempty stem with a case-insensitive `.acd` extension. Backup names with additional dots are excluded.

The signed schema-2 manifest records the repository-relative source path, raw SHA-256 and byte size, helper/vendor/format/configuration identities, and a sorted complete inventory of generated files plus attributes. Inventory paths are relative to the wrapper. The manifest excludes itself. Serialization is deterministic; timestamps, operation IDs and machine paths are not tracked. Generated vendor files are unchanged.

Protocol v3 supplies the signed manifest for the actual private ACD snapshot exported and the complete output inventory. The helper owns the record, including the byte-preservation attributes. The app sets only the mutable source locator and independently validates the signature and bytes before journaled publication. See [Signed preview format](Signed%20Preview%20Format.md). A source change before staging aborts Save; a later Studio save remains an unsaved working-copy change. There is no retry loop. Publication uses the existing replacement/rollback journal, not a claim that several file renames are one atomic filesystem operation.

Ordinary Git ACD blobs are hashed directly. Canonical LFS pointers are compared using their payload OID and size. Save also checks the locally stored payload under the `LocalMediaDir` reported by `git lfs env`, respecting custom storage. Pointer-only working files cannot be sent to the SDK. Snapshot verification does not prove remote LFS availability.

Immutable generated blobs are streamed through one Git batch process per snapshot, with digests shared by object ID within that snapshot. Large outputs do not require one process per generated file or buffering their contents in memory.

Known renames move verified output and update the manifest path without another conversion when source bytes match. Source deletion removes owned output; wrapper notes remain. Output-only deletion is repaired on Save. Historical-file restoration may leave a temporarily stale working tree. Merge resolution, implode, and ACD reconstruction are outside this feature.

Unsigned or unsupported manifests are invalid. Save or Generate preview can regenerate an owned preview from its ACD; there is no metadata migration or unsigned fallback. Unrecognized folders and custom attributes remain protected.

## Commit and destination gate

Save extends the selected-file transaction from #121 / PR #124: an isolated candidate index includes all selected group changes and removals, while the real index remains locked and unrelated staged entries are preserved. A captured branch/ref and parent constrain the final transaction. Hook changes outside the selection are rejected. After success, selected index entries come from the accepted commit; edits after Git freezes its tree remain unsaved.

While enabled, `CommandRunner` composes a temporary `core.hooksPath` for commit/ref-changing and push operations. It delegates existing hooks through Git, including arguments and standard input. No persistent hook or repository configuration is changed. The `reference-transaction` prepared phase validates final immutable objects after commit hooks and before branch advancement; pre-push validates outgoing tips. Original hook failures retain their refusal behavior. Aborted prepared transactions may leave Git recovery state or unsaved files, but do not advance the user branch.

Branch switching and merge destinations are checked before adoption. Pull fetches first, resolves the fetched commit once, verifies it, and merges that exact OID; it does not refetch a potentially different tip. The final reference gate also covers fast-forwards, continuation, revert and integration-result publication. Fetch and history reads remain available. Existing pending operations retain their usual recovery UI.

The fetch retains its caller's cancellation deadline and progress streams, including the five-minute network allowance used by Update. Git cancellation terminates its process tree so hooks and transports do not continue after the operation releases its lease. All runner commands bound the wait for inherited output pipes after cancellation or process exit. SDK helpers retain their separate cleanup policy.

The scoped hook dispatcher runs in the app executable before GUI startup. The standalone verifier uses the same entry point and validation code. Git must support `reference-transaction` and `git hook run --to-stdin` (the managed Git distribution does). Errors refuse the operation; unsupported hooks are not silently bypassed.

## Independent verification

Build the noninteractive verifier using the application’s Go build environment (no Rockwell software is needed):

```sh
go build -o ldsdk-verify ./cmd/ldsdk-verify
ldsdk-verify --repo /path/to/project --staged
ldsdk-verify --repo /path/to/project --commit HEAD
ldsdk-verify --repo /path/to/project --tree <tree-oid> --parent <old-commit>
```

The desktop executable accepts the same arguments prefixed by `--ldsdk-verify`. Exit 0 means valid; exit 1 means invalid data, unavailable objects or invalid arguments, with path-specific diagnostics on stderr. Staged mode rejects an unmerged index and compares HEAD ownership. Commit mode includes every actual parent; explicit trees should supply `--parent` for transition checks. Parent ownership prevents leftover files from disappearing from discovery when a source/manifest is removed.

An optional pre-commit hook can run:

```sh
#!/bin/sh
exec ldsdk-verify --staged
```

For pre-push, inspect every nondeleted local OID supplied on stdin:

```sh
#!/bin/sh
while read local_ref local_oid remote_ref remote_oid; do
  case "$local_oid" in *[!0]*) ldsdk-verify --commit "$local_oid" || exit 1;; esac
done
```

For CI, check out the proposed commit with its parents available, install/build the verifier, then run `ldsdk-verify --commit HEAD`. This requires Git objects, not the Rockwell SDK or hydrated LFS payloads. Hooks can be bypassed; CI can refuse integration but cannot prevent local commits. Nothing installs hooks or changes CI automatically.

Ed25519 authentication binds source identity, generated inventory and configuration to the approved helper key. Rewriting files and hashes invalidates the signature. Extracted signing keys, determined reverse engineering and patched verifiers are outside scope. This is not a semantic-equivalence or deterministic-export guarantee. Verification remains offline and license-independent; app updates carry trusted-key rotation and revocation policy.

## Validation

`internal/acdpair` tests validate inventories, malformed JSON, orphans, path collisions, and LFS identities. Service tests use real Git repositories and hooks for final-tree checks, selected-index preservation, regeneration, source changes, license policy, rename/delete, LFS possession and incoming/push refusal. Frontend tests cover grouped selection and hidden disabled actions. Private-helper tests cover captured provenance, inventory and private-source mutation.

`TestPreviewWindowsSDKIntegration` is opt-in with `LDSDK_TEST_SOURCE` and `LDSDK_TEST_HELPER_DIR`. The Windows helper smoke script checks the pinned payload against offline projects, source races, locking and cleanup. Cross-compilation and SDK-free tests do not replace real Windows SDK/Studio and GUI validation.
