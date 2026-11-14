import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Run the production app journeys against npm's installed immutable package.
// Wails transport is modeled by these suites. Windows GUI and SDK qualification
// require separate native evidence and cannot pass through this command.
const frontend = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const suites = [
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
    'filters exact exported Usage and displays an inline parameter default from the bounded reader'],
  udts: ['links a mixed-case self member to its actual indexed definition',
    'opens actual type declarations through tag links and reuses the same target reference'],
  aois: ['opens AOI definition properties and selectable parameter/local collections without eager value reads',
    'expands AOI structured and array local defaults, preserves inline kind, and retains exact original'],
  modules: ['keeps the exported backplane, slots and module selection in the existing organizer',
    'opens the captured module ports, buses, connections and configuration headers without loading values'],
};

/** Report actual passing assertions for every agreed layer; a suite count is insufficient. */
export function verifyRequiredJourneys(testResults) {
  const assertions = testResults.flatMap(suite => suite.assertionResults ?? []);
  return Object.fromEntries(Object.entries(requiredJourneys).map(([layer, titles]) => [layer,
    titles.map(title => {
      const matches = assertions.filter(assertion => assertion.title === title && assertion.status === 'passed');
      if (matches.length !== 1) throw new Error(`Required ${layer} journey did not pass exactly once: ${title}`);
      return matches[0].fullName;
    }),
  ]));
}

function run(script, args = []) {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: frontend,
    stdio: 'inherit',
    env: process.env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`PLC journey command failed with status ${result.status}.`);
}

async function main() {
  run(resolve(frontend, 'src/scripts/check-ladder-visualizer-package.mjs'));
  for (const suite of suites) await readFile(resolve(frontend, suite));
  const installed = resolve(frontend, 'node_modules/ladder-visualizer');
  const installedManifest = JSON.parse(await readFile(resolve(installed, 'package.json'), 'utf8'));
  const entry = resolve(installed, installedManifest.module ?? installedManifest.main);
  const entryHash = createHash('sha256').update(await readFile(entry)).digest('hex');
  const temporary = await mkdtemp(resolve(tmpdir(), 'plc-viewer-journeys-'));
  try {
    const reportPath = resolve(temporary, 'vitest.json');
    run(resolve(frontend, 'node_modules/vitest/vitest.mjs'), [
      'run', ...suites, '--maxWorkers=1', '--testTimeout=20000', '--reporter=default', '--reporter=json', `--outputFile=${reportPath}`,
    ]);
    const tests = JSON.parse(await readFile(reportPath, 'utf8'));
    if (!tests.success || tests.numPassedTests === 0 || tests.numPendingTests !== 0 || tests.numTodoTests !== 0) {
      throw new Error('Every required PLC journey must execute and pass. Skipped or pending journeys do not qualify.');
    }
    if (tests.testResults.length !== suites.length || tests.testResults.some(suite => suite.status !== 'passed')) {
      throw new Error('The required PLC journey suites did not all run successfully.');
    }
    const layers = verifyRequiredJourneys(tests.testResults);
    const packageJson = JSON.parse(await readFile(resolve(frontend, 'package.json'), 'utf8'));
    const evidence = {
      status: 'passed',
      boundary: 'Production app components and installed public package. Modeled Wails transport. No native Windows or SDK qualification.',
      dependency: packageJson.dependencies['ladder-visualizer'],
      packageEntrySha256: entryHash,
      suites,
      layers,
      passedTests: tests.numPassedTests,
      skippedTests: tests.numPendingTests,
      nativeWindows: 'unverified',
      results: tests.testResults,
    };
    if (process.env.PLC_JOURNEY_REPORT) {
      await writeFile(resolve(process.env.PLC_JOURNEY_REPORT), JSON.stringify(evidence, null, 2) + '\n');
    }
    console.log(`PLC installed-package journeys passed: ${tests.numPassedTests} tests across seven layers, no skipped journeys.`);
    console.log('Native Windows GUI and Logix SDK qualification remains a separate gate.');
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
