import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { diffDocuments, findSourceElement, type DocumentDiff, type RoutineDiff } from 'ladder-visualizer';
import L5XDiffViewer from './L5XDiffViewer';
import { buildWorkingTreeDiffRequest } from '../../registry/diff-request-adapters';
import { clearCachedL5XDiffTabState } from './l5x-layout-diff/useDiffTabs';
import { CaptureFileComparison, DiffWorkingRaw, ReadFileAtRevisionLarge } from '../../../../bindings/iofabrik/services/gitservice';
import { ReadTextFile } from '../../../../bindings/iofabrik/services/filesystemservice';

// Opt-in component acceptance through the installed public package and real
// production viewer/layout. Backend capture and native desktop acceptance have
// separate tests. No private export is copied into the application repository.
vi.mock('../../../../bindings/iofabrik/services/filewatcherservice', () => ({
  AcquireComparisonWatch: vi.fn(async () => ({ leaseId: 'fixture-watch', state: 'unavailable', revision: '', identity: '', error: '' })),
  CheckComparisonWatch: vi.fn(async () => ({ leaseId: 'fixture-watch', state: 'unavailable', revision: '', identity: '', error: '' })),
  ReleaseComparisonWatch: vi.fn(async () => ({ success: true })),
}));
vi.mock('../../../context/LayoutContext', () => ({ useLayout: () => ({ theme: 'light', developerModeEnabled: false }) }));
vi.mock('../../../shared/runtime/events', () => ({ onEvent: () => vi.fn() }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  CaptureFileComparison: vi.fn(), DiffWorkingRaw: vi.fn(), ReadFileAtRevisionLarge: vi.fn(),
}));
vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({ ReadTextFile: vi.fn(), OpenFile: vi.fn() }));
vi.mock('ladder-visualizer', async importOriginal => {
  const actual = await importOriginal<typeof import('ladder-visualizer')>();
  return { ...actual, diffDocuments: vi.fn(actual.diffDocuments) };
});
vi.mock('../text/CodeMirrorTextViewer', () => ({
  default: ({ content }: { content: string }) => <output data-testid="original-source-digest">{digest(content)}</output>,
}));

interface SourceExpectation {
  controller: string; stageDistinctDigests: number;
  sourcePaths: Record<'A' | 'C', Record<string, string>>;
}
interface TemperatureExpectation extends SourceExpectation {
  kind: 'temperature-control-history';
  program: string; routine: string; insertedRung: number; oldRung: number; currentRung: number;
  insertedSource: string; oldContactSource: string; currentContactSource: string;
  outputRoutine: string; operand: string; instruction: string; addedElementId: string;
  inputProgram: string; inputRoutine: string; oldChannel: string; currentChannel: string; channelElementId: string;
}
interface SavedDataExpectation extends SourceExpectation {
  kind: 'saved-data-history'; tag: string; format: string; elementName: string; attribute: string;
  previous: string; current: string;
  oldOriginalAttributes: Record<string, string>; newOriginalAttributes: Record<string, string>;
}
interface DescriptionExpectation extends SourceExpectation {
  kind: 'description-only-history'; previousDescription: string; currentDescription: string;
  previousDescriptionSha256: string; currentDescriptionSha256: string;
}
interface CorpusCase {
  Name: string; A: string; B: string; C: string;
  origin: { repository: string; commit: string; softwareRevision: string };
  revisions: Record<'A' | 'B' | 'C', { path: string; sha256: string; sizeBytes: number; commit: string }>;
  expectation: TemperatureExpectation | SavedDataExpectation | DescriptionExpectation;
}
const manifest = process.env.IOFABRIK_COMPARISON_CORPUS;
const corpus: CorpusCase[] = manifest ? JSON.parse(readFileSync(manifest, 'utf8')) as CorpusCase[] : [];
if (process.env.IOFABRIK_REQUIRE_PLC_CORPUS === '1' && (!manifest || corpus.length === 0)) {
  throw new Error('Required L5X corpus manifest is missing or empty.');
}
const supportedKinds = ['temperature-control-history', 'saved-data-history', 'description-only-history'];
if (manifest && corpus.some(row => !supportedKinds.includes(row.expectation?.kind) || !row.origin?.repository)) {
  throw new Error('Every L5X case requires explicit semantic expectations and inspected origin metadata.');
}
const digest = (content: string) => createHash('sha256').update(content).digest('hex');
const testRepo = '/real-corpus-component-test';
const filePath = 'Corpus.L5X';
const waitOptions = { timeout: 10_000, onTimeout: (error: Error) => error };

