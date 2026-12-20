import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Run the production app journeys against npm's installed immutable package.
// Wails transport is modeled by these suites. Windows GUI and SDK qualification
// require separate native evidence and cannot pass through this command.
const frontend = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const browsingSuites = [
  'ACDPreviewViewer.test.tsx',
  'ACDCollections.test.tsx',
  'ACDAOICollections.test.tsx',
  'ACDModules.test.tsx',
  'ACDDataTypePanels.test.tsx',
  'ACDSelectedContent.test.tsx',
  'ACDSelectedRoutine.test.tsx',
  'acd-organizer.test.ts',
  'L5XViewer.shell.test.tsx',
].map(name => `src/viewers/components/file/${name}`);

export const requiredJourneys = {
  shell: ['selects tabs with the keyboard and closes them without selecting the closed tab',
    'preserves search, selection and mounted declarations through Raw and navigator collapse',
    'renders actual FBD sheets, scoped block ports and referenced AOIs without unrelated values',
    're-resolves open tabs after regeneration and resets Pretty while rejecting obsolete content',
    ...['routine', 'properties', 'declaration'].map(family => `cancels only a closed ${family} selection and rejects its late completion`)],
  tags: ['shows every controller record once, sorts and filters without transferring value bodies',
    'expands actual multidimensional indexes and nested members without loading another tag'],
  tasks: ['opens controller, task and program properties in reusable common-shell tabs with independent expansion'],
  programs: ['reuses one program properties tab across task and logical model occurrences',
    'searches indexed metadata and displays an inline parameter default from the bounded reader'],
  udts: ['links a mixed-case self member to its actual indexed definition',
    'opens actual type declarations through tag links and reuses the same target reference'],
  aois: ['opens AOI definition properties and selectable parameter/local collections without eager value reads',
    'expands AOI structured and array local defaults, preserves inline kind, and retains exact original'],
  modules: ['keeps the exported backplane, slots and module selection in the existing organizer',
    'opens the captured module ports, buses, connections and configuration headers without loading values'],
};

const fileSuite = name => `src/viewers/components/file/${name}.test.tsx`;
const diffSuite = name => `src/viewers/components/diff/${name}`;
const owner = (name, title) => ({ suite: diffSuite(name), title });
const browsingOwners = {
  shell: [fileSuite('L5XViewer.shell'), fileSuite('L5XViewer.shell'), ...Array(5).fill(fileSuite('ACDPreviewViewer'))],
  tags: Array(2).fill(fileSuite('ACDCollections')),
  tasks: [fileSuite('ACDPreviewViewer')],
  programs: [fileSuite('ACDPreviewViewer'), fileSuite('ACDCollections')],
  udts: Array(2).fill(fileSuite('ACDCollections')),
  aois: Array(2).fill(fileSuite('ACDAOICollections')),
  modules: [fileSuite('L5XViewer.shell'), fileSuite('ACDModules')],
};

