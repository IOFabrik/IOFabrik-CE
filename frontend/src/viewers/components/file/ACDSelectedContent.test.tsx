import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExplodedPreviewDeclaration, ExplodedPreviewIndex, ExplodedPreviewPropertyEntry, PlcSourceElement, VerifiedExplodedPreviewSource } from 'ladder-visualizer';
import ACDSelectedContent, { type ACDContentSelection } from './ACDSelectedContent';

const mocks = vi.hoisted(() => ({ declaration: vi.fn(), properties: vi.fn() }));
vi.mock('ladder-visualizer', async importOriginal => ({
  ...await importOriginal<typeof import('ladder-visualizer')>(),
  loadExplodedPreviewDeclaration: (...args: unknown[]) => mocks.declaration(...args),
  loadExplodedPreviewProperties: (...args: unknown[]) => mocks.properties(...args),
}));

const index = { available: true } as ExplodedPreviewIndex;
const source: VerifiedExplodedPreviewSource = { entries: [], readBytes: vi.fn() };
const showRaw = vi.fn();
const element = (name: string, sourcePath: string, attributes: Record<string, string>, parentPath?: string): PlcSourceElement =>
  ({ name, sourcePath, attributes, ...(parentPath ? { parentPath } : {}) });

function declaration(name = 'Value', ownerPath = 'Programs/Main/Main.xml'): ACDContentSelection {
  return { kind: 'declaration', entry: {
    kind: 'tag', name, scope: 'program', ownerPath, sourcePath: ownerPath, inline: true,
    dataType: 'DINT', attributes: { Name: name, DataType: 'DINT' },
  } };
}

function dataType(name: string): ACDContentSelection {
  return { kind: 'declaration', entry: { kind: 'dataType', name, scope: 'controller',
    sourcePath: `DataTypes/${name}.xml`, attributes: { Name: name } } };
}

function tagResult(marker = 'current') {
  return { model: { kind: 'tag', value: {
    name: 'Value', dataType: 'Pair', scope: 'Program', programName: 'Main', tagType: 'Base',
    data: [{ format: 'Decorated', values: [{ kind: 'structure', dataType: 'Pair', members: [
      { kind: 'atomic', name: 'Count', dataType: 'DINT', value: '17' },
      { kind: 'array', name: 'Samples', dataType: 'DINT', dimensions: [2], elements: [
        { index: [0], value: '4', structures: [] }, { index: [1], value: '8', structures: [] },
      ] },
    ] }] }],
  } }, sourcePath: 'Programs/Main/Main.xml', sourceElementPath: '/Tag[1]', sourceIndexComplete: false,
  sourceElements: [element('Tag', '/Tag[1]', { Name: 'Value', ExportedMarker: marker })], diagnostics: [], dataTypeCatalog: [] };
}

beforeEach(() => { vi.clearAllMocks(); });
afterEach(cleanup);