function capturedPatch(previousPath: string, currentPath: string): string {
  // Run by Vitest inside the development Toolbox. The read-only Git command
  // derives a real A-to-C patch without changing the source corpora or index.
  const patch = spawnSync('git', ['diff', '--no-index', '--no-ext-diff', '--no-textconv', '--no-color', '--', previousPath, currentPath], {
    encoding: 'utf8', timeout: 10_000, maxBuffer: 8 * 1024 * 1024,
  });
  if (patch.status !== 1 || !patch.stdout.startsWith('diff --git ')) {
    throw new Error('The real corpus A-to-C patch could not be established.');
  }
  return patch.stdout;
}

function controller(comparison: DocumentDiff, side: 'old' | 'new') {
  const revision = side === 'old' ? comparison.oldRevision : comparison.newRevision;
  if (revision.state !== 'present') throw new Error('The original exported revision is required.');
  const document = revision.parseResult.data;
  const value = document?.resources.find(resource => resource.kind === 'controller')?.data;
  expect(value !== undefined).toBe(true);
  return { document: document!, value: value! };
}

function assertRoutineOwner(comparison: DocumentDiff, change: RoutineDiff, programName: string,
  routineName: string, paths: SourceExpectation['sourcePaths'], pathKey: string, reverse: boolean) {
  for (const side of ['old', 'new'] as const) {
    const parsed = controller(comparison, side);
    const program = parsed.value.programs.find(program => program.name === programName)!;
    const routine = program.routines.find(routine => routine.name === routineName)!;
    const original = side === 'old' ? change.oldRoutine : change.newRoutine;
    expect(original === routine).toBe(true);
    const stage = (side === 'old') !== reverse ? 'A' : 'C';
    expect(findSourceElement(parsed.document, original!)?.sourcePath).toBe(paths[stage][pathKey]);
  }
}