// Each assertion belongs to the production consumer that exercises it. Equal
// titles from another suite cannot stand in for a missing or filtered journey.
export const requiredComparisonJourneys = {
  shell: [
    ...['ACD', 'L5X'].flatMap(format => [
      `compares a controller rename once through the ${format} viewer with exact previous and current names`,
      `keeps an unavailable previous controller unavailable through the ${format} viewer`,
    ].map(title => owner('PLCControllerName.test.tsx', title))),
    ...['ACD', 'L5X'].map(format => owner('PLCProcessorField.test.tsx',
      `shows one processor field without mirrored vendor metadata through the ${format} viewer`)),
    owner('ACDDiffViewer.test.tsx', 'captures complete contexts once and projects selected Pretty details from those bytes'),
    owner('ACDDiffViewer.test.tsx', 'restores the FBD sheet after releasing an inactive detail and keeps it mounted through Raw'),
  ],
  tags: [
    ...['ACD', 'L5X'].flatMap(format => ['controller tags', 'program parameters', 'program tags', 'program local tags', 'AOI parameters', 'AOI local tags']
      .map(collection => owner('PLCChangedDeclarations.test.tsx', `shows only Tag10 through the '${format}' viewer for one edit in '${collection}'`))),
    owner('ACDChangedCollections.test.tsx', 'cancels and releases the previous expanded pair before opening another declaration'),
    owner('ACDChangedCollections.test.tsx', 'keeps an ambiguous counterpart inspectable in Raw without inventing a changed pair'),
    owner('l5x-layout-diff/EntityDiffInspector.test.tsx', 'keeps same-name controller tags, program tags and locals under different owners separate'),
    owner('l5x-layout-diff/EntityDiffInspector.test.tsx', 'keeps a raw tag description change on its own row pair without expanding inferred members'),
    owner('bounded-acd-comparison.test.ts', 'marks only the changed inline parameter while keeping its sibling and owner neutral'),
    owner('ACDIndexedCollection.test.tsx', 'searches either revision of changed declarations and retains only one expanded model across scrolling'),
    owner('ACDBoundedDetails.ahu07.test.tsx', 'renders the controlled AHU07 preset edit once using the installed bounded selected models'),
    owner('l5x-layout-diff/TagChangeTable.test.tsx', 'renders adjacent paired semantic rows in default Name order and searches metadata only'),
  ],
  tasks: [
    owner('l5x-layout-diff/L5XLayoutDiffViewer.comparison.test.tsx', 'opens task-only settings and schedules without comparison totals'),
    ...['ACD', 'L5X'].flatMap(format => [
      `shows the verified task move once in schedules through the ${format} viewer`,
      ...['previous', 'current'].flatMap(side => ['conflicting', 'ambiguous', 'unavailable'].map(control =>
        `retains the program assignment field with '${side}' '${control}' schedule evidence through '${format}'`)),
      `retains the program assignment field with 'previous' 'case-ambiguous' schedule evidence through '${format}'`,
    ].map(title => owner('PLCVerifiedTaskAssignment.test.tsx', title))),
  ],
  programs: [
    owner('l5x-layout-diff/comparison-organizer.occurrences.test.ts', 'retains task and logical-model move locations with the exact original program'),
    { suite: 'src/viewers/components/file/l5x/ProgramDeclarations.test.tsx',
      title: 'preserves equal declaration names and exported Usage cells without a Usage dropdown' },
  ],
  udts: [
    owner('l5x-layout-diff/L5XLayoutDiffViewer.comparison.test.tsx', 'opens unchanged datatype members and their nested types from either revision'),
    ...['ACD', 'L5X'].flatMap(format => [
      `shows only Recipe.Count as a changed member through the ${format} viewer and preserves complete originals`,
      `marks an order-only datatype edit through the ${format} viewer without inventing member-value changes`,
      ...['added', 'removed'].map(kind => `shows a member ${kind} on only its captured side through the ${format} viewer`),
    ].map(title => owner('PLCChangedDataTypeMembers.test.tsx', title))),
  ],
  aois: [
    ...['ACD', 'L5X'].flatMap(format => [
      `marks the AOI definition for an order-only edit while leaving parameter values neutral through ${format}`,
      `does not infer parameter order from equal duplicate-name sets through ${format}`,
      `does not infer parameter order from case-ambiguous names through ${format}`,
    ].map(title => owner('PLCAOIParameterOrder.test.tsx', title))),
    ...['previous', 'current'].map(side => owner('PLCAOIParameterOrder.test.tsx',
      `keeps ${side} unavailable ACD parameter headers from proving an order edit`)),
    owner('l5x-layout-diff/L5XLayoutDiffViewer.comparison.test.tsx', 'opens the changed AOI local declaration from the organizer at its exact array index'),
    owner('l5x-layout-diff/RoutineVariants.test.tsx', 'uses reported AOI declaration records in organizer navigation and leaves foreign changes outside Pretty'),
  ],
  modules: [
    owner('l5x-layout-diff/EntityDiffInspector.test.tsx', 'shows module headers and each native port without an export browser'),
    owner('l5x-layout-diff/comparison-organizer.occurrences.test.ts', 'uses actual change references to retain moved modules at both ancestor locations'),
    owner('l5x-layout-diff/L5XLayoutDiffViewer.comparison.test.tsx', 'opens changed connection RPI with both values and units through the normal L5X viewer'),
    owner('ACDDiffViewer.test.tsx', 'opens captured connection RPI once with both values and preserves each exact original'),
    owner('l5x-layout-diff/ConnectionRpiComparison.test.tsx', 'keeps duplicate and reordered connections in independent revision tables without inferred pairs'),
  ],
  sources: [
    owner('ACDDiffViewer.test.tsx', 'keeps each physical file scoped when its descriptor and sidecar change together'),
    owner('ACDOriginalSource.test.tsx', 'reads only selected originals even when many captured files can be searched'),
    owner('ACDOriginalSource.test.tsx', 'uses nested changed-file paths, one inline diff and independent physical selection'),
    owner('ACDDiffViewer.test.tsx', 'opens Raw directly before any selected Pretty model finishes loading'),
    owner('ACDDiffViewer.test.tsx', 'preserves independent Raw selection when Pretty chooses another PLC entry'),
    ...['program', 'aoi'].map(kind => ({
      ...owner('l5x-layout-diff/RoutineContentDiff.test.tsx', 'shares highlighted ST lines with exact source numbers and no excerpt reads'),
      ancestorTitles: [`${kind} routine presentation`],
    })),
    owner('l5x-layout-diff/RoutineContentDiff.authority.test.tsx', 'shows authoritative FBD field records and real sheet numbers beside complete original bodies'),
    owner('l5x-layout-diff/RoutineContentDiff.authority.test.tsx', 'keeps a sibling ST body edit neutral when the descriptor record only changes its description'),
    owner('l5x-layout-diff/RoutineContentDiff.authority.test.tsx', 'keeps complete unchanged RLL body context visible beside a direct header edit'),
    ...['Projects/Plant.preview/manifest.json', 'Projects/Plant.preview/.gitattributes'].map(path => ({
      suite: 'src/viewers/registry/diff-builtins.test.ts', title: `keeps metadata and ordinary files on their text path: ${path}`,
    })),
  ],
  availability: [
    ...['added', 'removed'].map(change => owner('ACDDiffViewer.test.tsx', `shows available contents for a genuinely ${change} project`)),
    owner('ACDDiffViewer.lifecycle.test.tsx', 'offers no SDK recovery outside the Windows desktop'),
    owner('ACDDiffViewer.lifecycle.test.tsx', 'does not offer current-working generation for an unavailable historical counterpart'),
    owner('ACDDiffViewer.test.tsx', 'keeps missing historical context unavailable without opening an invented empty preview'),
    owner('ACDDiffViewer.test.tsx', 'keeps an independently healthy ST subject Pretty beside a malformed captured file'),
    owner('ACDDiffViewer.test.tsx', 'offers exact invalid UTF-8 originals without silently replacing their bytes with text'),
    owner('ACDDiffViewer.test.tsx', 'shows fatal parser errors outside Developer Mode and preserves original sources'),
    owner('ACDDiffViewer.test.tsx', 'keeps Raw on captured changed files after an unchanged context detail exceeds its parsing limit'),
    owner('ACDDiffViewer.test.tsx', 'uses explicit View Raw Diff recovery to select a failed Pretty file'),
    ...['physical file', 'context entry', 'tag collection'].map(view =>
      owner('ACDComparisonAvailability.test.tsx', `shows per-side ${view} notices only in Developer Mode`)),
    owner('l5x-layout-diff/comparison-organizer.occurrences.test.ts', 'keeps every ambiguous original destination side-specific instead of overwriting equal names'),
    owner('l5x-layout-diff/RoutineVariants.test.tsx', 'selects exact ST edit bodies separately without flattening Current and PendingEdits'),
    owner('l5x-layout-diff/RoutineVariants.test.tsx', 'shows Raw recovery for an unavailable body while retaining independently paired bodies'),
  ],
  lifetime: [
    owner('ACDIndexedCollection.test.tsx', 'retains expanded source identity across Refresh and loads the replacement capture model'),
    owner('ACDDiffViewer.lifecycle.test.tsx', 'retains the loaded sources and changed files until a complete Refresh succeeds'),
    owner('ACDDiffViewer.lifecycle.test.tsx', 'keeps selected details on the published capture across tab changes until explicit Refresh'),
    owner('ACDDiffViewer.lifecycle.test.tsx', 'keeps a failed Refresh review usable and outdated until an explicit retry'),
    owner('ACDDiffViewer.lifecycle.test.tsx', 'rejects a canceled Refresh completion after a newer Refresh has succeeded'),
    ...[false, true].map(changed => owner('ACDDiffViewer.lifecycle.test.tsx',
      `verifies published preview bytes after project refresh fails, changed=${changed}`)),
    owner('ACDDiffViewer.lifecycle.test.tsx', 'never generates a historical comparison source'),
    owner('L5XDiffViewer.lifecycle.test.tsx', 'keeps Pretty and exact originals on one loaded pair until an explicit Refresh publishes the prepared result'),
    owner('L5XDiffViewer.lifecycle.test.tsx', 'marks an actual identity change outdated on focus without recapturing or reparsing the loaded text'),
  ],
};
export const comparisonSuites = [...new Set(Object.values(requiredComparisonJourneys).flat().map(item => item.suite))];

