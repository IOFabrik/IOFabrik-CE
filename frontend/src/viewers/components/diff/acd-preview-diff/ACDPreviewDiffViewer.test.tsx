import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExplodedPreviewIndex, ExplodedPreviewRoutineResult, NormalizedRoutineType } from 'ladder-visualizer';
import type { DiffRenderRequest } from '../../../registry/diff-registry';
import { buildCommitDiffRequest } from '../../../registry/diff-request-adapters';
import type { L5XDiffRoutineEntity } from '../l5x-layout-diff/types';
import { ACDPreviewSnapshot, ACDPreviewStatus } from '../../../../../bindings/iofabrik/services/models';

const mocks = vi.hoisted(() => ({
  git: vi.fn(), working: vi.fn(), file: vi.fn(), header: vi.fn(), metadata: vi.fn(), schema: vi.fn(), declarationSchema: vi.fn(),
  gitRevision: vi.fn(), workingRevision: vi.fn(), release: vi.fn(), index: vi.fn(), load: vi.fn(), compare: vi.fn(), inspector: vi.fn(),
  generate: vi.fn(), sdk: false, busy: false, zeroChanges: false,
  events: new Set<(event: { data: { path: string; eventType?: string } }) => void>(),
}));
const cancellable = <T,>(promise: Promise<T>) => Object.assign(promise, { cancelOn: () => promise });

vi.mock('../../../../../bindings/iofabrik/services/filesystemservice', () => ({
  ReadGitACDPreview: (...args: unknown[]) => mocks.git(...args),
  ReadWorkingCopyACDPreview: (...args: unknown[]) => mocks.working(...args),
  ReadWorkingCopyACDPreviewFile: (...args: unknown[]) => cancellable(mocks.file(...args)),
  ReadWorkingCopyACDPreviewXMLHeader: (...args: unknown[]) => cancellable(mocks.header(...args)),
  ReadWorkingCopyACDPreviewXMLMetadata: (...args: unknown[]) => cancellable(mocks.metadata(...args)),
  ReadWorkingCopyACDPreviewXMLSchema: (...args: unknown[]) => cancellable(mocks.schema(...args)),
  ReadWorkingCopyACDPreviewXMLDeclarationSchema: (...args: unknown[]) => cancellable(mocks.declarationSchema(...args)),
  GetGitACDPreviewRevision: (...args: unknown[]) => cancellable(mocks.gitRevision(...args)),
  GetWorkingCopyACDPreviewRevision: (...args: unknown[]) => cancellable(mocks.workingRevision(...args)),
  ReleaseWorkingCopyACDPreview: (...args: unknown[]) => mocks.release(...args),
  OpenFile: vi.fn(),
}));
vi.mock('../../../../context', () => ({ useRepo: () => ({
  repoPath: 'C:\\Project', ldsdkEnabled: mocks.sdk, operationInProgress: mocks.busy, generatePreview: mocks.generate, previewNotification: null,
}) }));
vi.mock('../../../../context/LayoutContext', () => ({ useLayout: () => ({ developerModeEnabled: false, theme: 'dark' }) }));
vi.mock('../../../../shared/runtime/events', () => ({ onEvent: (_name: string, callback: (event: { data: { path: string; eventType?: string } }) => void) => {
  mocks.events.add(callback); return () => mocks.events.delete(callback);
} }));
vi.mock('../../text/CodeMirrorTextViewer', () => ({ default: ({ content }: { content: string }) => <pre data-testid="captured-original">{content}</pre> }));
vi.mock('../../file/l5x/L5XRoutineViewer', () => ({ L5XRoutineViewer: ({ routine }: { routine: { name: string } }) => <p>Captured routine {routine.name}</p> }));
vi.mock('../l5x-layout-diff/RoutineDiffInspector', () => ({ RoutineDiffInspector: ({ entity }: { entity: L5XDiffRoutineEntity }) => {
  mocks.inspector(entity); return <div role="region" aria-label="Supported routine changes">{entity.routineDiff.summary?.rungsModified ?? 0} modified rung</div>;
} }));
vi.mock('ladder-visualizer', async importOriginal => ({
  ...await importOriginal<typeof import('ladder-visualizer')>(),
  indexExplodedPreview: (...args: unknown[]) => mocks.index(...args),
  loadExplodedPreviewRoutine: (...args: unknown[]) => mocks.load(...args),
  compareExplodedPreviewRoutines: (...args: unknown[]) => mocks.compare(...args),
}));

import { createEmptyInstructionRegistry, type VerifiedExplodedPreviewSource } from 'ladder-visualizer';
import ACDPreviewDiffViewer from './ACDPreviewDiffViewer';

