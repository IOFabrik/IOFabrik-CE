import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExplodedPreviewDeclaration, ExplodedPreviewDeclarationComparisonSide, ExplodedPreviewIndex, VerifiedExplodedPreviewSource } from 'ladder-visualizer';
import { ACDPreviewSnapshot, ACDPreviewStatus } from '../../../../../bindings/iofabrik/services/models';
import { buildCommitDiffRequest, buildWorkingTreeDiffRequest } from '../../../registry/diff-request-adapters';

const mocks = vi.hoisted(() => ({ git: vi.fn(), working: vi.fn(), file: vi.fn(), header: vi.fn(), projection: vi.fn(), release: vi.fn(), index: vi.fn(), load: vi.fn(), compare: vi.fn() }));
const cancellable = <T,>(promise: Promise<T>) => Object.assign(promise, { cancelOn: () => promise });
vi.mock('../../../../../bindings/iofabrik/services/filesystemservice', () => ({
  ReadGitACDPreview: (...args: unknown[]) => mocks.git(...args), ReadWorkingCopyACDPreview: (...args: unknown[]) => mocks.working(...args),
  ReadWorkingCopyACDPreviewFile: (...args: unknown[]) => cancellable(mocks.file(...args)),
  ReadWorkingCopyACDPreviewXMLHeader: (...args: unknown[]) => cancellable(mocks.header(...args)),
  ReadWorkingCopyACDPreviewXMLDeclaration: (...args: unknown[]) => cancellable(mocks.projection(...args)),
  ReadWorkingCopyACDPreviewXMLMetadata: vi.fn(), ReadWorkingCopyACDPreviewXMLSchema: vi.fn(), ReadWorkingCopyACDPreviewXMLDeclarationSchema: vi.fn(),
  GetGitACDPreviewRevision: (_project: string, revision: string) => cancellable(Promise.resolve(revision === 'selected-oid' ? 'current-revision' : 'previous-revision')),
  GetWorkingCopyACDPreviewRevision: () => cancellable(Promise.resolve('current-revision')),
  ReleaseWorkingCopyACDPreview: (...args: unknown[]) => mocks.release(...args), OpenFile: vi.fn(),
}));
vi.mock('../../../../context', () => ({ useRepo: () => ({ repoPath: 'C:/Project', ldsdkEnabled: false, operationInProgress: false, previewNotification: null }) }));
vi.mock('../../../../context/LayoutContext', () => ({ useLayout: () => ({ developerModeEnabled: false, theme: 'dark' }) }));
vi.mock('../../../../shared/runtime/events', () => ({ onEvent: () => () => {} }));
vi.mock('../../text/CodeMirrorTextViewer', () => ({ default: ({ content }: { content: string }) => <pre data-testid="owning-original">{content}</pre> }));
vi.mock('ladder-visualizer', async importOriginal => ({ ...await importOriginal<typeof import('ladder-visualizer')>(),
  indexExplodedPreview: (...args: unknown[]) => mocks.index(...args), loadExplodedPreviewDeclaration: (...args: unknown[]) => mocks.load(...args),
  compareExplodedPreviewDeclarations: (...args: unknown[]) => mocks.compare(...args),
}));
import ACDPreviewDiffViewer from './ACDPreviewDiffViewer';

