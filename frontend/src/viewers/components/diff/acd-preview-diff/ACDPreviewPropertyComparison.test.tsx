import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExplodedPreviewIndex, ExplodedPreviewPropertyEntry, VerifiedExplodedPreviewSource } from 'ladder-visualizer';
import { ACDPreviewSnapshot, ACDPreviewStatus } from '../../../../../bindings/iofabrik/services/models';
import { buildCommitDiffRequest, buildWorkingTreeDiffRequest } from '../../../registry/diff-request-adapters';

const mocks = vi.hoisted(() => ({ git: vi.fn(), working: vi.fn(), file: vi.fn(), header: vi.fn(), projection: vi.fn(), release: vi.fn(), index: vi.fn(), load: vi.fn(), compare: vi.fn() }));
const cancellable = <T,>(promise: Promise<T>) => Object.assign(promise, { cancelOn: () => promise });
vi.mock('../../../../../bindings/iofabrik/services/filesystemservice', () => ({
  ReadGitACDPreview: (...args: unknown[]) => mocks.git(...args), ReadWorkingCopyACDPreview: (...args: unknown[]) => mocks.working(...args),
  ReadWorkingCopyACDPreviewFile: (...args: unknown[]) => cancellable(mocks.file(...args)),
  ReadWorkingCopyACDPreviewXMLHeader: (...args: unknown[]) => cancellable(mocks.header(...args)),
  ReadWorkingCopyACDPreviewXMLProperties: (...args: unknown[]) => cancellable(mocks.projection(...args)),
  ReadWorkingCopyACDPreviewXMLMetadata: vi.fn(), ReadWorkingCopyACDPreviewXMLSchema: vi.fn(), ReadWorkingCopyACDPreviewXMLDeclarationSchema: vi.fn(), ReadWorkingCopyACDPreviewXMLDeclaration: vi.fn(),
  GetGitACDPreviewRevision: () => cancellable(Promise.resolve('git-revision')), GetWorkingCopyACDPreviewRevision: () => cancellable(Promise.resolve('working-revision')),
  ReleaseWorkingCopyACDPreview: (...args: unknown[]) => mocks.release(...args), OpenFile: vi.fn(),
}));
vi.mock('../../../../context', () => ({ useRepo: () => ({ repoPath: 'C:/Project', ldsdkEnabled: false, operationInProgress: false, previewNotification: null }) }));
vi.mock('../../../../context/LayoutContext', () => ({ useLayout: () => ({ developerModeEnabled: false, theme: 'dark' }) }));
vi.mock('../../../../shared/runtime/events', () => ({ onEvent: () => () => {} }));
vi.mock('../../text/CodeMirrorTextViewer', () => ({ default: ({ content }: { content: string }) => <pre data-testid="property-original">{content}</pre> }));
vi.mock('ladder-visualizer', async importOriginal => ({ ...await importOriginal<typeof import('ladder-visualizer')>(),
  indexExplodedPreview: (...args: unknown[]) => mocks.index(...args), loadExplodedPreviewProperties: (...args: unknown[]) => mocks.load(...args),
  compareExplodedPreviewProperties: (...args: unknown[]) => mocks.compare(...args),
}));
import ACDPreviewDiffViewer from './ACDPreviewDiffViewer';

const root = 'RSLogix5000Content', skeleton = `${root}/${root}.xml`;
const paths = { controller: skeleton, program: `${root}/Programs/P/P.xml`, aoi: `${root}/AddOnInstructionDefinitions/A/A.xml`, task: `${root}/Tasks/T.xml`, module: `${root}/Modules/M.xml` };
const labels = ['Controller properties', 'Program P properties', 'AOI A properties', 'Task T properties', 'Module M properties'];
const kinds = ['controller', 'program', 'aoi', 'task', 'module'] as const;
const bodies = new Map<string, Map<string, string>>(), projections = new Map<string, string>(), indexes = new Map<string, ExplodedPreviewIndex>(), captures = new Map<string, ACDPreviewSnapshot>();