function matchesSuite(actual, expected) {
  const normalized = actual?.replaceAll('\\', '/');
  return normalized === expected || normalized?.endsWith('/' + expected);
}
function requireAssertion(testResults, { suite, title, ancestorTitles }, label) {
  const matches = testResults.filter(result => matchesSuite(result.name, suite))
    .flatMap(result => result.assertionResults ?? []).filter(assertion => assertion.title === title
      && (!ancestorTitles || JSON.stringify(assertion.ancestorTitles) === JSON.stringify(ancestorTitles)));
  if (matches.length !== 1 || matches[0].status !== 'passed') {
    throw new Error(`Required ${label} journey did not pass exactly once in ${suite}: ${title}`);
  }
  return matches[0].fullName;
}

/** Require browsing and comparison coverage separately, including exact owners. */
export function verifyRequiredJourneys(testResults, realRequired = []) {
  const browsing = Object.fromEntries(Object.entries(requiredJourneys).map(([layer, titles]) => [layer,
    titles.map((title, index) => requireAssertion(testResults, { suite: browsingOwners[layer][index], title }, layer)),
  ]));
  const comparison = Object.fromEntries(Object.entries(requiredComparisonJourneys).map(([layer, assertions]) => [layer,
    assertions.map(assertion => requireAssertion(testResults, assertion, `comparison ${layer}`)),
  ]));
  return { browsing, comparison, realCorpus: realRequired.map(assertion => requireAssertion(testResults, assertion, 'real corpus')) };
}

