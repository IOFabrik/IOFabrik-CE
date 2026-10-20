# Optional ACD previews

The `.ACD` is the source of truth. Exploded previews are optional, versioned files. Save does not generate, repair, authenticate, or require them. Missing, stale, edited, unsigned, malformed, incomplete, and orphaned previews are ordinary Git content.

## Save and Git operations

Each changed file has its own Save checkbox. Users can save an ACD alone, one preview file, a preview-only deletion, or previews without a tracked ACD. Save does not expand the selection, restore deleted previews, force-add ignored content, or change existing ACD LFS rules. Deleting or renaming an ACD leaves the old preview folder untouched.

Selected Save uses an isolated candidate index while preserving unrelated staged entries and working-copy changes. Captured branch/ref and parent identities constrain the transaction. A Save-only reference guard rejects hook changes outside the selection or to the captured branch; it does not inspect preview validity. After success, selected index entries come from the accepted commit; later working-copy edits remain unsaved.

IOFabrik no longer applies LDSDK acceptance checks to final objects, branch/reference updates, incoming destinations, merge continuations, or outgoing pushes. Existing repository hooks still run, including their refusals. Selected Save's scoped hook delegates those hooks. Conflict handling, branch policies, recovery flows, and ordinary Git protections continue to apply.

Text, XML, and L5X viewers display previews as ordinary files. There are no preview freshness, verification, or ACD-mismatch indicators. Unreadable files use the viewer's usual error handling.

## Explicit generation and folder ownership

Only **Generate preview** invokes the helper. For `Projects/Controller.ACD`, it targets the sibling `Projects/Controller.preview/` directory. Generation stages nothing and creates no commit. A renamed ACD targets its new sibling location on the next explicit request.

The entire target folder is disposable generated content. Successful regeneration replaces it completely, removing manual additions, edits, obsolete files, and old metadata. Existing manifests, options, and attributes are not prerequisites for replacement. Physical-path, link, containment, and regular-file checks still protect publication. ACD files inside preview folders cannot themselves be generation sources.

The helper copies, exports, and explodes privately; IOFabrik validates compatible helper results and owns publication. Signed metadata authenticates newly generated artifacts, not permission to save existing files. See [Signed preview format](Signed%20Preview%20Format.md) and [LDSDK helper protocol](LDSDK%20Helper%20Protocol.md).

Publication prepares complete output and uses directory renames with journaled rollback. Failures before publication commits restore the previous folder, or leave no published folder when none existed. Rollback and startup recovery include arbitrary old wrapper content. After publication commits, recovery retains the complete new folder and finishes cleanup; cleanup failure can still return an operation failure and require reconciliation. This commit/cleanup boundary remains part of the recovery follow-up. Several filesystem renames are not one atomic operation.

## Current coordination boundary

This is the first implementation increment of [#145](https://github.com/IOFabrik/IOFabrik-CE/issues/145). Active generation still holds repository mutation guards, and interrupted publication journals still require reconciliation before mutations. SDK cleanup uncertainty can prevent further generation. Existing UI operation locks also remain.

The remaining increment must let user operations proceed during generation, invalidate affected output on source/context/destination changes, and keep recovery from undoing a later user action. Removing the guards alone is unsafe: publication staging currently lives inside the working tree, and late output could recreate deleted content. Windows SDK/GUI concurrency and recovery validation remains required before #145 is complete.

## Capability and licensing

`SettingsService.GetFeatures().ldsdk.enabled` controls explicit generation availability. LDSDK is enabled by default; a trusted native application-license provider can override it. There is no settings field, environment override, or Wails setter for licensing. Git and file selection do not depend on this capability.

## Diagnostic verification

The standalone verifier remains available for inspecting helper provenance. Its stricter pairing diagnostics are not an IOFabrik acceptance requirement; valid ordinary Git content can fail those diagnostics.

```sh
go build -o ldsdk-verify ./cmd/ldsdk-verify
ldsdk-verify --repo /path/to/project --staged
ldsdk-verify --repo /path/to/project --commit HEAD
ldsdk-verify --repo /path/to/project --tree <tree-oid> --parent <old-commit>
```

The desktop executable accepts the same arguments prefixed by `--ldsdk-verify`. Exit 0 means the diagnostic passed; exit 1 means invalid data, unavailable objects, or invalid arguments, with diagnostics on stderr. No Rockwell software is needed. IOFabrik does not install verifier hooks or require this command in CI. Any repository hooks installed by users remain their own policy.

## Validation

SDK-free service tests cover independent selection, malformed/unrelated previews, retained staged content, ignores/LFS, ACD rename/delete, incoming and outgoing Git operations, and ordinary hooks. Publication tests cover whole-folder replacement, unsafe paths, failure rollback, and startup recovery. Frontend tests cover individual preview selection and unrelated selections.

`internal/acdpair` retains manifest and diagnostic-verifier tests. `TestPreviewWindowsSDKIntegration` is opt-in with `LDSDK_TEST_SOURCE` and `LDSDK_TEST_HELPER_DIR`. Cross-builds and SDK-free tests do not establish Windows SDK/GUI behavior.