function assertSemanticChanges(comparison: DocumentDiff, expected: CorpusCase['expectation'], reverse = false): void {
  for (const side of ['old', 'new'] as const) {
    const parsed = controller(comparison, side);
    expect(parsed.value.name === expected.controller).toBe(true);
    const stage = (side === 'old') !== reverse ? 'A' : 'C';
    expect(findSourceElement(parsed.document, parsed.value)?.sourcePath).toBe(expected.sourcePaths[stage].controller);
  }
  switch (expected.kind) {
    case 'temperature-control-history': {
      const main = comparison.typed?.programs.find(program => program.name === expected.program);
      const logic = main?.routineDiffs.find(routine => routine.name === expected.routine)!;
      assertRoutineOwner(comparison, logic, expected.program, expected.routine, expected.sourcePaths, 'routine', reverse);
      const inserted = logic.rungDiffs?.find(rung => rung.kind === (reverse ? 'removed' : 'added')
        && (reverse ? rung.oldRung : rung.newRung)?.number === expected.insertedRung);
      const insertedOriginal = reverse ? inserted?.oldRung : inserted?.newRung;
      expect(insertedOriginal?.raw === expected.insertedSource).toBe(true);
      const currentDocument = controller(comparison, reverse ? 'old' : 'new');
      expect(findSourceElement(currentDocument.document, insertedOriginal!)?.sourcePath).toBe(expected.sourcePaths.C.insertedRung);
      const contact = logic.rungDiffs?.find(rung => rung.oldRung?.number === (reverse ? expected.currentRung : expected.oldRung)
        && rung.newRung?.number === (reverse ? expected.oldRung : expected.currentRung));
      expect(contact?.oldRung?.raw === (reverse ? expected.currentContactSource : expected.oldContactSource)).toBe(true);
      expect(contact?.newRung?.raw === (reverse ? expected.oldContactSource : expected.currentContactSource)).toBe(true);
      for (const side of ['old', 'new'] as const) {
        const parsed = controller(comparison, side), originalRoutine = side === 'old' ? logic.oldRoutine : logic.newRoutine;
        const rung = side === 'old' ? contact?.oldRung : contact?.newRung;
        expect(originalRoutine?.rungs.includes(rung!)).toBe(true);
        const stage = (side === 'old') !== reverse ? 'A' : 'C';
        expect(findSourceElement(parsed.document, rung!)?.sourcePath).toBe(expected.sourcePaths[stage].contactRung);
      }
      const output = main?.routineDiffs.find(routine => routine.name === expected.outputRoutine)!;
      assertRoutineOwner(comparison, output, expected.program, expected.outputRoutine, expected.sourcePaths, 'outputRoutine', reverse);
      const addedBlock = output.fbdDiff?.sheets.flatMap(sheet => sheet.elements).find(element => {
        const original = reverse ? element.oldValue : element.newValue;
        return element.kind === (reverse ? 'removed' : 'added') && original?.kind === 'block'
          && original.id === String(expected.addedElementId) && original.operand === expected.operand;
      });
      const block = reverse ? addedBlock?.oldValue : addedBlock?.newValue;
      expect(block?.kind === 'block' && block.instruction === expected.instruction).toBe(true);
      const originalBody = reverse ? output.oldRoutine?.fbd : output.newRoutine?.fbd;
      expect(originalBody?.sheets.flatMap(sheet => sheet.elements).includes(block!)).toBe(true);
      const sourceBlock = currentDocument.document.sourceElements?.find(element => element.sourcePath === expected.sourcePaths.C.addedBlock);
      expect(sourceBlock?.attributes.ID).toBe(String(expected.addedElementId));
      expect(sourceBlock?.attributes.Operand === expected.operand).toBe(true);
      expect(sourceBlock?.attributes.Type).toBe(expected.instruction);
      const section = comparison.typed?.programs.find(program => program.name === expected.inputProgram);
      const input = section?.routineDiffs.find(routine => routine.name === expected.inputRoutine)!;
      assertRoutineOwner(comparison, input, expected.inputProgram, expected.inputRoutine, expected.sourcePaths, 'inputRoutine', reverse);
      const channel = input.fbdDiff?.sheets.flatMap(sheet => sheet.elements).find(element =>
        element.oldValue?.kind !== 'placeholder' && element.oldValue?.id === String(expected.channelElementId));
      const operand = channel?.propertyChanges.find(change => change.property === 'operand');
      expect(operand?.oldValue === (reverse ? expected.currentChannel : expected.oldChannel)).toBe(true);
      expect(operand?.newValue === (reverse ? expected.oldChannel : expected.currentChannel)).toBe(true);
      break;
    }
    case 'saved-data-history': {
      const tag = comparison.typed?.tags.find(tag => tag.name === expected.tag)!;
      const data = tag.propertyChanges?.find(change => change.property === 'data');
      expect(data?.oldValue === tag.oldTag?.data).toBe(true);
      expect(data?.newValue === tag.newTag?.data).toBe(true);
      for (const side of ['old', 'new'] as const) {
        const parsed = controller(comparison, side), original = side === 'old' ? tag.oldTag : tag.newTag;
        expect(original === parsed.value.tags.find(value => value.name === expected.tag)).toBe(true);
        const stage = (side === 'old') !== reverse ? 'A' : 'C';
        expect(findSourceElement(parsed.document, original!)?.sourcePath).toBe(expected.sourcePaths[stage].tag);
        const value = original?.data?.find(data => data.format === expected.format)?.values
          .find(value => value.kind === 'configuration' && value.elementName === expected.elementName);
        const attributes = value?.kind === 'configuration' ? value.attributes : undefined;
        expect(attributes?.[expected.attribute] === (stage === 'A' ? expected.previous : expected.current)).toBe(true);
        // Exact independently read attributes stay external, including private values.
        expect(JSON.stringify(attributes) === JSON.stringify(stage === 'A' ? expected.oldOriginalAttributes : expected.newOriginalAttributes)).toBe(true);
      }
      break;
    }
    case 'description-only-history': {
      const description = comparison.typed?.controllerInfo.changes.find(change => change.property === 'description');
      expect(description?.oldValue === (reverse ? expected.currentDescription : expected.previousDescription)).toBe(true);
      expect(description?.newValue === (reverse ? expected.previousDescription : expected.currentDescription)).toBe(true);
      expect(digest(expected.previousDescription)).toBe(expected.previousDescriptionSha256);
      expect(digest(expected.currentDescription)).toBe(expected.currentDescriptionSha256);
      expect(comparison.typed?.programs).toHaveLength(0);
      expect(comparison.typed?.tags).toHaveLength(0);
      break;
    }
  }
}

