import assert from 'node:assert/strict';
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { test } from 'node:test';
import * as journeys from './check-plc-viewer-journeys.mjs';

const fileSuite = name => `src/viewers/components/file/${name}.test.tsx`;
const browsingOwners = {
  shell: [fileSuite('L5XViewer.shell'), fileSuite('L5XViewer.shell'), ...Array(5).fill(fileSuite('ACDPreviewViewer'))],
  tags: Array(2).fill(fileSuite('ACDCollections')),
  tasks: [fileSuite('ACDPreviewViewer')],
  programs: [fileSuite('ACDPreviewViewer'), fileSuite('ACDCollections')],
  udts: Array(2).fill(fileSuite('ACDCollections')),
  aois: Array(2).fill(fileSuite('ACDAOICollections')),
  modules: [fileSuite('L5XViewer.shell'), fileSuite('ACDModules')],
};

function reports(records) {
  const suites = new Map();
  for (const { suite, title, ancestorTitles = [], status = 'passed' } of records) {
    if (!suites.has(suite)) suites.set(suite, { name: resolve(suite), status: 'passed', assertionResults: [] });
    suites.get(suite).assertionResults.push({ title, ancestorTitles, fullName: [...ancestorTitles, title].join(' '), status });
  }
  return [...suites.values()];
}
function browsing() {
  return Object.entries(journeys.requiredJourneys).flatMap(([layer, titles]) => titles.map((title, index) => ({
    suite: browsingOwners[layer][index], title,
  })));
}
function comparisons() {
  return Object.values(journeys.requiredComparisonJourneys ?? {}).flat();
}
function complete() { return [...browsing(), ...comparisons()]; }

test('complete browsing-only results cannot qualify captured comparison journeys', () => {
  assert.throws(() => journeys.verifyRequiredJourneys(reports(browsing())), /comparison/i);
});

test('a browsing title reported by a different suite does not qualify its real owner', () => {
  const records = complete(); records[0] = { ...records[0], suite: fileSuite('ACDModules') };
  assert.throws(() => journeys.verifyRequiredJourneys(reports(records)), /shell/i);
});

test('requires every original browsing journey and all comparison layers', () => {
  const result = journeys.verifyRequiredJourneys(reports(complete()));
  assert.deepEqual(Object.keys(result.browsing), Object.keys(journeys.requiredJourneys));
  for (const layer of ['shell', 'tags', 'tasks', 'programs', 'udts', 'aois', 'modules', 'sources', 'availability', 'lifetime']) {
    assert.ok(result.comparison[layer].length > 0, `Missing comparison layer ${layer}`);
  }
});

for (const mutation of ['missing', 'failed', 'pending', 'duplicate', 'wrong owner']) {
  test(`rejects a ${mutation} required comparison assertion`, () => {
    const records = complete(); const target = comparisons()[0];
    assert.ok(target, 'The comparison contract must contain real required assertions.');
    const index = records.findIndex(item => item.suite === target.suite && item.title === target.title);
    if (mutation === 'missing') records.splice(index, 1);
    if (mutation === 'failed' || mutation === 'pending') records[index] = { ...target, status: mutation };
    if (mutation === 'duplicate') records.push(target);
    if (mutation === 'wrong owner') records[index] = { ...target, suite: fileSuite('ACDModules') };
    assert.throws(() => journeys.verifyRequiredJourneys(reports(records)), /comparison/i);
  });
}

test('rejects a skipped duplicate even when one copy of a required assertion passed', () => {
  const records = complete(); records.push({ ...records[0], status: 'pending' });
  assert.throws(() => journeys.verifyRequiredJourneys(reports(records)), /shell/i);
});

test('requires the program and AOI ST presentations as separate declared owners', () => {
  const suite = 'src/viewers/components/diff/l5x-layout-diff/RoutineContentDiff.test.tsx';
  const title = 'shares highlighted ST lines with exact source numbers and no excerpt reads';
  const records = complete().filter(item => item.suite !== suite || item.title !== title);
  records.push(...['program', 'aoi'].map(owner => ({ suite, title, ancestorTitles: [`${owner} routine presentation`] })));
  assert.doesNotThrow(() => journeys.verifyRequiredJourneys(reports(records)));
  records.pop();
  assert.throws(() => journeys.verifyRequiredJourneys(reports(records)), /comparison sources/i);
});