const corpusVariables = ['IOFABRIK_COMPARISON_CORPUS', 'IOFABRIK_ACD_COMPARISON_CORPUS',
  'IOFABRIK_PLC_NAV_CORPUS', 'IOFABRIK_PLC_LIFECYCLE_CORPUS'];
const requiredRepositories = ['IOFabrik/AB-samples', 'nikteworks/proj_1-studio5000'];
const requiredACDBehaviors = ['structured-text', 'aoi-definition-context', 'historical-preview-unavailable',
  'identical-snapshots', 'stale-working-source', 'direct-fbd-and-structured-text'];
const requiredL5XBehaviors = ['temperature-control-history', 'saved-data-history', 'description-only-history'];
const navigationTitles = [
  'keeps real equal-name AOI routines distinct by exact owner and sidecar origin',
  'opens a native AOI local datatype link with the exported original rather than its catalog clone',
  'retains Local slot zero, moved module ancestors and removed original modules',
  'retains exact cyclic module sources when the public reader marks their typed family unavailable',
  'retains duplicate declaration references and distinct source occurrences inside exact owners',
  'keeps moved and removed task program originals inspectable at their own source locations',
  'keeps missing historical context unavailable while current exact originals remain selectable',
  'preserves exact captured Raw bytes and physical paths independently of navigation matching',
  'uses only direct public FBD property records while each full context retains its own AOI definition',
  'renders supplied FBD direct labels with neutral per-side actual ports and no normalized overlay',
  'opens the real ACD organizer and unchanged context through production routing with one capture',
  'browses both exact nested native port addresses independently on each captured side',
];
function inspectedRepositories(rows, variable) {
  if (!Array.isArray(rows) || rows.length === 0) throw new Error(`${variable} must contain inspected cases.`);
  for (const row of rows) {
    const origin = row.origin;
    if (!requiredRepositories.includes(origin?.repository) || !/^[0-9a-f]{40}$/.test(origin?.commit ?? '')
      || typeof origin?.softwareRevision !== 'string' || !origin.softwareRevision.trim()) {
      throw new Error(`${variable} requires explicit repository, commit and inspected softwareRevision for each case.`);
    }
  }
  if (!requiredRepositories.every(repository => rows.some(row => row.origin.repository === repository))) {
    throw new Error(`${variable} must exercise both inspected source repositories.`);
  }
}
function requireCases(rows, key, behaviors, variable) {
  const names = rows.map(row => row[key]);
  if (names.some(name => typeof name !== 'string' || !name) || new Set(names).size !== names.length) {
    throw new Error(`${variable} requires unique named cases.`);
  }
  if (!behaviors.every(kind => rows.some(row => row.expectation?.kind === kind))) {
    throw new Error(`${variable} must retain every required expected behavior.`);
  }
}
async function requireInput(path, variable) {
  if (typeof path !== 'string' || !path || !isAbsolute(path)) throw new Error(`${variable} requires absolute input paths.`);
  const bytes = await readFile(path).catch(() => { throw new Error(`${variable} references an unavailable input.`); });
  if (!bytes.length) throw new Error(`${variable} references an empty input.`);
}