const root = 'RSLogix5000Content';
const skeleton = `${root}/${root}.xml`;
const logic = `${root}/Programs/P/Routines/Logic.xml`;
const other = `${root}/Programs/P/Routines/Other.xml`;
const tag = `${root}/Tags/Large.xml`;
const bodies = new Map<string, Map<string, string>>();
const indexes = new Map<string, ExplodedPreviewIndex>();
const results = new Map<string, ExplodedPreviewRoutineResult>();
const request: DiffRenderRequest = {
  textDiffSource: { kind: 'working' }, repoPath: 'C:\\Project', filePath: 'Controls/Fixture.ACD', binary: true,
  oldSide: { kind: 'ref', ref: 'HEAD', path: 'Controls/Fixture.ACD' },
  newSide: { kind: 'working', path: 'Controls/Fixture.ACD', absolutePath: 'C:\\Project\\Controls\\Fixture.ACD' },
};

function fixture(id: string, { status = ACDPreviewStatus.ACDPreviewVerified, content = id, type = 'RLL' as NormalizedRoutineType } = {}) {
  const files = new Map([
    [skeleton, '<RSLogix5000Content><Controller Name="Fixture"/></RSLogix5000Content>'],
    [logic, `<Routine Name="Logic" Type="${type}">${content}</Routine>\r\n`],
    [other, '<Routine Name="Other" Type="RLL"/>'],
    [tag, '<Tag Name="Large"><Data>unrelated values</Data></Tag>'],
    ['manifest.json', '{"generator":"fixture"}'],
  ]);
  bodies.set(id, files);
  const routine = { id: logic, sourcePath: logic, name: 'Logic', type };
  indexes.set(id, {
    available: true, controllerName: id, tasks: [], declarations: [], diagnostics: [], aois: [], unscheduledPrograms: [],
    programs: [{ kind: 'program', name: 'P', sourcePath: `${root}/Programs/P/P.xml`, routines: [routine,
      { id: other, sourcePath: other, name: 'Other', type: 'RLL' }] }],
  });
  results.set(id, { routine: type === 'ST' ? { name: 'Logic', type, stContent: [{ number: 0, text: content }], rungs: [] }
    : { name: 'Logic', type, rungs: [{ number: 0, raw: content, elements: [], instructions: [] }] },
    instructionContext: type === 'ST' ? undefined : { instructionRegistry: createEmptyInstructionRegistry() }, sourcePath: logic, diagnostics: [], references: [] });
  return new ACDPreviewSnapshot({ status, snapshotId: id, revision: id.startsWith('git') ? `tree-${id}` : `revision-${id}`,
    sourcePath: 'Controls/Fixture.ACD', sourceSha256: `acd-${id}`, sourceSizeBytes: 50,
    files: [...files].map(([path, text]) => ({ path, size: Buffer.byteLength(text), sha256: `${path}:${text}` })),
  });
}

function replaceOriginal(snapshot: ACDPreviewSnapshot, path: string, text: string) {
  bodies.get(snapshot.snapshotId)!.set(path, text);
  const file = snapshot.files.find(file => file.path === path);
  if (file) { file.size = Buffer.byteLength(text); file.sha256 = `${path}:${text}`; }
  else snapshot.files.push({ path, size: Buffer.byteLength(text), sha256: `${path}:${text}` });
}

