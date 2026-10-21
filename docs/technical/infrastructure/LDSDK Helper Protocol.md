# LDSDK helper protocol

> The manual-conversion helper's versioned request, progress, result and artifact contract.

`internal/ldsdkprotocol` defines protocol version 3 for the Windows x64 conversion helper. The compatible helper version is `0.3.0`, vendor revision is `923a9675a53637515c8a5088ff7eed41a9b3eb82`, and exploded format version is `2`.

The helper implementation is maintained privately. App LDSDK features are enabled by default through the backend capability described in [Optional ACD previews](ACD%20Pairing.md). A registered application-license provider can override that default. Only the app's explicit Generate preview action invokes the helper on Windows x64, validates its result, and publishes a sibling `<stem>.preview` folder. Save and other Git operations do not invoke the helper or require preview validity. Installer redistribution remains a separate release prerequisite.

## Invocation and storage

The app resolves the pinned, checksum-verified managed helper (or the complete `helper` directory beside the executable) and launches it through `CommandRunner`:

```text
LDSDK.Helper.exe --request <absolute request.json path>
```

Each invocation has one request and one final result. Before invocation, create a fresh operation directory at `%LOCALAPPDATA%\IOFabrik\LDSDK\operations\<operationId>`. Use a UUID in canonical `D` format, and write UTF-8 JSON without a byte-order mark to `request.json` there. The helper rejects reused artifact directories, relative paths, symlinks and Windows junctions.

The helper writes only in private operation storage and its per-user coordination directory. The app must independently establish that the selected input and destination are physically inside the open repository before invocation. Neither this contract nor a successful helper result authorizes publishing files.

## Request

```json
{
  "protocolVersion": 3,
  "operationId": "561feb87-cc9f-4615-aa3d-6e0743521078",
  "operation": "exportExplode",
  "sourceAcdPath": "C:\\Projects\\Example\\Controller.ACD",
  "workDirectory": "C:\\Users\\engineer\\AppData\\Local\\IOFabrik\\LDSDK\\operations\\561feb87-cc9f-4615-aa3d-6e0743521078"
}
```

The helper captures `input.ACD` through a short source read handle denying concurrent writes/replacement during copying, exports that copy to `export.L5X`, and directly calls the pinned vendor exploder with its default configuration and persistence service. It never rereads the original source after copying, stages files, creates commits, or publishes a preview folder.

## Progress and final result

Stdout contains newline-delimited JSON progress records with `protocolVersion`, `operationId` and `stage`. Helper stages are `copy`, `export` and `explode`. They carry no percentage. Publication is owned by the app. SDK messages and exceptions go to `diagnostics.log` in private operation storage, separately from stdout.

On success, the helper flushes `result.json.tmp` and renames it to `result.json`:

```json
{
  "protocolVersion": 3,
  "operationId": "561feb87-cc9f-4615-aa3d-6e0743521078",
  "success": true,
  "outputRoot": "C:\\Users\\engineer\\AppData\\Local\\IOFabrik\\LDSDK\\operations\\561feb87-cc9f-4615-aa3d-6e0743521078\\output",
  "failureCode": null,
  "diagnosticReference": null,
  "sdkCleanupConfirmed": true,
  "manifest": {
    "schemaVersion": 2,
    "source": { "path": "", "sha256": "<64 lowercase hex digits>", "sizeBytes": 123456 },
    "generator": {
      "helperVersion": "0.3.0",
      "vendorRevision": "923a9675a53637515c8a5088ff7eed41a9b3eb82",
      "formatVersion": 2,
      "configurationSha256": "<SHA-256 of export-options.yaml>"
    },
    "files": [
      { "path": ".gitattributes", "sha256": "<64 lowercase hex digits>", "sizeBytes": 274 },
      { "path": "RSLogix5000Content/RSLogix5000Content.xml", "sha256": "<64 lowercase hex digits>", "sizeBytes": 456 }
    ],
    "signature": { "algorithm": "Ed25519", "keyId": "<SHA-256 of trusted public key>", "value": "<Base64 signature>" }
  }
}
```

