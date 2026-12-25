# Optional ACD previews

The `.ACD` file is the source of truth. Exploded previews are optional files
stored in Git. Use **Generate preview** to create or replace them. Save does not
generate, repair, authenticate or require previews. Missing, stale, edited,
unsigned, malformed, incomplete and orphaned previews are ordinary Git content.

## Browsing a verified preview

Explorer opens a verified immutable ACD preview in the Project Organizer.
The initial index reads compact metadata. Selecting an entry loads its bounded
details from the same capture, without loading unrelated tag or default values.

The Organizer includes controller and program tags, program and AOI parameters
and local declarations, data type members, exported controller, task, program,
routine, AOI and module properties, and Motion Groups. Motion navigation uses
exported axis and coordinate-system membership. Missing or ambiguous membership
remains visible under **Unresolved Motion Members**.

RLL, ST and supported FBD routines use their existing renderers. FBD keeps its
sheets, connections, scoped operands and referenced AOI context. Missing context
produces diagnostics or placeholders. Unsupported or protected content keeps
independent navigation and original inspection available; SFC charts are not
rendered graphically.

Property tables show exported attributes, including nested supported module
ports and connections. Normalized defaults are not presented as exported values.
A selected projection is a partial source index, and does not claim full L5X
coverage. Structures and arrays expand only within the selected-content budget.

**View original** opens the selected entry's captured owning file in **Raw**.
**Download original** preserves its bytes. Complete owners load only when opened
explicitly. Switching entries cancels prior detail requests. File changes and
regeneration invalidate the capture and release its handle.

Windows is the initial qualification target. Browsing does not require an SDK
connection when a trusted verified preview already exists.

These browser examples use authored fixtures and a mocked immutable bridge.
They illustrate the interface; they do not qualify Windows execution.

![ACD FBD browsing](../../assets/acd-browsing-fbd-light.png)

![ACD structure and array inspection](../../assets/acd-browsing-tag-light.png)


## Captured comparison contract