/** Private corpus bodies stay external; validate prerequisites before Vitest. */
export async function loadRealCorpusInputs(env) {
  const manifests = [];
  for (const variable of corpusVariables) {
    if (!env[variable]) throw new Error(`Required real-corpus mode needs ${variable}.`);
    const path = resolve(env[variable]);
    const bytes = await readFile(path).catch(() => { throw new Error(`${variable} manifest is unavailable.`); });
    let data;
    try { data = JSON.parse(bytes.toString('utf8')); } catch { throw new Error(`${variable} manifest is invalid JSON.`); }
    manifests.push({ variable, path, sha256: createHash('sha256').update(bytes).digest('hex'), data });
  }
  const [l5x, acd, navigation, lifecycle] = manifests;
  inspectedRepositories(l5x.data, l5x.variable);
  inspectedRepositories(acd.data, acd.variable);
  inspectedRepositories(Object.values(navigation.data.captures ?? {}), navigation.variable);
  inspectedRepositories(lifecycle.data.cases, lifecycle.variable);
  const targets = navigation.data.targets;
  const nativeLayers = ['controller', 'tag', 'task', 'program', 'data-type', 'aoi', 'module'];
  if (!Array.isArray(targets) || !nativeLayers.every(kind => targets.some(target => target.kind === kind))) {
    throw new Error(`${navigation.variable} requires original navigation targets for all seven layers.`);
  }
  if (targets.some(target => !navigation.data.captures[target.fixture]
    || !['old', 'new'].includes(target.side) || !nativeLayers.includes(target.kind)
    || typeof target.name !== 'string' || !target.name || typeof target.path !== 'string' || !target.path)) {
    throw new Error(`${navigation.variable} requires navigation targets owned by inspected captures.`);
  }
  const originalFixtures = [...new Set(targets.map(target => target.fixture))];
  inspectedRepositories(originalFixtures.map(key => navigation.data.captures[key]), navigation.variable);
  requireCases(l5x.data, 'Name', requiredL5XBehaviors, l5x.variable);
  requireCases(acd.data, 'name', requiredACDBehaviors, acd.variable);
  requireCases(lifecycle.data.cases, 'key', [], lifecycle.variable);
  for (const row of l5x.data) for (const path of [row.A, row.B, row.C]) await requireInput(path, l5x.variable);
  for (const row of acd.data) {
    if (typeof row.name !== 'string' || !row.name || /[\\/]/.test(row.name) || !row.expectation?.kind) {
      throw new Error(`${acd.variable} requires a safe case name and explicit expected behavior.`);
    }
    await requireInput(resolve(dirname(acd.path), 'captures', `${row.name}.json`), acd.variable);
  }
  for (const row of Object.values(navigation.data.captures)) await requireInput(row.capturePath, navigation.variable);
  for (const row of lifecycle.data.cases) {
    if (typeof row.key !== 'string' || !row.key) throw new Error(`${lifecycle.variable} requires named scenarios.`);
    for (const path of [row.captureA, row.captureB]) await requireInput(path, lifecycle.variable);
  }
  const required = [
    owner('L5XDiffViewer.corpus.test.tsx', 'uses installed public modules, declarations, and styles for both required corpora'),
    ...l5x.data.flatMap((_, index) => [
      `retains A-to-C source and semantic ownership for corpus case ${index}`,
      `compares genuine corpus case ${index} to itself and reverses original owner records`,
    ].map(title => owner('L5XDiffViewer.corpus.test.tsx', title))),
    ...acd.data.map((_, index) => owner('ACDDiffViewer.corpus.test.tsx',
      `retains the complete independent byte oracle and exposes only captured Git subjects for ACD corpus case ${index}`)),
    ...originalFixtures.map((_, index) => ({
      ...owner('ACDNavigation.real-project.test.tsx', 'keeps exact native originals and physical origins across all seven layers and private context'),
      ancestorTitles: ['real captured PLC navigation, opt-in external corpus', `native original fixture ${index}`],
    })),
    ...navigationTitles.map(title => owner('ACDNavigation.real-project.test.tsx', title)),
    ...lifecycle.data.cases.flatMap(row => [
      `${row.key}: characterizes exact captured A originals before any Refresh`,
      `${row.key}: retains A tree, Raw bytes and selected investigation until complete B publishes`,
      `${row.key}: retains successful A and its original bytes after Refresh fails`,
    ].map(title => owner('ACDReviewLifecycle.real-project.test.tsx', title))),
  ];
  return { manifests: manifests.map(({ data: _data, ...metadata }) => metadata), repositories: requiredRepositories,
    required, suites: [...new Set(required.map(item => item.suite))] };
}