const root = 'RSLogix5000Content';
const skeleton = `${root}/${root}.xml`;
const programPath = `${root}/Programs/P/P.xml`, aoiPath = `${root}/AddOnInstructionDefinitions/A/A.xml`;
const bodies = new Map<string, Map<string, string>>(), projections = new Map<string, string>(), indexes = new Map<string, ExplodedPreviewIndex>();
const captures = new Map<string, ACDPreviewSnapshot>();
const entries = [
  { kind: 'tag', scope: 'controller', name: 'Counter', sourcePath: `${root}/Tags/Counter.xml`, attributes: {} },
  { kind: 'tag', scope: 'program', name: 'Counter', ownerPath: programPath, sourcePath: `${root}/Programs/P/Tags/Counter.xml`, attributes: {} },
  { kind: 'parameter', scope: 'program', name: 'Setpoint', ownerPath: programPath, sourcePath: programPath, inline: true, attributes: {} },
  { kind: 'localTag', scope: 'program', name: 'State', ownerPath: programPath, sourcePath: programPath, inline: true, attributes: {} },
  { kind: 'parameter', scope: 'aoi', name: 'Input', ownerPath: aoiPath, sourcePath: aoiPath, inline: true, attributes: {} },
  { kind: 'localTag', scope: 'aoi', name: 'Memory', ownerPath: aoiPath, sourcePath: aoiPath, inline: true, attributes: {} },
  { kind: 'dataType', scope: 'controller', name: 'Record', sourcePath: `${root}/DataTypes/Record.xml`, attributes: {} },
] satisfies ExplodedPreviewDeclaration[];
const labels = ['Controller / Tag Counter', 'Program P / Tag Counter', 'Program P / Parameter Setpoint', 'Program P / Local tag State',
  'AOI A / Parameter Input', 'AOI A / Local tag Memory', 'Data type Record'];

function fixture(id: string, value: number, status = ACDPreviewStatus.ACDPreviewVerified, extra = '') {
  const files = new Map<string, string>([[skeleton, `<RSLogix5000Content><Controller Name="Fixture"/></RSLogix5000Content>`]]);
  const program: string[] = [], aoi: string[] = [];
  for (const entry of entries) {
    const element = entry.kind === 'tag' ? 'Tag' : entry.kind === 'parameter' ? 'Parameter' : entry.kind === 'localTag' ? 'LocalTag' : 'DataType';
    const xml = entry.kind === 'dataType'
      ? `<DataType Name="Record" Family="NoFamily" Class="User"><Members><Member Name="Value" DataType="${value === 10 ? 'DINT' : 'REAL'}" Dimension="0" Hidden="false"/></Members></DataType>`
      : `<${element} Name="${entry.name}" DataType="DINT" TagType="Base" Usage="Input" Required="true" Visible="true" ${extra}><Description>Selected ${entry.name}</Description><${entry.kind === 'tag' ? 'Data' : 'DefaultData'} Format="Decorated"><DataValue DataType="DINT" Radix="Decimal" Value="${value}"/></${entry.kind === 'tag' ? 'Data' : 'DefaultData'}></${element}>`;
    if ('inline' in entry) {
      const wrapper = entry.scope === 'program' ? 'Program' : 'AddOnInstructionDefinition';
      const collection = entry.kind === 'parameter' ? 'Parameters' : 'LocalTags';
      projections.set(JSON.stringify([id, entry.sourcePath, entry.kind, entry.name]), `<${wrapper} Name="${entry.scope === 'program' ? 'P' : 'A'}"><${collection}>${xml}</${collection}></${wrapper}>`);
      (entry.scope === 'program' ? program : aoi).push(`<${collection}>${xml}</${collection}>`);
    } else files.set(entry.sourcePath, xml);
  }
  const unrelated = '<LocalTag Name="Unrelated" DataType="STRING"><DefaultData Format="L5K"><![CDATA[' + 'unrelated values'.repeat(1000) + ']]></DefaultData></LocalTag>';
  for (const [path, owner] of [[programPath, 'Program'], [aoiPath, 'AddOnInstructionDefinition']]) {
    projections.set(JSON.stringify([id, path, 'localTag', 'Unrelated']), `<${owner} Name="${path === programPath ? 'P' : 'A'}"><LocalTags>${unrelated}</LocalTags></${owner}>`);
  }
  files.set(programPath, `<Program Name="P">${program.join('').replace('</LocalTags>', unrelated + '</LocalTags>')}</Program>`);
  files.set(aoiPath, `<AddOnInstructionDefinition Name="A">${aoi.join('').replace('</LocalTags>', unrelated + '</LocalTags>')}</AddOnInstructionDefinition>`);
  bodies.set(id, files);
  indexes.set(id, { available: true, controllerName: id, programs: [{ kind: 'program', name: 'P', sourcePath: programPath, routines: [] }],
    aois: [{ kind: 'aoi', name: 'A', sourcePath: aoiPath, routines: [] }], declarations: [...entries,
      { kind: 'localTag', scope: 'program', name: 'Unrelated', ownerPath: programPath, sourcePath: programPath, inline: true, attributes: {} },
      { kind: 'localTag', scope: 'aoi', name: 'Unrelated', ownerPath: aoiPath, sourcePath: aoiPath, inline: true, attributes: {} }],
    tasks: [], unscheduledPrograms: [], diagnostics: [] });
  const capture = new ACDPreviewSnapshot({ snapshotId: id, status, revision: `${id}-revision`, sourcePath: 'Plant.ACD',
    files: [...files].map(([path, text]) => ({ path, size: Buffer.byteLength(text), sha256: `${path}:${text}` })) });
  captures.set(id, capture);
  return capture;
}
const request = (mode: 'working' | 'history' = 'working') => mode === 'working'
  ? buildWorkingTreeDiffRequest({ repoPath: 'C:/Project', filePath: 'Plant.ACD', absoluteFilePath: 'C:/Project/Plant.ACD', fileStatus: 'modified' })
  : buildCommitDiffRequest({ repoPath: 'C:/Project', filePath: 'Plant.ACD', commitHash: 'selected-oid', parentHash: 'parent-oid' });
