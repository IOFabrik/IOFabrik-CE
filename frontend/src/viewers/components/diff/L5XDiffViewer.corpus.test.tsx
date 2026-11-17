import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { diffDocuments, type DocumentDiff } from 'ladder-visualizer';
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

interface ExpectedRoutineChanges {
  program: string; routine: string; insertedRung: number; oldRung: number; currentRung: number;
  insertedSource: string; oldContactPrefix: string; currentContactPrefix: string;
  outputRoutine: string; operand: string; instruction: string;
  inputProgram: string; inputRoutine: string; oldChannel: string; currentChannel: string;
}
interface CorpusCase { Name: string; A: string; B: string; C: string; Expected?: ExpectedRoutineChanges }
const manifest = process.env.IOFABRIK_COMPARISON_CORPUS;
const corpus: CorpusCase[] = manifest ? JSON.parse(readFileSync(manifest, 'utf8')) as CorpusCase[] : [];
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

function assertRoutineChanges(comparison: DocumentDiff, expected: ExpectedRoutineChanges): void {
  const main = comparison.typed?.programs.find(program => program.name === expected.program);
  const logic = main?.routineDiffs.find(routine => routine.name === expected.routine);
  const inserted = logic?.rungDiffs?.find(rung => rung.kind === 'added' && rung.newRung?.number === expected.insertedRung);
  const contact = logic?.rungDiffs?.find(rung => rung.oldRung?.number === expected.oldRung && rung.newRung?.number === expected.currentRung);
  // These expectations come from direct inspection of the original historical
  // exports, rather than another comparison implementation or summary totals.
  expect(inserted?.newRung?.raw === expected.insertedSource).toBe(true);
  expect(contact?.oldRung?.raw.startsWith(expected.oldContactPrefix)).toBe(true);
  expect(contact?.newRung?.raw.startsWith(expected.currentContactPrefix)).toBe(true);
  const output = main?.routineDiffs.find(routine => routine.name === expected.outputRoutine);
  const addedBlock = output?.fbdDiff?.sheets.flatMap(sheet => sheet.elements).find(element =>
    element.kind === 'added' && element.newValue?.kind === 'block' && element.newValue.operand === expected.operand);
  expect(addedBlock?.newValue?.kind === 'block' && addedBlock.newValue.instruction === expected.instruction).toBe(true);
  const section = comparison.typed?.programs.find(program => program.name === expected.inputProgram);
  const input = section?.routineDiffs.find(routine => routine.name === expected.inputRoutine);
  const channel = input?.fbdDiff?.sheets.flatMap(sheet => sheet.elements).flatMap(element => element.propertyChanges)
    .find(change => change.property === 'operand');
  expect(channel?.oldValue === expected.oldChannel).toBe(true);
  expect(channel?.newValue === expected.currentChannel).toBe(true);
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
    expect(corpus.some(row => row.Name.startsWith('proj_1-'))).toBe(true);
    expect(corpus.some(row => row.Name.startsWith('AB-samples-'))).toBe(true);
  });

  it.each(corpus)('retains A-to-C source and semantic ownership for corpus case %#', async row => {
    const [previous, staged, current] = [row.A, row.B, row.C].map(path => readFileSync(path, 'utf8'));
    const originals = [previous, staged, current].map(digest);
    expect(new Set(originals).size).toBe(3);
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
    if (row.Name.startsWith('proj_1-')) {
      if (!row.Expected) throw new Error('The inspected private expectations are required.');
      assertRoutineChanges(comparison, row.Expected);
      const routineLabel = `Program ${row.Expected.program} / ${row.Expected.routine}`;
      await waitFor(() => expect(screen.queryAllByRole('button', { name: routineLabel }).length).toBe(1), waitOptions);
      const routine = screen.queryAllByRole('button', { name: routineLabel });
      expect(routine.length).toBe(1);
      fireEvent.click(routine[0]);
      expect(view.container.querySelector(`[aria-label="${routineLabel} comparison"]`) !== null).toBe(true);
    } else {
      expect(row.Name.startsWith('AB-samples-')).toBe(true);
      const description = comparison.typed?.controllerInfo.changes.find(change => change.property === 'description');
      // Controlled B/C description edits are labeled in the private manifest.
      // The original A is the unchanged real AB export, never the staged text.
      const descriptionNode = new DOMParser().parseFromString(previous, 'text/xml').querySelector('Controller > Description');
      const originalDescription = Array.from(descriptionNode?.childNodes ?? []).find(node => node.nodeType === Node.CDATA_SECTION_NODE)?.nodeValue;
      expect(description?.oldValue === originalDescription).toBe(true);
      expect(description?.newValue === 'Controlled revision C').toBe(true);
      expect(description?.oldValue === 'Controlled revision B').toBe(false);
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
});
