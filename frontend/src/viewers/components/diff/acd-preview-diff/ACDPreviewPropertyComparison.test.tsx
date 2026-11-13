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
  GetGitACDPreviewRevision: () => cancellable(Promise.resolve('previous-revision')), GetWorkingCopyACDPreviewRevision: () => cancellable(Promise.resolve('current-revision')),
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
const nodeLabel = (kind: typeof kinds[number]) => labels[kinds.indexOf(kind)];
const openProperties = async (kind: typeof kinds[number]) => {
  const button = await screen.findByRole('button', { name: nodeLabel(kind) });
  await act(async () => { fireEvent.click(button); });
};
const completed = () => screen.findByText(/6 of 6 property items inspected.*Scan complete/);
const propertyCall = (kind: typeof kinds[number]) => mocks.compare.mock.calls.find(([, current]) => current.kind === 'loaded' && current.result.model?.kind === kind);

describe('automatic ACD properties', () => {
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

  it.each(['working', 'history'] as const)('automatically compares every property item before any selection in %s', async mode => {
    render(<ACDPreviewDiffViewer {...request(mode)} />);
    await completed();
    expect(mocks.load).toHaveBeenCalledTimes(12);
    expect(mocks.compare).toHaveBeenCalledTimes(6);
    expect(mocks.projection).toHaveBeenCalledTimes(12);
    expect(new Set(mocks.projection.mock.calls.map(call => call[4]))).toEqual(new Set(kinds));
    expect(mocks.projection.mock.calls.every(call => call[5] === 8 * 1024 * 1024)).toBe(true);
    expect(mocks.projection.mock.calls.filter(call => call[3] === `${root}/Programs/Q/Q.xml`)).toHaveLength(2);
    expect(mocks.file).not.toHaveBeenCalled();
    expect(screen.getByText('Select a project entry. Supported items are compared automatically.')).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Selected property changes' })).not.toBeInTheDocument();
    if (mode === 'history') expect(mocks.working).not.toHaveBeenCalled();
  });

  it.each(labels)('opens %s from the L5X hierarchy using cached property-only projections', async label => {
    render(<ACDPreviewDiffViewer {...request()} />);
    await completed();
    const kind = kinds[labels.indexOf(label)];
    await openProperties(kind);
    const changes = await screen.findByRole('region', { name: 'Selected property changes' });
    expect(within(changes).getAllByText('Previous description').length).toBeGreaterThan(0);
    expect(within(changes).getAllByText('Current description').length).toBeGreaterThan(0);
    expect(mocks.projection).toHaveBeenCalledTimes(12);
    expect(mocks.projection.mock.calls.filter(call => call[3] === paths[kind] && call[4] === kind)).toHaveLength(2);
    expect(mocks.file).not.toHaveBeenCalled();
    expect(screen.getByText(/6 of 6 property items inspected/)).toBeVisible();
    expect(screen.getByText(/6 of 6 indexed items inspected/)).toBeVisible();
  });

  it('compares the controller logical name within its single controller property item', async () => {
    render(<ACDPreviewDiffViewer {...request('history')} />);
    await openProperties('controller');
    const changes = await screen.findByRole('region', { name: 'Selected property changes' });
    expect(within(changes).getAllByText('OriginalController').length).toBeGreaterThan(0);
    expect(within(changes).getAllByText('RenamedController').length).toBeGreaterThan(0);
    const call = propertyCall('controller')!;
    expect(call[0].kind).toBe('loaded');
    expect(mocks.compare.mock.results[mocks.compare.mock.calls.indexOf(call)].value.propertyDiffs).toHaveLength(1);
  });

  it('shows exported schedule order with explicit assignment coverage', async () => {
    render(<ACDPreviewDiffViewer {...request()} />);
    await openProperties('task');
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
    await openProperties('task');
    expect(await screen.findByRole('region', { name: 'Selected property changes' })).toBeVisible();
    expect(screen.getByText(/Task assignment coverage: previous available; current partial/)).toBeVisible();
    expect(screen.getByText(/does not uniquely agree/)).toBeVisible();
    expect(mocks.file).not.toHaveBeenCalled();
  });

  it('retains selected task changes when required assignment metadata is unavailable', async () => {
    const current = indexes.get('current')!;
    indexes.set('current', { ...current, propertyEntries: current.propertyEntries!.filter(entry => entry.kind !== 'program' || entry.name !== 'Q') });
    render(<ACDPreviewDiffViewer {...request()} />);
    await openProperties('task');
    expect(await screen.findByRole('region', { name: 'Selected property changes' })).toBeVisible();
    expect(screen.getByText(/Task assignment coverage: previous available; current unavailable/)).toBeVisible();
    expect(screen.getByText(/assignments could not be checked/)).toBeVisible();
    expect(mocks.file).not.toHaveBeenCalled();
  });

  it.each(['working', 'history'] as const)('blocks paired properties under integrity failure in %s while browsing the healthy side', async mode => {
    const invalid = fixture('previous', ACDPreviewStatus.ACDPreviewInvalid);
    mocks.git.mockImplementation(async (_project: string, _acd: string, revision: string) => revision === 'selected-oid' ? captures.get('current') : invalid);
    render(<ACDPreviewDiffViewer {...request(mode)} />);
    await openProperties('program');
    expect(await screen.findByRole('region', { name: 'Current verified properties' })).toBeVisible();
    expect(screen.getByText('Cannot show diff as code integrity cannot be verified.')).toBeVisible();
    expect(mocks.compare).not.toHaveBeenCalled(); expect(mocks.file).not.toHaveBeenCalled();
  });

  it('selects changed owning originals for unsupported source-only changes and waits for explicit opening', async () => {
    mocks.working.mockResolvedValue(fixture('current', ACDPreviewStatus.ACDPreviewVerified, true));
    render(<ACDPreviewDiffViewer {...request()} />);
    await completed();
    expect(screen.getByRole('button', { name: nodeLabel('aoi') })).toHaveAttribute('title', 'A: Source changed');
    expect(within(screen.getByRole('navigation', { name: 'ACD comparison entries' })).queryByText('Modified')).not.toBeInTheDocument();
    expect(screen.getByText('Select a project entry. Supported items are compared automatically.')).toBeVisible();
    await openProperties('aoi');
    expect(await screen.findByText(/0 supported changes\. Source changed/)).toBeVisible();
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
    await openProperties('module');
    expect(await screen.findByRole('region', { name: 'Current verified properties' })).toBeVisible();
    await waitFor(() => expect(mocks.compare).toHaveBeenCalled());
    expect(propertyCall('module')?.[0]).toEqual({ kind: 'unavailable' });
    expect(screen.queryByRole('region', { name: 'Selected property changes' })).not.toBeInTheDocument();
  });

  it('finishes independent properties after one parse fails and keeps the failed item visible', async () => {
    const load = mocks.load.getMockImplementation()!;
    mocks.load.mockImplementation(async (...args: unknown[]) => {
      const [, index, entry] = args as [VerifiedExplodedPreviewSource, ExplodedPreviewIndex, ExplodedPreviewPropertyEntry];
      if (index === indexes.get('current') && entry.kind === 'program' && entry.name === 'P') throw new Error('Unreadable selected program');
      return load(...args);
    });
    render(<ACDPreviewDiffViewer {...request()} />);
    await completed();
    expect(screen.getByText(/Scan complete with partial coverage\. 1 unavailable/)).toBeVisible();
    expect(mocks.load).toHaveBeenCalledTimes(12);
    expect(mocks.compare).toHaveBeenCalledTimes(6);
    expect(screen.getByRole('button', { name: nodeLabel('program') })).toHaveAttribute('title', 'P: Comparison unavailable');
    await openProperties('program');
    expect(screen.getByRole('region', { name: 'Previous verified properties' })).toBeVisible();
    expect(within(screen.getByRole('region', { name: 'Current verified properties' })).getByText('Supported properties unavailable. Inspect its original source.')).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Selected property changes' })).not.toBeInTheDocument();
    await openProperties('module');
    expect(screen.getByRole('region', { name: 'Selected property changes' })).toBeVisible();
    expect(mocks.file).not.toHaveBeenCalled();
  });

  it('retains automatic results without allowing a late result to replace the selected property', async () => {
    const load = mocks.load.getMockImplementation()!;
    let finish!: () => void;
    mocks.load.mockImplementationOnce(async (...args: unknown[]) => { const result = await load(...args); await new Promise<void>(resolve => { finish = resolve; }); return result; });
    render(<ACDPreviewDiffViewer {...request()} />);
    await openProperties('controller');
    await waitFor(() => expect(finish).toBeDefined());
    await openProperties('program');
    await act(async () => finish());
    await screen.findByRole('region', { name: 'Selected property changes' });
    await completed();
    expect(screen.getByRole('heading', { name: 'Program P properties' })).toBeVisible();
    expect(screen.getByRole('button', { name: nodeLabel('program') })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: nodeLabel('controller') })).toHaveAttribute('aria-pressed', 'false');
    expect(mocks.load).toHaveBeenCalledTimes(12);
  });

  it('keeps an older index without property metadata unavailable instead of inferring additions', async () => {
    indexes.set('previous', { ...indexes.get('previous')!, propertyEntries: undefined });
    render(<ACDPreviewDiffViewer {...request()} />);
    await openProperties('program');
    expect(await screen.findByRole('region', { name: 'Current verified properties' })).toBeVisible();
    expect(propertyCall('program')?.[0]).toEqual({ kind: 'unavailable' });
    expect(screen.queryByRole('region', { name: 'Selected property changes' })).not.toBeInTheDocument();
  });

  it('keeps unknown controller identity unavailable while allowing healthy controller properties', async () => {
    const previous = indexes.get('previous')!;
    indexes.set('previous', { ...previous, propertyEntries: previous.propertyEntries!.map(entry => entry.kind === 'controller' ? { ...entry, attributes: {} } : entry) });
    render(<ACDPreviewDiffViewer {...request('history')} />);
    await openProperties('controller');
    expect(await screen.findByRole('region', { name: 'Current verified properties' })).toBeVisible();
    expect(mocks.projection.mock.calls.filter(call => call[4] === 'controller')).toHaveLength(1);
    expect(mocks.projection.mock.calls.find(call => call[4] === 'controller')?.[2]).toBe('current');
    expect(screen.queryByRole('region', { name: 'Selected property changes' })).not.toBeInTheDocument();
  });

  it('keeps every duplicate property definition available for original-source recovery', async () => {
    const extraPath = `${root}/Modules/Other/Other.xml`;
    const original = '<Module Name="M"><Description>Second duplicate original</Description></Module>';
    for (const id of ['previous', 'current']) {
      const index = indexes.get(id)!;
      indexes.set(id, { ...index, propertyEntries: [...index.propertyEntries!,
        { kind: 'module', name: 'M', sourcePath: extraPath, attributes: { Name: 'M' } }] });
      bodies.get(id)!.set(extraPath, original);
      captures.get(id)!.files.push({ path: extraPath, size: Buffer.byteLength(original), sha256: `duplicate:${id}` });
    }
    render(<ACDPreviewDiffViewer {...request()} />);
    await openProperties('module');
    const definitions = await screen.findByRole('group', { name: 'Property definitions in this entry' });
    fireEvent.click(within(definitions).getByRole('button', { name: `Previous version: ${extraPath}` }));
    fireEvent.click(await screen.findByRole('button', { name: 'View original' }));
    const originals = await screen.findAllByTestId('property-original');
    expect(originals).toHaveLength(2);
    expect(originals[0]).toHaveTextContent('Second duplicate original');
    expect(originals[1]).toHaveTextContent('Second duplicate original');
    expect(mocks.file.mock.calls.filter(call => call[3] === extraPath)).toHaveLength(2);
  });

  it('identifies a verified selected module addition and shows its real properties', async () => {
    const previous = indexes.get('previous')!;
    indexes.set('previous', { ...previous, propertyEntries: previous.propertyEntries!.filter(entry => entry.kind !== 'module') });
    captures.get('previous')!.files = captures.get('previous')!.files.filter(file => file.path !== paths.module);
    bodies.get('previous')!.delete(paths.module);
    render(<ACDPreviewDiffViewer {...request('history')} />);
    await openProperties('module');
    const changes = await screen.findByRole('region', { name: 'Selected property changes' });
    expect(within(changes).getByText('Added')).toBeVisible();
    expect(within(changes).getByText('This definition is absent from this verified preview.')).toBeVisible();
    expect(within(changes).getByText('1756-OB16E')).toBeVisible();
    expect(propertyCall('module')?.[0]).toEqual({ kind: 'absent' });
    expect(mocks.file).not.toHaveBeenCalled();
  });
});