describe.skipIf(!manifest)('opt-in real PLC revision-pair corpus component acceptance', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    clearCachedL5XDiffTabState(`${testRepo}|${filePath}`);
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it('uses installed public modules, declarations, and styles for both required corpora', () => {
    const require = createRequire(import.meta.url);
    const installed = resolve('node_modules/ladder-visualizer');
    expect(lstatSync(installed).isSymbolicLink()).toBe(false);
    expect(realpathSync(require.resolve('ladder-visualizer')).startsWith(realpathSync(installed) + sep + 'dist' + sep)).toBe(true);
    expect(existsSync(resolve(installed, 'dist/index.d.ts'))).toBe(true);
    expect(readFileSync(require.resolve('ladder-visualizer/styles'), 'utf8').length > 0).toBe(true);
    expect(new Set(corpus.map(row => row.origin.repository))).toEqual(new Set(['IOFabrik/AB-samples', 'nikteworks/proj_1-studio5000']));
  });

  it.each(corpus)('retains A-to-C source and semantic ownership for corpus case %#', async row => {
    const [previous, staged, current] = [row.A, row.B, row.C].map(path => readFileSync(path, 'utf8'));
    const originals = [previous, staged, current].map(digest);
    expect(new Set(originals).size).toBe(row.expectation.stageDistinctDigests);
    for (const [index, stage] of (['A', 'B', 'C'] as const).entries()) {
      expect(row[stage]).toBe(row.revisions[stage].path);
      expect(originals[index]).toBe(row.revisions[stage].sha256);
      expect(Buffer.byteLength([previous, staged, current][index])).toBe(row.revisions[stage].sizeBytes);
    }
    const rawDiff = capturedPatch(row.A, row.C);
    vi.mocked(CaptureFileComparison).mockResolvedValue({
      identity: `${originals[0]}:${originals[2]}`,
      oldRevision: { state: 'present', path: filePath, revision: 'captured-head', content: previous, error: '' },
      newRevision: { state: 'present', path: filePath, revision: 'working', content: current, error: '' },
      files: [{ path: filePath, name: filePath, status: 'modified' }],
      fileDiff: { path: filePath, status: 'modified', binary: false, rawDiff, hasError: false, error: '' },
      hasError: false, error: '',
    } as Awaited<ReturnType<typeof CaptureFileComparison>>);
    const request = buildWorkingTreeDiffRequest({ repoPath: testRepo, filePath,
      absoluteFilePath: `${testRepo}/${filePath}`, fileStatus: 'modified' });
    const view = render(<L5XDiffViewer {...request} />);
    await waitFor(() => expect(diffDocuments).toHaveBeenCalledOnce(), waitOptions);
    const [oldInput, newInput] = vi.mocked(diffDocuments).mock.calls[0];
    expect(oldInput.state === 'present' ? digest(oldInput.source) : oldInput.state).toBe(originals[0]);
    expect(newInput.state === 'present' ? digest(newInput.source) : newInput.state).toBe(originals[2]);
    const comparison = vi.mocked(diffDocuments).mock.results[0].value as DocumentDiff;
    expect(comparison.source.status).toBe('different');
    expect(comparison.typed !== undefined).toBe(true);
    assertSemanticChanges(comparison, row.expectation);
    if (row.expectation.kind === 'temperature-control-history') {
      fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
      const { program, routine } = row.expectation;
      const routineLabel = `Program ${program} / ${routine}`;
      const navigation = await screen.findByRole('navigation', { name: 'Changed project entries' }, waitOptions);
      await waitFor(() => expect(within(navigation).queryAllByRole('button', { name: routineLabel }).length).toBeGreaterThan(0), waitOptions);
      // A matched destination may appear beneath both unpaired ancestor contexts.
      // Every visible route must open the same single canonical comparison tab.
      for (const route of within(navigation).getAllByRole('button', { name: routineLabel })) {
        fireEvent.click(route);
        expect(screen.getByRole('region', { name: `${routineLabel} comparison` })).toBeVisible();
        expect(Array.from(view.container.querySelectorAll('[role="tab"]')).filter(tab => tab.getAttribute('title') === routine)).toHaveLength(1);
      }
    }
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    const oldRegion = view.container.querySelector('[aria-label="Previous version original source"]');
    const newRegion = view.container.querySelector('[aria-label="Current version original source"]');
    expect(oldRegion !== null && newRegion !== null).toBe(true);
    await waitFor(() => expect(oldRegion?.querySelector('output')?.textContent).toBe(originals[0]), waitOptions);
    expect(newRegion?.querySelector('output')?.textContent).toBe(originals[2]);
    expect(vi.mocked(CaptureFileComparison).mock.calls.length).toBe(1);
    expect(vi.mocked(DiffWorkingRaw).mock.calls.length).toBe(0);
    expect(vi.mocked(ReadFileAtRevisionLarge).mock.calls.length).toBe(0);
    expect(vi.mocked(ReadTextFile).mock.calls.length).toBe(0);
    expect(vi.mocked(diffDocuments).mock.calls.length).toBe(1);
    view.unmount();
    expect([row.A, row.B, row.C].map(path => digest(readFileSync(path, 'utf8')))).toEqual(originals);
  }, 20_000);

  it.each(corpus)('compares genuine corpus case %# to itself and reverses original owner records', row => {
    const previous = readFileSync(row.A, 'utf8'), current = readFileSync(row.C, 'utf8');
    const self = diffDocuments({ state: 'present', source: previous }, { state: 'present', source: previous });
    expect(self.source.status).toBe('identical');
    expect(self.typed !== undefined).toBe(true);
    expect(self.typed?.controllerInfo.changes).toHaveLength(0);
    for (const values of [self.typed?.programs, self.typed?.tags, self.typed?.tasks, self.typed?.aois, self.typed?.modules, self.typed?.dataTypes]) {
      expect(values).toHaveLength(0);
    }
    const reverse = diffDocuments({ state: 'present', source: current }, { state: 'present', source: previous });
    expect(reverse.source.status).toBe('different');
    expect(reverse.oldRevision.state === 'present' && digest(reverse.oldRevision.source)).toBe(row.revisions.C.sha256);
    expect(reverse.newRevision.state === 'present' && digest(reverse.newRevision.source)).toBe(row.revisions.A.sha256);
    assertSemanticChanges(reverse, row.expectation, true);
  }, 20_000);
});