function defer<T>() {
  let resolve!: (result: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

async function expandProgram() {
  if (!screen.queryByRole('button', { name: 'Program P / Logic' })) fireEvent.click(await screen.findByRole('button', { name: 'Expand P' }));
}

async function selectRoutine() {
  await expandProgram();
  fireEvent.click(await screen.findByRole('button', { name: 'Program P / Logic' }));
}

describe('automatic ACD preview comparison', () => {
  beforeEach(() => {
    vi.resetAllMocks(); bodies.clear(); indexes.clear(); results.clear(); mocks.events.clear();
    mocks.sdk = false; mocks.busy = false; mocks.zeroChanges = false;
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    mocks.release.mockResolvedValue(undefined);
    mocks.git.mockResolvedValue(fixture('git-1'));
    mocks.working.mockResolvedValue(fixture('working-1'));
    mocks.gitRevision.mockResolvedValue('tree-git-1');
    mocks.workingRevision.mockResolvedValue('revision-working-1');
    mocks.file.mockImplementation(async (_project: string, _acd: string, id: string, path: string, offset: number, length: number) => {
      const text = bodies.get(id)?.get(path);
      if (text === undefined) throw new Error('Unknown captured file');
      return Buffer.from(text).subarray(offset, offset + length).toString('base64');
    });
    mocks.header.mockImplementation(async (_project: string, _acd: string, id: string) => Buffer.from(id).toString('base64'));
    mocks.index.mockImplementation(async (source: VerifiedExplodedPreviewSource) => {
      const id = new TextDecoder().decode(await source.readXmlHeader!(skeleton, 16384));
      return indexes.get(id);
    });
    mocks.load.mockImplementation(async (source: VerifiedExplodedPreviewSource, index: ExplodedPreviewIndex, id: string) => {
      const file = source.entries.find(file => file.path === id)!;
      await source.readBytes(id, { offset: 0, length: file.sizeBytes });
      return results.get(index.controllerName!);
    });
    mocks.compare.mockImplementation((previous: { kind: string; result?: ExplodedPreviewRoutineResult }, current: { kind: string; result?: ExplodedPreviewRoutineResult }) => ({
      available: !!(previous.result?.routine && current.result?.routine), previous, current,
      diagnostics: [], coverage: { previous: 'available', current: 'available' },
      routineDiffs: mocks.zeroChanges ? [] : [{ name: 'Logic', kind: 'modified', routineType: current.result?.routine?.type,
        oldRoutine: previous.result?.routine, newRoutine: current.result?.routine, summary: { rungsAdded: 0, rungsRemoved: 0, rungsModified: 1 } }],
    }));
  });

  afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it.each(['MISSING_PREVIEW_OWNER_DESCRIPTOR', 'UNREADABLE_PREVIEW_ROUTINE_METADATA'])(
    'does not infer routine absence from a partial index with %s', async code => {
      const index = indexes.get('git-1')!;
      indexes.set('git-1', { ...index, programs: [], diagnostics: [{ code, path: logic, message: 'Selected owner metadata is unavailable.' }] });
      render(<ACDPreviewDiffViewer {...request} />);
      await selectRoutine();
      await waitFor(() => expect(mocks.compare).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'unavailable' }), expect.objectContaining({ kind: 'loaded' }),
      ));
      expect(await screen.findByText('Captured routine Logic')).toBeVisible();
      expect(screen.queryByRole('region', { name: 'Supported routine changes' })).not.toBeInTheDocument();
    },
  );

  it('automatically compares every routine, preserves side contexts and opens exact captured originals', async () => {
    render(<ACDPreviewDiffViewer {...request} />);
    await expandProgram();
    await screen.findByRole('button', { name: 'Program P / Logic' });
    await waitFor(() => expect(mocks.load).toHaveBeenCalledTimes(4));
    expect(mocks.compare).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/2 of 2 routines inspected/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Open in Default App' })).toBeVisible();
    await selectRoutine();
    expect(await screen.findByRole('region', { name: 'Supported routine changes' })).toHaveTextContent('1 modified rung');
    const entity = mocks.inspector.mock.calls[mocks.inspector.mock.calls.length - 1][0] as L5XDiffRoutineEntity;
    expect(entity.oldInstructionContext).toBe(results.get('git-1')!.instructionContext);
    expect(entity.newInstructionContext).toBe(results.get('working-1')!.instructionContext);
    expect(mocks.file.mock.calls.every(call => call[3] === logic || call[3] === other)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(await within(screen.getByRole('region', { name: 'Previous version original' })).findByTestId('captured-original'))
      .toHaveTextContent('git-1');
    expect(await within(screen.getByRole('region', { name: 'Current version original' })).findByTestId('captured-original'))
      .toHaveTextContent('working-1');
    expect(screen.getByRole('button', { name: 'Original text' })).toHaveAttribute('aria-pressed', 'true');
    expect(mocks.file.mock.calls.some(call => call[3] === tag)).toBe(false);
  });

  it.each([ACDPreviewStatus.ACDPreviewInvalid, ACDPreviewStatus.ACDPreviewStale, ACDPreviewStatus.ACDPreviewUnsafe, ACDPreviewStatus.ACDPreviewUntrusted])(
    'blocks every paired diff for %s but leaves healthy browsing and individual originals available', async status => {
      mocks.git.mockResolvedValue(fixture('git-invalid', { status }));
      render(<ACDPreviewDiffViewer {...request} />);
      expect(await screen.findByText('Cannot show diff as code integrity cannot be verified.')).toBeVisible();
      await selectRoutine();
      expect(await screen.findByText('Captured routine Logic')).toBeVisible();
      expect(screen.getByRole('region', { name: 'Previous routine' })).toBeVisible();
      expect(screen.getByRole('region', { name: 'Current verified routine' })).toBeVisible();
      expect(screen.queryByRole('region', { name: 'Previous verified routine' })).not.toBeInTheDocument();
      expect(mocks.compare).not.toHaveBeenCalled();
      expect(mocks.inspector).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
      expect(screen.queryByRole('button', { name: 'Text diff' })).not.toBeInTheDocument();
      expect(await screen.findAllByTestId('captured-original')).toHaveLength(2);
      expect(screen.getByText('Unverified original')).toBeVisible();
      expect(mocks.index).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps unavailable evidence distinct and does not invent selected or project-wide additions', async () => {
    mocks.git.mockResolvedValue(new ACDPreviewSnapshot({ status: ACDPreviewStatus.ACDPreviewUnavailable }));
    render(<ACDPreviewDiffViewer {...request} />);
    await selectRoutine();
    expect(await screen.findByText('Captured routine Logic')).toBeVisible();
    expect(mocks.compare).not.toHaveBeenCalled();
    expect(screen.queryByText(/routine added/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(screen.queryByRole('button', { name: 'Text diff' })).not.toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Previous version original' })).getByText(/saved ACD or preview files are unavailable offline/i)).toBeVisible();
  });

  it('keeps Raw text comparison available when verified snapshots cannot be parsed', async () => {
    mocks.index.mockRejectedValue(new Error('metadata cannot parse'));
    render(<ACDPreviewDiffViewer {...request} />);
    expect(await screen.findByText(/preview metadata could not be read/i)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(await screen.findAllByTestId('captured-original')).toHaveLength(2);
    expect(await screen.findByRole('button', { name: 'Text diff' })).toBeEnabled();
    expect(mocks.compare).not.toHaveBeenCalled();
  });

  it('uses explicit selected-routine absence only within a verified usable index', async () => {
    const snapshot = fixture('working-1');
    snapshot.files = snapshot.files.filter(file => file.path !== logic);
    bodies.get('working-1')!.delete(logic);
    mocks.working.mockResolvedValue(snapshot);
    const current = indexes.get('working-1')!;
    indexes.set('working-1', { ...current, programs: current.programs.map(owner => ({ ...owner,
      routines: owner.routines.filter(routine => routine.name !== 'Logic'),
    })) });
    render(<ACDPreviewDiffViewer {...request} />);
    await selectRoutine();
    await waitFor(() => expect(mocks.compare).toHaveBeenCalled());
    expect(mocks.compare.mock.calls[0][0]).toEqual({ kind: 'loaded', result: results.get('git-1') });
    expect(mocks.compare.mock.calls[0][1]).toEqual({ kind: 'absent' });
    await waitFor(() => expect(mocks.load).toHaveBeenCalledTimes(3));
  });

  it('does not substitute the other revision context when a present routine has no context', async () => {
    results.set('git-1', { ...results.get('git-1')!, instructionContext: undefined });
    render(<ACDPreviewDiffViewer {...request} />);
    await selectRoutine();
    expect(await screen.findByText('Captured routine Logic')).toBeVisible();
    expect(screen.getByText(/This version's instruction context is unavailable/)).toBeVisible();
    expect(mocks.compare).not.toHaveBeenCalled();
    expect(mocks.inspector).not.toHaveBeenCalled();
  });

  it('compares ST results that have source text and no ladder instruction context', async () => {
    mocks.git.mockResolvedValue(fixture('git-1', { type: 'ST', content: 'Output := Input;' }));
    mocks.working.mockResolvedValue(fixture('working-1', { type: 'ST', content: 'Output := OtherInput;' }));
    render(<ACDPreviewDiffViewer {...request} />);
    await selectRoutine();
    await waitFor(() => expect(mocks.compare).toHaveBeenCalled());
    expect(await screen.findByRole('region', { name: 'Supported routine changes' })).toBeVisible();
    expect(mocks.compare.mock.calls[0][0].result.instructionContext).toBeUndefined();
    expect(mocks.compare.mock.calls[0][1].result.instructionContext).toBeUndefined();
    expect(mocks.compare.mock.calls[0][0].result.routine.stContent).toEqual([{ number: 0, text: 'Output := Input;' }]);
  });

  it('wires the installed public ST loader and comparator without transferring unrelated bodies', async () => {
    const library = await vi.importActual<typeof import('ladder-visualizer')>('ladder-visualizer');
    mocks.load.mockImplementation(library.loadExplodedPreviewRoutine);
    mocks.compare.mockImplementation(library.compareExplodedPreviewRoutines);
    const previous = fixture('git-1', { type: 'ST', content: '' }), current = fixture('working-1', { type: 'ST', content: '' });
    const st = logic.replace(/\.xml$/, '.st');
    for (const snapshot of [previous, current]) {
      replaceOriginal(snapshot, logic, '<Routine Name="Logic" Type="ST"/>');
      replaceOriginal(snapshot, st, snapshot === previous ? 'Output := Input;\r\n' : 'Output := OtherInput;\r\n');
      const index = indexes.get(snapshot.snapshotId)!;
      indexes.set(snapshot.snapshotId, { ...index, programs: index.programs.map(owner => ({ ...owner, routines: owner.routines.map(routine => routine.name === 'Logic'
        ? { ...routine, structuredTextPath: st } : routine) })) });
    }
    mocks.git.mockResolvedValue(previous); mocks.working.mockResolvedValue(current);
    render(<ACDPreviewDiffViewer {...request} />);
    await selectRoutine();
    expect(await screen.findByRole('region', { name: 'Supported routine changes' })).toBeVisible();
    const entity = mocks.inspector.mock.calls[mocks.inspector.mock.calls.length - 1][0] as L5XDiffRoutineEntity;
    expect(entity.oldRoutine?.stContent?.[0].text).toBe('Output := Input;');
    expect(entity.newRoutine?.stContent?.[0].text).toBe('Output := OtherInput;');
    expect(mocks.compare.mock.calls[0][0].result.instructionContext).toBeUndefined();
    expect(mocks.file.mock.calls.every(call => call[3] === logic || call[3] === st || call[3] === other)).toBe(true);
  });

  it('wires one contact change through the installed public RLL loader and comparator', async () => {
    const library = await vi.importActual<typeof import('ladder-visualizer')>('ladder-visualizer');
    mocks.load.mockImplementation(library.loadExplodedPreviewRoutine);
    mocks.compare.mockImplementation(library.compareExplodedPreviewRoutines);
    const previous = fixture('git-1'), current = fixture('working-1');
    for (const snapshot of [previous, current]) replaceOriginal(snapshot, logic,
      `<Routine Name="Logic" Type="RLL"><RLLContent><Rung Number="0" Type="N"><Text><![CDATA[${snapshot === previous ? 'XIC' : 'XIO'}(Input)OTE(Output);]]></Text></Rung></RLLContent></Routine>`);
    mocks.git.mockResolvedValue(previous); mocks.working.mockResolvedValue(current);
    render(<ACDPreviewDiffViewer {...request} />);
    await selectRoutine();
    expect(await screen.findByRole('region', { name: 'Supported routine changes' })).toHaveTextContent('1 modified rung');
    const entity = mocks.inspector.mock.calls[mocks.inspector.mock.calls.length - 1][0] as L5XDiffRoutineEntity;
    expect(entity.oldInstructionContext).toBe(mocks.compare.mock.calls[0][0].result.instructionContext);
    expect(entity.newInstructionContext).toBe(mocks.compare.mock.calls[0][1].result.instructionContext);
    expect(mocks.file.mock.calls.every(call => call[3] === logic || call[3] === other)).toBe(true);
  });

  it('keeps a routine unavailable when its owner name comes only from a physical filename', async () => {
    const library = await vi.importActual<typeof import('ladder-visualizer')>('ladder-visualizer');
    mocks.load.mockImplementation(library.loadExplodedPreviewRoutine);
    mocks.compare.mockImplementation(library.compareExplodedPreviewRoutines);
    const previous = fixture('git-1'), current = fixture('working-1');
    for (const snapshot of [previous, current]) replaceOriginal(snapshot, logic,
      `<Routine Name="Logic" Type="RLL"><RLLContent><Rung Number="0" Type="N"><Text><![CDATA[${snapshot === previous ? 'XIC' : 'XIO'}(Input)OTE(Output);]]></Text></Rung></RLLContent></Routine>`);
    const index = indexes.get('git-1')!;
    indexes.set('git-1', { ...index, programs: index.programs.map(owner => ({ ...owner, nameAvailable: false })) });
    mocks.git.mockResolvedValue(previous); mocks.working.mockResolvedValue(current);
    render(<ACDPreviewDiffViewer {...request} />);
    await selectRoutine();
    expect(await screen.findByText(/Selected routine comparison is unavailable/)).toBeVisible();
    expect(await screen.findByText('Captured routine Logic')).toBeVisible();
    expect(mocks.inspector).not.toHaveBeenCalled();
    expect(mocks.file.mock.calls.every(call => call[2] !== 'git-1')).toBe(true);
  });

  it('opens changed original source for zero supported changes without declaring the project unchanged', async () => {
    mocks.zeroChanges = true;
    render(<ACDPreviewDiffViewer {...request} />);
    await selectRoutine();
    expect(await screen.findByText(/0 supported changes\. Source changed/)).toBeVisible();
    expect(await screen.findAllByTestId('captured-original')).toHaveLength(2);
    expect(screen.getByText(/Current ACD coverage only/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Program P / Logic' })).toHaveTextContent('Source changed');
    expect(screen.queryByText(/project is unchanged/i)).not.toBeInTheDocument();
  });

  it('reports line-ending-only differences and preserves the captured BOM and final newline in originals', async () => {
    const previous = fixture('git-1'), current = fixture('working-1');
    replaceOriginal(previous, logic, '\ufeff<Routine Name="Logic"/>\n');
    replaceOriginal(current, logic, '\ufeff<Routine Name="Logic"/>\r\n');
    mocks.git.mockResolvedValue(previous); mocks.working.mockResolvedValue(current);
    render(<ACDPreviewDiffViewer {...request} />);
    await selectRoutine();
    await screen.findByRole('region', { name: 'Supported routine changes' });
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    const originals = await screen.findAllByTestId('captured-original');
    expect(originals[0].textContent).toBe('\ufeff<Routine Name="Logic"/>\n');
    expect(originals[1].textContent).toBe('\ufeff<Routine Name="Logic"/>\r\n');
    fireEvent.click(screen.getByRole('button', { name: 'Text diff' }));
    expect(screen.getByText(/Line endings or the final newline differ/)).toBeVisible();
  });

  it('opens the selected ST sidecar while automatically comparing other routines', async () => {
    const previous = fixture('git-1', { type: 'ST' }), current = fixture('working-1', { type: 'ST' });
    const st = logic.replace(/\.xml$/, '.st');
    for (const snapshot of [previous, current]) {
      replaceOriginal(snapshot, st, `// ${snapshot.snapshotId}\r\nOutput := Input;\r\n`);
      const index = indexes.get(snapshot.snapshotId)!;
      indexes.set(snapshot.snapshotId, { ...index, programs: index.programs.map(owner => ({ ...owner, routines: owner.routines.map(routine => routine.name === 'Logic'
        ? { ...routine, structuredTextPath: st } : routine) })) });
    }
    mocks.git.mockResolvedValue(previous); mocks.working.mockResolvedValue(current);
    render(<ACDPreviewDiffViewer {...request} />);
    await selectRoutine();
    await screen.findByRole('region', { name: 'Supported routine changes' });
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Original source' }), { target: { value: st } });
    const originals = await screen.findAllByTestId('captured-original');
    expect(originals[0].textContent).toBe('// git-1\r\nOutput := Input;\r\n');
    expect(originals[1].textContent).toBe('// working-1\r\nOutput := Input;\r\n');
    expect(mocks.file.mock.calls.some(call => call[3] === tag)).toBe(false);
  });

  it('opens the changed sidecar for source-only ST changes when the routine XML is identical', async () => {
    mocks.zeroChanges = true;
    const previous = fixture('git-1', { type: 'ST', content: 'same' }), current = fixture('working-1', { type: 'ST', content: 'same' });
    const st = logic.replace(/\.xml$/, '.st');
    for (const snapshot of [previous, current]) {
      replaceOriginal(snapshot, st, snapshot === previous ? 'Output := Input;\r\n' : 'Output := Input;\n');
      const index = indexes.get(snapshot.snapshotId)!;
      indexes.set(snapshot.snapshotId, { ...index, programs: index.programs.map(owner => ({ ...owner, routines: owner.routines.map(routine => routine.name === 'Logic'
        ? { ...routine, structuredTextPath: st } : routine) })) });
    }
    mocks.git.mockResolvedValue(previous); mocks.working.mockResolvedValue(current);
    render(<ACDPreviewDiffViewer {...request} />);
    await selectRoutine();
    expect(await screen.findByText(/0 supported changes\. Source changed/)).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'Original source' })).toHaveValue(st);
    const originals = await screen.findAllByTestId('captured-original');
    expect(originals[0].textContent).toBe('Output := Input;\r\n');
    expect(originals[1].textContent).toBe('Output := Input;\n');
  });

  it('stops a changed capture and retries transient failures only after explicit Refresh', async () => {
    mocks.working.mockResolvedValueOnce(fixture('working-race', { status: ACDPreviewStatus.ACDPreviewChanged }))
      .mockResolvedValueOnce(fixture('working-busy', { status: ACDPreviewStatus.ACDPreviewBusy }))
      .mockResolvedValue(fixture('working-1'));
    render(<ACDPreviewDiffViewer {...request} />);
    expect((await screen.findAllByText(/changed while being read/)).length).toBeGreaterThan(0);
    expect(mocks.working).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await expandProgram();
    await screen.findByRole('button', { name: 'Program P / Logic' });
    expect(mocks.working).toHaveBeenCalledTimes(3);
    expect(mocks.release).toHaveBeenCalledWith('C:\\Project', 'Controls/Fixture.ACD', 'working-race');
    expect(mocks.release).toHaveBeenCalledWith('C:\\Project', 'Controls/Fixture.ACD', 'working-busy');
  });

  it('stops for saved-version changes, hides paired output and waits for explicit Refresh', async () => {
    const view = render(<ACDPreviewDiffViewer {...request} />);
    await selectRoutine();
    expect(await screen.findByRole('region', { name: 'Supported routine changes' })).toBeVisible();
    mocks.gitRevision.mockResolvedValue('tree-git-2');
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Supported routine changes' })).not.toBeInTheDocument(), { timeout: 3000 });
    expect(screen.queryByRole('region', { name: 'Supported routine changes' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Program P / Logic' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Program P / Logic' })).not.toHaveTextContent('Modified');
    expect(mocks.git).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(screen.queryByRole('button', { name: 'Text diff' })).not.toBeInTheDocument();
    expect(screen.getAllByText(/saved version changed/).length).toBeGreaterThan(0);
    mocks.git.mockResolvedValue(fixture('git-2'));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    await selectRoutine();
    expect(await screen.findByRole('region', { name: 'Supported routine changes' })).toBeVisible();
    expect(mocks.file.mock.calls.some(call => call[2] === 'git-2' && call[3] === logic)).toBe(true);
    view.unmount();
    expect(mocks.release).toHaveBeenCalledWith('C:\\Project', 'Controls/Fixture.ACD', 'git-1');
    expect(mocks.release).toHaveBeenCalledWith('C:\\Project', 'Controls/Fixture.ACD', 'git-2');
  });

  it('does not repeatedly retry an unchanged integrity failure', async () => {
    vi.useFakeTimers();
    mocks.git.mockResolvedValue(fixture('git-1', { status: ACDPreviewStatus.ACDPreviewInvalid }));
    render(<ACDPreviewDiffViewer {...request} />);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(mocks.git).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled();
  });

  it('requires Refresh when an initially unavailable saved version becomes available', async () => {
    vi.useFakeTimers();
    mocks.git.mockResolvedValueOnce(new ACDPreviewSnapshot({ status: ACDPreviewStatus.ACDPreviewUnavailable }));
    render(<ACDPreviewDiffViewer {...request} />);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(mocks.git).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(mocks.git).toHaveBeenCalledTimes(1);
    expect(screen.getAllByText(/saved version changed/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    expect(mocks.git).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/saved ACD or preview files are unavailable offline/i)).not.toBeInTheDocument();
  });

  it('does not retry an unchanged unavailable HEAD with an empty revision', async () => {
    vi.useFakeTimers();
    mocks.git.mockResolvedValue(new ACDPreviewSnapshot({ status: ACDPreviewStatus.ACDPreviewUnavailable }));
    mocks.gitRevision.mockResolvedValue('unavailable');
    render(<ACDPreviewDiffViewer {...request} />);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(mocks.git).toHaveBeenCalledTimes(1);
  });

  it('discards superseded captures and releases a Git capture arriving after unmount', async () => {
    const late = defer<ACDPreviewSnapshot>();
    mocks.git.mockReturnValueOnce(late.promise);
    const view = render(<ACDPreviewDiffViewer {...request} />);
    await act(async () => { await Promise.resolve(); });
    view.unmount();
    await act(async () => late.resolve(fixture('git-late')));
    expect(mocks.release).toHaveBeenCalledWith('C:\\Project', 'Controls/Fixture.ACD', 'git-late');
    expect(mocks.release).toHaveBeenCalledWith('C:\\Project', 'Controls/Fixture.ACD', 'working-1');
  });

  it('stops immediately when a captured preview path changes without recapturing', async () => {
    render(<ACDPreviewDiffViewer {...request} />);
    await selectRoutine();
    await screen.findByRole('region', { name: 'Supported routine changes' });
    const late = defer<ACDPreviewSnapshot>(); mocks.working.mockReturnValueOnce(late.promise);
    act(() => mocks.events.forEach(callback => callback({ data: { path: 'C:\\Project\\Controls\\Fixture.preview\\RSLogix5000Content\\Routine.xml' } })));
    expect(screen.queryByRole('region', { name: 'Supported routine changes' })).not.toBeInTheDocument();
    expect(screen.getAllByText(/ACD preview changed/).length).toBeGreaterThan(0);
    expect(mocks.working).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await act(async () => late.resolve(fixture('working-2')));
    expect(await screen.findByRole('region', { name: 'Supported routine changes' })).toBeVisible();
  });

  it('uses each renamed source path and generates only on the explicit working-side action', async () => {
    mocks.sdk = true;
    render(<ACDPreviewDiffViewer {...request} oldSide={{ kind: 'ref', ref: 'HEAD', path: 'Controls/Old.ACD' }}
      newSide={{ kind: 'working', path: 'Controls/New.ACD', absolutePath: 'C:\\Project\\Controls\\New.ACD' }} />);
    await selectRoutine();
    await screen.findByRole('region', { name: 'Supported routine changes' });
    expect(mocks.git).toHaveBeenCalledWith('C:\\Project', 'Controls/Old.ACD', 'HEAD');
    expect(mocks.working).toHaveBeenCalledWith('C:\\Project', 'Controls/New.ACD');
    expect(mocks.file.mock.calls.some(call => call[1] === 'Controls/Old.ACD' && call[2] === 'git-1')).toBe(true);
    expect(mocks.generate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Generate preview' }));
    expect(mocks.generate).toHaveBeenCalledWith('C:\\Project\\Controls\\New.ACD');
  });

  it('compares renamed History ACD captures, hides disk actions and keeps captures unchanged when disk or refs move', async () => {
    mocks.sdk = true;
    const library = await vi.importActual<typeof import('ladder-visualizer')>('ladder-visualizer');
    mocks.load.mockImplementation(library.loadExplodedPreviewRoutine);
    mocks.compare.mockImplementation(library.compareExplodedPreviewRoutines);
    const previous = fixture('git-parent'), current = fixture('git-selected');
    for (const snapshot of [previous, current]) replaceOriginal(snapshot, logic,
      `<Routine Name="Logic" Type="RLL"><Description><![CDATA[${snapshot.snapshotId}]]></Description><RLLContent><Rung Number="0" Type="N"><Text><![CDATA[${snapshot === previous ? 'XIC' : 'XIO'}(Input)OTE(Output);]]></Text></Rung></RLLContent></Routine>`);
    mocks.git.mockImplementation(async (_project: string, _path: string, revision: string) => revision === 'first-parent-oid' ? previous : current);
    render(<ACDPreviewDiffViewer {...buildCommitDiffRequest({ repoPath: 'C:\\Project', filePath: 'New/Plant.ACD', oldPath: 'Old/Plant.ACD',
      fileStatus: 'renamed', commitHash: 'selected-oid', parentHash: 'first-parent-oid' })} />);
    await selectRoutine();
    expect(await screen.findByRole('region', { name: 'Supported routine changes' })).toHaveTextContent('1 modified rung');
    expect(mocks.git.mock.calls).toEqual([['C:\\Project', 'Old/Plant.ACD', 'first-parent-oid'], ['C:\\Project', 'New/Plant.ACD', 'selected-oid']]);
    expect(mocks.working).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Open in Default App' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Generate preview' })).not.toBeInTheDocument();
    expect(mocks.events.size).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    const originals = await screen.findAllByTestId('captured-original');
    expect(originals[0]).toHaveTextContent('git-parent');
    expect(originals[1]).toHaveTextContent('git-selected');
    vi.useFakeTimers();
    mocks.gitRevision.mockResolvedValue('moved-ref'); mocks.workingRevision.mockResolvedValue('edited-disk');
    act(() => mocks.events.forEach(callback => callback({ data: { path: 'C:\\Project\\New\\Plant.ACD' } })));
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(mocks.git).toHaveBeenCalledTimes(2);
    expect(mocks.gitRevision).not.toHaveBeenCalled();
    expect(mocks.workingRevision).not.toHaveBeenCalled();
  });

  it('shows a root snapshot without a parent rather than creating a project-wide addition list', async () => {
    mocks.git.mockResolvedValue(fixture('git-root'));
    render(<ACDPreviewDiffViewer {...buildCommitDiffRequest({ repoPath: 'C:\\Project', filePath: 'Root.ACD',
      commitHash: 'root-oid', parentHash: null, fileStatus: 'added' })} />);
    await selectRoutine();
    expect(await screen.findByText('Captured routine Logic')).toBeVisible();
    expect(screen.getByText('This snapshot has no parent.')).toBeVisible();
    expect(mocks.git.mock.calls).toEqual([['C:\\Project', 'Root.ACD', 'root-oid']]);
    expect(mocks.compare).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Raw' }));
    expect(screen.queryByRole('button', { name: 'Text diff' })).not.toBeInTheDocument();
  });

  it('keeps an unavailable parent distinct from a root even when the History row says added', async () => {
    mocks.git.mockImplementation(async (_project: string, _path: string, revision: string) => revision === 'unavailable-parent-oid'
      ? new ACDPreviewSnapshot({ status: ACDPreviewStatus.ACDPreviewUnavailable }) : fixture('git-selected'));
    render(<ACDPreviewDiffViewer {...buildCommitDiffRequest({ repoPath: 'C:\\Project', filePath: 'Plant.ACD',
      commitHash: 'selected-oid', parentHash: 'unavailable-parent-oid', fileStatus: 'added' })} />);
    await selectRoutine();
    expect(await screen.findByText('Captured routine Logic')).toBeVisible();
    expect(screen.getByText(/saved ACD or preview files are unavailable offline/i)).toBeVisible();
    expect(screen.queryByText('This snapshot has no parent.')).not.toBeInTheDocument();
    expect(mocks.git).toHaveBeenCalledWith('C:\\Project', 'Plant.ACD', 'unavailable-parent-oid');
    expect(mocks.compare).not.toHaveBeenCalled();
  });

  it('releases superseded History captures, including a parent capture arriving late', async () => {
    const late = defer<ACDPreviewSnapshot>();
    mocks.git.mockImplementation(async (_project: string, _path: string, revision: string) => revision === 'old-parent-oid' ? late.promise
      : fixture(revision === 'old-oid' ? 'git-old' : revision === 'new-parent-oid' ? 'git-new-parent' : 'git-new'));
    const view = render(<ACDPreviewDiffViewer {...buildCommitDiffRequest({ repoPath: 'C:\\Project', filePath: 'Old.ACD',
      commitHash: 'old-oid', parentHash: 'old-parent-oid' })} />);
    await act(async () => { await Promise.resolve(); });
    view.rerender(<ACDPreviewDiffViewer {...buildCommitDiffRequest({ repoPath: 'D:\\OtherProject', filePath: 'New.ACD',
      commitHash: 'new-oid', parentHash: 'new-parent-oid' })} />);
    await selectRoutine();
    await screen.findByRole('region', { name: 'Supported routine changes' });
    await act(async () => late.resolve(fixture('git-late-parent')));
    expect(mocks.release).toHaveBeenCalledWith('C:\\Project', 'Old.ACD', 'git-old');
    expect(mocks.release).toHaveBeenCalledWith('C:\\Project', 'Old.ACD', 'git-late-parent');
    expect(mocks.file.mock.calls.some(call => call[2] === 'git-old' || call[2] === 'git-late-parent')).toBe(false);
    view.unmount();
    expect(mocks.release).toHaveBeenCalledWith('D:\\OtherProject', 'New.ACD', 'git-new-parent');
    expect(mocks.release).toHaveBeenCalledWith('D:\\OtherProject', 'New.ACD', 'git-new');
  });
});