The illustrated inventory is abbreviated and is not a valid signed record. The [signed preview format](Signed%20Preview%20Format.md) defines exact signing bytes and complete reference vectors. `manifest.source` hashes the private input actually exported, checked again after settled export; it never identifies the later live file. `manifest.files` is the complete sorted inventory of regular output files, including vendor options and helper-written `.gitattributes`, with raw SHA-256 and byte sizes. The app rejects missing, extra, changed, duplicate or unsafe entries and independently hashes every artifact.

`outputRoot` must equal `<workDirectory>\output` and contain only `.gitattributes` and the `RSLogix5000Content` vendor subtree, its root XML document, vendor options and generated components. The options must select schema 2, XML, no pretty attributes, omitted export date and no dependency-check bypass. Temporary ACD and complete L5X files are removed after settled SDK work; they are never output artifacts.

`ValidateResult` checks the bounded JSON result, process outcome, compatible identities, Ed25519 signature, artifact location, physical file tree, root document and selected options. A zero process exit without a valid result and complete artifacts is insufficient. Successful validation must still be followed by app checks for unchanged repository/source/destination context, effective Git attributes and complete-output publication. Old preview metadata does not establish ownership: the entire target folder is disposable generated content.

## Failure and interruption

Exit code `0` means success, `1` means a structured operation failure, and `2` means invocation or envelope rejection before a trusted result location was available. A failure result has no manifest, `success: false`, a nonempty `failureCode`, no output root, and usually `diagnosticReference: "diagnostics.log"`. Paths and raw diagnostics must not be displayed as user-facing error copy.

| Code | Meaning |
| --- | --- |
| `busy` | Another helper holds the per-user operation guard; this request takes no copy and is not queued. |
| `sdkCleanupRequired` | An earlier interrupted SDK operation has not been reconciled; no new SDK work starts. |
| `platformUnavailable` | Conversion requires Windows x64. |
| `invalidRequest`, `invalidWorkDirectory`, `invalidSource`, `unsafePath` | Validation refused the request. |
| `validateFailed`, `copyFailed`, `exportFailed`, `explodeFailed` | The named stage failed; consult private diagnostics. |
| `sourceChanged` | The private ACD changed during export; no provenance or output is accepted. |
| `invalidExport`, `invalidOutput` | The completed artifacts did not satisfy the pinned contract. |

A per-user share-denying file handle permits only one helper at a time. Immediately before SDK entry, the helper flushes an interruption record outside repository content. It clears that record only after SDK project disposal returns. Open/disposal failures and forced termination retain the record and any potentially active private inputs. Process exit or a running SDK service does not establish cleanup.

The helper provides no reset command. The app records the native Windows kernel startup event before invocation; uncertain SDK state refuses further generation until a different startup is established. Git and filesystem operations remain available. The environment GUID alone can survive a restart and is insufficient. Legacy records acquire the new evidence conservatively and require a subsequent restart. The app never kills Rockwell processes or infers cleanup from process exit. Normal exit waits for generation. The SDK operation has a five-minute timeout, preserving uncertain state without changing the runner's ordinary timeout.

Coordination storage and the SDK child process use the Windows user's native app-data profile, matching the helper and its authentication adapter even when a launcher redirects UI settings through environment variables.

## App publication and coordination

Generation accepts physically repository-local regular ACD files with a single-dot basename, including untracked and ignored files, outside preview folders. It does not stage, save, change user ignore rules, or configure LFS. Before starting progress and destination validation, the request captures a mutation stamp that remains fixed through publication. The app also captures repository/branch/index state, source hash and file identity, and destination contents and identity. It rechecks that context before publication and discards output if it changed. It sets only the manifest source locator, preserves the helper's authenticated fields, and rechecks the signed staged bytes before replacement.

A per-user operation lock refuses overlapping generation requests and coordinates SDK cleanup. Generation holds no repository lock during copying, export or explosion. Ordinary app mutations invalidate pending output and use short shared publication coordination; preview-storage errors do not refuse those operations. An exclusive lease covers only the final replacement and rollback. Mutation tracking catches context changed away and back, and closing a project explicitly discards its pending output. SDK work may finish cleanup after its output is discarded, without delaying the user operation.

