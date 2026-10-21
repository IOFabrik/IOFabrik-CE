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

Publication prepares complete output beside the destination, supporting worktrees whose Git directory is on another volume. Reserved `.git` paths keep preparation out of ordinary Save; the complete publication stage appears atomically with its own ignore rule protecting temporary output and recovery backups. User ignore rules and the published preview are unchanged by this staging policy. Directory renames use journaled rollback. Failures before publication commits restore the previous folder, or leave no published folder when none existed, provided the captured context is unchanged. Rollback and startup recovery never restore content over a later user operation. After publication commits, generation reports success; cleanup failures are logged and recovery finishes cleanup while retaining the complete new folder. Several filesystem renames are not one atomic operation.

## User operations take priority

Save, Sync, branch and project switching, restoration, deletion, and other user operations remain available during SDK work. App mutations invalidate pending output before proceeding. Closing or switching projects also discards pending output. The helper can finish cleanup safely after output has been discarded; user operations do not wait for SDK completion.

The request keeps the mutation stamp captured before starting progress and destination validation. Actions during preparation invalidate it, including a branch switched away and back. Immediately before replacement, generation also checks the captured repository, branch, index, source bytes and file identity, and destination contents and identity. Changed context discards the output, preventing late publication or recreation of a deleted or renamed location. Short publication coordination covers the final swap and rollback, without holding a repository lock through SDK work.

Interrupted preview journals, preview-storage errors, and uncertain SDK cleanup do not block Git or filesystem deletion. Recovery abandons publication when its captured context has changed. If an interrupted swap holds a previous preview folder privately, recovery retains that backup and its journal for inspection rather than deleting it or restoring it over later work. Abandoned work without a previous backup can be cleaned up. SDK exclusivity, unresolved preview recovery, and cleanup uncertainty may prevent another Generate preview request.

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

SDK-free service tests cover independent selection, malformed/unrelated previews, retained staged content, ignores/LFS, ACD rename/delete, incoming and outgoing Git operations, and ordinary hooks. Publication tests cover whole-folder replacement, unsafe paths, failure rollback, concurrent mutations, and startup recovery. Frontend tests cover individual preview selection and user operations during generation.

`internal/acdpair` retains manifest and diagnostic-verifier tests. `TestPreviewWindowsSDKIntegration` is opt-in with `LDSDK_TEST_SOURCE` and `LDSDK_TEST_HELPER_DIR`. It exercises sequential SDK generation and regeneration. Real Windows app/SDK checks for successful and failed regeneration, concurrent Save/switch/delete, and recovery remain required for [#145](https://github.com/IOFabrik/IOFabrik-CE/issues/145). Record exact app/helper commits and offline fixtures with those results. Cross-builds and SDK-free tests do not establish Windows SDK/GUI behavior.
