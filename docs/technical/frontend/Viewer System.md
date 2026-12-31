# Viewer system

The registries in `frontend/src/viewers/` select file and diff viewers for the
main content area. Startup code registers the built-in viewers before rendering
the app. Each registry checks matching viewers in priority order.

## File size and format

Go accepts up to 150,000,000 bytes per file, per revision and per generated
patch, including resolved Git LFS content. This limit applies to browsing,
working changes, history, Change Requests, local merge, Sync and recovery.
Selecting a supported file loads the complete content on demand. A small
patch cannot bypass an oversized original. A larger patch fails independently
of the original files. Encoding for transport does not count toward the limit.

L5X text must be valid UTF-8. Go reports a damaged L5X file as unavailable and
withholds its text. JSON would replace the damaged bytes, and the viewer could
not show that the text differs from the file. Other text files still open.

`reviewCapabilities` in `viewer-registry.ts` selects the review format and
available modes. A generated ACD file uses its project for comparisons and
the selected file for a merged preview. Workflow code supplies the revisions,
file status and actions. The shared viewers own rendering.

Pretty ACD comparisons accept up to 150,000,000 bytes per file and
300,000,000 bytes per revision, including the manifest and companion files.
Each selected detail can read up to 600,000,000 bytes across both revisions,
including dependencies and projections. Live comparisons request XML projections
from Go using the captured bytes. Large requests use 16 MiB chunks to stay
within the Wails request limit. Browser fixtures
use their own bytes directly. File count, XML depth and node limits still
apply. Raw keeps the original captured files available.

Run the full-size comparison check from the repository root with
`IOFABRIK_VIEWER_QUALIFICATION=1 npm --prefix frontend test -- --maxWorkers=1 ACDComparisonSize`.

## Change Request lifetime

`useChangeRequestReview` owns one review per open project. Its reducer keeps
the captured inventory, branch names and commit IDs separate from the latest
GitHub status. A check can mark the review out of date. Only a successful
refresh replaces the capture. The first Diff can open while Git prepares
Merged Preview. Refresh waits for both results before replacing either.

Home hides the viewer and pauses status checks. Returning to Reviews restores
the selected file, comparison mode and routine, then checks GitHub again.
Refresh preserves an exact path or a unique reported rename. A new revision
clears the routine selection. Retrying one file reads the existing capture.

Go allocates a unique handle and private refs for each capture. Switching or
closing a review retires its handle after active file reads and merge preparation
finish. On project open, recovery reclaims marked captures only when it can
lock their marker in the common Git directory. Another window or linked
worktree can continue reviewing the same request independently.

## Architecture

```text
viewers/
├── registry/
│   ├── viewer-registry.ts      # File viewer registry (registerViewer, getViewerForFile)
│   ├── diff-registry.ts        # Diff viewer registry
│   ├── builtins.ts             # Built-in file viewer registrations
│   ├── diff-builtins.tsx       # Built-in diff viewer registrations
│   └── viewer-cache.ts         # Parsed L5X documents of the last files
│
└── components/
    ├── file/                   # File viewer components
    │   ├── TextViewer.tsx
    │   ├── ImageViewer.tsx
    │   ├── PDFViewer.tsx       # Lazy loaded
    │   ├── Model3DViewer.tsx   # Lazy loaded
    │   ├── L5XFileViewer.tsx   # Lazy-loaded mode wrapper
    │   ├── ACDPreviewViewer.tsx # Full-file preview browsing
    │   └── UnsupportedViewer.tsx
    │
    ├── diff/                   # Diff viewer components
    │   ├── TextDiffViewer.tsx
    │   ├── ImageDiffViewer.tsx
    │   ├── PDFDiffViewer.tsx
    │   ├── Model3DDiffViewer.tsx
    │   ├── L5XDiffViewer.tsx   # Captured L5X comparison
    │   ├── ACDDiffViewer.tsx   # Captured ACD project comparison
    │   └── l5x-layout-diff/    # Shared PLC comparison components
    │
    └── shared/                 # Shared utilities
        ├── ViewerRenderer.tsx   # Renders correct viewer for a file
        ├── ViewerHeader.tsx     # Standard viewer header bar
        ├── ViewerErrorBoundary.tsx
        └── DiffRenderer.tsx     # Renders correct diff viewer
```

## PLC viewer ownership

### Current responsibilities

IOFabrik owns the production viewer shell, theme, navigation interactions, tabs,
and composition of entity views. The app also owns repository state, Wails
bindings, filesystem access, SDK actions, preview verification, and snapshot
lifetime.

Ladder Visualizer owns Rockwell parsing and normalization, declaration metadata,
source provenance, instruction contexts, and reusable diagrams and inspection
components. Its selected-routine reader works through a supplied read-only source.
The library does not authenticate a preview publisher or pair a preview with an
ACD. Those checks belong to the app before it supplies a verified snapshot.

The library's pure `buildModuleHierarchy` helper preserves the production L5X
module hierarchy. The app adapts its module references and exported port, bus,
and slot relationships in `l5x-hierarchy.ts`. Missing, cyclic, or ambiguous
relationships remain reachable. L5X files, ACD previews, and their comparisons
use this canonical hierarchy.

### Internal library test bench

The library's `demo/` directory and browser preview pages are internal test
benches for developing and testing library changes. They are not products,
application architecture references, or authorities for IOFabrik's design and UX.
Their navigation and controls provide ways to exercise library APIs and renderers.
Test-bench checks do not replace application integration or native acceptance.
See the library's [ownership and internal test-bench guidance](https://github.com/IOFabrik/ladder-visualizer#ownership-and-internal-test-bench).

### Common shell components

The app's `components/shared/` directory contains the PLC presentation components:

- `PlcModeViewer` owns the file header, Pretty/Raw selection, notices, and viewer
  error boundaries. Pretty content stays mounted while Raw is visible. Raw mounts
  on demand. Comparison originals are already captured before Raw opens.
  `PlcBetaNotice` supplies the shared reference notice.