Publication prepares complete output beside the destination at `.iofabrik-preview-<operationId>.prepare/.git/`. Git's reserved `.git` paths keep preparation out of ordinary status and Save. Under the final publication lease, that prepared directory becomes `.iofabrik-preview-<operationId>/` through one rename, already containing a complete `.gitignore` with `*`. This prevents a partially written ignore rule from exposing temporary content and protects recovery backups from ordinary cleanup. Existing tracked staging paths are refused. User ignore rules and the published preview receive no staging ignore file. Keeping staging on the destination filesystem supports separate Git directories and linked worktrees on another volume.

Directory swaps use journaled rollback. Successful generation replaces the entire destination folder, including arbitrary old wrapper siblings and metadata. Old manifest validity is not required; linked paths, non-directory destinations, and nonregular contents are refused. Failure before publication commits restores the complete old folder, or publishes nothing when none existed, only while the captured context remains unchanged. Recovery abandons an interrupted publication after context changes, without overwriting later user work. Once publication commits, generation reports success; cleanup failures are logged and recovery retains complete new output while finishing cleanup. Recovery also recognizes older publication layouts, including Git-directory staging. The wrapper receives the Windows Hidden attribute; it remains browsable with Show hidden files. Scoped `.gitattributes` preserve generated bytes and enable text comparisons; effective rules, including local overrides, are checked before and after publication.

A persistent, nonmodal notification at the bottom right displays copy, export, generation and publication stages without invented percentages. It identifies the selected file and project, stays visible through the final status refresh, and does not move focus or open a viewer. Success dismisses after five seconds; failures retain recovery guidance until dismissed. Save, Sync, branch and project switching, restoration, file deletion, LFS lock changes, project settings, browsing and history remain available. Additional generation requests remain unavailable until the active request settles. There is no cancellation control for SDK work.

Preview journals and SDK interruption records can restrict the next generation request, but never Git or filesystem deletion. After context changes, recovery retains any private previous-folder backup and its journal for inspection; it neither restores that backup over later work nor deletes its contents. Abandoned work with no previous backup can be removed safely. Neither recovery nor late SDK completion may recreate deleted source/project locations or undo subsequent user operations. Preview contents and pairing metadata impose no Git acceptance gate.

## Runtime and packaging boundary

The development helper targets .NET 10 and pins `RockwellAutomation.LogixDesigner.CSClient` to `2.1.974` and `BouncyCastle.Cryptography` to `2.7.0`. Its published dependency directory includes the client package's `FtspAdapter.exe`, managed dependencies and both dependency notices. A framework-dependent build requires a compatible installed .NET runtime.

These pins identify the tested development combination; they do not establish that all SDK or Studio versions are supported. SDK-client redistribution permissions and the complete installer payload remain release prerequisites. No helper payload is added to the app installer by this contract.

## Opt-in Windows integration check

`TestPreviewWindowsSDKIntegration` exercises the real SDK through the app service. Set `LDSDK_TEST_SOURCE` to an approved offline ACD fixture and `LDSDK_TEST_HELPER_DIR` to the complete pinned helper directory, then run `go test ./services -run '^TestPreviewWindowsSDKIntegration$' -v -timeout 10m` on Windows. The test copies the fixture into a disposable repository and verifies generation, regeneration, source/index byte preservation, whole-folder replacement and the Hidden attribute. It uses native per-user SDK coordination, refuses existing recovery records and never clears them to force a test run. Without both environment variables, the test skips.

This sequential SDK test does not establish concurrent app/SDK behavior. [#145](https://github.com/IOFabrik/IOFabrik-CE/issues/145) also requires real Windows app checks for successful and failed regeneration, concurrent Save/switch/delete, and recovery with offline projects. Record the exact app and helper commits, fixtures, actions and observed outcomes separately from SDK-free tests and cross-builds.

**Related:** [CommandRunner](CommandRunner.md), [CLI Resolver](CLI%20Resolver.md), [Testing Guide](../guides/Testing%20Guide.md)
