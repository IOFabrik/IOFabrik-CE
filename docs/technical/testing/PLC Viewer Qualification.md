# Qualify PLC viewers

Qualify full-file browsing across the seven layers tracked in
[#201](https://github.com/IOFabrik/IOFabrik-CE/issues/201) and the implemented
[captured comparisons](../frontend/Viewer%20System.md#captured-plc-comparisons) tracked
in [#225](https://github.com/IOFabrik/IOFabrik-CE/issues/225). These procedures
define required checks. They do not certify a passing build. Keep installed-package,
browser, native Windows, SDK, and performance evidence separate. An unavailable
prerequisite leaves the affected check unverified.

## Run the installed-package journeys

1. Install the dependencies from the committed lockfile.

   ```bash
	npm --prefix frontend ci
   ```

2. Run the required application journeys with one worker.

   ```bash
	npm --prefix frontend run test:plc-journeys
   ```

   To save the test evidence, set `PLC_JOURNEY_REPORT` to an output path outside the repository.
   The parent directory must exist.

3. Check the separate browsing and comparison coverage in the report.
   Browsing must cover shell, tags, tasks, programs, UDTs, AOIs, and modules.
   Require every named comparison assertion to pass as well. Missing, duplicate,
   skipped, pending, or failed required assertions do not establish coverage.

The command uses the installed public package and the app's existing browsing
and comparison suites. The package guard checks the immutable dependency pin,
installed Git revision, public exports, and absence of a source-checkout link.
The `PLC viewer journeys` workflow runs on pull requests, pushes to `main`, and
manual dispatch with Node.js 22.

Hosted installation requires the `LADDER_VISUALIZER_READ_TOKEN` secret for the
private `IOFabrik/ladder-visualizer` dependency. Restrict the credential to that
repository with **Contents: read** permission. The default `github.token` covers
the current repository and cannot supply this cross-repository access. See the
[checkout private-repository guidance](https://github.com/actions/checkout/blob/main/README.md#checkout-multiple-repos-private).

The install step supplies the secret as step-local `GH_TOKEN` and runs
`gh auth setup-git --hostname github.com` before `npm --prefix frontend ci`.
The command configures GitHub CLI as the Git credential helper for that host. See
[GitHub CLI authentication](https://docs.github.com/en/github-cli/github-cli/authenticating-with-github-cli)
and the [`gh auth setup-git` reference](https://cli.github.com/manual/gh_auth_setup-git).
If the secret is unavailable, including in a fork pull request, the step fails
before installation. Local installs use your existing authorized Git credentials.
Local checks do not establish hosted credential availability or a passing hosted run.

The suites model Wails transport. They do not verify native Windows behavior,
publisher signatures through the desktop application, or SDK execution. Record
browser layout, console observations, and native measurements separately.

### Require the external real-project corpus

Provide all four external input manifests before running required corpus mode:

- `IOFABRIK_COMPARISON_CORPUS` supplies the L5X revision-pair cases.
- `IOFABRIK_ACD_COMPARISON_CORPUS` supplies captured ACD cases and independent
  byte and behavior expectations.
- `IOFABRIK_PLC_NAV_CORPUS` supplies exact navigation, owner, and source expectations.
- `IOFABRIK_PLC_LIFECYCLE_CORPUS` supplies frozen-review and atomic Refresh cases.

Keep the manifests, source bodies, and evidence outside public commits. Each
case records its inspected `origin.repository`, `origin.commit`, and
`origin.softwareRevision`. Require AB-samples and proj_1-studio5000 cases in every
corpus family. Use absolute input paths. ACD cases also supply an explicit
`expectation.kind` instead of inferring expected behavior from a fixture name.

```bash
	npm --prefix frontend run test:plc-journeys -- --real-corpus
```

The flag sets `IOFABRIK_REQUIRE_PLC_CORPUS=1` for the opt-in suites. Missing or
empty inputs and missing required corpus identities fail this mode. The report
keeps browsing in `layers`, captured comparisons in `comparisons`, and external
manifest hashes and assertions in `realCorpus`. Default CI does not depend on
private fixtures. The entrypoint rejects extra flags and test filters. This mode adds no native or SDK acceptance.

### Interpret prior browser evidence

Historical installed-package browsing journeys completed all 129 tests. Separate
optional browser attempts for `ab:DayOfWeek` timed out during preview readiness
and navigation load. Those optional attempts did not finish, and their underlying cause is
unproven. Reproduce the case separately with stage timings, request failures,
a trace, a DOM capture, and a screenshot before attributing the timeout. Earlier
browser checks and cross-builds do not qualify a packaged native application.

## Select compatible source cases

1. Record the revisions of [AB-samples](https://github.com/IOFabrik/AB-samples)
   and [proj_1-studio5000](https://github.com/nikteworks/proj_1-studio5000).
   Inspect the actual export version and installed Logix support before selecting a case.
2. Hash each original ACD and L5X file before opening the app.
   Verify that the preview manifest names the same ACD bytes.
3. Select a source case for each feature being tested.
   Use actual structured values, array dimensions, AOI interfaces, and module relationships.
   For FBD, identify both a program-owned routine and an AOI-owned routine containing FBD sheets.
4. Write the expected entity names, values, member indexes, relationships, and source paths before running each journey.
   Derive those expectations from the captured export.
5. If an available L5X export differs from the preview's revision or export profile, record that mismatch.
   Do not use a different controller revision as proof of equality.
   Label reconstructed L5X references as reconstructed.

Keep project contents and local test records outside public commits.
If a corpus has no compatible example, record the missing coverage and its reason.

## Build and identify the Windows artifact

1. Use the configured development environment and repository task.
   On a Linux Toolbox host, run the task inside the configured development container.

   ```bash
	task windows:build ARCH=amd64 CGO_ENABLED=0
   ```

2. Record the exact app commit, immutable library pin, helper commit, build flags, and executable SHA-256.
   Review generated changes before treating them as source edits.
3. Verify guest reachability, installed versions, and the interactive desktop mechanism.
   Check host resources before starting a test VM.
4. Transfer the artifact through the established test-environment workflow.
   Confirm its SHA-256 in Windows before launching it.

A cross-build or successful transfer does not qualify the graphical application.

## Exercise the seven layers in Windows

Run each journey in the packaged application and record the expected and observed result.
Use a fresh verified capture for each source revision.

- Shell: open and reuse semantic tabs through different organizer occurrences.
  Use the keyboard, toggle the navigator, and switch Pretty and Raw.
- Tags: filter and sort the complete controller collection.
  Open a scalar, a structure, and an array. Check actual member values and indexes.
- Tasks: inspect exported scheduler attributes and follow a scheduled-program link.
  Keep absent fields distinct from supplied values.
- Programs: open program properties and owner-scoped declarations.
  Check equal names across owners, collection kinds, Usage, defaults, and original sources.
- UDTs: inspect actual members and follow nested type links.
  Confirm tab reuse and visible missing or ambiguous definitions.
- AOIs: inspect definition attributes, Parameters, and Local Tags.
  Check required and visible flags, usage, defaults, dimensions, and exact inline origins.
- Modules: inspect the actual parent, port, bus, and slot hierarchy.
  Open exported ports, connections, and configuration headers without inventing absent relationships.

For both program-owned and AOI-owned FBD, compare rendered blocks and wires with the source.
Switch sheets, tabs, and Pretty and Raw. Confirm that the chosen sheet remains selected.
Open two projects with different definitions of the same AOI name and confirm their ports remain isolated.
Keep unsupported graphical formats and unavailable context explicit.

For each applicable journey, open the original and verify its captured path and bytes.
Distinguish an eligible original from a successful graphical renderer.
Exercise light and dark themes, a narrow window, and keyboard controls.
Record unexpected WebView console errors.

## Verify full-file browsing refresh and cleanup

1. Refresh or regenerate a preview while selected reads are pending.
   Confirm that old success and failure results cannot replace the new revision.
2. Close one selected tab while another remains open.
   Confirm that only the closed selection is canceled.
3. Close the outer viewer and repeat the open and close sequence.
   Verify capture release and retained memory using the actual runtime.
4. Measure browsing disk verification, bridge transfer, indexing, selected-view latency, and retained memory separately.
   Record the measurement boundary, units, and runtime versions for each stage.
   Do not report a combined open duration as every stage's duration.
5. Generate a preview through the explicit app action and verify SDK cleanup.
   Keep SDK timing separate from offline browsing.
6. Rehash the originals and compare them with their initial hashes.

Keep one evidence ledger with artifact identity, corpus revisions, selected entities, expected results,
observed results, measurements, screenshots, and cleanup evidence.
Mark each case passed, failed, or unverified with a reason.
Close [#220](https://github.com/IOFabrik/IOFabrik-CE/issues/220) only after the required native journeys pass.

<a id="qualify-the-planned-comparison-experience"></a>

## Qualify the comparison experience

The app implements the [captured comparison contract](../frontend/Viewer%20System.md#captured-plc-comparisons).
Use the extended installed-package journey command above for its required
application assertions. Final qualification under
[#230](https://github.com/IOFabrik/IOFabrik-CE/issues/230) also requires real
projects from both corpora, browser observations, packaged Windows checks, SDK
execution, and measured performance. Leave each unrun requirement unverified.

### Establish independent comparison expectations

1. Select compatible real cases from both AB-samples and proj_1-studio5000.
   Inspect the actual file contents, export versions, and installed Logix support before selecting each case.
   Record both corpus commits, paths, file hashes, source revisions, export profiles, and generation options.
2. Record the app commit, lockfile library pin, installed library revision, helper commit, and relevant runtime versions.
   Keep initial and final hashes for every original ACD, L5X, XML, and ST input used by the case.
3. Write expected results before running the comparison.
   Establish the changed paths and statuses independently with Git.
   Read the exported values and relationships directly to establish the expected PLC result.
   Do not derive expectations from the comparator or copy its output into snapshots.
4. Include exact tag member paths, indexes, declarations, task schedules, routine bodies, and module relationships in the relevant expectations.
   Identify which differences affect exported content and which entries provide unchanged context.
   For ST, record expected changed lines. For FBD, record expected blocks, ports, and connections.
5. Use copies when a case requires an edit or SDK generation.
   Label controlled mutations separately from real Studio exports and record each deliberate edit.
   A controlled mutation does not establish native export compatibility.

Keep originals unchanged and keep private project contents, credentials, and local evidence outside public commits.
Record expected and observed results separately.
If either corpus lacks a compatible required case, leave that coverage unverified and state the missing prerequisite.
Synthetic fixtures alone do not satisfy the two-corpus requirement.

### Verify comparison behavior

For each behavior change, first run a test that fails for the intended behavioral
reason. Record the failure, implement the change, and rerun relevant regressions.
Characterize already implemented behavior without manufacturing failures. A
missing tool, skipped test, or broken setup does not establish a behavioral failure.

Require these observable results:

- Opening an ACD comparison captures each available preview completely, indexes
  both revisions, and prepares every Git file subject with its required context
  before publication. Preparation releases full models between subjects.
  Navigation retains compact results and one active selected detail pair.
  Selecting an unchanged indexed entry can resolve its details later from the
  same capture. Selection never rereads the working filesystem, substitutes a
  different historical source, or invokes the SDK.
  L5X retains its complete-file `diffDocuments` path.
- The changed-file subjects come from the selected Git comparison.
  Pretty, Raw, original-source inspection, and the changed-file list use the same captured revision pair.
  For Working Changes, that pair is HEAD to the working copy, including staged and unstaged edits together.
  Cover additions, removals, renames, root commits, empty files, and unavailable content.
- The merged organizer retains both revisions' hierarchy and unchanged context.
  Selection and tabs follow the established L5X interaction rules without replacing the selected item during background events.
  Every Git-reported changed file remains reachable, including source differences without a supported typed comparison.
- A changed ST sidecar with an unchanged XML descriptor opens the correct routine comparison.
  Change both files and confirm that the routine selection retains each physical
  file's changes without duplicate entries. Inspect each file selection separately.
  With an unchanged default ST sidecar, change an inline Original or Pending
  edit in XML. Require that edit to remain visible in the descriptor comparison.
  A direct AOI definition edit does not label an unchanged caller file as changed through derived instruction context.
  The caller's context remains available on both revisions.
  Also combine the AOI edit with a whitespace-only edit in the caller.
  The caller retains its source-only difference without highlighting dependency-derived ports as direct routine changes.
- Both L5X and ACD ST comparisons highlight the independently expected changed lines.
  Supported RLL and FBD comparisons retain the correct instruction definitions from each revision.
- A file parse failure shows a notice and offers Raw for that file while healthy files retain Pretty.
  For ACD, verify that the actual parser code, message, file, and affected
  revision remain visible with Developer Mode disabled. Verification success
  must not hide a later interpretation failure.
  Missing definitions retain the available Pretty content with a notice.
  Ambiguous identities or content variants do not cause guessed matches, overwritten entries, or arbitrary version selection.
  Keep active, pending, and original edit versions separate.
  Retain the independent source versions in Raw when a comparison is ambiguous.
- Stale or mismatched ACD previews, failed validation, and missing required root context produce unavailable comparison evidence.
  Retain readable originals in Raw. Do not conclude that the ACD has no PLC changes.
  Cover an ACD edit with only its older preview available and a sibling L5X with different exported values.
  Neither that older preview nor the sibling L5X can substitute for the affected revision's authoritative context.
- Module changes expose the actual old and current parent, port, bus, slot, and address context.
  Cover a nested port-address edit and a module move with both hierarchy locations retained.
  Distinguish unavailable relationships from known absence.
- A missing preview in the older snapshot produces an unavailable-content notice.
  It does not trigger historical SDK generation or substitute the current preview for the older revision.
  Generating a missing or stale current preview requires the explicit
  **Generate preview** action when generation is available. Require typed `file`
  evidence for the validated current working ACD. Pointer, unavailable, and absent
  source evidence must not start generation. Preserve duplicate-operation guards
  and operation-scoped progress. A published preview requests path-and-byte
  verification even if the subsequent project refresh fails. Unchanged bytes
  do not mark the review outdated.
- `manifest.json` and the generated preview's `.gitattributes` remain outside the bundled PLC comparison.
  Selecting either file directly still opens its ordinary text diff.
  Other Git-reported files, including `export-options.yaml`, remain reachable in the bundled comparison.
- The comparison shows no totals, group counters, or numeric change badges.
  Remove count-only calculations while retaining actual PLC values such as rung numbers, addresses, and slot numbers.
  Progress for the separate explicit **Generate preview** action remains available.
- An open review remains fixed when its inputs change and shows an outdated notice.
  Cover deep preview-file changes, HEAD changes, branch changes, successful generation, focus recovery, and cached reopen.
  Late results cannot replace the fixed review.
- Explicit **Refresh** replaces the Git list, both complete captures, their indexes, Pretty results, and Raw sources together.
  A failed refresh retains the previous review and permits retry.
  Rendering and inner tab changes do not repeat SDK calls, source verification,
  or revision checks. ACD detail resolution uses only the captured originals
  and bounded projections. An indexed context entry outside the Git subjects
  exposes neutral details without deriving change markers from its dependencies.
  Focus, visibility recovery, and outer-tab activation use only
  bounded path-and-byte verification through the existing watch lease. Once outdated, repeated signals do not
  recapture or compare again.
- Check deep preview changes, ancestor replacement, Git identity changes without
  a branch-name change, and native watch failures. An unavailable lease or missing
  capture baseline must show monitoring uncertainty. Refresh acquires fresh
  coverage. Monitoring uncertainty alone must not show an outdated notice.
  A stale check response cannot clear a later verified change.
- Verify untouched reviews, repeated reads, renders, scans, tab changes,
  filesystem timestamp changes, and same-byte rewrites remain current.
  Timestamp text changed inside a file, deep edits, additions, deletions, and
  renames must mark the review outdated. Include edits with restored filesystem
  timestamps and activity during capture and preparation. Preserve the separate
  capture-race tests. Once a change is verified, reverting it does not clear the
  warning. Successful Refresh does.
- Close one review while another remains mounted. Verify that only the closed
  review's lease and pending work are released. Late acquisition or preparation
  cannot publish into a closed or superseded review. Repository invalidation
  retains registered PLC outer tabs. Actual project teardown closes them.
- Verify exact physical originals against each side's own preview root and owner.
  After successful Refresh, a working ACD source header opens its captured current
  source. A deleted physical row retains its old path, and a renamed row follows
  only its unique explicit captured Git record. A moved context alone cannot
  retarget another physical file.
- Include a preview whose complete XML exceeds the semantic element budget
  because of an unrelated large value body. Require a small changed routine or
  declaration to remain Pretty without normalizing that unrelated body.
  Then select an oversized declaration directly. Require a bounded failure,
  its actual parser diagnostic, retained navigation, and exact Raw access.
  Keep the 100,000-element detail budget and the separate model guard intact.
  Whole-source streaming validation has its own byte, token, depth, time, and
  cancellation bounds. A readable header cannot bypass a malformed suffix,
  invalid XML character, duplicate attribute, or unsupported XML declaration.

### Measure preparation, selected details, and review cleanup

Record comparison measurements separately from full-file selected-read latency.
These steps define the measurement method. They do not establish a measured
baseline or passing performance bound.

1. Record input bytes and file inventories, artifact identities, runtime versions,
   and host or container memory limits. Run cold opens in fresh browser processes
   and warm reopens separately for both compatible corpora.
2. Measure complete open from the user action through capture, transport,
   metadata indexing, Git-subject preparation, and comparison readiness.
   Measure the initial selected detail and later unchanged-context selections
   separately. Record the stage boundaries. A modeled
   bridge replay measures frontend work, not native end-to-end capture time.
3. Sample owned process RSS while capture and parsing run. Keep browser, renderer,
   helper, backend, and development-server measurements separate. Report summed
   process RSS as RSS, without treating it as unique physical memory. Heap polls
   alone can miss a peak while synchronous parsing blocks the browser.
4. Record retained heap, process memory, DOM nodes, and active watch leases after
   readiness and idle. Close only the review while the application remains alive.
   Repeat the measurements after idle and separately after forced garbage collection.
   Browser exit does not prove that closing a review releases its resources.
   Switch repeatedly between small details and an oversized selection. Verify
   that only the active detail pair remains cached and inactive views unmount.
5. Repeat open and close with a no-review control to detect accumulation. Record
   canceled operations and released leases. Derive proposed bounds from measured
   repeat variance and retained control noise before judging a performance change.
6. Keep frontend replay, actual backend capture, native desktop, and SDK timings
   separately identified. Mark unavailable stages or unsupported metrics unverified.

### Collect separate package, browser, and native evidence

1. Run the implemented comparison checks against the public package installed from the committed lockfile.
   Verify the installed revision and package contents. Do not substitute a sibling source checkout or source alias.
   Record the exact commands, assertions, failures, and rerun results.
2. Exercise the comparison in a browser and collect actual layout and console observations.
   Check light and dark themes, a narrow window, keyboard selection, tab retention, and original-source inspection.
   Label mocked Wails transport and component assertions as application evidence.
3. Build and identify the Windows artifact using the procedure above.
   Run the comparison journeys in the packaged desktop application with compatible offline projects from both corpora.
   Verify native file notifications, focus recovery, old and current module context, and exact displayed addresses.
4. Verify a real command-line SDK operation on compatible offline ACD copies from
   both corpora. Exercise the app's explicit **Generate preview** action separately
   and record its progress, publication, and cleanup for each compatible case.
   Verify that generation targets only the current working ACD and verifies the existing review's inputs.
   An actual path or byte change marks that review outdated.
   Keep the review fixed until **Refresh**. Do not generate a preview for the historical snapshot.
5. Rehash the originals and compare the results with the initial hashes.
   Record unexpected file changes, retained processes, and cleanup failures.

A package check, component test, browser screenshot, cross-build, or artifact transfer does not establish native desktop or SDK acceptance.
Record SDK and Logix versions, the actual command-line invocation, executable hashes, and guest runtime observations with the native evidence.
Leave any case with missing source content, software, activation, or desktop access unverified.

### Complete independent review and qualification

1. Complete three actual independent review and fix cycles against the latest cumulative change.
   Use a fresh, independent reviewer for each cycle and record the reviewed revision, findings, fixes, and rerun evidence.
2. Close each cycle only after resolving its P1 and P2 findings, including findings carried from earlier cycles.
   Resolve every P1 and P2 finding from every cycle before declaring the work complete.
   Rerun affected checks after each fix and run the required checks against the final cumulative state.
   Fixes made during the third cycle require further independent review.
   Continue until those fixes have been reviewed and no P1 or P2 finding remains open.
3. Keep one evidence ledger covering both corpora, independent expectations, observed results, package identity,
   browser checks, native checks, SDK execution, original hashes, and review closure.
   Mark each requirement passed, failed, or unverified with its reason.
   Complete comparison qualification only after all required checks pass and all review findings meet the closure rule above.