function fixture(id: string, status = ACDPreviewStatus.ACDPreviewVerified, sourceOnly = false) {
  const current = id === 'current' && !sourceOnly, name = current ? 'RenamedController' : 'OriginalController';
  const description = `<Description>${current ? 'Current' : 'Previous'} description</Description>`;
  const projected = {
    controller: `<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="35.00" TargetName="${name}" TargetType="Controller"><Controller Name="${name}" ProcessorType="1756-L83E">${description}</Controller></RSLogix5000Content>`,
    program: `<Program Name="P" ExecutingTaskName="T" MainRoutineName="${current ? 'Cycle' : 'Main'}">${description}</Program>`,
    aoi: `<AddOnInstructionDefinition Name="A" Revision="${current ? '2.0' : '1.0'}" Class="Standard">${description}<RevisionNote>${current ? 'New note' : 'Old note'}</RevisionNote></AddOnInstructionDefinition>`,
    task: `<Task Name="T" Type="PERIODIC" Rate="${current ? '20' : '10'}" Priority="1">${description}<ScheduledPrograms>${(current ? ['Q', 'P'] : ['P', 'Q']).map(program => `<ScheduledProgram Name="${program}"/>`).join('')}</ScheduledPrograms></Task>`,
    module: `<Module Name="M" CatalogNumber="${current ? '1756-OB16E' : '1756-IB16'}" Vendor="1" ProductType="7" ProductCode="42">${description}<EKey State="${current ? 'CompatibleModule' : 'ExactMatch'}"/><Ports><Port Id="1" Type="ICP" Address="${current ? '2' : '1'}" Upstream="true"/></Ports><Communications><Connections><Connection Name="IO" RPI="10000"><InputTag DataType="M:I:0"/><OutputTag DataType="M:O:0"/></Connection></Connections></Communications></Module>`,
  };
  const files = new Map<string, string>();
  const entries: ExplodedPreviewPropertyEntry[] = kinds.map(kind => ({ kind, name: kind === 'controller' ? name : { program: 'P', aoi: 'A', task: 'T', module: 'M' }[kind],
    sourcePath: paths[kind], attributes: { Name: kind === 'controller' ? name : { program: 'P', aoi: 'A', task: 'T', module: 'M' }[kind], ...(kind === 'program' ? { ExecutingTaskName: 'T' } : {}) } }));
  for (const entry of entries) {
    const xml = projected[entry.kind];
    projections.set(JSON.stringify([id, entry.sourcePath, entry.kind]), xml);
    const value = '<Tags><Tag Name="Unrelated" DataType="STRING"><Data Format="L5K"><![CDATA[' + 'unrelated values'.repeat(500) + ']]></Data></Tag></Tags>';
    const closing = entry.kind === 'controller' ? '</Controller>' : `</${{ program: 'Program', aoi: 'AddOnInstructionDefinition', task: 'Task', module: 'Module' }[entry.kind]}>`;
    files.set(entry.sourcePath, xml.replace(closing, `${value}${sourceOnly ? '<Preserved Vendor="changed"/>' : ''}${closing}`));
  }
  const qPath = `${root}/Programs/Q/Q.xml`;
  entries.push({ kind: 'program', name: 'Q', sourcePath: qPath, attributes: { Name: 'Q', ExecutingTaskName: 'T' } });
  files.set(qPath, '<Program Name="Q" ExecutingTaskName="T"/>');
  projections.set(JSON.stringify([id, qPath, 'program']), '<Program Name="Q" ExecutingTaskName="T"/>');
  bodies.set(id, files);
  indexes.set(id, { available: true, controllerName: name, propertyEntries: entries,
    programs: [{ kind: 'program', name: 'P', sourcePath: paths.program, routines: [] }, { kind: 'program', name: 'Q', sourcePath: qPath, routines: [] }], aois: [{ kind: 'aoi', name: 'A', sourcePath: paths.aoi, routines: [] }],
    tasks: [{ name: 'T', sourcePath: paths.task, scheduledPrograms: current ? ['Q', 'P'] : ['P', 'Q'] }], declarations: [], unscheduledPrograms: [], diagnostics: [] });
  const capture = new ACDPreviewSnapshot({ snapshotId: id, status, revision: `${id}-revision`, sourcePath: 'Plant.ACD',
    files: [...files].map(([path, text]) => ({ path, size: Buffer.byteLength(text), sha256: `${path}:${text}` })) });
  captures.set(id, capture); return capture;
}
const request = (mode: 'working' | 'history' = 'working') => mode === 'working'
  ? buildWorkingTreeDiffRequest({ repoPath: 'C:/Project', filePath: 'Plant.ACD', absoluteFilePath: 'C:/Project/Plant.ACD', fileStatus: 'modified' })
  : buildCommitDiffRequest({ repoPath: 'C:/Project', filePath: 'Plant.ACD', commitHash: 'selected-oid', parentHash: 'parent-oid' });