The [comparison viewer](../frontend/Viewer%20System.md#captured-plc-comparisons)
owns a verified immutable source pair. Its lifetime is separate from the
selected-content browsing contract above.

Git diff records select changed files. Each revision's complete preview directory
provides captured originals, indexed navigation, definitions, and unchanged
context. Preparation calculates every Git file subject and its required
dependency context before publishing the review. It releases full selected
models between jobs and keeps compact subject results. Selecting a file or
unchanged context entry resolves one bounded detail pair from those same bytes.
This does not reread the current filesystem or invoke the SDK. Manifest and
`.gitattributes` files remain ordinary text diffs outside the bundled preview.

Historical reads bound recursive tree metadata to 10 MiB and validate raw tree
components before using flattened file paths.
They verify each retained blob's SHA-1 or SHA-256 object identity against the
effective Git replacement view. A damaged object stays unavailable; healthy
captured originals remain inspectable when another object or preview check fails.

An uninterpretable file keeps Raw access and a Pretty notice. Other usable files
remain Pretty. A missing historical preview produces an unavailable-side notice,
without a fabricated diff or historical generation. **Generate preview** remains
an explicit action on the working ACD. Successful generation requests verification
of an open comparison's captured inputs. Actual path or byte changes mark the
comparison outdated. Only **Refresh** replaces its captured pair.
Fatal parser errors remain visible in ordinary mode with their code, file, and
revision. Source verification does not establish that structured parsing will
succeed, and unavailable content never proves that PLC logic is unchanged.

## Saving files and using Git

Each changed file has its own Save checkbox. Users can save an ACD alone, one
preview file, a preview-only deletion or previews without a tracked ACD. Save
keeps the user's selection. It does not restore deleted previews, force-add
ignored content or change existing ACD LFS rules. Deleting or renaming an ACD
leaves its old preview folder untouched.

Selected Save builds an isolated candidate index and preserves unrelated staged
entries and working-copy changes. The transaction checks the captured branch,
reference and parent identities. Its reference guard rejects hook changes
outside the selection or to the captured branch. The guard does not inspect
preview validity. After success, selected index entries come from the accepted
commit. Later working-copy edits remain unsaved.

IOFabrik does not apply LDSDK acceptance checks to final objects, branch or
reference updates, incoming destinations, merge continuations or outgoing
pushes. Existing repository hooks still run and can refuse an operation.
Selected Save's scoped hook delegates to those hooks. Conflict handling, branch
policies, recovery flows and ordinary Git protections still apply.

Text, XML and L5X viewers display previews as ordinary files. They have no
freshness, verification or ACD-mismatch indicators. Only the ACD itself can show
[Out of date: rebuild needed](#out-of-date-acd-files). Unreadable files use the
viewer's usual error handling.

## Generating a preview

Only **Generate preview** and **Rebuild ACD** invoke the helper. For `Projects/Controller.ACD`, the
action targets the sibling `Projects/Controller.preview/` directory. Generation
stages nothing and creates no commit. After an ACD rename, the next request uses
the new sibling location.

The entire target folder is disposable generated content. Successful generation
replaces every file in it, including manual additions, edits, obsolete files and
old metadata. Existing manifests, options and attributes are not prerequisites
for replacement. Physical-path, link, containment and regular-file checks still
protect publication. An ACD inside a preview folder cannot be a generation source.

The helper copies, exports and explodes the ACD in private storage. IOFabrik
validates compatible results and publishes the output. The manifest
stores the SHA-256 of the ACD and of every preview file. Users do not need valid metadata to
save existing files. See [Preview format](Preview%20Format.md)
and [LDSDK helper protocol](LDSDK%20Helper%20Protocol.md).

## Publishing the complete folder

IOFabrik prepares complete output beside the destination, so publication also
works when a worktree's Git directory is on another volume. Reserved `.git`
paths keep preparation out of ordinary Save. The complete publication stage
appears atomically with an ignore rule that protects temporary output and
recovery backups. This staging rule does not change user ignore rules or the
published preview.

Directory renames use a rollback journal. A failure before publication commits
restores the previous folder, or leaves no published folder if none existed.
That rollback is allowed only while the captured context is unchanged. Rollback
and startup recovery never overwrite a later user operation.

After publication commits, generation reports success. Cleanup failures go to
the log, and recovery finishes cleanup while retaining the complete new folder.
The individual filesystem renames do not form one atomic operation.

## User operations during generation

Save, Sync, branch and project switching, restoration, deletion and other user
operations remain available during SDK work. App mutations invalidate pending
output before proceeding. Closing or switching projects also discards pending
output. The helper may finish SDK cleanup after output is discarded. User
operations do not wait for it.

The request captures a mutation stamp before starting progress and validating
the destination. Actions during preparation invalidate that stamp, including
switching away from a branch and back. Before replacement, generation also
checks the captured repository, branch, index, source bytes and file identity,
and destination contents and identity.

If that context changed, IOFabrik discards the output. Late SDK completion cannot
publish it or recreate a deleted or renamed location. Short publication
coordination covers the final swap and rollback. Generation does not hold a
repository lock during SDK work.

## Interrupted work and recovery

Preview journals, storage errors and uncertain SDK cleanup do not block Git or
filesystem deletion. Recovery abandons publication when its captured context
changes.

If an interrupted swap holds a previous preview folder in private storage,
recovery keeps that backup and its journal for inspection. It does not delete
the backup or restore it over later work. Abandoned work without a previous
backup can be cleaned up. SDK exclusivity, unresolved preview recovery or
uncertain cleanup may block another **Generate preview** request.

## Merging projects that both branches changed

Two branches that regenerate the same preview always conflict in
`manifest.json`, even when they changed different parts of the project. Local
Merge and Sync settle that conflict and the matching ACD conflict without a
question. They keep both files from the branch that receives the merge. The kept
manifest then records which files the kept ACD contains, so later checks can
tell that the merged files differ. IOFabrik settles only manifests that it can
read as generated records for the same ACD on both sides. The preview folder
decides which ACD that is, because the path in the manifest can be older than a
move. If only one branch deleted, moved or renamed the ACD, a conflict still
needs a whole-file choice, and so does any other manifest. Restore does not use
this rule.

The SDK also writes a new `ProjectCreationDate` into each ACD that it builds, so
two branches with rebuilt ACDs conflict in `RSLogix5000Content.xml`. For the
same projects, IOFabrik merges that file again with the date of the receiving
branch. If the versions conflict anywhere else in the file, the engineer still
chooses one.

After the choices are applied, the merged files decide which ACD is right:

| Merged files under `RSLogix5000Content` | ACD in the result |
|---|---|
| Same as the receiving branch | The ACD from that branch |
| Same as the incoming branch | The ACD and manifest from the incoming branch |
| Different from both branches | A rebuild is needed. Until then, the ACD and manifest from the receiving branch |

The last row also applies if one branch changed only the files and the other only
the ACD. In every row, the ACD and the manifest come from the same branch. Git alone can
mix them, or take a new incoming ACD when the receiving branch was merged
without one. The first two rows require a verified preview on both branches. An
outdated preview can hide changes, so the project is listed as blocked instead.

`services/acd_rebuild.go` checks each project that needs a rebuild:

- Each branch's preview must match its manifest and its ACD. If the ACD
  is not saved in Git, only the manifest is checked.
- The main project file and the export options must be present.
- Every other file missing from the result must be deleted on one branch or be
  part of a conflict that the engineer resolved. The SDK builds an incomplete
  project without reporting an error.
- The names of deleted items are searched in the remaining files. Matches are
  listed as a warning only, because a name can match by coincidence. The rebuild
  window shows the list at every step, also when the new ACD is **Verified**. If
  the search does not finish, the result is **Not fully verified**.

A failed check names the branch and project, and blocks only the rebuild. The
message also says how to continue. If an ACD is newer than its preview, the
engineer selects **Generate preview** on that branch. If the project files are
newer than the ACD, a new preview would replace them with older content. The
engineer then merges without a new ACD and selects **Rebuild ACD** on the
receiving branch. This also works in Sync, where the other branch is shared. The
merge stays available, in line with the optional-preview policy above.

If IOFabrik cannot read a branch for these checks, for example because it has too
many files, the merge keeps the result that Git prepared.

### Reviewing the merged files

The merged files match no manifest until the ACD is rebuilt. Local Merge
and Sync still show them in **Pretty**, with a notice that they are not checked
against an ACD yet. The review sends the incoming commit as `mergedFrom`, and
`CaptureACDComparison` returns the status `merged` only if:

- Merging the two commits again gives exactly the requested tree.
- The preview on each branch matches its manifest and its ACD.

The app keeps the last merge that passed the first check, because every file of
a review needs the same one.

If either check fails, the preview is refused like any other unverified preview,
and **Raw** stays available. Change Requests, Restore, History, working changes
and ordinary previews never send `mergedFrom`, so they still refuse these files.

The comparison shows a file with a conflict as it is on the receiving branch,
because the merge result holds conflict markers. The notice says so. The conflict
itself is reviewed in its own comparison. If the merged files are exactly the
incoming project, the comparison uses the ACD from that branch and shows no notice.

### Building and saving the ACD

`PreviewGenerationService.BuildACD` builds one project from the files of a Git
tree. It changes no project files. The helper compares the new ACD with those
files. The app keeps the ACD and its preview under
`%LOCALAPPDATA%\IOFabrik\LDSDK\rebuilt\<key>`. The key includes the repository,
the tree and the project, so a changed branch or choice never selects an earlier
build. A build survives an app restart. The next build removes folders that are
older than seven days. IOFabrik checks a kept build against its manifest
before each use, and builds it again if a file is missing or damaged.

`OpenBuiltACD` opens a new copy in Studio 5000 each time. Changes saved in a copy
never reach the commit or a later copy. After the engineer selects **Yes, I verified it**, the merge
adds the ACD and its preview to the resolved tree and checks the stored objects
with `acdpair.ValidateGroup`. One commit then contains the merged files, the
ACD and the matching preview. An ACD that the branch stores in Git LFS stays in
Git LFS.

If Git does not track the ACD, the commit contains only the merged files and
preview. IOFabrik writes `<project>-rebuilt.ACD` beside the original and never
replaces an existing file. If an identical file is already there, for example
after a crash, IOFabrik keeps that file. It writes the new file before the
commit and removes it if the commit is refused. If it cannot write the file,
nothing is saved, so a saved preview always has its ACD.

### Sync

Sync waits for a decision if both branches changed a project, even when no file
needs a choice. Nothing is saved or shared until then. **Save locally** offers
the same rebuild as Local Merge, and `FinishRebuiltSession` saves the merge and
the ACD in one commit. The engineer selects **Sync** again to share it.

The review records which ACDs the engineer confirmed. If the save stops after
the files are fixed, a retry saves the same files and does not need the kept
build. The decision about the ACD can then change only after **Cancel Sync**. If
the app stops right after the commit, the next start saves an ACD that Git does
not track beside the project. If that file cannot be written, the review shows
the reason, and **Sync** and **Keep local** both try again before they continue.
They continue without the file if the kept build was removed. The engineer can
also select **Close without the new ACD…** and confirm. The merge then stays
saved, but IOFabrik does not offer that rebuild again, because the saved preview
already describes the new ACD.

The review keeps the message about these files until it closes, so a failed share
or a restart does not hide it. If the working copy was removed, closing the review
writes nothing and says that the ACD was not saved.

If IOFabrik cannot check whether a project needs a new ACD, Sync also waits.
**Save locally** then shows the reason, and the engineer can save without a new
ACD. A failed check blocks only the rebuild, as in Local Merge. If the review
itself cannot be read, Sync shows the reason and offers no save.

Before IOFabrik writes files, it checks that no other program has an affected
ACD open. If one does, no file changes, and the engineer can close it and try
again.

### Out-of-date ACD files

`GitService.GetOutOfDateACDs` compares the saved files under
`RSLogix5000Content` with the manifest of the same commit. If they
differ, the ACD that the manifest describes does not contain the saved project
files, and Explorer shows **Out of date: rebuild needed**. The result comes only
from the current commit, so it survives a restart and is the same on every
computer. It disappears when a commit contains a matching manifest and files, and
stays when the project is moved or renamed.

The check ignores unsaved files and invalid manifests. It also ignores a
difference between the ACD and its manifest, because an ACD that was saved
without a new preview is newer than the project files. Object contents never
change, so each check reads only blobs that it has not seen before.

**Generate preview** on a marked ACD names the project files that would be
replaced, and changes nothing until the engineer confirms. If the check fails,
Explorer keeps the last mark and **Generate preview** also asks first.

After a rebuild, the project files match the manifest again, but an original ACD
that Git does not track may still be older. `GitService.FindRebuiltACD` finds the
`-rebuilt` file whose content matches the manifest, and **Generate preview** on
the original asks first and names that file. The check needs both files on the
same computer. It cannot tell an older original from one that the engineer
replaced with the new ACD and then changed, so the question covers both cases.
It asks nothing while the original matches the manifest.

**Rebuild ACD** on a marked ACD builds from the current commit and uses the same
helper, checks and verification screen as Local Merge. `PlanSavedRebuild`
returns the tree to build from. It refuses a project that cannot be saved now,
for example without a branch or during a Sync review. The screen plans again
after each status refresh, and a different tree makes the built ACD outdated.
`SaveRebuiltACD` requires a project without unsaved changes and an ACD that no
program has open. It then saves the ACD and its preview as one new commit on top
of the commit that it checked. A save made meanwhile stops it. Git gets five
minutes for this, as in Sync, because a large ACD can take longer than the default
limit. If Git fails, IOFabrik first checks the branch. Git moves the branch after
it replaced all files, so a branch at the new commit means that the rebuild is
saved. If Git stops while it replaces files, IOFabrik restores the files that Git
wrote or removed. A file that the engineer changed meanwhile stays as it is. If
another program stops IOFabrik from restoring a file, the message says that some
files may already be replaced and how to return to the last save.

To check for missing files, IOFabrik finds the commit that last changed the
project files. A merge commit records both merged versions, which are its
parents, also if a parent changed only the ACD. A squash merge does
not, and neither does a merged version that did not match its own ACD. In these
cases the result is **Not fully verified**.

If the ACD was also saved after its last preview, no project file contains its
latest changes, and a rebuild cannot add them. The verification screen says so
before the engineer confirms.

## Capability and licensing

`SettingsService.GetFeatures().ldsdk.enabled` controls generation availability.
LDSDK is enabled by default. A trusted native application-license provider can
override it. Licensing has no settings field, environment override or Wails
setter. Git and file selection do not depend on this capability.

## Diagnostic verification

The standalone verifier inspects helper provenance. Its stricter pairing
diagnostics are not an IOFabrik acceptance requirement. Ordinary Git content can
fail those diagnostics and still be saved.

```sh
go build -o ldsdk-verify ./cmd/ldsdk-verify
ldsdk-verify --repo /path/to/project --staged
ldsdk-verify --repo /path/to/project --commit HEAD
ldsdk-verify --repo /path/to/project --tree <tree-oid> --parent <old-commit>
```

The desktop executable accepts the same arguments prefixed by `--ldsdk-verify`.
Exit `0` means the diagnostic passed. Exit `1` means invalid data, unavailable
objects or invalid arguments, with diagnostics on stderr. No Rockwell software
is needed. IOFabrik does not install verifier hooks or require this command in
CI. Users can still enforce their own repository-hook policy.

## Validation coverage

SDK-free service tests cover independent file selection, malformed and unrelated
previews, retained staged content, ignores and LFS, ACD renames and deletion,
incoming and outgoing Git operations, and ordinary hooks. Publication tests
cover whole-folder replacement, unsafe paths, rollback, concurrent mutations
and startup recovery. Frontend tests cover individual preview selection and
user operations during generation. `internal/acdpair` retains manifest and
diagnostic-verifier tests.

`TestPreviewWindowsSDKIntegration` is opt-in with `LDSDK_TEST_SOURCE` and
`LDSDK_TEST_HELPER_DIR`. It covers sequential SDK generation and regeneration.
[#145](https://github.com/IOFabrik/IOFabrik-CE/issues/145) still requires real
Windows app and SDK checks for successful and failed regeneration, concurrent
Save, switch and delete operations, and recovery. Record the exact app and
helper commits and offline fixtures with those results. Cross-builds and
SDK-free tests do not establish Windows SDK or GUI behavior.