function replaceCapturedOriginal(id: string, path: string, change: (text: string) => string) {
  const text = change(bodies.get(id)!.get(path)!);
  bodies.get(id)!.set(path, text);
  const file = captures.get(id)!.files.find(file => file.path === path)!;
  file.size = Buffer.byteLength(text); file.sha256 = `${path}:${text}`;
}

async function openDeclaration(entry: ExplodedPreviewDeclaration) {
  const destination = entry.kind === 'dataType' ? `Data type ${entry.name}` : entry.scope === 'controller' ? 'Controller Tags'
    : entry.scope === 'program' ? 'Program P / Parameters and Local Tags' : entry.kind === 'parameter' ? 'AOI A / Parameters' : 'AOI A / Local Tags';
  const query = entry.kind === 'dataType' ? entry.name : destination.replace(/.* \/ /, '');
  fireEvent.change(await screen.findByRole('textbox', { name: 'Find preview entry' }), { target: { value: query } });
  const navigation = await screen.findByRole('navigation', { name: 'ACD comparison entries' });
  fireEvent.click(await within(navigation).findByRole('button', { name: destination }));
  const collection = await screen.findByRole('group', { name: 'Declarations in this collection' });
  fireEvent.click(within(collection).getByRole('button', { name: entry.name }));
}

function comparisonFor(entry: ExplodedPreviewDeclaration) {
  const index = mocks.compare.mock.calls.findIndex(call => call.some((side: ExplodedPreviewDeclarationComparisonSide) =>
    side.kind === 'loaded' && side.result.declaration?.scope === entry.scope
    && side.result.declaration?.sourcePath === entry.sourcePath && side.result.declaration?.name === entry.name));
  expect(index).toBeGreaterThanOrEqual(0);
  return { previous: mocks.compare.mock.calls[index][0], current: mocks.compare.mock.calls[index][1], result: mocks.compare.mock.results[index].value };
}