- `PlcViewerShell` composes the collapsible navigator, `PlcTabBar`, and content
  pane. Callers supply tab IDs, titles, selection and close callbacks, and content.
- `PlcNavigationTree` owns search, expansion, row virtualization, and navigation
  buttons. Callers supply nodes, selection IDs, icons, and optional decorations.
  Repeated entries have separate expansion paths and can share a selection ID.

These components do not import Rockwell entity types. `L5XNavigationTree` adapts
Rockwell nodes to the shared tree. `L5XDocumentViewer` supplies the organizer and
renders every open tab, keeping inactive views mounted. `file/l5x/useTabs.ts` and
`program-identity.ts` retain L5X identity, rename, and ambiguity policies.

L5X files and ACD previews use all these shared components. In full-file ACD
browsing, each preview owns semantic entity tabs within its captured revision.
Task and Logical Model occurrences open the same program tab. Inactive tabs stay mounted. Closing a tab
cancels its selected reads, and replacing the capture unmounts every old view.
Tab identifiers and FBD sheet choices survive a replacement. Each tab resolves
its entity in the new index before loading content. A removed entity displays an
unavailable state instead of retaining its old captured result.
L5X and ACD comparisons reuse the shared presentation with the separate
[captured review lifetime](#availability-and-refresh).

### Full-file ACD entity views

Verified ACD previews expose controller, task, and program properties, scoped tag
and owner-scoped declaration collections, structured values, and categorized datatype
definitions. Collection rows retain physical source and declaration kind. Values
load when a row opens. Datatype links resolve an unambiguous indexed definition
and reuse its tab. Absent, empty, unreadable, and unloaded content remain distinct.
AOI definitions expose their exported properties and separate Parameters and
Local Tags collections. Equal names in different owners or declaration kinds
remain separate selections. Defaults load only when their declaration opens.

Program and AOI FBD routines use the same selected routine loader and renderer
as the existing L5X views. Each tab keeps its own sheet choice through tab and
Pretty/Raw switches. Instruction context belongs to the selected project and
owner. RLL, ST sidecars, and explicit unsupported-source fallbacks remain available.

The library owns selected-entity readers and the shared pure module hierarchy.
The app retains its theme, view composition, host integration, and snapshot
lifetime. Module navigation consumes the library's bounded topology metadata and
canonical hierarchy. Selected module properties expose exported ports,
connections, and configuration headers. Original bytes remain available through
Raw. Missing topology and ambiguous exports retain explicit notices.
Native qualification retains its separate tracker slice.
Project-session orchestration uses existing app providers.

Future vendors can supply their own entity kinds, relationships, and renderers.
They do not need artificial Rockwell tasks, programs, or AOIs to use the shell.
This boundary does not require new packages or a universal PLC model. The test
bench remains a library test tool.

### Export-based validation

Use compatible real projects from [AB-samples](https://github.com/IOFabrik/AB-samples)
and [proj_1-studio5000](https://github.com/nikteworks/proj_1-studio5000) for spot
checks. Select files by their actual contents and Logix software/export versions,
not by their names alone. Exercise FBD behavior only with files containing FBD
routines. Use the appropriate installed Logix and SDK versions for native checks.

Record the source revision, project or export version, application and library
commits, and behavior actually checked. Verify the original project, its export,
and any generated preview refer to the intended revision before comparing them.
Preserve original files and keep generated outputs separate. Do not commit
customer projects, credentials, or proprietary data.

Reduced export-derived fixtures and synthetic cases support repeatable tests.
Fixtures or test-bench results alone do not establish supported export behavior,
application integration, Studio importability, or native GUI/SDK acceptance.
Application validation uses the installed immutable library package. Native
checks remain separate evidence; an unrun check is not a pass.

Run `npm --prefix frontend run test:plc-journeys` for the required installed-package
application journeys. The command verifies the immutable package and requires
the browsing layers and captured comparison assertions. Skipped or missing required
journeys fail qualification. Wails transport is modeled in these tests. Passing
them does not qualify the Windows GUI or SDK.
The [qualification procedure](../testing/PLC%20Viewer%20Qualification.md) defines
source compatibility, native journeys, capture cleanup, and measurement evidence.

<a id="agreed-eager-comparison-design"></a>
<a id="eager-plc-comparisons"></a>

## Captured PLC comparisons

L5X and ACD comparisons implement the captured review behavior tracked by
[#225](https://github.com/IOFabrik/IOFabrik-CE/issues/225). A review owns complete
immutable source captures. ACD comparison indexes both revisions and prepares
every Git file subject before publication, then retains compact results and one
active selected detail pair. It does not normalize two complete PLC projects.
Full-file ACD browsing retains its selected-content readers and caches.
Final integrated qualification, native Windows checks, SDK execution, and
performance measurements require their own evidence under
[#230](https://github.com/IOFabrik/IOFabrik-CE/issues/230).

### Revision pair and changed-file scope

A comparison owns one captured pair of revisions. In Working Changes, both
**Pretty** and **Raw** compare the last snapshot (`HEAD`) with current working
files. Staged and unstaged edits contribute to that final working state.
The Git file list, original sources, and both presentations use the same pair.
This requirement applies to L5X as well as ACD previews
([#226](https://github.com/IOFabrik/IOFabrik-CE/issues/226)).

An L5X file that exists in both versions is compared without a list of the
project's changes. Git pairs only deleted files with added files, so such a file
cannot be part of a move, and other files cannot affect the result. The app reads
both versions with `internal/gitread`, converts line endings by Git's rules, and
takes LFS contents from the local LFS storage. Git still makes the text patch.
New, deleted, and moved files, `ident`, `working-tree-encoding`, and filters other
than LFS need Git for the complete comparison. Both ways give the same result.
`TestComparisonGitCommandCount` limits the number of Git commands.

Git diff records define which files have changes. The complete L5X file or ACD
preview directory on each available side supplies navigation, definitions, and
other context. An ACD comparison uses that revision's preview directory,
rather than an independently exported sibling L5X. The root `manifest.json`,
generated `.gitattributes`, and unowned preview-root siblings keep their ordinary
file routes. Their text entries open text diffs.
The app can still read the manifest internally to validate a preview.

`CaptureFileComparison` and `CaptureACDComparison` capture the selected pair.
The L5X parent prepares `diffDocuments` before publishing its result. ACD uses
`prepareBoundedPreviewComparison` with verified sources from the captured pair.
It indexes navigation and prepares each authoritative Git file subject with
the declarations and definitions required for that subject. These jobs run
serially and release their full models after recording compact results.
The app publishes the review after all file subjects are prepared.

Selecting an indexed entity or expanding a declaration resolves its bounded details from the same
capture. An unchanged context entry can load later, without a new filesystem
read, revision lookup, or SDK call. Only one selected detail pair remains cached.
Collapsing or filtering out that declaration releases its model and pending work.
`ProjectCapturedACDPreviewXML` derives bounded XML projections from supplied
captured bytes. It has no repository path, source cache, or filesystem access.
Original bytes and their inventory remain unchanged.

After capture verification completes, Go prepares optional `xmlHeaderEnd` byte
offsets for the XML originals of a readable preview. Each offset is published only after the
existing whole-document validation succeeds. The captured source adapter reads
that exact prefix locally and enforces the caller's byte limit and cancellation.
Missing offsets retain the immutable-byte projection path, including its errors
and timeout. Preparation does not change Raw availability, the captured source
identity, or the watch baseline. It retains no additional header copy or cache.

Opening the repository's changed-file list does not load every PLC comparison.
Full-file browsing retains its selected-content delivery. Capture size limits,
path checks, and resource guards remain in effect
([#227](https://github.com/IOFabrik/IOFabrik-CE/issues/227)).

Each ACD detail job has one budget of 300,000 XML elements for both revisions
and their dependency projections. Complete original XML validation
uses a streaming scan, independently bounded by input bytes, depth, time,
cancellation, and token visits. Scanning a large value body does not require
materializing that body as a JavaScript object graph. A budget failure remains
unavailable evidence with Raw access.

### Navigation, detail, and identity

The comparison reuses the L5X organizer order, shell, tabs, search, expansion,
and selection behavior. Selecting an entity opens its comparison with context.
The combined tree shows changed entries and their ancestors by default.
**Show unchanged context** exposes the rest of the captured project. Removed
and moved entries retain their previous paths. Tag and parameter collections are
selectable leaves. Their declarations open in the collection table, including
nested members, rather than as individual navigation children. Pretty has no
physical-file fallback tree or source-path inventory.

Unavailable captures, parser failures, and selected-detail failures use a centered
problem view with the actual reason and supported recovery actions. A missing
preview for an existing project blocks partial Pretty comparison. A proven
absent project instead marks the available contents Added or Removed. Raw remains
an explicit action when captured files are available; Pretty never switches modes
automatically. SDK generation is offered only for supported Windows working sources.

Entity tabs retain exported controller, tag, task, program, datatype, AOI, and
module details. ACD Raw has its own physical directory tree and selection.
Standalone Raw lists all available captured preview files. Comparison Raw lists
changed files from captured Git records, including uninterpretable source, and
retains their parent folders. An unchanged context selected through **View Raw**
adds its captured original without a change badge or an inferred diff. Filtering
this tree never prunes capture inputs.
Ordinary single-file L5X Raw remains a single-file view.

Selecting a comparison file opens one inline text diff using its captured
`fileDiff`, without a new live Git read. Standalone preview opens one original
text editor. Renames have one entry at the current path, with both exact paths
above the diff. Deleted files use their previous paths. Each side retains its
actual captured availability and original-byte download. Missing preview data
does not imply project deletion, and an empty changed tree has its own state.

Pretty and Raw retain separate selections across mode changes. Explicit **View
Raw** selects a unique corresponding changed physical source when available.
An unchanged target opens the invoking revision's captured original, including
an owner descriptor when no collection row is expanded. A context source with
ambiguous Git subjects remains an original rather than an arbitrary diff. Raw
keeps its independent selection when Pretty has no physical source target and
does not wait for parser success. XML descriptors and
ST bodies retain their separate physical origins. An unavailable side remains
distinct from an added or removed entity.

The organizer uses indexed identities and the library's reported correspondence.
The bounded comparison owns the revision indexes used by navigation and selection.
Change markers use the prepared `itemChanges` records. Physical file ownership
can include unchanged inline declarations and does not mark every owner as changed.
Selecting a routine compares its logical pair once across its actual Git file
subjects. Physical-file selection belongs to Raw.
When an ACD moved with its preview, Pretty compares files that have the same path
inside the two preview folders. Git pairs moved files by their contents, also
across projects, so its pair counts only when the previous preview has no file at
that path. Raw always shows the Git records.
Selected models retain owner-scoped source provenance from their captured side.
Related links resolve
only unique references within their own revision. Duplicate names and ambiguous
matches remain separate entries and tabs.
The comparison does not infer a rename from name similarity or silently pair
ambiguous entities. Uncertain counterparts retain separate source inspection
and explicit notices. Supported per-side context remains available. Reordering
remains visible in original sources even when a supported typed comparison treats order
as insignificant.

An indexed selection outside the Git file subjects has `state: 'context'`.
It supplies neutral per-side details without typed change records. A selected
XML projection's element paths are local to that projection. They do not claim
original-file occurrence positions or complete project source coverage.

Comparisons display no totals, group counters, or numeric change badges.
**Added**, **Removed**, and **Modified** labels remain.
Rung and line numbers, slot numbers, dimensions, and virtualizer item sizes keep
their domain or layout meaning
([#228](https://github.com/IOFabrik/IOFabrik-CE/issues/228)).

### Source changes and context

Highlights describe direct edits to the files reported by Git. Each side renders
with its own captured definitions. A changed AOI definition can alter a caller's
derived FBD ports without changing the caller's source. That caller remains
context rather than acquiring a fabricated source edit. A simultaneous whitespace
edit in the caller must not turn those derived ports into direct changes.
File ownership alone is therefore insufficient evidence for a highlight.

RLL keeps rung-level comparison. ST uses a shared presentation that highlights
changed lines in L5X and ACD comparisons. Supported FBD keeps sheets, connections,
and side-specific instruction context. Missing definitions retain supported
**Pretty** content with a notice, without invented operands or port details.
Active, pending, and original edit versions remain separate comparisons when
the public correspondence identifies their counterparts. Unreliable version
matching uses **Raw** instead of combining versions into an apparent executable
routine.

`RoutineContentDiff` renders the authoritative `fbdDiff` property records beside
the actual per-side routines. It does not calculate another normalized block
diff. An ST descriptor edit without `stDiff` shows the captured bodies as neutral
context without changed-line highlights.

Module navigation follows the canonical L5X hierarchy and preserves exported
parent, port, bus, and slot context on both sides. Missing, cyclic, or ambiguous
relationships remain reachable with a notice. A flat list of changed module
files cannot replace that hierarchy.

### Availability and refresh

A file that cannot be interpreted has a **Pretty** notice and **View Raw**
access to its captured original. Healthy files remain available in **Pretty**.
This file-level fallback does not establish that a preview belongs to the ACD
revision under review. Stale or mismatched pairing, failed validation, and missing
required root context leave the affected comparison unavailable. Readable
originals remain inspectable. Unavailable evidence cannot support a conclusion
that the ACD has no PLC changes.
Unsupported or protected routine representations explain their limitation and
retain original inspection. A failed read or parse does not become an empty
routine, deletion, or claim that no change occurred.
Fatal ACD parser errors appear in ordinary mode with their error code, message,
owning file, and affected revision. Publisher verification and successful
interpretation are separate states. A verified preview can still exceed a
detail budget or contain unsupported PLC content.
A Local Merge or Sync review can also show
[merged files that no ACD contains yet](../infrastructure/ACD%20Pairing.md#reviewing-the-merged-files).
Their preview status is `merged`, and the review marks them.

Absent files and unavailable evidence have different meanings. A proven absent
file can establish an addition or removal. A failed read, failed parse, or
missing project context cannot. If a historical preview is missing, that side
shows an unavailable notice.
The viewer does not manufacture an empty project or display a fabricated diff.
`sourceKind` records observed `file`, `lfs-pointer`, `unavailable`, or `absent`
evidence independently of preview status. **Generate preview** uses that typed
evidence and a validated current working ACD path. It reuses
`useRepo.generatePreview` and `usePreviewGeneration` for duplicate guards,
operation IDs, progress, publication, and retry. Historical sources, unresolved
LFS pointers, unavailable sources, and absent sources do not start generation.
Opening a comparison, selecting a tab, and **Refresh** never start the SDK.
Successful publication requests path-and-byte verification even if the subsequent
project refresh fails. Publication alone does not prove that the review changed.

`useCapturedPlcReview` owns one published review. Historical comparisons
watch Git inputs because replacement refs can affect even a full commit ID.
The hook subscribes before `AcquireComparisonWatch` and supplies that lease ID to the
capture. `watchBaseline` binds the captured review to its monitoring revision
and identity. Notification generations and metadata identity fence capture races.
The lease records the paths, metadata, and Git identity when monitoring starts.
A capture starts from that record. It finishes with one Git policy check and a
local pass over the hashes of the captured bytes and the metadata of the Git
control files. This pass catches edits that preserve timestamps while native
notifications are delayed. The captured bytes supply the watch baseline.
A modified working ACD also needs verified manifests, source hashes, and preview
contents on both sides, and differences that agree with Git. The two manifests
list every preview file, so preview files can be added, removed, or renamed.
An ACD that is added, removed, or renamed, incomplete verification, and mismatched
change lists keep the full discovery and read checks.

Every Git command starts at least one process, which is slow on Windows.
`git_comparison_command_count_test.go` limits the commands for each kind of
comparison. Do not add a check that repeats an answer the capture already has.

The prepared view is published without a second watch check. Focus and relevant
invalidations during preparation queue a background check.
Relevant notifications request bounded verification of all captured input scopes,
including every file under the working `RSLogix5000Content` tree. Verified source,
preview, or Git changes latch an outdated notice. Filesystem timestamps and
same-byte rewrites leave an unchanged review current. Timestamp text changed
inside an export counts as changed bytes. Repeated notifications keep the same tree, Raw originals,
selected tabs, and mounted FBD sheets and viewports without another capture.

A native watcher error, lost coverage, or missing baseline shows monitoring
uncertainty separately from proven changes. Usable captured content remains
inspectable. `CheckComparisonWatch` on focus, visibility recovery, or outer-tab
activation verifies paths, bytes, and refs without capture, parsing, or SDK work.
Verification retains only hashes. A check cannot clear an
outdated notice or repair a coverage gap.
Preview publication retires affected native watches before replacing files.
The next explicit Refresh acquires fresh coverage.

**Refresh** acquires a new lease and retains the loaded review until capture and
preparation of the Git file subjects finish. It replaces the Git list, indexes,
results, and originals together. A failed refresh keeps the previous review and
offers retry. Verified changes during preparation remain latched even if a late
candidate succeeds. Notifications alone cannot mark that candidate outdated.
An edit reverted before verification does not mark the review outdated.
Once verified, an outdated notice remains until successful Refresh.
Closing or superseding a request prevents its late success
or failure from publishing. Cleanup releases only that review's owned leases,
including a lease returned after close. Reopening captures fresh content. L5X
tab cache keys use the captured identity. ACD comparison tab state belongs to
the mounted review. Replacement revalidates or prunes selection IDs without
matching new owners by name
([#229](https://github.com/IOFabrik/IOFabrik-CE/issues/229)).

Explorer supplies `reviewTabId` and `isActive` to diff and historical commit
reviews. The mounted comparison registers the outer tab through
`LayoutContext.registerPlcReview`. Repository invalidation preserves registered
PLC tabs and their active selection. Actual project teardown unmounts them and
releases their resources. Standalone comparisons omit `reviewTabId` and treat
an omitted `isActive` as active.

For a working ACD source selection, the header's **Open in Default App** target
uses the published current `sourcePath`. A physical preview row follows only a
unique explicit captured rename from `record.file.oldPath` to `record.file.path`.
A deleted row keeps its old physical path. A moved project context does not
retarget a physical row to a guessed sibling. Pending or failed Refresh keeps
the loaded review's header target.

### Ownership and qualification

The app owns Git and filesystem access, SDK actions, validated capture,
comparison lifetime, navigation interactions, and recovery. Ladder Visualizer
owns Rockwell parsing, matching, provenance, typed changes, canonical hierarchy,
and reusable entity and routine presentations. The internal test bench exercises
production library APIs with independently expected results.

Full-file and comparison views share the shell, metadata inspectors, source
inspection, hierarchy, and supported routine renderers. Revision pairing,
change attribution, ambiguity handling, and fixed-review refresh remain specific
to comparison. Vendor-specific adapters can use these components without a
universal PLC model. Direct replacement needs no migration or compatibility shim.

The [comparison qualification requirements](../testing/PLC%20Viewer%20Qualification.md#qualify-the-comparison-experience)
define independent fixtures, real projects from both required repositories,
installed-package checks, and separate native acceptance
([#230](https://github.com/IOFabrik/IOFabrik-CE/issues/230)).

## ViewerConfig interface

```tsx
interface ViewerConfig {
    id: string                    // Unique identifier
    name: string                  // Display name
    description?: string
    icon?: LucideIcon            // lucide-react icon

    component: ComponentType<ViewerProps> | LazyExoticComponent<ComponentType<ViewerProps>>

    canHandle: (fileName: string, contentPeek?: Uint8Array) => boolean

    priority?: number            // Higher = checked first; default 0
    builtIn?: boolean           // Cannot unregister if true
    managesOwnHeader?: boolean   // If true, viewer renders its own header
}
```

## Built-in file viewers

| Viewer | Extensions | Priority | Lazy? |
|--------|-----------|----------|-------|
| `TextViewer` | `.ts`, `.tsx`, `.go`, `.json`, `.md`, `.txt`, `.xml`, `.yml`, `.css`, etc. | 0 | No |
| `ImageViewer` | `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.bmp`, `.svg` | 0 | No |
| `PDFViewer` | `.pdf` | 0 | Yes |
| `Model3DViewer` | `.stl`, `.obj`, `.step`, `.stp`, `.3mf`, `.iges`, `.fbx`, `.blend` | 10 | Yes |
| `L5XFileViewer` | `.L5X`, `.L5K` | 10 | Yes |
| `ACDPreviewViewer` | Eligible `.ACD` files on Windows | 10 | Yes |
| `UnsupportedViewer` | Fallback, matches everything | -1000 | No |

## Built-in diff viewers

| Viewer | Extensions | Priority |
|--------|-----------|----------|
| `TextDiffViewer` | Text fallback | -100 |
| `ImageDiffViewer` | Image files | 40 |
| `PDFDiffViewer` | PDF | 30 |
| `Model3DDiffViewer` | 3D model files | 30 |
| `L5XDiffViewer` | L5X/L5K files | 60 |
| `ACDDiffViewer` | Eligible ACD sources and preview ContentRoot files of any extension | 60 |
| Binary fallback | Binary files without a specialized viewer | -50 |

`acdComparisonPath` selects eligible ACD sources and files under
`<name>.preview/RSLogix5000Content/`, including unrecognized extensions. The
backend separately validates repository ownership. Root manifests, generated
`.gitattributes`, and unowned preview-root siblings retain ordinary routes.

## Registry API

### File viewers

```tsx
import { registerViewer, getViewerForFile, unregisterViewer } from './registry/viewer-registry';

// Register
registerViewer({
    id: 'my-viewer',
    name: 'My Custom Viewer',
    component: MyViewerComponent,
    canHandle: (fileName) => fileName.endsWith('.custom'),
    priority: 5,
});

// Lookup
const viewer = getViewerForFile('project.custom');
// Returns ViewerConfig with highest priority whose canHandle() returns true

// Unregister (only non-builtIn)
unregisterViewer('my-viewer');
```

### Diff viewers

Diff viewers receive a `DiffRenderRequest`, and their `canHandle` function
checks that request. Use `resolveDiffViewer` to look up a matching viewer:

```tsx
import { registerDiffViewer, resolveDiffViewer } from './registry/diff-registry';
import type { DiffRenderRequest } from './registry/diff-registry';
```

Use the request builders in `diff-request-adapters.ts` for working-tree, commit,
and ref comparisons. They preserve the intended text comparison even when a
file is added or deleted.

## Viewer props

```tsx
interface ViewerProps {
	filePath: string // Absolute path to file
	contentPeek?: Uint8Array // First N bytes for magic number detection
}

interface DiffRenderRequest {
	reviewTabId?: string // Owning outer tab, when present
	isActive?: boolean // Actual outer-tab activation; omitted means active
	textDiffSource?: TextDiffSource
	repoPath?: string | null
	filePath: string
	oldSide?: DiffSide
	newSide?: DiffSide
	oldPath?: string
	fileStatus?: string
	fileDiff?: unknown
	binary?: boolean
	showHeader?: boolean
}
```

## Registration timing

Register viewers in `main.tsx` before rendering the app:

```tsx
// main.tsx
import '../viewers/registry/builtins';      // File viewers
import '../viewers/registry/diff-builtins'; // Diff viewers

ReactDOM.createRoot(rootElement).render(<App />);
```

## L5X Pretty and Raw modes

The beta viewer offers best-effort support for offline Studio 5000 L5X exports
from versions 17–38. Version metadata alone does not block parsing or add warnings;
existing content diagnostics and XML/resource guards still apply. Tested export
shapes are recorded separately in the library's compatibility matrix.

`PlcBetaNotice` stays at the bottom of file, comparison, and conflict-review views,
outside their scrolling content. It identifies the viewer as beta and intended
for reference only, and links to the IOFabrik GitHub Discussions through the
shared external-browser helper. The notice remains visible in Pretty and Raw
modes and while file/comparison content loads or shows an error.

The footer also owns the file/comparison **View Raw** action. The former top
parser-status banner is removed. Warnings about hidden online edits, rungs that
cannot be read and unknown external access always appear in this footer, because
the view leaves that content out. A review shows the viewer without a header, and
these warnings then appear below the content. Other parser notices need Developer
Mode, including while viewing Raw. Comparison notices keep their Previous
version / Current version labels. The structured viewers supply their existing notices to the shell's
footer slot without parsing again; reloads and unmounts clear that slot. Inspecting
a source record from Raw switches back to Pretty and opens the record.
Fatal ACD comparison errors use the ordinary comparison notice area and remain
visible with Developer Mode disabled.

The L5X registry entries load `L5XFileViewer` and `L5XDiffViewer`. Both use
`PlcModeViewer` for the shared header and Pretty and Raw selection. The mode is
local to the open tab and starts at Pretty on each mount. The structured viewer
stays mounted while Raw is shown so its routine, navigator, and sheet selections
survive switching modes. Full-file Raw reads start when selected. Comparison
Raw mounts when selected and uses the already captured originals and text diff.

File Raw mode uses `TextViewer`. Both views refresh when the working file changes.

Every viewer reads its file when it opens and when `useFileChange` reports a
change. Do not keep file contents between mounts: the watcher does not cover all
folders, and a copy can be out of date after Discard or Sync. `cachedParse` keeps
the parsed L5X documents of the last five files and returns one only for exactly
the same source text. `DiffRenderer` passes the same side objects while their
content is the same, so a comparison loads once for equal requests.

The L5X parent prepares the pinned library's `diffDocuments` result once before
publishing the captured pair. `L5XLayoutDiffViewer` consumes that prepared
`DocumentDiff` and does not parse or diff again. Typed task schedules, program
metadata, and parameters open in the organizer and Inspector tabs. Comparisons
show change markers without numeric totals or badges. Failed reads stay
unavailable and cannot establish deletions or empty routine implementations.

Diff Raw mode offers read-only previous/current original text from the same
comparison, including failed parses and source-only changes. The existing
`TextDiffViewer` unified display remains available under **Text diff**, with its
Git text conversion behavior. Original-text status preserves decoded whitespace,
line endings, comments, CDATA, and attribute order independently of typed results.
Original-source status, comparison limits and Raw access share the same bottom
footer and remain visible in ordinary use, including when typed changes are
present or Raw is selected. Fatal ACD comparison errors remain visible in ordinary mode.
Neither zero typed changes nor identical text certifies project equivalence.

Every view of a routine shows one body. `RoutineNotice` names the online edits
that it leaves out and the rungs that cannot be read. It reads the model, because
the library sends no warning about online edits in an ACD comparison. A changed
routine with online edits has a selector for its bodies.

Request adapters retain `textDiffSource` separately from the file sides so
additions and deletions identify the intended working, commit, or ref comparison.
`CaptureFileComparison` supplies the originals and existing Git text diff in the
same response. The file size limit applies separately to each revision and the patch. Typed source evidence controls recovery messages.
`useCapturedPlcReview` owns invalidation and explicit atomic Refresh for both L5X
and ACD comparisons. The ordinary `TextDiffViewer` keeps its existing loaders for
non-PLC routes.

The mode controls sit outside the content error boundaries. Raw remains
accessible if structured parsing or rendering fails.

## Browse ACD previews on Windows

Choose **Preview** in Explorer to inspect the generated files beside an ACD.
**Open** and double-click launch the default app. You can browse a verified
preview offline without installing or licensing the Logix Designer SDK.

The backend captures at most 10,000 files and 300 MB in total from the sibling
`.preview` folder. It checks the manifest, file inventory, and ACD digest. The
viewer adapts the verified immutable snapshot to Ladder Visualizer's
metadata index. The common PLC shell provides a collapsible organizer and
reusable content tabs. Controller, task, and program names open actual exported
properties. Expand controls reveal children without changing the active tab.
Controller Tags and each program's Parameters and Local Tags show scoped
collections with filters, source order, and name sorting. Opening a row loads its
selected value or default and preserves structured members and array indexes.
Categorized datatype definitions expose exported members and type links.
Usable partial previews retain their notices and original-source access.

Choose **View original** in an entity or declaration to open its owning source
file in **Raw**. Routine originals retain their exported ST or XML source.
Raw also lists safely captured files when the structured preview is unavailable.
**Download original** preserves the file bytes. The file-browsing viewer refreshes
when the ACD or preview changes, including after **Generate preview** publishes
new files.

## L5X metadata inspectors

The file viewer's Project Organizer uses an app-owned entity tree. Controller,
program, task, AOI, and module labels open metadata tabs. Datatype labels open
one tab named after the datatype, with `table` and `other` tabs inside it.
`table` is the default and reuses the original member table with Name, Data Type,
and Description columns, datatype links, and atomic or unresolved empty states.
`other` contains all datatype and member metadata. The selected inner tab stays
with the open datatype tab across navigation, refreshes, and cached remounts;
closing and reopening starts on `table`. All datatype categories use this layout.
Metadata links and member-table links reuse the same datatype tab, and older
cached metadata and member-table tabs merge into one datatype tab.

Expansion arrows work separately; grouping folders only expand or collapse.
The separate metadata list is removed. Dedicated tags, AOI interface, routine,
and module configuration views remain accessible through child entries or
inspector links. File and comparison viewers share the app-owned navigation tree,
ordered as Controller, Tasks, Motion Groups, Assets, Logical Model, and I/O
Configuration. Assets contains Add-On Instructions, Data Types, and Trends.
Program children begin with one Parameters and Local Tags entry before routines.
Its continuous table retains ordinary tags, local declarations, and parameters as
distinct rows, with exported Usage cells and expandable values, defaults, and
properties. There is no Usage filter. The Usage index is scoped to the original program and
XML collection; equal names across collections are not merged.

Tag and parameter tables share the library's `ContinuousTable` viewport and
`MetadataTable` controls. Title, search, and column headings remain visible while
virtualized rows scroll. Only one top-level owner expands at a time. Scrolling
and sorting retain its nested state; filtering it out collapses and releases it.
Search covers metadata from either revision across the complete collection,
including unvisited rows. It does not inspect values or unloaded members.
Metadata headings sort Current values with Previous fallback. Name defaults to
case-insensitive natural ascending order. Value headings do not trigger eager
model reads. Indexed ACD headers and normalized L5X adapters remain separate.

Tag grids use the Routine Properties font, cell spacing, and themed borders.
In a comparison, each changed member has a previous row followed immediately by
its current row. The tag path includes its structure and array indices. Added
and removed members have one row each. Parent rows show changes to the parent's
own properties or an exported value with no finer detail. Filtering, sorting,
and virtualization keep each pair together. The semantic member table replaces
duplicate generic tag `data` and aggregate `value` grids. Select a changed path to inspect the owning
declaration’s exported properties. Unchanged declaration collections remain
browsable through Show unchanged context.
See the [expanded controller tag](../../assets/l5x-tags-light.png) and
[stacked tag comparison](../../assets/l5x-tag-comparison-dark.png).

Full controller exports retain section headings and identify omitted collections.
The file viewer focuses component exports on their targets, including routines
and rungs owned by Add-On Instructions. Trends expands to individual entries;
the folder does not open a collection view. Logical Model uses exported program
UID relationships, and I/O uses exported parent, port, and slot relationships.
Missing, cyclic, or ambiguous relationships remain reachable. Chassis labels use
exported bus sizes without inferring an unexported chassis catalog number.

The file viewer's Document shortcut appears only in Developer Mode, in a pinned
footer outside the scrolling and searchable tree. Disabling Developer Mode hides
the shortcut without closing inspector tabs or restricting component-export,
source, coverage, or Raw views. Comparison navigation has no Document shortcut.

Comparisons show changed entries and their ancestors by default, with an option
to show unchanged context. They reuse prepared file-subject results for change
markers, retain previous-revision paths for removed entries, and label context
without claiming unsupported data was compared. New navigation branches do not
introduce semantic comparison algorithms.
ACD context details resolve through the same immutable comparison source and
remain separate from Git-scoped change evidence.
Component comparisons retain supported changes to exported context dependencies
as well as targets. Module configuration links open the original configuration
for both revisions as context. Data type member links open the member tables and
nested type references. Unchanged ladder routines use each revision's instruction
context so AOI parameter labels match that revision's definitions.

Synthetic navigation previews: file [light](../../assets/l5x-navigation-light.png)
and [dark](../../assets/l5x-navigation-dark.png), comparison
[light](../../assets/l5x-navigation-comparison-light.png) and
[dark](../../assets/l5x-navigation-comparison-dark.png). These show browser components with
synthetic exports, not native Windows or Studio acceptance tests.

`MetadataInspector.tsx` uses ladder-visualizer's public `SourceAttributeInspector`
with `tableOnly` and `pinName` for exported properties. Controller and module
views use the same options on `ControllerInfo` and `ModuleInfoTable`. It receives the
original normalized object and its document, preserving unfamiliar names, empty
strings, whitespace and exact values such as `010.0`. Property views show only the
selected element's attribute table. The source-browser heading, XML path,
parent/export-root navigation, element search and child-element
list are omitted. Tables use the viewer's grid dividers, compact cell spacing and
theme colors, including comparison tables. All attribute/configuration tables keep
`Name` first after sorting (`name` for normalized catalog data). Filtering still
hides rows that do not match. Source lookup, including unmapped declarations
within their original owner, belongs to the library. The combined declaration
table also passes its indexed source path when inspecting a row.
Entity, declaration, trend and pen headers share this inspector. Relationship
links are separate navigation controls; descriptions and structured defaults
remain content views. There is no second normalized attribute table or fallback
toggle for an exported entity. Missing headers show an unavailable
state instead of substituting a handpicked set of normalized fields.
Routine tabs include expandable Properties, and selecting a tag opens its
properties with its controller or program scope retained across refreshes.

Motion Groups lists controller-scoped motion groups and their axis/coordinate
system members. Missing, conflicting or ambiguous group references appear under
Unresolved Axes; explicitly empty memberships appear under Ungrouped Axes.
Motion/message data and declaration defaults use the
package's shared configuration tables. Supported tag/parameter comparisons show
configuration attributes with previous/current values. Existing matched entities
also show exact header comparisons; unavailable headers never imply additions or
removals. Unknown fields are inspectable but do not add typed entity detection;
whole-file Raw remains available for source-only changes.

The pinned package includes the Studio 5000 predefined datatype reference
catalog. The app browses it through the existing datatype categories and keeps
its three-column member table, including array extents and nested type links.
Catalog definitions without exported declarations use the package's generic
normalized inspector, including provenance and reported byte sizes; they are
explicitly labeled as catalog information. Member structures retain the dedicated
datatype table and its nested type links.
Exported declarations and observed member structures supersede bundled layouts,
including empty declarations. Reference types do not become source resources or
datatype changes. The catalog does not establish a type layout for every Studio
version.

`metadata-model.ts` resolves each selection to its original object and builds
related-view links; it does not enumerate display attributes. Program UIDs remain
strings and task/scan-time units are not inferred. Comparisons pair original
objects through the existing diff engine and render one shared `AttributeTable`
for their headers. Declarations missing package field mappings resolve within
their original owner and XML collection; duplicate names remain unavailable. Task schedules, tag values, declaration defaults and member
structures retain their specialized views. The organizer virtualizes inventories
above 50 visible rows; source tables use the package's filtering and bounded
rendering, with colors inherited from the central theme bridge.

Synthetic component previews: [light theme](../../assets/l5x-properties-light.png)
and [dark theme](../../assets/l5x-properties-dark.png). These are browser previews,
not Studio export or native Windows acceptance evidence.

`OrderedItems.tsx` renders collections in source order with optional table
columns and expandable details. Collections and metadata
property tables share `table-grid` styling, with visible row and column borders
using the app's divider color in both themes. It handles 50-row paging,
renders descendants only when expanded, and resets paging and expansion when
the collection changes. Tag and parameter declarations use the continuous table
instead. Trends add Description, Sample period, and Pens count columns; expanded
trends show the pens before the shared source inspector for their full settings.
Pens expose Visible, Minimum, Maximum, and Engineering units, with exported
attributes available through the same inspector.
Quick Watch Lists show watch-tag counts and expand to Tag / Source scope tables,
so all watch entries on the current page can be read together without opening
each entry. Collection columns summarize normalized values; expanded attribute
tables preserve their exact XML names and values. The viewer does not infer
sample-period units or missing watch scopes.

Component previews using sanitized fixture data: [light theme](../../assets/l5x-collections-light.png)
and [dark theme](../../assets/l5x-collections-dark.png).

In full-file browsing, metadata tabs use unique source program UIDs when
available and entity names otherwise. Partial documents with duplicate UIDs
identify each program by its UID and name. Ambiguous parent UID references stay
as text. Routine links retain owner and routine identities rather than depending on array positions.
Reloads resolve each selection against the current controller. Removed entities
show a missing-entity state with Raw access.
The file's tab cache retains observed UID collisions, so a later refresh cannot
redirect a removed owner to another program or duplicate the surviving owner's tabs.
Each refresh updates stored owner names while their UIDs remain unique. A later
collision therefore resolves against the last observed name. Reopening an
ambiguous view retains its source UID, so name reuse with a different UID cannot
redirect the old view. FBD sheet state uses the retained tab ID.
Existing dedicated tag, datatype, module, AOI interface, and routine views
remain available.

## Read-only text viewer

`TextViewer` owns backend reads and the working-file subscription. It lazily loads `CodeMirrorTextViewer` when text is
needed, including full-file L5X Raw. PLC comparison originals use the same editor
with captured text and do not invoke these file readers. The adapter in
`components/text/read-only-editor.ts` owns editor creation, plain-text
configuration, updates, and disposal. The text diff table handles small patches. Large patches and patches the table
parser cannot read use the same editor with the complete original Git patch.

The editor renders a viewport plus a buffer, shows line numbers, and leaves
wrapping off. It uses app theme variables and observes its container through
CodeMirror's normal layout lifecycle. Read-only state, a non-editable focusable
text area and a transaction filter prevent document edits. Selection and
copy use the complete editor document, including offscreen text and original
line endings. No formatting, syntax language, replacement or save commands are
configured.

Find searches the complete document. Ctrl+F opens Find; use Cmd+F on macOS.
Ctrl+G and Shift+Ctrl+G move between matches, with Cmd replacing Ctrl on macOS.
F3 and Shift+F3 also navigate matches. Enter / Shift+Enter also navigate from the Find field. Go to
Line uses Ctrl+Alt+G, or Cmd+Option+G on macOS. It accepts a one-based integer within
the document, and scrolls that line into view. Escape closes the active control
and returns focus to the text. Shortcuts stay inside the viewer.

During a full-file watcher refresh, the editor stays mounted while content
loads. It updates the text in place, preserves selection offsets and the scroll anchor,
and clamps positions when the document shrinks. Closing or switching away from
Raw disposes the editor. Full-file Raw reads the file again and opens a fresh
editor. Comparison Raw reopens from the captured review.
L5X mode selection continues to reset to Pretty when its tab is reopened.

### Desktop validation

Automated tests cover reads, empty/error states, refresh without remounting,
selection clamping, read-only commands and input events, complete-document copy,
Find, Go to Line, shortcut scope and disposal. jsdom geometry shims are only for
behavioral tests; they do not establish desktop layout or performance.

For desktop acceptance, compare the preceding table renderer and CodeMirror in
the actual Wails WebView using a representative L5X file, a many-line file just
under 150 MB and a long-line file. Record file bytes/lines/longest line, machine,
OS, WebView and build versions. Measure cold open, reopen, Pretty/Raw
switching, scrolling and external refresh. Record rendered line counts and long
tasks. If the runtime lacks Long Tasks API support, record that limitation.
Animation-frame gaps are not equivalent measurements. Verify horizontal
scrolling, resize, light/dark themes, focus, selection/copy across offscreen lines,
refresh position preservation and size-limit errors. Repeat keyboard and clipboard
checks on Windows/WebView2 before treating platform acceptance as complete.

## Adding a new viewer

See [Adding a New Viewer](../guides/Adding%20a%20New%20Viewer.md) for the step-by-step guide.

Related: [Frontend Architecture](Frontend%20Architecture.md) | [Layout System](Layout%20System.md) | [Adding a New Viewer](../guides/Adding%20a%20New%20Viewer.md)
