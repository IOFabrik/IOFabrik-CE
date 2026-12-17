import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExplodedPreviewDeclaration, ExplodedPreviewIndex, VerifiedExplodedPreviewSource } from 'ladder-visualizer';
import ACDSelectedContent, { type ACDContentSelection } from './ACDSelectedContent';
import { DataTypeTable } from './l5x/DataTypeTable';

const mocks = vi.hoisted(() => ({ declaration: vi.fn() }));
vi.mock('ladder-visualizer', async importOriginal => ({
  ...await importOriginal<typeof import('ladder-visualizer')>(),
  loadExplodedPreviewDeclaration: (...args: unknown[]) => mocks.declaration(...args),
}));
const owner = 'RSLogix5000Content/Programs/Main/Main.xml';
const entry = (name: string, kind: ExplodedPreviewDeclaration['kind'] = 'tag', scope: ExplodedPreviewDeclaration['scope'] = 'controller', ownerPath?: string): ExplodedPreviewDeclaration => ({
  name, kind, scope, ownerPath, sourcePath: ownerPath ?? `RSLogix5000Content/Tags/${name}.xml`, dataType: 'DINT',
  attributes: { Name: name, DataType: 'DINT', ...(kind === 'parameter' ? { Usage: 'Input' } : {}) },
});
const index = (declarations: ExplodedPreviewDeclaration[]): ExplodedPreviewIndex => ({
  available: true, declarations, diagnostics: [], tasks: [], programs: [{ kind: 'program', name: 'Main', sourcePath: owner, routines: [] }],
  aois: [], unscheduledPrograms: [],
});
const collection = (scope = 'controller', ownerPath = '', kinds = ['tag']): ACDContentSelection => ({
  kind: 'collection', scope, ownerPath, kinds, name: scope === 'controller' ? 'Controller Tags' : 'Parameters and Local Tags',
} as unknown as ACDContentSelection);
const source: VerifiedExplodedPreviewSource = { entries: [], readBytes: vi.fn() };
const tagResult = (name: string, value: string) => ({ model: { kind: 'tag', value: { name, dataType: 'DINT', value, tagType: 'Base', scope: 'Controller' } }, diagnostics: [] });
beforeEach(() => { vi.clearAllMocks(); });
afterEach(cleanup);