describe('automatic ACD declarations with grouped navigation', () => {
  beforeEach(async () => {
    vi.resetAllMocks(); bodies.clear(); projections.clear(); indexes.clear(); captures.clear();
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    const library = await vi.importActual<typeof import('ladder-visualizer')>('ladder-visualizer');
    mocks.load.mockImplementation(library.loadExplodedPreviewDeclaration); mocks.compare.mockImplementation(library.compareExplodedPreviewDeclarations);
    const previous = fixture('previous', 10), current = fixture('current', 20);
    mocks.git.mockImplementation(async (_project: string, _acd: string, revision: string) => revision === 'selected-oid' ? current : previous);
    mocks.working.mockResolvedValue(current); mocks.release.mockResolvedValue(undefined);
    mocks.header.mockImplementation(async (_project: string, _acd: string, id: string) => Buffer.from(id).toString('base64'));
    mocks.index.mockImplementation(async (source: VerifiedExplodedPreviewSource) => indexes.get(new TextDecoder().decode(await source.readXmlHeader!(skeleton, 16384))));
    mocks.file.mockImplementation(async (_project: string, _acd: string, id: string, path: string, offset: number, length: number) => Buffer.from(bodies.get(id)!.get(path)!).subarray(offset, offset + length).toString('base64'));
    mocks.projection.mockImplementation(async (_project: string, _acd: string, id: string, path: string, kind: string, name: string) => Buffer.from(projections.get(JSON.stringify([id, path, kind, name]))!).toString('base64'));
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it.each([['program', 'previous'], ['program', 'current'], ['aoi', 'previous'], ['aoi', 'current']] as const)(
    'compares declarations when the whole %s owner is absent from %s', async (scope, missingSide) => {
      const ownerPath = scope === 'program' ? programPath : aoiPath;
      const capture = captures.get(missingSide)!;
      capture.files = capture.files.filter(file => !file.path.startsWith(ownerPath.slice(0, ownerPath.lastIndexOf('/') + 1)));
      const index = indexes.get(missingSide)!;
      indexes.set(missingSide, { ...index, [scope === 'program' ? 'programs' : 'aois']: [],
        declarations: index.declarations.filter(entry => entry.scope !== scope) });
      const entry = entries.find(entry => entry.scope === scope && entry.kind === 'parameter')!;
      render(<ACDPreviewDiffViewer {...request()} />);
      await openDeclaration(entry);
      expect(await screen.findByRole('region', { name: 'Selected declaration changes' })).toBeVisible();
      const inspected = comparisonFor(entry);
      expect(inspected[missingSide === 'previous' ? 'previous' : 'current']).toEqual({ kind: 'absent' });
      expect(inspected.result.available).toBe(true);
      expect(inspected.result.declarationDiffs[0].diff.kind).toBe(missingSide === 'previous' ? 'added' : 'removed');
    },
  );

  it.each([['program', 'owner'], ['program', 'declaration'], ['aoi', 'owner']] as const)(
    'keeps missing %s owner metadata unavailable while its %s original remains', async (scope, remaining) => {
      const entry = entries.find(entry => entry.scope === scope && entry.kind === (remaining === 'declaration' ? 'tag' : 'parameter'))!;
      const index = indexes.get('previous')!;
      indexes.set('previous', { ...index, [scope === 'program' ? 'programs' : 'aois']: [],
        declarations: index.declarations.filter(entry => entry.scope !== scope) });
      if (remaining === 'declaration') {
        captures.get('previous')!.files = captures.get('previous')!.files.filter(file => file.path !== entry.ownerPath);
      }
      render(<ACDPreviewDiffViewer {...request()} />);
      await openDeclaration(entry);
      expect(await screen.findByRole('region', { name: 'Current verified declaration' })).toBeVisible();
      const inspected = comparisonFor(entry);
      expect(inspected.previous).toEqual({ kind: 'unavailable' });
      expect(inspected.result.available).toBe(false);
      expect(inspected.result.declarationDiffs).toEqual([]);
      expect(screen.queryByRole('region', { name: 'Selected declaration changes' })).not.toBeInTheDocument();
    },
  );

  it.each(labels)('automatically compares every declaration and opens %s through its L5X collection', async label => {
    render(<ACDPreviewDiffViewer {...request()} />);
    const selected = entries[labels.indexOf(label)];
    await openDeclaration(selected);
    const changes = await screen.findByRole('region', { name: 'Selected declaration changes' });
    expect(changes).toBeVisible();
    if (label !== 'Data type Record') {
      expect(within(changes).getAllByText('10').length).toBeGreaterThan(0);
      expect(within(changes).getAllByText('20').length).toBeGreaterThan(0);
    } else {
      fireEvent.click(within(changes).getByRole('button', { name: /Value: modified/ }));
      expect(within(changes).getAllByText('DINT').length).toBeGreaterThan(0);
      expect(within(changes).getAllByText('REAL').length).toBeGreaterThan(0);
    }
    await screen.findByText(/9 of 9 declarations inspected/);
    expect(screen.getByText(/9 of 9 indexed items inspected/)).toBeVisible();
    expect(new Set(mocks.load.mock.calls.map(call => {
      const entry: ExplodedPreviewDeclaration = call[2];
      return JSON.stringify([entry.scope, entry.ownerPath, entry.kind, entry.name]);
    })).size).toBe(9);
    expect(mocks.load.mock.calls.filter(call => call[2] === selected)).toHaveLength(2);
    if ('inline' in selected) {
      expect(mocks.projection.mock.calls.filter(call => call[3] === selected.sourcePath && call[4] === selected.kind && call[5] === selected.name)).toHaveLength(2);
    } else expect(mocks.file.mock.calls.some(call => call[3] === selected.sourcePath)).toBe(true);
    expect(mocks.projection.mock.calls.every(call => call[6] === 8 * 1024 * 1024)).toBe(true);
    expect(mocks.file.mock.calls.some(call => call[3] === programPath || call[3] === aoiPath)).toBe(false);
  });

  it.each(['working', 'history'] as const)('blocks paired declaration changes for invalid evidence in %s while retaining healthy selected browsing', async mode => {
    const previous = fixture('previous', 10, ACDPreviewStatus.ACDPreviewInvalid);
    mocks.git.mockImplementation(async (_project: string, _acd: string, revision: string) => revision === 'selected-oid' ? fixture('current', 20) : previous);
    render(<ACDPreviewDiffViewer {...request(mode)} />);
    await openDeclaration(entries[2]);
    expect(await screen.findByRole('region', { name: 'Current verified declaration' })).toBeVisible();
    expect(screen.getByText('Cannot show diff as code integrity cannot be verified.')).toBeVisible();
    expect(mocks.compare).not.toHaveBeenCalled();
    expect(mocks.file.mock.calls.some(call => call[2] === 'previous')).toBe(false);
    expect(mocks.projection.mock.calls.some(call => call[2] === 'previous')).toBe(false);
    expect(mocks.projection.mock.calls.some(call => call[2] === 'current' && call[5] === 'Setpoint')).toBe(true);
  });

  it('keeps whole owning originals out of automatic declaration reads until explicitly opened', async () => {
    mocks.working.mockResolvedValue(fixture('current', 10, ACDPreviewStatus.ACDPreviewVerified, 'VendorFlag="new"'));
    render(<ACDPreviewDiffViewer {...request()} />);
    await openDeclaration(entries[2]);
    expect(await screen.findByText(/0 supported changes. Source changed./)).toBeVisible();
    expect(mocks.file.mock.calls.some(call => call[3] === programPath || call[3] === aoiPath)).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Open owning originals' }));
    const originals = await screen.findAllByTestId('owning-original');
    expect(originals).toHaveLength(2);
    expect(originals[0]).toHaveTextContent('unrelated values');
    expect(mocks.file.mock.calls.filter(call => call[3] === programPath)).toHaveLength(2);
    expect(mocks.file.mock.calls.some(call => call[3] === aoiPath)).toBe(false);
  });

  it('never treats an omitted declaration in a partial index as an added value', async () => {
    const previous = indexes.get('previous')!;
    indexes.set('previous', { ...previous, declarations: previous.declarations.filter(entry => entry !== entries[2]),
      diagnostics: [{ code: 'MISSING_PREVIEW_OWNER_DESCRIPTOR', path: programPath, message: 'Owner metadata is incomplete.' }] });
    render(<ACDPreviewDiffViewer {...request()} />);
    await openDeclaration(entries[2]);
    expect(await screen.findByRole('region', { name: 'Current verified declaration' })).toBeVisible();
    await waitFor(() => expect(mocks.compare).toHaveBeenCalled());
    expect(comparisonFor(entries[2]).previous).toEqual({ kind: 'unavailable' });
    expect(screen.queryByRole('region', { name: 'Selected declaration changes' })).not.toBeInTheDocument();
  });

  it('compares an explicitly absent declaration inside a verified complete shared owner', async () => {
    const previous = indexes.get('previous')!;
    indexes.set('previous', { ...previous, declarations: previous.declarations.filter(entry => entry !== entries[2]) });
    const owner = bodies.get('previous')!.get(programPath)!.replace(/<Parameters>[\s\S]*?<\/Parameters>/, '');
    bodies.get('previous')!.set(programPath, owner);
    const file = captures.get('previous')!.files.find(file => file.path === programPath)!;
    file.size = Buffer.byteLength(owner); file.sha256 = `${programPath}:${owner}`;
    render(<ACDPreviewDiffViewer {...request()} />);
    await openDeclaration(entries[2]);
    expect(await screen.findByRole('region', { name: 'Selected declaration changes' })).toBeVisible();
    expect(comparisonFor(entries[2]).previous).toEqual({ kind: 'absent' });
    expect(mocks.projection.mock.calls.filter(call => call[3] === programPath && call[4] === 'parameter' && call[5] === 'Setpoint')).toHaveLength(1);
    expect(mocks.file.mock.calls.some(call => call[3] === programPath)).toBe(false);
  });

  it('shows a selected added data type with its actual headers and members', async () => {
    const previous = indexes.get('previous')!, type = entries[6];
    indexes.set('previous', { ...previous, declarations: previous.declarations.filter(entry => entry !== type) });
    captures.get('previous')!.files = captures.get('previous')!.files.filter(file => file.path !== type.sourcePath);
    bodies.get('previous')!.delete(type.sourcePath);
    render(<ACDPreviewDiffViewer {...request('history')} />);
    await openDeclaration(entries[6]);
    const added = await screen.findByRole('region', { name: 'Added data type' });
    expect(within(added).getByRole('heading', { name: 'Record' })).toBeVisible();
    expect(within(added).getByRole('cell', { name: 'Value' })).toBeVisible();
    expect(within(added).getByRole('cell', { name: 'REAL' })).toBeVisible();
    expect(comparisonFor(entries[6]).previous).toEqual({ kind: 'absent' });
  });

  it.each([
    ['working', 'added'], ['history', 'added'], ['working', 'removed'], ['history', 'removed'],
  ] as const)('keeps all supported %s %s data type headers and member properties inspectable', async (mode, change) => {
    const type = entries[6];
    const absent = change === 'added' ? 'previous' : 'current';
    const present = change === 'added' ? 'current' : 'previous';
    replaceCapturedOriginal(present, type.sourcePath, text => text
      .replace('Family="NoFamily"', 'Family="StringFamily"')
      .replace('Hidden="false"', 'Hidden="true" Radix="Hex" Target="Storage" BitNumber="2" ExternalAccess="None"'));
    const index = indexes.get(absent)!;
    indexes.set(absent, { ...index, declarations: index.declarations.filter(entry => entry !== type) });
    captures.get(absent)!.files = captures.get(absent)!.files.filter(file => file.path !== type.sourcePath);
    bodies.get(absent)!.delete(type.sourcePath);
    render(<ACDPreviewDiffViewer {...request(mode)} />);
    await openDeclaration(entries[6]);
    await screen.findByText(/9 of 9 declarations inspected/);
    const details = await screen.findByRole('region', { name: `${change === 'added' ? 'Added' : 'Removed'} data type` });
    const diff = comparisonFor(type).result.declarationDiffs[0].diff;
    const model = diff.newDataType ?? diff.oldDataType;
    expect(model).toMatchObject({ family: 'StringFamily', class: 'User', members: [
      { radix: 'Hex', hidden: true, storageTarget: 'Storage', bitNumber: 2, externalAccess: 'None' },
    ] });
    expect(within(details).getByText('StringFamily')).toBeVisible();
    expect(within(details).getByText('User')).toBeVisible();
    fireEvent.click(within(details).getByText('members', { selector: 'summary' }));
    fireEvent.click(await within(details).findByText('0', { selector: 'summary' }));
    const member = await within(details).findByRole('row', { name: /storageTarget Storage/ });
    expect(member).toBeVisible();
    expect(within(details).getByRole('row', { name: /radix Hex/ })).toBeVisible();
    expect(within(details).getByRole('row', { name: /hidden true/ })).toBeVisible();
    expect(within(details).getByRole('row', { name: /bitNumber 2/ })).toBeVisible();
    expect(within(details).getByRole('row', { name: /externalAccess None/ })).toBeVisible();
  });

  it('retains supported force values, flags, descriptions and comments in the existing tag comparison table', async () => {
    for (const id of ['previous', 'current']) replaceCapturedOriginal(id, entries[0].sourcePath, text => text
      .replace('Usage="Input"', `Usage="Input" Constant="${id === 'previous' ? 'false' : 'true'}" CanForce="${id === 'previous' ? 'true' : 'false'}"`)
      .replace('Selected Counter', id === 'previous' ? 'Old description' : 'New description')
      .replace('<DataValue ', `<DataValue ForceValue="${id === 'previous' ? '11' : '21'}" `)
      .replace('</Tag>', `<ForceData Format="L5K"><![CDATA[${id === 'previous' ? '11' : '21'}]]></ForceData><Comments><Comment Operand=".PRE"><![CDATA[${id === 'previous' ? 'Old comment' : 'New comment'}]]></Comment></Comments></Tag>`));
    render(<ACDPreviewDiffViewer {...request()} />);
    await openDeclaration(entries[0]);
    const changes = await screen.findByRole('region', { name: 'Selected declaration changes' });
    expect(within(changes).getByText('Old description')).toBeVisible();
    expect(within(changes).getByText('New description')).toBeVisible();
    const fields = comparisonFor(entries[0]).result.declarationDiffs[0].diff.propertyChanges.map((change: { property: string }) => change.property);
    expect(fields).toEqual(expect.arrayContaining(['data', 'forceData', 'constant', 'canForce', 'description', 'comments']));
    expect(mocks.file.mock.calls.some(call => call[3] === entries[0].sourcePath)).toBe(true);
    expect(mocks.file.mock.calls.some(call => call[3] === programPath || call[3] === aoiPath)).toBe(false);
  });

  it.each([
    ['working', 0, 'data', false], ['history', 0, 'data', false],
    ['working', 5, 'defaultData', false], ['history', 5, 'defaultData', false],
    ['working', 0, 'data', true], ['history', 5, 'defaultData', true],
  ] as const)('retains %s selected declaration %s %s changes alongside visible leaf changes: %s', async (mode, selectedIndex, field, metadataChange) => {
    const current = fixture('current', 10);
    mocks.working.mockResolvedValue(current);
    mocks.git.mockImplementation(async (_project: string, _acd: string, revision: string) => revision === 'selected-oid' ? current : captures.get('previous'));
    const selected = entries[selectedIndex];
    const element = selected.kind === 'tag' ? 'Tag' : 'LocalTag';
    const data = selected.kind === 'tag' ? 'Data' : 'DefaultData';
    const raw = `<${data} Format="L5K"><![CDATA[10]]></${data}>`;
    for (const id of ['previous', 'current']) {
      const reorder = (text: string) => id === 'previous'
        ? text.replace(`<${data} Format="Decorated">`, `${raw}<${data} Format="Decorated">`)
        : text.replace(`</${data}>`, `</${data}>${raw}`);
      const change = (text: string) => reorder(metadataChange && id === 'current'
        ? text.replace(`Selected ${selected.name}`, 'Changed description') : text);
      replaceCapturedOriginal(id, selected.sourcePath, text => {
        const declaration = text.match(new RegExp(`<${element} Name="${selected.name}"[\\s\\S]*?<\\/${element}>`))![0];
        return text.replace(declaration, change(declaration));
      });
      if ('inline' in selected) {
        const key = JSON.stringify([id, selected.sourcePath, selected.kind, selected.name]);
        projections.set(key, change(projections.get(key)!));
      }
    }
    render(<ACDPreviewDiffViewer {...request(mode)} />);
    await openDeclaration(selected);
    if (metadataChange) {
      fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^\\d+\\. ${field}$`) }));
      expect(screen.getByText('Changed description')).toBeVisible();
    }
    const fields = await screen.findByRole('table', { name: metadataChange ? `${field} changes` : 'Declaration field changes' });
    const row = within(fields).getByRole('row', { name: new RegExp(`^${field} `) });
    const values = within(row).getAllByRole('cell');
    expect(values[0].textContent!.indexOf('L5K')).toBeLessThan(values[0].textContent!.indexOf('Decorated'));
    expect(values[1].textContent!.indexOf('Decorated')).toBeLessThan(values[1].textContent!.indexOf('L5K'));
    expect(screen.queryByText('No tag or declaration changes.')).not.toBeInTheDocument();
    expect(comparisonFor(selected).result.declarationDiffs[0].diff.propertyChanges.map((change: { property: string }) => change.property)).toContain(field);
    expect(mocks.file.mock.calls.some(call => call[3] === programPath || call[3] === aoiPath)).toBe(false);
  });

  it('reports module-generated tags unavailable without reading their module value bodies', async () => {
    const entry: ExplodedPreviewDeclaration = { kind: 'tag', scope: 'controller', name: 'Local:I', sourcePath: `${root}/Modules/Local.xml`, attributes: {},
      moduleTag: { moduleName: 'Local', direction: 'I', suffix: ':I' } };
    for (const id of ['previous', 'current']) {
      indexes.set(id, { ...indexes.get(id)!, declarations: [...indexes.get(id)!.declarations, entry] });
      const xml = '<Module Name="Local"><Value>Unrelated module values</Value></Module>';
      bodies.get(id)!.set(entry.sourcePath, xml);
      captures.get(id)!.files.push({ path: entry.sourcePath, size: Buffer.byteLength(xml), sha256: xml });
    }
    render(<ACDPreviewDiffViewer {...request()} />);
    await openDeclaration(entry);
    expect(await screen.findByText(/Selected declaration comparison is unavailable/)).toBeVisible();
    expect(mocks.file.mock.calls.some(call => call[3] === entry.sourcePath)).toBe(false);
    expect(mocks.projection.mock.calls.some(call => call[3] === entry.sourcePath)).toBe(false);
    expect(screen.queryByRole('region', { name: 'Selected declaration changes' })).not.toBeInTheDocument();
  });

  it('retains automatic results after selection changes without replacing the currently opened declaration', async () => {
    const load = mocks.load.getMockImplementation()!;
    let finish!: () => void;
    mocks.load.mockImplementationOnce(async (...args: unknown[]) => {
      const result = await load(...args);
      await new Promise<void>(resolve => { finish = resolve; });
      return result;
    });
    render(<ACDPreviewDiffViewer {...request()} />);
    await openDeclaration(entries[0]);
    await waitFor(() => expect(finish).toBeDefined());
    await openDeclaration(entries[2]);
    expect(screen.getByRole('heading', { name: labels[2] })).toBeVisible();
    await act(async () => finish());
    await screen.findByRole('region', { name: 'Selected declaration changes' });
    await screen.findByText(/9 of 9 declarations inspected/);
    expect(screen.getByRole('heading', { name: labels[2] })).toBeVisible();
    expect(comparisonFor(entries[0]).result.available).toBe(true);
    expect(comparisonFor(entries[2]).result.available).toBe(true);
    const selectedCalls = mocks.load.mock.calls.filter(call => call[2] === entries[2]);
    expect(selectedCalls).toHaveLength(2);
  });
});