describe('selected ACD content', () => {
  it.each(['controller', 'task', 'program', 'aoi', 'module'] as const)('displays exported %s documentation from the real bounded property loader', async kind => {
    const actual = await vi.importActual<typeof import('ladder-visualizer')>('ladder-visualizer');
    mocks.properties.mockImplementation(actual.loadExplodedPreviewProperties);
    const description = `  ${kind} description & exact\nsecond line  `;
    const text = `<Description><![CDATA[${description}]]></Description>`;
    const revision = '  Revision note & retained\nrevision line 2  ', help = '  Additional help & retained\nhelp line 2  ';
    const bodies = {
      controller: `<RSLogix5000Content><Controller Name="Definition">${text}</Controller></RSLogix5000Content>`,
      task: `<Task Name="Definition" Type="CONTINUOUS">${text}<ScheduledPrograms/></Task>`,
      program: `<Program Name="Definition">${text}</Program>`,
      aoi: `<AddOnInstructionDefinition Name="Definition">${text}<RevisionNote><![CDATA[${revision}]]></RevisionNote><AdditionalHelpText><Value><![CDATA[${help}]]></Value></AdditionalHelpText></AddOnInstructionDefinition>`,
      module: `<Module Name="Definition" CatalogNumber="1756-L85E">${text}<Ports/></Module>`,
    };
    const paths = { controller: 'RSLogix5000Content/RSLogix5000Content.xml', task: 'RSLogix5000Content/Tasks/Definition.xml',
      program: 'RSLogix5000Content/Programs/Definition/Definition.xml', aoi: 'RSLogix5000Content/AddOnInstructionDefinitions/Definition/Definition.xml', module: 'RSLogix5000Content/Modules/Definition.xml' };
    const entry: ExplodedPreviewPropertyEntry = { kind, name: 'Definition', sourcePath: paths[kind], attributes: { Name: 'Definition' } };
    const scopedIndex: ExplodedPreviewIndex = { available: true, propertyEntries: [entry], declarations: [], diagnostics: [], unscheduledPrograms: [],
      programs: kind === 'program' ? [{ kind: 'program', name: 'Definition', sourcePath: entry.sourcePath, routines: [] }] : [],
      aois: kind === 'aoi' ? [{ kind: 'aoi', name: 'Definition', sourcePath: entry.sourcePath, routines: [] }] : [],
      tasks: kind === 'task' ? [{ name: 'Definition', sourcePath: entry.sourcePath, scheduledPrograms: [] }] : [],
    };
    const bytes = Uint8Array.from(new TextEncoder().encode(bodies[kind]));
    const projectedSource: VerifiedExplodedPreviewSource = { entries: [{ path: entry.sourcePath, sizeBytes: bytes.length }],
      readBytes: vi.fn(() => Promise.reject(new Error('Unexpected complete-owner read'))), readXmlProperties: vi.fn(async () => bytes),
    };
    render(<ACDSelectedContent index={scopedIndex} source={projectedSource} selection={{ kind: 'properties', entry }} showRaw={showRaw} />);
    await act(async () => {
      const loaded = await mocks.properties.mock.results[0].value;
      expect(loaded.model?.value.description).toBe(description);
    });
    expect(await screen.findByText(description, { normalizer: value => value })).toBeVisible();
    if (kind === 'aoi') {
      expect(screen.getByText(revision, { normalizer: value => value })).toBeVisible();
      expect(screen.getByText(help, { normalizer: value => value })).toBeVisible();
    }
    expect(projectedSource.readBytes).not.toHaveBeenCalled();
    expect(screen.queryByText('Normalized properties')).not.toBeInTheDocument();
  });

  it.each(['programParameter', 'programLocalTag', 'aoiParameter', 'aoiLocalTag'] as const)('displays exported %s descriptions without a complete document', async kind => {
    const actual = await vi.importActual<typeof import('ladder-visualizer')>('ladder-visualizer');
    mocks.declaration.mockImplementation(actual.loadExplodedPreviewDeclaration);
    const scope = kind.startsWith('program') ? 'program' : 'aoi';
    const owner = scope === 'program' ? 'Program' : 'AddOnInstructionDefinition';
    const parameter = kind.endsWith('Parameter'), element = parameter ? 'Parameter' : 'LocalTag', collection = parameter ? 'Parameters' : 'LocalTags';
    const description = `  ${kind} exported description & exact\nnext line  `;
    const sourcePath = `RSLogix5000Content/${scope === 'program' ? 'Programs' : 'AddOnInstructionDefinitions'}/Owner/Owner.xml`;
    const xml = `<${owner} Name="Owner"><${collection}><${element} Name="Demand" DataType="DINT"${parameter ? ' Usage="Input"' : ''}><Description><![CDATA[${description}]]></Description></${element}></${collection}></${owner}>`;
    const entry: ExplodedPreviewDeclaration = { kind: parameter ? 'parameter' : 'localTag', scope, name: 'Demand',
      ownerPath: sourcePath, sourcePath, inline: true, dataType: 'DINT', attributes: { Name: 'Demand', DataType: 'DINT', ...(parameter ? { Usage: 'Input' } : {}) } };
    const scopedIndex: ExplodedPreviewIndex = { available: true, declarations: [entry], diagnostics: [], tasks: [], unscheduledPrograms: [],
      programs: scope === 'program' ? [{ kind: 'program', name: 'Owner', sourcePath, routines: [] }] : [],
      aois: scope === 'aoi' ? [{ kind: 'aoi', name: 'Owner', sourcePath, routines: [] }] : [],
    };
    const bytes = Uint8Array.from(new TextEncoder().encode(xml));
    const projectedSource: VerifiedExplodedPreviewSource = { entries: [{ path: sourcePath, sizeBytes: bytes.length }],
      readBytes: vi.fn(() => Promise.reject(new Error('Unexpected complete-owner read'))), readXmlDeclaration: vi.fn(async () => bytes),
    };
    render(<ACDSelectedContent index={scopedIndex} source={projectedSource} selection={{ kind: 'declaration', entry }} showRaw={showRaw} />);
    await act(async () => {
      const loaded = await mocks.declaration.mock.results[0].value;
      expect(loaded.model?.value.description).toBe(description);
    });
    expect(await screen.findByText(description, { normalizer: value => value })).toBeVisible();
    expect(projectedSource.readBytes).not.toHaveBeenCalled();
    expect(screen.queryByText('Normalized properties')).not.toBeInTheDocument();
  });

  it('retains the existing datatype description presentation', async () => {
    mocks.declaration.mockResolvedValue({ model: { kind: 'dataType', value: {
      name: 'Described', description: '  Existing datatype description\nnext line  ', resolution: 'Declared', members: [],
    } }, sourceElementPath: '/DataType', sourceElements: [element('DataType', '/DataType', { Name: 'Described' }),
      element('Members', '/DataType/Members', {}, '/DataType')], diagnostics: [] });
    render(<ACDSelectedContent index={index} source={source} selection={dataType('Described')} showRaw={showRaw} />);
    expect(await screen.findByText('  Existing datatype description\nnext line  ', { normalizer: value => value })).toBeVisible();
  });

  it('loads one scoped declaration and expands its supported structures and arrays', async () => {
    mocks.declaration.mockResolvedValue(tagResult());
    const selection = declaration();
    render(<ACDSelectedContent index={index} source={source} selection={selection} showRaw={showRaw} />);
    expect(await screen.findByRole('row', { name: 'ExportedMarker current' })).toBeVisible();
    expect(mocks.declaration).toHaveBeenCalledWith(source, index, selection.entry, {
      signal: expect.any(AbortSignal), resourceLimits: { maxSourceBytes: 150_000_000, maxFiles: 10_000 },
    });
    expect(mocks.properties).not.toHaveBeenCalled();
    expect(source.readBytes).not.toHaveBeenCalled();
    expect(screen.queryByText('Normalized properties')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Expand Value' }));
    expect(screen.getByRole('row', { name: /Value\.Count.*17/ })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Expand Value.Samples' }));
    expect(screen.getByRole('row', { name: /Value\.Samples\[1\].*8/ })).toBeVisible();
  });

  it('renders required datatype schema without borrowing values from another declaration', async () => {
    const result = tagResult();
    result.model.value.data = [];
    mocks.declaration.mockResolvedValue({ ...result, dataTypeCatalog: [
      { name: 'Pair', resolution: 'Declared', members: [{ name: 'Count', dataType: 'DINT' }] },
    ] });
    render(<ACDSelectedContent index={index} source={source} selection={declaration()} showRaw={showRaw} />);
    await screen.findByRole('row', { name: 'ExportedMarker current' });
    fireEvent.click(screen.getByRole('button', { name: 'Expand Value' }));
    expect(screen.getByRole('row', { name: /Value\.Count.*DINT/ })).toBeVisible();
    expect(screen.queryByRole('cell', { name: '17' })).not.toBeInTheDocument();
  });

  it.each(['programParameter', 'programLocalTag', 'aoiParameter', 'aoiLocalTag'] as const)(
    'renders %s with exported attributes and explicit default values', async kind => {
      mocks.declaration.mockResolvedValue({
        model: { kind, value: { name: 'Demand', dataType: 'DINT', usage: 'Input', comments: [], defaultValue: '12',
          defaultData: [{ format: 'Decorated', values: [{ kind: 'atomic', dataType: 'DINT', value: '12' }] }] } },
        sourceElements: [element('Parameter', '/Parameter[1]', { Name: 'Demand', ExportedMarker: kind })],
        sourceElementPath: '/Parameter[1]', sourceIndexComplete: false, diagnostics: [],
      });
      const scope = kind.startsWith('program') ? 'program' : 'aoi';
      render(<ACDSelectedContent index={index} source={source} selection={{ kind: 'declaration', entry: {
        kind: kind.endsWith('Parameter') ? 'parameter' : 'localTag', name: 'Demand', scope,
        ownerPath: `${scope}/Owner.xml`, sourcePath: `${scope}/Owner.xml`, inline: true, attributes: { Name: 'Demand' },
      } }} showRaw={showRaw} />);
      expect(await screen.findByRole('row', { name: `ExportedMarker ${kind}` })).toBeVisible();
      expect(screen.queryByText('Normalized properties')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /Decorated/ }));
      fireEvent.click(screen.getByRole('button', { name: /DINT/ }));
      expect(screen.getByRole('row', { name: 'Value 12' })).toBeVisible();
    },
  );

  it('shows datatype members and table-only exported attributes with exact Raw access', async () => {
    mocks.declaration.mockResolvedValue({
      model: { kind: 'dataType', value: { name: 'Pair', resolution: 'Declared', members: [{ name: 'Count', dataType: 'DINT' }] } },
      sourceElements: [element('DataType', '/DataType[1]', { Name: 'Pair', FutureType: 'exact' }),
        element('Members', '/DataType[1]/Members[1]', {}, '/DataType[1]'),
        element('Member', '/DataType[1]/Members[1]/Member[1]', { Name: 'Count', FutureMember: '010.0' }, '/DataType[1]/Members[1]')],
      sourceElementPath: '/DataType[1]', diagnostics: [],
    });
    render(<ACDSelectedContent index={index} source={source} selection={dataType('Pair')} showRaw={showRaw} />);
    expect(await screen.findByRole('row', { name: /Count DINT/ })).toBeVisible();
    fireEvent.click(screen.getByRole('tab', { name: 'other' }));
    expect(screen.getByRole('row', { name: 'FutureType exact' })).toBeVisible();
    expect(screen.queryByRole('textbox', { name: 'Find exported element' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Member: Count/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View original' }));
    expect(showRaw).toHaveBeenCalledWith('DataTypes/Pair.xml');
  });

  it('distinguishes unavailable declaration content from an exported empty datatype', async () => {
    mocks.declaration.mockResolvedValueOnce({ diagnostics: [{ code: 'PROTECTED_PREVIEW_DECLARATION', path: 'owner.xml',
      message: 'This declaration is protected. Inspect its original file.' }] });
    const { rerender } = render(<ACDSelectedContent index={index} source={source} selection={declaration()} showRaw={showRaw} />);
    expect(await screen.findByText('This declaration is protected. Inspect its original file.')).toBeVisible();
    expect(screen.queryByText('No members are defined for this data type.')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
    expect(showRaw).toHaveBeenCalledOnce();
    mocks.declaration.mockResolvedValue({ model: { kind: 'dataType', value: { name: 'Empty', resolution: 'Declared', members: [] } },
      sourceElements: [element('DataType', '/DataType[1]', { Name: 'Empty' }), element('Members', '/DataType[1]/Members[1]', {}, '/DataType[1]')],
      sourceElementPath: '/DataType[1]', diagnostics: [] });
    rerender(<ACDSelectedContent index={index} source={source} selection={dataType('Empty')} showRaw={showRaw} />);
    expect(await screen.findByText('No members are defined for this data type.')).toBeVisible();
    expect(screen.queryByText('This declaration is protected. Inspect its original file.')).not.toBeInTheDocument();
  });

  it('rejects late results from another scope or capture and aborts the old request', async () => {
    let resolveOld!: (value: ReturnType<typeof tagResult>) => void;
    mocks.declaration.mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve; })).mockResolvedValue(tagResult('new-scope'));
    const { rerender, unmount } = render(<ACDSelectedContent index={index} source={source} selection={declaration()} showRaw={showRaw} />);
    const oldSignal = mocks.declaration.mock.calls[0][3].signal as AbortSignal;
    rerender(<ACDSelectedContent index={index} source={source} selection={declaration('Value', 'Programs/Other/Other.xml')} showRaw={showRaw} />);
    expect(oldSignal.aborted).toBe(true);
    expect(await screen.findByRole('row', { name: 'ExportedMarker new-scope' })).toBeVisible();
    await act(async () => { resolveOld(tagResult('old-scope')); });
    expect(screen.queryByRole('row', { name: 'ExportedMarker old-scope' })).not.toBeInTheDocument();
    const currentSignal = mocks.declaration.mock.calls[1][3].signal as AbortSignal;
    unmount();
    expect(currentSignal.aborted).toBe(true);
  });

  it.each(['controller', 'task', 'program', 'aoi', 'module'] as const)('shows only exported %s properties', async kind => {
    const selection: ACDContentSelection = { kind: 'properties', entry: { kind, name: 'Definition', sourcePath: `${kind}.xml`, attributes: { Name: 'Definition' } } };
    mocks.properties.mockResolvedValue({ model: { kind, value: { name: 'Definition', category: 'Chassis', slot: 3,
      normalizedDefaultNeverExported: 999, scheduledProgramNames: [] } },
      sourceElements: [element('Definition', '/Definition[1]', { Name: 'Definition', ExportedMarker: `  ${kind}  ` })],
      sourceElementPath: '/Definition[1]', sourceIndexComplete: false, diagnostics: [] });
    render(<ACDSelectedContent index={index} source={source} selection={selection} showRaw={showRaw} />);
    const row = await screen.findByRole('row', { name: `ExportedMarker ${kind}` });
    expect(within(row).getAllByRole('cell')[1].textContent).toBe(`  ${kind}  `);
    expect(mocks.properties).toHaveBeenCalledWith(source, index, selection.entry, {
      signal: expect.any(AbortSignal), resourceLimits: { maxSourceBytes: 150_000_000, maxFiles: 10_000 },
    });
    expect(mocks.declaration).not.toHaveBeenCalled();
    expect(screen.queryByText('normalizedDefaultNeverExported')).not.toBeInTheDocument();
    expect(screen.queryByText('Normalized properties')).not.toBeInTheDocument();
  });

  it('shows module header attributes without a source browser and retains exact Raw access', async () => {
    mocks.properties.mockResolvedValue({ model: { kind: 'module', value: { name: 'Rack', category: 'Chassis', slot: 3 } },
      sourceElements: [element('Module', '/Module[1]', { Name: 'Rack', FutureModule: 'original' }),
        element('Ports', '/Module[1]/Ports[1]', {}, '/Module[1]'),
        element('Port', '/Module[1]/Ports[1]/Port[1]', { Id: '1', Address: '3', FuturePort: 'exact port' }, '/Module[1]/Ports[1]'),
        element('Communications', '/Module[1]/Communications[1]', {}, '/Module[1]'),
        element('Connections', '/Module[1]/Communications[1]/Connections[1]', {}, '/Module[1]/Communications[1]'),
        element('Connection', '/Module[1]/Communications[1]/Connections[1]/Connection[1]', { Name: 'Main', FutureConnection: 'exact connection' }, '/Module[1]/Communications[1]/Connections[1]')],
      sourceElementPath: '/Module[1]', diagnostics: [] });
    render(<ACDSelectedContent index={index} source={source} selection={{ kind: 'properties', entry: {
      kind: 'module', name: 'Rack', sourcePath: 'Modules/Rack.xml', attributes: { Name: 'Rack' },
    } }} showRaw={showRaw} />);
    expect(await screen.findByText('Chassis · Slot 3')).toBeVisible();
    expect(screen.getByRole('row', { name: 'FutureModule original' })).toBeVisible();
    expect(screen.queryByRole('textbox', { name: 'Find exported element' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Export root' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View original' }));
    expect(showRaw).toHaveBeenCalledWith('Modules/Rack.xml');
  });

  it('renders motion and message configuration from the selected declaration only', async () => {
    const result = tagResult();
    mocks.declaration.mockResolvedValue({ ...result, model: { kind: 'tag', value: { ...result.model.value, data: [
      { format: 'Axis', values: [{ kind: 'configuration', elementName: 'AxisParameters', attributes: { MotionGroup: 'Group', MaxSpeed: '010.0' } }] },
      { format: 'Message', values: [{ kind: 'configuration', elementName: 'MessageParameters', attributes: { MessageType: 'CIP Generic', ServiceCode: '0e' } }] },
    ] } } });
    render(<ACDSelectedContent index={index} source={source} selection={declaration()} showRaw={showRaw} />);
    expect(await screen.findByRole('region', { name: 'AxisParameters' })).toHaveTextContent('MaxSpeed010.0');
    expect(screen.getByRole('region', { name: 'MessageParameters' })).toHaveTextContent('ServiceCode0e');
  });

  it('keeps original inspection usable after a failed load without exposing raw errors', async () => {
    mocks.properties.mockRejectedValue(new Error('internal XML reader trace'));
    render(<ACDSelectedContent index={index} source={source} selection={{ kind: 'properties', entry: {
      kind: 'controller', name: 'Controller', sourcePath: 'Controller.xml', attributes: { Name: 'Controller' },
    } }} showRaw={showRaw} />);
    expect(await screen.findByText(/could not be displayed/)).toBeVisible();
    expect(screen.queryByText('internal XML reader trace')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
    expect(showRaw).toHaveBeenCalledOnce();
  });

  it('does not display normalized defaults when exported evidence is unavailable', async () => {
    mocks.properties.mockResolvedValue({ model: { kind: 'task', value: { name: 'Cycle', rate: 0, priority: 0 } }, diagnostics: [] });
    render(<ACDSelectedContent index={index} source={source} selection={{ kind: 'properties', entry: {
      kind: 'task', name: 'Cycle', sourcePath: 'Tasks/Cycle.xml', attributes: { Name: 'Cycle' },
    } }} showRaw={showRaw} />);
    expect(await screen.findByText(/Exported attributes are unavailable/)).toBeVisible();
    expect(screen.queryByText('Normalized properties')).not.toBeInTheDocument();
    expect(screen.queryByRole('row', { name: 'rate 0' })).not.toBeInTheDocument();
  });

  it('hides retained details immediately when the captured source changes', async () => {
    mocks.declaration.mockResolvedValueOnce(tagResult('old-capture')).mockReturnValue(new Promise(() => {}));
    const selection = declaration();
    const { rerender } = render(<ACDSelectedContent index={index} source={source} selection={selection} showRaw={showRaw} />);
    await screen.findByRole('row', { name: 'ExportedMarker old-capture' });
    const replacement = { ...source, entries: [] };
    rerender(<ACDSelectedContent index={index} source={replacement} selection={selection} showRaw={showRaw} />);
    expect(screen.queryByRole('row', { name: 'ExportedMarker old-capture' })).not.toBeInTheDocument();
    expect(screen.getByText('Loading selected content…')).toBeVisible();
  });
});