describe('captured ACD declaration collections', () => {
  it('opens canonical datatype targets from mixed-case declaration and default references', async () => {
    const parameter = entry('Input', 'parameter', 'program', owner), type = entry('Pair', 'dataType');
    const onOpen = vi.fn();
    mocks.declaration.mockResolvedValue({ model: { kind: 'programParameter', value: {
      name: 'Input', dataType: 'pair', usage: 'Input',
      defaultData: [{ format: 'Decorated', values: [{ kind: 'structure', dataType: 'pair', members: [] }] }],
    } }, dataTypeCatalog: [{ name: 'Pair', class: 'User', resolution: 'Declared', members: [] }], diagnostics: [] });
    render(<ACDSelectedContent index={index([parameter, type])} source={source} selection={{ kind: 'declaration', entry: parameter }} showRaw={vi.fn()} onOpen={onOpen} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Data type: pair' }));
    expect(onOpen).toHaveBeenCalledWith({ kind: 'declaration', entry: type });
    fireEvent.click(screen.getByRole('button', { name: /Decorated/ }));
    fireEvent.click(within(screen.getByRole('table', { name: 'Decorated values' })).getByRole('button'));
    const links = screen.getAllByRole('button', { name: 'Open Data type: pair' });
    expect(links).toHaveLength(2);
    fireEvent.click(links[1]);
    expect(onOpen).toHaveBeenLastCalledWith({ kind: 'declaration', entry: type });
  });

  it('links a mixed-case self member to its actual indexed definition', async () => {
    const actual = await vi.importActual<typeof import('ladder-visualizer')>('ladder-visualizer');
    mocks.declaration.mockImplementation(actual.loadExplodedPreviewDeclaration);
    const declaration: ExplodedPreviewDeclaration = { kind: 'dataType', name: 'Node', scope: 'controller', sourcePath: 'RSLogix5000Content/DataTypes/Node.xml', attributes: { Name: 'Node', Class: 'User' } };
    const bytes = Uint8Array.from(new TextEncoder().encode('<DataType Name="Node" Class="User"><Members><Member Name="Next" DataType="node" Dimension="0"/></Members></DataType>'));
    const captured: VerifiedExplodedPreviewSource = { entries: [{ path: declaration.sourcePath, sizeBytes: bytes.length }], readBytes: async (_path, range) => bytes.slice(range.offset, range.offset + range.length) };
    const onOpen = vi.fn();
    render(<ACDSelectedContent index={index([declaration])} source={captured} selection={{ kind: 'declaration', entry: declaration }} showRaw={vi.fn()} onOpen={onOpen} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open Node' }));
    expect(onOpen).toHaveBeenCalledWith({ kind: 'declaration', entry: declaration });
  });

  it.each(['unnamed inline declaration', 'unreadable split declaration'])('keeps %s distinct from an exported empty collection', async failure => {
    const actual = await vi.importActual<typeof import('ladder-visualizer')>('ladder-visualizer');
    const root = 'RSLogix5000Content', broken = root + '/Programs/Main/Tags/Broken.xml';
    const files: Record<string, string> = {
      [root + '/export-options.yaml']: 'schema_version: 2\nserialization_format: Xml\nxml_attribute_per_line: false\nomit_export_date: true\nunsafe_skip_dependency_check: false\n',
      [root + '/' + root + '.xml']: '<RSLogix5000Content SoftwareRevision="34.01"><Controller Name="C"><Programs/></Controller></RSLogix5000Content>',
      [owner]: `<Program Name="Main"><Tags>${failure.startsWith('unnamed') ? '<Tag DataType="DINT"/>' : ''}</Tags><Routines/></Program>`,
      ...(failure.startsWith('unreadable') ? { [broken]: '<Tag Name="Broken" DataType="DINT"/>' } : {}),
    };
    const captured: VerifiedExplodedPreviewSource = {
      entries: Object.entries(files).map(([path, text]) => ({ path, sizeBytes: new TextEncoder().encode(text).length })),
      readBytes: async (path, range) => {
        if (path === broken) throw new Error('Captured declaration is unreadable');
        return Uint8Array.from(new TextEncoder().encode(files[path])).slice(range.offset, range.offset + range.length);
      },
    };
    const selected = await actual.indexExplodedPreview(captured);
    expect(selected.programs[0].declarationCollections).toContain('tag');
    expect(selected.diagnostics.length).toBeGreaterThan(0);
    render(<ACDSelectedContent index={selected} source={captured} selection={collection('program', owner, ['tag'])} showRaw={vi.fn()} />);
    expect(screen.queryByText('Tags: Empty in the exported owner.')).not.toBeInTheDocument();
    expect(screen.getByText(/Some declaration metadata is unavailable/)).toBeVisible();
  });

  it('does not label an inspected scalar value as unloaded', async () => {
    mocks.declaration.mockResolvedValue(tagResult('Value', '42'));
    render(<ACDSelectedContent index={index([entry('Value')])} source={source} selection={collection()} showRaw={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /Value/ }));
    expect(await screen.findByRole('cell', { name: '42' })).toBeVisible();
    expect(screen.queryByText('Not loaded')).not.toBeInTheDocument();
  });

  it('shows every controller record once, sorts and filters without transferring value bodies', () => {
    const selected = index([entry('Zulu'), entry('Alpha'), entry('Alpha', 'tag', 'program', owner)]);
    render(<ACDSelectedContent index={selected} source={source} selection={collection()} showRaw={vi.fn()} />);
    const rows = screen.getByRole('table', { name: 'Controller Tags' });
    expect(within(rows).getAllByText('Alpha')).toHaveLength(1);
    expect(within(rows).getAllByText('Zulu')).toHaveLength(1);
    expect(within(rows).getAllByText('Inspect value')).toHaveLength(2);
    expect(within(rows).getAllByRole('row')[1]).toHaveTextContent('Alpha');
    fireEvent.click(screen.getByRole('button', { name: 'Sort by Name' }));
    expect(within(rows).getAllByRole('row')[1]).toHaveTextContent('Zulu');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Find program declaration' }), { target: { value: 'Zulu' } });
    expect(within(rows).queryByText('Alpha')).not.toBeInTheDocument();
    expect(within(rows).getByText('Zulu')).toBeVisible();
    expect(mocks.declaration).not.toHaveBeenCalled();
    expect(source.readBytes).not.toHaveBeenCalled();
  });

  it('retains collection kind and exact owner for equal-name declarations and original links', async () => {
    const declarations = [entry('Shared'), entry('Shared', 'tag', 'program', owner), entry('Shared', 'parameter', 'program', owner),
      entry('Shared', 'localTag', 'program', owner), entry('Shared', 'tag', 'program', 'RSLogix5000Content/Programs/Other/Other.xml')];
    const selected = index(declarations), showRaw = vi.fn();
    mocks.declaration.mockResolvedValue(tagResult('Shared', '42'));
    render(<ACDSelectedContent index={selected} source={source} selection={collection('program', owner, ['tag', 'parameter', 'localTag'])} showRaw={showRaw} />);
    const table = screen.getByRole('table', { name: 'Parameters and Local Tags' });
    expect(within(table).getAllByText('Shared')).toHaveLength(3);
    expect(within(table).getByText('Tags')).toBeVisible();
    expect(within(table).getByText('Parameters')).toBeVisible();
    expect(within(table).getByText('Local Tags')).toBeVisible();
    fireEvent.click(within(within(table).getByRole('row', { name: /Shared DINT Tags/ })).getByRole('button', { name: 'Expand Shared' }));
    await screen.findByRole('cell', { name: '42' });
    expect(mocks.declaration).toHaveBeenCalledWith(source, selected, declarations[1], expect.objectContaining({ signal: expect.any(AbortSignal) }));
    fireEvent.click(screen.getByRole('button', { name: 'View original' }));
    expect(showRaw).toHaveBeenCalledWith(owner);
  });

  it('cancels a collapsed selected value and does not replace the next row with its late result', async () => {
    let resolveOld!: (value: ReturnType<typeof tagResult>) => void;
    mocks.declaration.mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve; })).mockResolvedValue(tagResult('Second', '29'));
    render(<ACDSelectedContent index={index([entry('First'), entry('Second')])} source={source} selection={collection()} showRaw={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /First/ }));
    const signal = mocks.declaration.mock.calls[0][3].signal as AbortSignal;
    fireEvent.click(screen.getByRole('button', { name: /Second/ }));
    expect(signal.aborted).toBe(true);
    expect(await screen.findByRole('cell', { name: '29' })).toBeVisible();
    await act(async () => { resolveOld(tagResult('First', '991')); });
    expect(screen.queryByRole('cell', { name: '991' })).not.toBeInTheDocument();
  });

  it('keeps a failed record explicit while another declaration remains usable', async () => {
    mocks.declaration.mockResolvedValueOnce({ diagnostics: [{ message: 'This declaration is protected. Inspect its original file.' }] })
      .mockResolvedValue(tagResult('Second', '7'));
    render(<ACDSelectedContent index={index([entry('First'), entry('Second')])} source={source} selection={collection()} showRaw={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: /First/ }));
    expect(await screen.findByText('This declaration is protected. Inspect its original file.')).toBeVisible();
    expect(screen.queryByRole('cell', { name: '0' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Second/ }));
    expect(await screen.findByRole('cell', { name: '7' })).toBeVisible();
  });

  it('searches indexed metadata and displays an inline parameter default from the bounded reader', async () => {
    const actual = await vi.importActual<typeof import('ladder-visualizer')>('ladder-visualizer');
    mocks.declaration.mockImplementation(actual.loadExplodedPreviewDeclaration);
    const parameter = { ...entry('Demand', 'parameter', 'program', owner), inline: true as const, attributes: { Name: 'Demand', DataType: 'DINT', Usage: 'Input', ExternalAccess: 'Read Only' } };
    const lower = { ...entry('Lower', 'parameter', 'program', owner), inline: true as const, attributes: { Name: 'Lower', DataType: 'DINT', Usage: 'input' } };
    const local = { ...entry('Demand', 'localTag', 'program', owner), inline: true as const };
    const xml = Uint8Array.from(new TextEncoder().encode('<Program Name="Main"><Parameters><Parameter Name="Demand" DataType="DINT" Usage="Input" ExternalAccess="Read Only"><DefaultData Format="Decorated"><DataValue DataType="DINT" Value="18"/></DefaultData></Parameter></Parameters></Program>'));
    const captured: VerifiedExplodedPreviewSource = { entries: [{ path: owner, sizeBytes: xml.length }],
      readBytes: vi.fn(() => Promise.reject(new Error('Unexpected complete owner read'))), readXmlDeclaration: vi.fn(async () => xml) };
    render(<ACDSelectedContent index={index([parameter, lower, local])} source={captured}
      selection={collection('program', owner, ['tag', 'parameter', 'localTag'])} showRaw={vi.fn()} />);
    expect(screen.queryByRole('group', { name: 'Filter by Usage' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Find program declaration' }), { target: { value: 'Read Only' } });
    const table = screen.getByRole('table', { name: 'Parameters and Local Tags' });
    expect(within(table).queryByText('Lower')).not.toBeInTheDocument();
    expect(within(table).getAllByText('Demand')).toHaveLength(1);
    fireEvent.click(within(table).getByRole('button', { name: /Demand/ }));
    expect(await screen.findByRole('row', { name: 'ExternalAccess Read Only' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /Decorated/ }));
    fireEvent.click(screen.getByRole('button', { name: /DINT/ }));
    expect(screen.getByRole('row', { name: 'Value 18' })).toBeVisible();
    expect(captured.readBytes).not.toHaveBeenCalled();
    expect(captured.readXmlDeclaration).toHaveBeenCalledWith(owner, 'parameter', 'Demand', expect.any(Number));
  });

  it('expands actual multidimensional indexes and nested members without loading another tag', async () => {
    const actual = await vi.importActual<typeof import('ladder-visualizer')>('ladder-visualizer');
    mocks.declaration.mockImplementation(actual.loadExplodedPreviewDeclaration);
    const declaration = { ...entry('Samples'), dataType: 'DINT', attributes: { Name: 'Samples', TagType: 'Base', DataType: 'DINT', Dimensions: '2,2' } };
    const xml = Uint8Array.from(new TextEncoder().encode('<Tag Name="Samples" TagType="Base" DataType="DINT" Dimensions="2,2"><Data Format="Decorated"><Array DataType="DINT" Dimensions="2,2"><Element Index="[0,0]" Value="3"/><Element Index="[1,1]" Value="29"/></Array></Data></Tag>'));
    const other = entry('Unrelated');
    const captured: VerifiedExplodedPreviewSource = { entries: [{ path: declaration.sourcePath, sizeBytes: xml.length }, { path: other.sourcePath, sizeBytes: 100 }],
      readBytes: vi.fn(async (path, range) => { expect(path).toBe(declaration.sourcePath); return xml.slice(range.offset, range.offset + range.length); }) };
    render(<ACDSelectedContent index={index([declaration, other])} source={captured} selection={collection()} showRaw={vi.fn()} />);
    expect(captured.readBytes).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Samples/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Expand Samples' }));
    const actualRow = screen.getByRole('cell', { name: 'Samples[1,1]' }).closest('tr')!;
    expect(within(actualRow).getByRole('cell', { name: '29' })).toBeVisible();
    expect(mocks.declaration).toHaveBeenCalledTimes(1);
  });

  it('distinguishes absent declaration collections from exported empty collections', () => {
    const selected = { ...index([]), programs: [{ ...index([]).programs[0], declarationCollections: ['tag', 'parameter'] as const }] };
    render(<ACDSelectedContent index={selected} source={source} selection={collection('program', owner, ['tag', 'parameter', 'localTag'])} showRaw={vi.fn()} />);
    expect(screen.getByText('Parameters: Empty in the exported owner.')).toBeVisible();
    expect(screen.getByText('Local Tags: Not supplied in the exported owner.')).toBeVisible();
    expect(mocks.declaration).not.toHaveBeenCalled();
  });

  it('binds a selected request to the captured source cancellation scope', async () => {
    const bound: VerifiedExplodedPreviewSource = { entries: [], readBytes: vi.fn() };
    const withSignal = vi.fn((_signal: AbortSignal) => bound), scopedSource = { ...source, withSignal };
    mocks.declaration.mockReturnValue(new Promise(() => {}));
    const selected = entry('Value');
    const { unmount } = render(<ACDSelectedContent index={index([selected])} source={scopedSource} selection={{ kind: 'declaration', entry: selected }} showRaw={vi.fn()} />);
    expect(withSignal).toHaveBeenCalledWith(expect.any(AbortSignal));
    const signal = withSignal.mock.calls[0][0] as AbortSignal;
    expect(mocks.declaration).toHaveBeenCalledWith(bound, expect.anything(), selected, expect.objectContaining({ signal }));
    unmount();
    expect(signal.aborted).toBe(true);
  });

  it('retains a selected tag text representation and makes absent values explicit', async () => {
    const declaration = entry('Value');
    mocks.declaration.mockResolvedValue({ model: { kind: 'tag', value: { name: 'Value', dataType: 'DINT', tagType: 'Base', scope: 'Controller',
      data: [{ format: 'L5K', text: '  [1,2]\n  ', values: [] }] } }, diagnostics: [] });
    const { rerender } = render(<ACDSelectedContent index={index([declaration])} source={source}
      selection={{ kind: 'declaration', entry: declaration }} showRaw={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /L5K/ }));
    expect(within(screen.getByRole('region', { name: 'Source value text' })).getByText('  [1,2]\n  ', { normalizer: text => text })).toBeVisible();
    mocks.declaration.mockResolvedValue({ model: { kind: 'tag', value: { name: 'Value', dataType: 'DINT', tagType: 'Base', scope: 'Controller', data: [] } }, diagnostics: [] });
    rerender(<ACDSelectedContent index={index([declaration])} source={source}
      selection={{ kind: 'declaration', entry: declaration }} showRaw={vi.fn()} />);
    expect(await screen.findByText('Value not supplied. View the original to inspect the captured declaration.')).toBeVisible();
    expect(screen.queryByRole('cell', { name: '0' })).not.toBeInTheDocument();
  });

  it('keeps an alias without an exported data type readable and preserves its alias source', async () => {
    const actual = await vi.importActual<typeof import('ladder-visualizer')>('ladder-visualizer');
    mocks.declaration.mockImplementation(actual.loadExplodedPreviewDeclaration);
    const declaration = { ...entry('AliasValue'), dataType: undefined, attributes: { Name: 'AliasValue', TagType: 'Alias', AliasFor: 'CapturedTarget' } };
    const xml = Uint8Array.from(new TextEncoder().encode('<Tag Name="AliasValue" TagType="Alias" AliasFor="CapturedTarget"/>'));
    const captured: VerifiedExplodedPreviewSource = { entries: [{ path: declaration.sourcePath, sizeBytes: xml.length }],
      readBytes: vi.fn(async (_path, range) => xml.slice(range.offset, range.offset + range.length)) };
    render(<ACDSelectedContent index={index([declaration, entry('UnrelatedType', 'dataType')])} source={captured} selection={{ kind: 'declaration', entry: declaration }} showRaw={vi.fn()} onOpen={vi.fn()} />);
    expect(await screen.findByRole('row', { name: 'AliasFor CapturedTarget' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /Open Data type/ })).not.toBeInTheDocument();
  });

  it('keeps unavailable member type references explicit with original access', async () => {
    const declaration = entry('Pair', 'dataType');
    mocks.declaration.mockResolvedValue({ model: { kind: 'dataType', value: { name: 'Pair', class: 'User', resolution: 'Declared', members: [
      { name: 'Future', dataType: 'MissingType', dimension: 0 },
    ] } }, diagnostics: [], dataTypeCatalog: [{ name: 'MissingType', class: 'Unknown', resolution: 'Unresolved', members: [] }] });
    const showRaw = vi.fn();
    render(<ACDSelectedContent index={index([declaration])} source={source} selection={{ kind: 'declaration', entry: declaration }} showRaw={showRaw} onOpen={vi.fn()} />);
    expect(await screen.findByText('The exported type definition is unavailable. View the original to inspect its type reference.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Open MissingType' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View original' }));
    expect(showRaw).toHaveBeenCalledWith(declaration.sourcePath);
  });

  it('opens actual type declarations through tag links and reuses the same target reference', async () => {
    const declaration = entry('Value'), type = { ...entry('Pair', 'dataType'), sourcePath: 'RSLogix5000Content/DataTypes/Pair.xml' };
    const onOpen = vi.fn();
    mocks.declaration.mockResolvedValue({ model: { kind: 'tag', value: { name: 'Value', dataType: 'Pair', tagType: 'Base', scope: 'Controller', data: [] } },
      dataTypeCatalog: [{ name: 'Pair', class: 'User', resolution: 'Declared', members: [{ name: 'Count', dataType: 'DINT', dimension: 0 }] }], diagnostics: [] });
    render(<ACDSelectedContent index={index([declaration, type])} source={source} selection={{ kind: 'declaration', entry: declaration }} showRaw={vi.fn()} onOpen={onOpen} />);
    const button = await screen.findByRole('button', { name: 'Open Data type: Pair' });
    fireEvent.click(button); fireEvent.click(button);
    expect(onOpen).toHaveBeenNthCalledWith(1, { kind: 'declaration', entry: type });
    expect(onOpen).toHaveBeenNthCalledWith(2, { kind: 'declaration', entry: type });
  });
});

describe('datatype member links', () => {
  it('distinguishes a conflicting definition from an exported empty datatype', () => {
    render(<DataTypeTable dataType={{ name: 'Duplicate', class: 'User', resolution: 'Conflict', members: [] }} />);
    expect(screen.getByText('Conflicting definitions were supplied for this data type. Inspect the originals to resolve the conflict.')).toBeVisible();
    expect(screen.queryByText('No members are defined for this data type.')).not.toBeInTheDocument();
  });
  it('supports a self-reference without recursion and refuses ambiguous catalog matches', () => {
    const self = { name: 'Node', class: 'User' as const, resolution: 'Declared' as const, members: [{ name: 'Next', dataType: 'Node', dimension: 0 }] }, onSelect = vi.fn();
    const { rerender } = render(<DataTypeTable dataType={self} allDataTypes={[self]} onDataTypeSelect={onSelect} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open Node' }));
    expect(onSelect).toHaveBeenCalledWith(self);
    rerender(<DataTypeTable dataType={self} allDataTypes={[self, { ...self }]} onDataTypeSelect={onSelect} />);
    expect(screen.queryByRole('button', { name: 'Open Node' })).not.toBeInTheDocument();
  });
});
