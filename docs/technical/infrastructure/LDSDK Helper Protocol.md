# LDSDK helper protocol

`internal/ldsdkprotocol` defines the request, progress, result and artifact
contract for the Windows x64 conversion helper. The current protocol version
is `4`, compatible helper version is `0.4.0`, vendor revision is
`923a9675a53637515c8a5088ff7eed41a9b3eb82`, and exploded format version is `2`.

The [helper source](https://github.com/IOFabrik/LDSDK-Service) lives in a separate
repository. The app enables LDSDK by default through
the backend capability described in [Optional ACD previews](ACD%20Pairing.md).
A registered application-license provider can override that default.

Only **Generate preview** and **Rebuild ACD** invoke the helper. On Windows x64,
the app validates the result. A preview is published as a sibling
`<stem>.preview` folder. A rebuilt ACD waits in app storage until the engineer
confirms it. Save and other Git operations do not invoke the helper or require
valid previews.

## Invocation and storage

The app uses the managed helper in
`%LOCALAPPDATA%\IOFabrik\tools\bin\ldsdk\<helper version>`. If that folder does not
exist, it uses the `helper` folder beside the executable. It adds the
[files from the user's SDK](#runtime-and-packaging-boundary), checks every pinned
file, and launches the helper through `CommandRunner`:

```text
LDSDK.Helper.exe --request <absolute request.json path>
```

Each invocation has one request and one final result. Before invocation:

1. Create a fresh directory at
   `%LOCALAPPDATA%\IOFabrik\LDSDK\operations\<operationId>`.
2. Use a UUID in canonical `D` format for the operation ID.
3. Write `request.json` there as UTF-8 JSON without a byte-order mark.

The helper rejects reused artifact directories, relative paths, symlinks and
Windows junctions.

The helper writes only in private operation storage and its per-user coordination
directory. Before invocation, the app must independently verify that the selected
input and destination are physically inside the open repository. A successful
helper result does not authorize publication.

## Request

```json
{
  "protocolVersion": 4,
  "operationId": "561feb87-cc9f-4615-aa3d-6e0743521078",
  "operation": "exportExplode",
  "sourcePath": "C:\\Projects\\Example\\Controller.ACD",
  "workDirectory": "C:\\Users\\engineer\\AppData\\Local\\IOFabrik\\LDSDK\\operations\\561feb87-cc9f-4615-aa3d-6e0743521078"
}
```

For `exportExplode`, `sourcePath` is the selected ACD. For `rebuild`, the app
writes the `RSLogix5000Content` files of one saved tree to
`<workDirectory>\input` and names that folder in `sourcePath`. It copies the
stored bytes without checkout filters.

In an `exportExplode` operation, the helper opens a short-lived read handle that denies concurrent writes and
replacement while it copies the source to `input.ACD`. It exports the private
copy to `export.L5X`, then calls the pinned vendor exploder with its default
configuration and persistence service.

After copying, the helper never rereads the original source. It does not stage
files, create commits or publish a preview folder.

## Progress and final result

Stdout contains newline-delimited JSON records with `protocolVersion`,
`operationId` and `stage`. The helper reports `copy`, `export` and `explode`
stages for a preview, and `reconstruct`, `build`, `export` and `explode` stages
for a rebuild, without percentages. The app handles publication. SDK messages and
exceptions go to `diagnostics.log` in private operation storage, separate from
stdout.

On success, the helper flushes `result.json.tmp` and renames it to `result.json`:

```json
{
  "protocolVersion": 4,
  "operationId": "561feb87-cc9f-4615-aa3d-6e0743521078",
  "success": true,
  "outputRoot": "C:\\Users\\engineer\\AppData\\Local\\IOFabrik\\LDSDK\\operations\\561feb87-cc9f-4615-aa3d-6e0743521078\\output",
  "failureCode": null,
  "diagnosticReference": null,
  "sdkCleanupConfirmed": true,
  "differences": null,
  "unchecked": null,
  "manifest": {
    "schemaVersion": 2,
    "source": { "path": "", "sha256": "<64 lowercase hex digits>", "sizeBytes": 123456 },
    "generator": {
      "helperVersion": "0.4.0",
      "vendorRevision": "923a9675a53637515c8a5088ff7eed41a9b3eb82",
      "formatVersion": 2,
      "configurationSha256": "<SHA-256 of export-options.yaml>"
    },
    "files": [
      { "path": ".gitattributes", "sha256": "<64 lowercase hex digits>", "sizeBytes": 274 },
      { "path": "RSLogix5000Content/RSLogix5000Content.xml", "sha256": "<64 lowercase hex digits>", "sizeBytes": 456 }
    ]
  }
}
```

This example abbreviates the inventory and is not a valid record. The
[preview format](Preview%20Format.md) defines every field.

`manifest.source` hashes the private input that the helper exported. The helper
checks it again after export settles. It does not identify the later live file.
`manifest.files` is the complete, sorted inventory of regular output files,
including vendor options and helper-written `.gitattributes`. Each entry has a
raw SHA-256 digest and byte size. The app hashes every artifact independently and
rejects missing, extra, changed, duplicate or unsafe entries.

A rebuild also writes `<workDirectory>\rebuilt.ACD`. Then `manifest.source`
hashes that new ACD, and the output is the preview that the SDK exported from it.
`unchecked` lists content that could not be compared: `safetyLock` or a path in
the output. A `contentDiffers` failure lists the differing paths in
`differences`. The app rejects either list in any other result.

`outputRoot` must equal `<workDirectory>\output`. It may contain only
`.gitattributes` and the `RSLogix5000Content` vendor subtree, including its root
XML document, options and generated components. The options must select schema
2 and XML, with no pretty attributes, no export date and no dependency-check
bypass.

After SDK work settles, the helper removes the temporary ACD and complete L5X
files. They are never output artifacts. A successful rebuild keeps
`rebuilt.ACD`.

`ValidateResult` checks the size-limited JSON result, process outcome, compatible
identities, manifest, artifact location, physical file tree, root
document and selected options. A zero process exit is insufficient without a
valid result and complete artifacts.

After validation, the app must still check that the repository, source and
destination are unchanged, verify effective Git attributes, and publish complete
output. The entire target folder is disposable generated content. Old preview
metadata does not establish ownership.

## Failure and interruption

Exit `0` means success. Exit `1` means a structured operation failure. Exit `2`
means invocation or envelope rejection before a trusted result location was
available.

A failure result has `success: false`, a nonempty `failureCode`, no manifest and
no output root. It usually has `diagnosticReference: "diagnostics.log"`. Keep
paths and raw diagnostics out of user-facing error messages.

| Code | Meaning |
| --- | --- |
| `busy` | Another helper holds the per-user operation guard; this request takes no copy and is not queued. |
| `platformUnavailable` | Conversion requires Windows x64. |
| `invalidRequest`, `invalidWorkDirectory`, `invalidSource`, `unsafePath` | Validation refused the request. |
| `validateFailed`, `copyFailed`, `exportFailed`, `explodeFailed` | The named stage failed; consult private diagnostics. |
| `sourceChanged` | The private ACD or project files changed during the operation; no provenance or output is accepted. |
| `invalidInput` | The project files are incomplete or cannot be reconstructed. |
| `buildFailed`, `invalidBuild` | The SDK did not build a complete ACD. |
| `versionUnavailable` | The Logix Designer version of the project is not installed. |
| `contentDiffers` | The new ACD does not match the project files. |
| `invalidExport`, `invalidOutput` | The completed artifacts did not satisfy the pinned contract. |

A per-user file handle denies sharing so only one helper can run at a time.
The app acquires that lock before reclaiming its private work and releases it
before launching the helper. Each request snapshots the current source into
a fresh directory. An `app-work` record authorizes deletion only while the
directory has its recorded filesystem identity. The next attempt can proceed
on the same Windows boot, including after reopening the app.

A returned SDK error can supply a recognized, safe reason for the notification.
A missing result after helper exit and a timeout have separate retry
guidance. A preview can take five minutes. A rebuild can take ten minutes,
because it opens the project twice. A timed-out attempt cannot publish. Normal app exit still waits for
generation. The last published preview stays available until a replacement
passes validation and publication succeeds.

Coordination storage and the SDK child process use the Windows user's native
app-data profile. This matches the helper and its authentication adapter even
when a launcher redirects UI settings through environment variables.

## App publication and coordination

### Input and context capture

Generation accepts regular ACD files physically inside the repository and
outside preview folders. Files must have a single-dot basename. They may be
untracked or ignored. Generation does not stage, save, change user ignore rules
or configure LFS.

Before progress starts or destination validation runs, the request captures a
mutation stamp that stays fixed through publication. The app also captures
repository, branch and index state, source hash and file identity, and destination
contents and identity. It rechecks that context before publication and discards
output if anything changed.

The app sets only the manifest's source locator. It preserves the helper's
other fields and rechecks the staged bytes before replacement.

### Locks and concurrent user operations

A per-user operation lock refuses overlapping generation requests and coordinates
SDK cleanup. Generation holds no repository lock during copying, export or
explosion. Ordinary app mutations invalidate pending output and use short shared
publication coordination. Preview-storage errors do not block those operations.

An exclusive lease covers only the final replacement and rollback. Mutation
tracking catches context that changed away and back. Closing a project discards
its pending output. SDK cleanup may continue after output is discarded, without
delaying the user operation.

### Temporary output and replacement

Publication prepares complete output beside the destination at
`.iofabrik-preview-<operationId>.prepare/.git/`. Git's reserved `.git` paths keep
preparation out of ordinary status and Save. Under the final publication lease,
one rename turns that prepared directory into `.iofabrik-preview-<operationId>/`.
It already contains a complete `.gitignore` with `*`.

The complete ignore rule prevents temporary content from becoming visible during
a partial write and protects recovery backups from ordinary cleanup. The app
refuses staging paths that are already tracked. It does not change user ignore
rules or add a staging ignore file to the published preview. Staging on the
destination filesystem supports separate Git directories and linked worktrees
on another volume.

Directory swaps use a rollback journal. Successful generation replaces the
entire destination folder, including old sibling files and metadata outside the
generated subtree. It does not require a valid old manifest. It refuses linked
paths, non-directory destinations and nonregular contents.

Before publication commits, failure restores the complete old folder, or
publishes nothing when none existed. This rollback requires unchanged captured
context. After context changes, recovery abandons interrupted publication without
overwriting later user work.

Once publication commits, generation reports success. Cleanup failures are
logged. Recovery keeps the complete new output and finishes cleanup. It also
recognizes older publication layouts, including Git-directory staging.

The preview folder receives the Windows Hidden attribute. Users can browse it
with Show hidden files enabled. Scoped `.gitattributes` preserve generated bytes
and enable text comparisons. The app checks effective rules, including local
overrides, before and after publication.

### Progress and available actions

A persistent notification at the bottom right shows copy, export, generation and
publication stages without percentages. It identifies the selected file and
project, stays visible through the final status refresh, and does not move focus
or open a viewer. Success dismisses after five seconds. Failure guidance stays
until the user dismisses it.

Save, Sync, branch and project switching, restoration, deletion, LFS lock changes,
project settings, browsing and history remain available. Another generation
request must wait until the active request settles. SDK work has no cancellation
control.

### Recovery after context changes

Unresolved preview publication journals can restrict the next generation
request. They never block Git or filesystem deletion. After context changes,
recovery keeps any private backup of the previous folder and its journal for
inspection. It neither restores the backup over later work nor deletes its
contents. Abandoned work without a previous backup can be removed.

Recovery and late SDK completion must not recreate deleted source or project
locations, or undo later user operations. Preview contents and pairing metadata
do not gate Git operations.

## Runtime and packaging boundary

The helper targets .NET 10 and requires the .NET 10 x64 runtime. It pins
`RockwellAutomation.LogixDesigner.CSClient` to `2.1.974`.

`services/preview-helper-manifest.json` lists every file of the published helper.
The Windows x64 installer delivers all of them except two, which belong to
Rockwell and must not be shipped with IOFabrik:

- `FtspAdapter.exe`
- `RockwellAutomation.LogixDesigner.LogixProject.CSClient.dll`

Logix Designer SDK 2.01 installs both files on the user's computer, inside
`RockwellAutomation.LogixDesigner.CSClient.2.1.974.nupkg` in
`Studio 5000\Logix Designer SDK\dotnet` of the Public Documents folder. When a user
generates a preview or rebuilds an ACD, the app copies the files that are missing
or different from that package into the helper folder. It copies a file only if
its SHA-256 matches the pin. An installation replaces the managed tools folder,
so the app copies the files again at the next request.

| State | Result |
| --- | --- |
| The SDK package is missing, or its files do not match the pin | The app asks the user to install Logix Designer SDK 2.01. |
| Another helper file is missing or changed | The app asks the user to run the IOFabrik installer again. |

These pins identify the tested combination. They do not establish support for
every SDK or Studio version. An SDK that installs another version of the client
package cannot generate previews.

## Opt-in Windows integration check

`TestPreviewWindowsSDKIntegration` exercises the real SDK through the app service.
Set `LDSDK_TEST_SOURCE` to an approved offline ACD fixture and
`LDSDK_TEST_HELPER_DIR` to a pinned helper directory, then run on Windows. The
test adds the files from the installed SDK if they are missing.

```sh
go test ./services -run '^TestPreviewWindowsSDKIntegration$' -v -timeout 10m
```

The test copies the fixture into a disposable repository. It verifies generation,
regeneration, source and index byte preservation, whole-folder replacement and
the Hidden attribute. It uses native per-user SDK coordination and refuses
existing recovery records. It never clears them to force a run. Without both
environment variables, the test skips.

The sequential test does not establish concurrent app and SDK behavior.
[#145](https://github.com/IOFabrik/IOFabrik-CE/issues/145) also requires real
Windows app checks for successful and failed regeneration, concurrent Save,
switch and delete operations, and recovery with offline projects. Record the
exact app and helper commits, fixtures, actions and observed outcomes separately
from SDK-free tests and cross-builds.

See [CommandRunner](CommandRunner.md), [CLI resolver](CLI%20Resolver.md) and the
[testing guide](../guides/Testing%20Guide.md) for execution and validation guidance.
