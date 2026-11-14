# Qualify PLC viewer browsing

Use this procedure for the seven layers tracked in [#201](https://github.com/IOFabrik/IOFabrik-CE/issues/201).
Keep automated application evidence separate from native Windows qualification.
An unavailable prerequisite leaves the affected check unverified.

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

3. Check that the report names shell, tags, tasks, programs, UDTs, AOIs, and modules.
   Require every named assertion to pass. Do not count skipped tests as coverage.

The command uses the installed public package and the app's existing Vitest suites.
The package guard checks the immutable dependency pin, installed Git revision, and absence of a source-checkout link.
The `PLC viewer journeys` workflow runs this gate on pull requests and on pushes to `main` with Node.js 22.
The tests model Wails transport and do not verify Windows, publisher signatures, or SDK execution.
Keep browser layout, console, and native measurements with their own runtime evidence.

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

## Verify refresh, cleanup, and measurements

1. Refresh or regenerate a preview while selected reads are pending.
   Confirm that old success and failure results cannot replace the new revision.
2. Close one selected tab while another remains open.
   Confirm that only the closed selection is canceled.
3. Close the outer viewer and repeat the open and close sequence.
   Verify capture release and retained memory using the actual runtime.
4. Measure disk verification, bridge transfer, indexing, selected-view latency, and retained memory separately.
   Record the measurement boundary, units, and runtime versions for each stage.
   Do not report a combined open duration as every stage's duration.
5. Generate a preview through the explicit app action and verify SDK cleanup.
   Keep SDK timing separate from offline browsing.
6. Rehash the originals and compare them with their initial hashes.

Keep one evidence ledger with artifact identity, corpus revisions, selected entities, expected results,
observed results, measurements, screenshots, and cleanup evidence.
Mark each case passed, failed, or unverified with a reason.
Close [#220](https://github.com/IOFabrik/IOFabrik-CE/issues/220) only after the required native journeys pass.