describe('selected ACD properties', () => {
  beforeEach(async () => {
    vi.resetAllMocks(); bodies.clear(); projections.clear(); indexes.clear(); captures.clear();
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    const library = await vi.importActual<typeof import('ladder-visualizer')>('ladder-visualizer');
    mocks.load.mockImplementation(library.loadExplodedPreviewProperties); mocks.compare.mockImplementation(library.compareExplodedPreviewProperties);
    const previous = fixture('previous'), current = fixture('current');
    mocks.git.mockImplementation(async (_project: string, _acd: string, revision: string) => revision === 'selected-oid' ? current : previous);
    mocks.working.mockResolvedValue(current); mocks.release.mockResolvedValue(undefined);
    mocks.header.mockImplementation(async (_project: string, _acd: string, id: string) => Buffer.from(id).toString('base64'));
    mocks.index.mockImplementation(async (source: VerifiedExplodedPreviewSource) => indexes.get(new TextDecoder().decode(await source.readXmlHeader!(skeleton, 16384))));
    mocks.file.mockImplementation(async (_project: string, _acd: string, id: string, path: string, offset: number, length: number) => Buffer.from(bodies.get(id)!.get(path)!).subarray(offset, offset + length).toString('base64'));
    mocks.projection.mockImplementation(async (_project: string, _acd: string, id: string, path: string, kind: string) => Buffer.from(projections.get(JSON.stringify([id, path, kind]))!).toString('base64'));
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it.each(labels)('compares selected %s with property-only projections through the public API', async label => {
    render(<ACDPreviewDiffViewer {...request()} />);
    const button = await screen.findByRole('button', { name: label });
    expect(mocks.load).not.toHaveBeenCalled(); expect(mocks.file).not.toHaveBeenCalled();
    fireEvent.click(button);
    const changes = await screen.findByRole('region', { name: 'Selected property changes' });
    expect(within(changes).getAllByText('Previous description').length).toBeGreaterThan(0);
    expect(within(changes).getAllByText('Current description').length).toBeGreaterThan(0);
    const kind = kinds[labels.indexOf(label)];
    expect(mocks.projection).toHaveBeenCalledTimes(2);
    expect(mocks.projection.mock.calls.every(call => call[3] === paths[kind] && call[4] === kind && call[5] === 8 * 1024 * 1024)).toBe(true);
    expect(mocks.file).not.toHaveBeenCalled();
    expect(screen.getByText(/1 of 6 property items inspected/)).toBeVisible();
    expect(screen.getByText(/1 of 6 indexed items inspected/)).toBeVisible();
  });

  it('compares the controller logical name within its single controller property item', async () => {
    render(<ACDPreviewDiffViewer {...request('history')} />);
    fireEvent.click(await screen.findByRole('button', { name: labels[0] }));
    const changes = await screen.findByRole('region', { name: 'Selected property changes' });
    expect(within(changes).getAllByText('OriginalController').length).toBeGreaterThan(0);
    expect(within(changes).getAllByText('RenamedController').length).toBeGreaterThan(0);
    expect(mocks.compare.mock.results[0].value.propertyDiffs).toHaveLength(1);
  });

  it('shows exported schedule order with explicit assignment coverage', async () => {
    render(<ACDPreviewDiffViewer {...request()} />);
    fireEvent.click(await screen.findByRole('button', { name: labels[3] }));
    const order = await screen.findByRole('table', { name: 'Scheduled program order' });
    const versions = within(order).getAllByRole('list');
    expect(within(versions[0]).getAllByRole('listitem').map(item => item.textContent)).toEqual(['P', 'Q']);
    expect(within(versions[1]).getAllByRole('listitem').map(item => item.textContent)).toEqual(['Q', 'P']);
    expect(screen.getByText(/Task assignment coverage: previous available; current available/)).toBeVisible();
  });

  it('keeps inconsistent assignment evidence explicit without dropping supported task changes', async () => {
    const current = indexes.get('current')!;
    indexes.set('current', { ...current, propertyEntries: current.propertyEntries!.map(entry => entry.kind === 'program' && entry.name === 'P'
      ? { ...entry, attributes: { ...entry.attributes, ExecutingTaskName: 'OtherTask' } } : entry) });
    const body = bodies.get('current')!.get(paths.program)!.replace('ExecutingTaskName="T"', 'ExecutingTaskName="OtherTask"');
    bodies.get('current')!.set(paths.program, body);
    const capturedFile = captures.get('current')!.files.find(file => file.path === paths.program)!;
    capturedFile.size = Buffer.byteLength(body); capturedFile.sha256 = `${paths.program}:${body}`;
    const projectionKey = JSON.stringify(['current', paths.program, 'program']);
    projections.set(projectionKey, projections.get(projectionKey)!.replace('ExecutingTaskName="T"', 'ExecutingTaskName="OtherTask"'));
    render(<ACDPreviewDiffViewer {...request()} />);
    fireEvent.click(await screen.findByRole('button', { name: labels[3] }));
    expect(await screen.findByRole('region', { name: 'Selected property changes' })).toBeVisible();
    expect(screen.getByText(/Task assignment coverage: previous available; current partial/)).toBeVisible();
    expect(screen.getByText(/does not uniquely agree/)).toBeVisible();
    expect(mocks.file).not.toHaveBeenCalled();
  });

  it('retains selected task changes when required assignment metadata is unavailable', async () => {
    const current = indexes.get('current')!;
    indexes.set('current', { ...current, propertyEntries: current.propertyEntries!.filter(entry => entry.kind !== 'program' || entry.name !== 'Q') });
    render(<ACDPreviewDiffViewer {...request()} />);
    fireEvent.click(await screen.findByRole('button', { name: labels[3] }));
    expect(await screen.findByRole('region', { name: 'Selected property changes' })).toBeVisible();
    expect(screen.getByText(/Task assignment coverage: previous available; current unavailable/)).toBeVisible();
    expect(screen.getByText(/assignments could not be checked/)).toBeVisible();
    expect(mocks.file).not.toHaveBeenCalled();
  });

  it.each(['working', 'history'] as const)('blocks paired properties under integrity failure in %s while browsing the healthy side', async mode => {
    const invalid = fixture('previous', ACDPreviewStatus.ACDPreviewInvalid);
    mocks.git.mockImplementation(async (_project: string, _acd: string, revision: string) => revision === 'selected-oid' ? captures.get('current') : invalid);
    render(<ACDPreviewDiffViewer {...request(mode)} />);
    fireEvent.click(await screen.findByRole('button', { name: labels[1] }));
    expect(await screen.findByRole('region', { name: 'Current verified properties' })).toBeVisible();
    expect(screen.getByText('Cannot show diff as code integrity cannot be verified.')).toBeVisible();
    expect(mocks.compare).not.toHaveBeenCalled(); expect(mocks.file).not.toHaveBeenCalled();
  });

  it('selects changed owning originals for unsupported source-only changes and waits for explicit opening', async () => {
    mocks.working.mockResolvedValue(fixture('current', ACDPreviewStatus.ACDPreviewVerified, true));
    render(<ACDPreviewDiffViewer {...request()} />);
    fireEvent.click(await screen.findByRole('button', { name: labels[2] }));
    expect(await screen.findByText(/0 supported changes in these properties/)).toBeVisible();
    expect(mocks.file).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Open owning originals' }));
    const originals = await screen.findAllByTestId('property-original');
    expect(originals).toHaveLength(2);
    expect(originals[1]).toHaveTextContent('Preserved Vendor="changed"');
    expect(mocks.file.mock.calls.every(call => call[3] === paths.aoi)).toBe(true);
  });

  it('does not treat a missing property entry in a partial index as an entity addition', async () => {
    const previous = indexes.get('previous')!;
    indexes.set('previous', { ...previous, propertyEntries: previous.propertyEntries!.filter(entry => entry.kind !== 'module'),
      diagnostics: [{ code: 'UNREADABLE_PREVIEW_HEADER', path: paths.module, message: 'Module identity is unavailable.' }] });
    render(<ACDPreviewDiffViewer {...request()} />);
    fireEvent.click(await screen.findByRole('button', { name: labels[4] }));
    expect(await screen.findByRole('region', { name: 'Current verified properties' })).toBeVisible();
    await waitFor(() => expect(mocks.compare).toHaveBeenCalled());
    expect(mocks.compare.mock.calls[0][0]).toEqual({ kind: 'unavailable' });
    expect(screen.queryByRole('region', { name: 'Selected property changes' })).not.toBeInTheDocument();
  });

  it('discards property loads arriving after selection changes', async () => {
    const load = mocks.load.getMockImplementation()!;
    let finish!: () => void;
    mocks.load.mockImplementationOnce(async (...args: unknown[]) => { const result = await load(...args); await new Promise<void>(resolve => { finish = resolve; }); return result; });
    render(<ACDPreviewDiffViewer {...request()} />);
    fireEvent.click(await screen.findByRole('button', { name: labels[0] }));
    await waitFor(() => expect(finish).toBeDefined());
    fireEvent.click(screen.getByRole('button', { name: labels[1] }));
    await screen.findByRole('region', { name: 'Selected property changes' });
    await act(async () => finish());
    expect(screen.getByText(/1 of 6 property items inspected/)).toBeVisible();
    expect(screen.getByRole('button', { name: labels[0] })).toHaveTextContent('Not compared');
  });

  it('keeps an older index without property metadata unavailable instead of inferring additions', async () => {
    indexes.set('previous', { ...indexes.get('previous')!, propertyEntries: undefined });
    render(<ACDPreviewDiffViewer {...request()} />);
    fireEvent.click(await screen.findByRole('button', { name: labels[1] }));
    expect(await screen.findByRole('region', { name: 'Current verified properties' })).toBeVisible();
    expect(mocks.compare.mock.calls[0][0]).toEqual({ kind: 'unavailable' });
    expect(screen.queryByRole('region', { name: 'Selected property changes' })).not.toBeInTheDocument();
  });

  it('keeps unknown controller identity unavailable while allowing healthy controller properties', async () => {
    const previous = indexes.get('previous')!;
    indexes.set('previous', { ...previous, propertyEntries: previous.propertyEntries!.map(entry => entry.kind === 'controller' ? { ...entry, attributes: {} } : entry) });
    render(<ACDPreviewDiffViewer {...request('history')} />);
    fireEvent.click(await screen.findByRole('button', { name: labels[0] }));
    expect(await screen.findByRole('region', { name: 'Current verified properties' })).toBeVisible();
    expect(mocks.projection).toHaveBeenCalledTimes(1);
    expect(mocks.projection.mock.calls[0][2]).toBe('current');
    expect(screen.queryByRole('region', { name: 'Selected property changes' })).not.toBeInTheDocument();
  });

  it('identifies a verified selected module addition and shows its real properties', async () => {
    const previous = indexes.get('previous')!;
    indexes.set('previous', { ...previous, propertyEntries: previous.propertyEntries!.filter(entry => entry.kind !== 'module') });
    captures.get('previous')!.files = captures.get('previous')!.files.filter(file => file.path !== paths.module);
    bodies.get('previous')!.delete(paths.module);
    render(<ACDPreviewDiffViewer {...request('history')} />);
    fireEvent.click(await screen.findByRole('button', { name: labels[4] }));
    const changes = await screen.findByRole('region', { name: 'Selected property changes' });
    expect(within(changes).getByText('Added')).toBeVisible();
    expect(within(changes).getByText('This definition is absent from this verified preview.')).toBeVisible();
    expect(within(changes).getByText('1756-OB16E')).toBeVisible();
    expect(mocks.compare.mock.calls[0][0]).toEqual({ kind: 'absent' });
    expect(mocks.file).not.toHaveBeenCalled();
  });
});