test('preserves the exact raw Vitest report before temporary results are removed', async () => {
  const directory = await mkdtemp(resolve(tmpdir(), 'plc-journey-report-'));
  try {
    const temporary = resolve(directory, 'temporary'); await mkdir(temporary);
    const report = resolve(temporary, 'vitest.json');
    const raw = JSON.stringify({ success: true, testResults: reports(browsing()) }) + '\n';
    await writeFile(report, raw);
    const evidence = resolve(directory, 'qualification.json');
    await journeys.retainVitestReport(report, evidence);
    await rm(temporary, { recursive: true });
    assert.equal(await readFile(evidence + '.vitest.json', 'utf8'), raw);
    await assert.rejects(() => access(evidence), 'A retained raw report must not claim successful qualification.');
    await assert.rejects(() => journeys.retainVitestReport(evidence + '.vitest.json', evidence), /EEXIST/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

const repositories = ['IOFabrik/AB-samples', 'nikteworks/proj_1-studio5000'];
const acdKinds = ['structured-text', 'aoi-definition-context', 'historical-preview-unavailable',
  'identical-snapshots', 'stale-working-source', 'direct-fbd-and-structured-text'];
const l5xKinds = ['temperature-control-history', 'saved-data-history', 'description-only-history'];
const origin = repository => ({ repository, commit: 'a'.repeat(40), softwareRevision: '34.01' });
async function corpusFixture() {
  const directory = await mkdtemp(resolve(tmpdir(), 'plc-journey-contract-'));
  const source = resolve(directory, 'source.L5X'); await writeFile(source, '<RSLogix5000Content/>');
  const capture = resolve(directory, 'capture.json'); await writeFile(capture, '{}');
  await mkdir(resolve(directory, 'captures'));
  const l5x = l5xKinds.map((kind, index) => ({ Name: `history-${index}`, A: source, B: source, C: source,
    expectation: { kind }, origin: origin(repositories[index % 2]) }));
  const acd = acdKinds.map((kind, index) => ({ name: `pair-${index}`, repoPath: directory,
    request: { kind: 'working', path: 'Source.ACD' }, expectation: { kind }, origin: origin(repositories[index % 2]) }));
  for (const row of acd) await writeFile(resolve(directory, 'captures', `${row.name}.json`), '{}');
  const nav = {
    captures: Object.fromEntries(repositories.map((repository, index) => [`pair-${index}`, { capturePath: capture, origin: origin(repository) }])),
    targets: ['controller', 'tag', 'task', 'program', 'data-type', 'aoi', 'module'].map((kind, index) => ({
      fixture: `pair-${index % 2}`, side: 'new', kind, name: `Original-${index}`, path: `Original-${index}.xml`,
    })),
  };
  const lifecycle = { cases: repositories.map((repository, index) => ({ key: `project-${index}`, captureA: capture, captureB: capture, origin: origin(repository) })) };
  const values = { IOFABRIK_COMPARISON_CORPUS: l5x, IOFABRIK_ACD_COMPARISON_CORPUS: acd,
    IOFABRIK_PLC_NAV_CORPUS: nav, IOFABRIK_PLC_LIFECYCLE_CORPUS: lifecycle };
  const env = {};
  for (const [key, value] of Object.entries(values)) {
    env[key] = resolve(directory, `${key}.json`); await writeFile(env[key], JSON.stringify(value));
  }
  return { directory, env, values };
}

test('required real-corpus mode rejects missing inputs before running any journeys', async () => {
  await assert.rejects(() => journeys.loadRealCorpusInputs({}), /IOFABRIK_COMPARISON_CORPUS/);
});

test('validates all four real-corpus manifests with explicit inspected origins', async () => {
  const fixture = await corpusFixture();
  try {
    const loaded = await journeys.loadRealCorpusInputs(fixture.env);
    assert.equal(loaded.manifests.length, 4);
    assert.deepEqual(loaded.repositories, repositories);
    assert.ok(loaded.required.length >= 6);
  } finally { await rm(fixture.directory, { recursive: true, force: true }); }
});

test('keeps long ACD case names out of formatter-dependent assertion identities', async () => {
  const fixture = await corpusFixture();
  try {
    const row = fixture.values.IOFABRIK_ACD_COMPARISON_CORPUS[0];
    row.name = 'long controlled fixture identity with quotes '.repeat(3);
    await writeFile(resolve(fixture.directory, 'captures', `${row.name}.json`), '{}');
    await writeFile(fixture.env.IOFABRIK_ACD_COMPARISON_CORPUS, JSON.stringify(fixture.values.IOFABRIK_ACD_COMPARISON_CORPUS));
    const loaded = await journeys.loadRealCorpusInputs(fixture.env);
    const acd = loaded.required.filter(item => item.suite.endsWith('/ACDDiffViewer.corpus.test.tsx'));
    assert.deepEqual(acd.map(item => item.title), acdKinds.map((_, index) =>
      `retains the complete independent byte oracle and exposes only captured Git subjects for ACD corpus case ${index}`));
  } finally { await rm(fixture.directory, { recursive: true, force: true }); }
});

test('requires each genuine L5X self and reverse case as well as its forward comparison', async () => {
  const fixture = await corpusFixture();
  try {
    const loaded = await journeys.loadRealCorpusInputs(fixture.env);
    for (const index of [0, 1, 2]) {
      const title = `compares genuine corpus case ${index} to itself and reverses original owner records`;
      assert.ok(loaded.required.some(item => item.title === title), `Missing self/reverse case ${index}`);
      const records = [...complete(), ...loaded.required.filter(item => item.title !== title)];
      assert.throws(() => journeys.verifyRequiredJourneys(reports(records), loaded.required), /real corpus/);
    }
  } finally { await rm(fixture.directory, { recursive: true, force: true }); }
});

test('requires every native navigation layer before scheduling fixture-owned assertions', async () => {
  const fixture = await corpusFixture();
  try {
    fixture.values.IOFABRIK_PLC_NAV_CORPUS.targets.pop();
    await writeFile(fixture.env.IOFABRIK_PLC_NAV_CORPUS, JSON.stringify(fixture.values.IOFABRIK_PLC_NAV_CORPUS));
    await assert.rejects(() => journeys.loadRealCorpusInputs(fixture.env), /navigation.*layer/i);
  } finally { await rm(fixture.directory, { recursive: true, force: true }); }
});

test('requires native navigation targets to name inspected captures', async () => {
  const fixture = await corpusFixture();
  try {
    fixture.values.IOFABRIK_PLC_NAV_CORPUS.targets[0].fixture = 'unknown';
    await writeFile(fixture.env.IOFABRIK_PLC_NAV_CORPUS, JSON.stringify(fixture.values.IOFABRIK_PLC_NAV_CORPUS));
    await assert.rejects(() => journeys.loadRealCorpusInputs(fixture.env), /navigation.*capture/i);
  } finally { await rm(fixture.directory, { recursive: true, force: true }); }
});

test('requires each original fixture under its exact navigation ancestor', async () => {
  const fixture = await corpusFixture();
  try {
    const loaded = await journeys.loadRealCorpusInputs(fixture.env);
    const originalTitle = 'keeps exact native originals and physical origins across all seven layers and private context';
    const originals = loaded.required.filter(row => row.title === originalTitle);
    assert.equal(originals.length, 2);
    assert.deepEqual(originals.map(row => row.ancestorTitles), [0, 1].map(index => [
      'real captured PLC navigation, opt-in external corpus', `native original fixture ${index}`,
    ]));
    assert.throws(() => journeys.verifyRequiredJourneys(reports([...complete(), ...loaded.required.slice(1)]), loaded.required));
  } finally { await rm(fixture.directory, { recursive: true, force: true }); }
});

test('cannot qualify a real corpus after an agreed ACD scenario was filtered out', async () => {
  const fixture = await corpusFixture();
  try {
    fixture.values.IOFABRIK_ACD_COMPARISON_CORPUS.pop();
    await writeFile(fixture.env.IOFABRIK_ACD_COMPARISON_CORPUS, JSON.stringify(fixture.values.IOFABRIK_ACD_COMPARISON_CORPUS));
    await assert.rejects(() => journeys.loadRealCorpusInputs(fixture.env), /expected behavior/i);
  } finally { await rm(fixture.directory, { recursive: true, force: true }); }
});

test('cannot qualify a real corpus after an agreed L5X history was filtered out', async () => {
  const fixture = await corpusFixture();
  try {
    fixture.values.IOFABRIK_COMPARISON_CORPUS.pop();
    await writeFile(fixture.env.IOFABRIK_COMPARISON_CORPUS, JSON.stringify(fixture.values.IOFABRIK_COMPARISON_CORPUS));
    await assert.rejects(() => journeys.loadRealCorpusInputs(fixture.env), /expected behavior/i);
  } finally { await rm(fixture.directory, { recursive: true, force: true }); }
});

test('rejects duplicate real case identities before executing parameterized tests', async () => {
  const fixture = await corpusFixture();
  try {
    fixture.values.IOFABRIK_ACD_COMPARISON_CORPUS[1].name = fixture.values.IOFABRIK_ACD_COMPARISON_CORPUS[0].name;
    await writeFile(fixture.env.IOFABRIK_ACD_COMPARISON_CORPUS, JSON.stringify(fixture.values.IOFABRIK_ACD_COMPARISON_CORPUS));
    await assert.rejects(() => journeys.loadRealCorpusInputs(fixture.env), /unique/i);
  } finally { await rm(fixture.directory, { recursive: true, force: true }); }
});

for (const mutation of ['empty', 'one corpus', 'uninspected', 'missing source', 'missing capture']) {
  test(`rejects ${mutation} real-corpus evidence without guessing from case names`, async () => {
    const fixture = await corpusFixture();
    try {
      const rows = fixture.values.IOFABRIK_COMPARISON_CORPUS;
      if (mutation === 'empty') rows.length = 0;
      if (mutation === 'one corpus') for (const row of rows) row.origin = rows[0].origin;
      if (mutation === 'uninspected') delete rows[1].origin.softwareRevision;
      if (mutation === 'missing source') rows[0].A = resolve(fixture.directory, 'absent.L5X');
      if (mutation === 'missing capture') await rm(resolve(fixture.directory, 'captures/pair-0.json'));
      await writeFile(fixture.env.IOFABRIK_COMPARISON_CORPUS, JSON.stringify(rows));
      await assert.rejects(() => journeys.loadRealCorpusInputs(fixture.env));
    } finally { await rm(fixture.directory, { recursive: true, force: true }); }
  });
}