/** Keep raw execution evidence even when coverage validation fails afterward. */
export async function retainVitestReport(reportPath, evidencePath) {
  if (!evidencePath) return;
  const bytes = await readFile(reportPath).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (bytes) await writeFile(resolve(evidencePath) + '.vitest.json', bytes, { flag: 'wx' });
}

function run(script, args = [], env = process.env) {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: frontend,
    stdio: 'inherit',
    env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`PLC journey command failed with status ${result.status}.`);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--real-corpus') || args.length > 1) throw new Error('Use test:plc-journeys with only the optional --real-corpus flag.');
  const real = args.includes('--real-corpus') ? await loadRealCorpusInputs(process.env) : undefined;
  const suites = [...browsingSuites, ...comparisonSuites, ...(real?.suites ?? [])];
  run(resolve(frontend, 'src/scripts/check-ladder-visualizer-package.mjs'));
  for (const suite of suites) await readFile(resolve(frontend, suite));
  const installed = resolve(frontend, 'node_modules/ladder-visualizer');
  const installedManifest = JSON.parse(await readFile(resolve(installed, 'package.json'), 'utf8'));
  const entry = resolve(installed, installedManifest.module ?? installedManifest.main);
  const entryHash = createHash('sha256').update(await readFile(entry)).digest('hex');
  const packageArtifacts = await Promise.all([
    installedManifest.exports['.'].import.default, installedManifest.exports['.'].import.types,
    installedManifest.exports['.'].require.default, installedManifest.exports['.'].require.types,
    installedManifest.exports['./styles'],
  ].map(async path => {
    const bytes = await readFile(resolve(installed, path));
    return { path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  }));
  const temporary = await mkdtemp(resolve(tmpdir(), 'plc-viewer-journeys-'));
  const reportPath = resolve(temporary, 'vitest.json');
  try {
    run(resolve(frontend, 'node_modules/vitest/vitest.mjs'), [
      'run', ...suites, '--maxWorkers=1', '--testTimeout=20000', '--reporter=default', '--reporter=json', `--outputFile=${reportPath}`,
    ], real ? { ...process.env, IOFABRIK_REQUIRE_PLC_CORPUS: '1' } : process.env);
    const tests = JSON.parse(await readFile(reportPath, 'utf8'));
    if (!tests.success || tests.numPassedTests === 0 || tests.numPendingTests !== 0 || tests.numTodoTests !== 0) {
      throw new Error('Every required PLC journey must execute and pass. Skipped or pending journeys do not qualify.');
    }
    if (tests.testResults.length !== suites.length || suites.some(expected => {
      const matches = tests.testResults.filter(suite => matchesSuite(suite.name, expected));
      return matches.length !== 1 || matches[0].status !== 'passed';
    })) {
      throw new Error('The required PLC journey suites did not all run successfully.');
    }
    const coverage = verifyRequiredJourneys(tests.testResults, real?.required);
    const packageJson = JSON.parse(await readFile(resolve(frontend, 'package.json'), 'utf8'));
    const evidence = {
      status: 'passed',
      boundary: 'Production app components and installed public package. Modeled Wails transport. No native Windows or SDK qualification.',
      dependency: packageJson.dependencies['ladder-visualizer'],
      packageEntrySha256: entryHash,
      packageArtifacts,
      suites,
      layers: coverage.browsing,
      comparisons: coverage.comparison,
      realCorpus: real ? { manifests: real.manifests, repositories: real.repositories, assertions: coverage.realCorpus } : { status: 'not requested' },
      passedTests: tests.numPassedTests,
      skippedTests: tests.numPendingTests,
      nativeWindows: 'unverified',
      results: tests.testResults,
    };
    if (process.env.PLC_JOURNEY_REPORT) {
      await writeFile(resolve(process.env.PLC_JOURNEY_REPORT), JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx' });
    }
    console.log(`PLC installed-package journeys passed: ${tests.numPassedTests} tests across browsing and captured comparison journeys, no skipped journeys.`);
    console.log('Native Windows GUI and Logix SDK qualification remains a separate gate.');
  } finally {
    try { await retainVitestReport(reportPath, process.env.PLC_JOURNEY_REPORT); }
    finally { await rm(temporary, { recursive: true, force: true }); }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
