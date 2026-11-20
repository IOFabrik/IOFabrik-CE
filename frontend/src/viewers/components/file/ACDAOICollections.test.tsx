import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { indexExplodedPreview, type ExplodedPreviewIndex, type VerifiedExplodedPreviewSource } from 'ladder-visualizer';
import ACDSelectedContent from './ACDSelectedContent';
import { acdBrowseEntry, buildACDOrganizer } from './acd-organizer';
import type { OrganizerNode } from '../shared/l5x-organizer-model';

const root = 'RSLogix5000Content';
const path = (name: string) => `${root}/AddOnInstructionDefinitions/${name}/${name}.xml`;
const descendants = (nodes: readonly OrganizerNode[]): OrganizerNode[] => nodes.flatMap(node => [node, ...descendants(node.children ?? [])]);

async function captured(owners: Record<string, string>) {
  const files = {
    [`${root}/export-options.yaml`]: 'schema_version: 2\nserialization_format: Xml\nxml_attribute_per_line: false\nomit_export_date: true\nunsafe_skip_dependency_check: false\n',
    [`${root}/${root}.xml`]: '<RSLogix5000Content SoftwareRevision="34.01"><Controller Name="C"><AddOnInstructionDefinitions/></Controller></RSLogix5000Content>',
    ...owners,
  };
  const bytes = new Map(Object.entries(files).map(([name, text]) => [name, Uint8Array.from(new TextEncoder().encode(text))]));
  const source: VerifiedExplodedPreviewSource = {
    entries: [...bytes].map(([path, value]) => ({ path, sizeBytes: value.length })),
    readBytes: vi.fn(async (name, range) => bytes.get(name)!.slice(range.offset, range.offset + range.length)),
    readXmlDeclaration: vi.fn(async (name, kind, declaration) => {
      const original = new DOMParser().parseFromString(files[name as keyof typeof files], 'application/xml').documentElement;
      const envelope = original.cloneNode(false) as Element;
      const wrapper = original.ownerDocument.createElement(kind === 'parameter' ? 'Parameters' : 'LocalTags');
      for (const child of original.querySelectorAll(kind === 'parameter' ? 'Parameters > Parameter' : 'LocalTags > LocalTag')) {
        if (child.getAttribute('Name') === declaration) wrapper.appendChild(child.cloneNode(true));
      }
      envelope.appendChild(wrapper);
      return Uint8Array.from(new TextEncoder().encode(new XMLSerializer().serializeToString(envelope)));
    }),
    readXmlProperties: vi.fn(async name => {
      const original = new DOMParser().parseFromString(files[name as keyof typeof files], 'application/xml').documentElement;
      const envelope = original.cloneNode(false) as Element;
      for (const child of original.children) {
        if (['Description', 'RevisionNote', 'AdditionalHelpText', 'EncryptedData', 'EncodedData'].includes(child.tagName)) envelope.appendChild(child.cloneNode(true));
      }
      return Uint8Array.from(new TextEncoder().encode(new XMLSerializer().serializeToString(envelope)));
    }),
  };
  const index = await indexExplodedPreview(source);
  vi.mocked(source.readBytes).mockClear();
  return { source, index };
}

function collection(index: ExplodedPreviewIndex, owner: string, label: string) {
  const organizer = buildACDOrganizer(index);
  const ownerNode = descendants(organizer.tree).find(node => node.label === owner && node.icon === 'aoi')!;
  const node = ownerNode.children?.find(child => child.label === label)!;
  expect(node?.selectionId, `${owner} ${label} must open a collection`).toBeDefined();
  return organizer.selections.get(node.selectionId!)!;
}

afterEach(cleanup);

describe('AOI collections in the shared ACD shell', () => {
  it('renders actual AOI definition attributes and documentation without expanding its interface', async () => {
    const { index, source } = await captured({ [path('First')]: '<AddOnInstructionDefinition Name="First" Revision="2.3" Vendor="Fixture" ExecutePrescan="false"><Description><![CDATA[Definition description]]></Description><RevisionNote><![CDATA[Exact revision note]]></RevisionNote><AdditionalHelpText><![CDATA[Exact help text]]></AdditionalHelpText><Parameters><Parameter Name="Unrelated" DataType="DINT" Usage="Input"/></Parameters></AddOnInstructionDefinition>' });
    const entry = index.propertyEntries!.find(entry => entry.kind === 'aoi')!;
    const showRaw = vi.fn();
    render(<ACDSelectedContent index={index} source={source} selection={{ kind: 'properties', entry }} showRaw={showRaw} />);
    expect(await screen.findByRole('row', { name: 'Revision 2.3' })).toBeVisible();
    expect(screen.getByRole('row', { name: 'ExecutePrescan false' })).toBeVisible();
    expect(screen.getByText('Definition description')).toBeVisible();
    expect(screen.getByText('Exact revision note')).toBeVisible();
    expect(screen.getByText('Exact help text')).toBeVisible();
    expect(screen.queryByText('Unrelated')).not.toBeInTheDocument();
    expect(source.readXmlDeclaration).not.toHaveBeenCalled();
    expect(source.readBytes).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'View original' }));
    expect(showRaw).toHaveBeenCalledWith(path('First'));
  });

  it('opens AOI definition properties and selectable parameter/local collections without eager value reads', async () => {
    const { index, source } = await captured({ [path('First')]: '<AddOnInstructionDefinition Name="First" Revision="2.3"><Parameters><Parameter Name="Zulu" DataType="DINT" Usage="Input"/><Parameter Name="Alpha" DataType="BOOL" Usage="Output"/></Parameters><LocalTags/></AddOnInstructionDefinition>' });
    const organizer = buildACDOrganizer(index);
    const definition = descendants(organizer.tree).find(node => node.label === 'First' && node.icon === 'aoi')!;
    expect(organizer.selections.get(definition.selectionId!)?.selection).toMatchObject({ kind: 'properties', entry: { kind: 'aoi', sourcePath: path('First') } });
    const parameters = collection(index, 'First', 'Parameters');
    expect(parameters.selection).toMatchObject({ kind: 'collection', scope: 'aoi', ownerPath: path('First'), kinds: ['parameter'] });
    expect(collection(index, 'First', 'Local Tags').selection).toMatchObject({ kind: 'collection', scope: 'aoi', kinds: ['localTag'] });
    expect(source.readBytes).not.toHaveBeenCalled();
    render(<ACDSelectedContent index={index} source={source} selection={parameters.selection as Extract<typeof parameters.selection, { kind: 'collection' }>} showRaw={vi.fn()} />);
    const table = screen.getByRole('table', { name: 'First Parameters' });
    expect(within(table).getAllByRole('row').slice(1).map(row => row.textContent)).toEqual([expect.stringContaining('Alpha'), expect.stringContaining('Zulu')]);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Alpha' } });
    expect(within(table).queryByText('Zulu')).not.toBeInTheDocument();
    expect(within(table).getByText('Alpha')).toBeVisible();
    expect(source.readBytes).not.toHaveBeenCalled();
  });

  it('keeps equal-name AOI parameter collections distinct and renders only actual exported flags/defaults', async () => {
    const { index, source } = await captured({
      [path('First')]: '<AddOnInstructionDefinition Name="First"><Parameters><Parameter Name="Demand" DataType="DINT" Usage="Input" Required="true" Visible="false" ExternalAccess="Read Only"><Description><![CDATA[  exact parameter text\nsecond line  ]]></Description><DefaultData Format="Decorated"><DataValue DataType="DINT" Value="18"/></DefaultData></Parameter><Parameter Name="MissingFlags" DataType="BOOL" Usage="Output"/></Parameters></AddOnInstructionDefinition>',
      [path('Other')]: '<AddOnInstructionDefinition Name="Other"><Parameters><Parameter Name="Demand" DataType="DINT" Usage="Input"><DefaultData Format="Decorated"><DataValue DataType="DINT" Value="99"/></DefaultData></Parameter></Parameters></AddOnInstructionDefinition>',
    });
    const first = collection(index, 'First', 'Parameters'), other = collection(index, 'Other', 'Parameters');
    expect(acdBrowseEntry(index, first.selection).id).not.toBe(acdBrowseEntry(index, other.selection).id);
    const showRaw = vi.fn();
    render(<ACDSelectedContent index={index} source={source} selection={first.selection as Extract<typeof first.selection, { kind: 'collection' }>} showRaw={showRaw} />);
    fireEvent.click(screen.getByRole('button', { name: /Demand/ }));
    expect(await screen.findByRole('row', { name: 'Required true' })).toBeVisible();
    expect(screen.getByRole('row', { name: 'Visible false' })).toBeVisible();
    expect(screen.getByRole('row', { name: 'ExternalAccess Read Only' })).toBeVisible();
    expect(screen.getByText('  exact parameter text\nsecond line  ', { normalizer: value => value })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /Decorated/ }));
    fireEvent.click(within(screen.getByRole('table', { name: 'Decorated values' })).getByRole('button'));
    expect(screen.getByRole('row', { name: 'Value 18' })).toBeVisible();
    expect(screen.queryByRole('row', { name: 'Value 99' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View original' }));
    expect(showRaw).toHaveBeenCalledWith(path('First'));
    fireEvent.click(screen.getByRole('button', { name: /MissingFlags/ }));
    await screen.findByRole('row', { name: 'Name MissingFlags' });
    expect(screen.queryByRole('row', { name: /^Required / })).not.toBeInTheDocument();
    expect(screen.queryByRole('row', { name: /^Visible / })).not.toBeInTheDocument();
    expect(source.readBytes).not.toHaveBeenCalled();
    expect(vi.mocked(source.readXmlDeclaration!).mock.calls.every(([name]) => name === path('First'))).toBe(true);
  });

  it('expands AOI structured and array local defaults, preserves inline kind, and retains exact original', async () => {
    const { index, source } = await captured({ [path('First')]: '<AddOnInstructionDefinition Name="First"><Parameters><Parameter Name="State" DataType="DINT" Usage="Input"/></Parameters><LocalTags><LocalTag Name="State" DataType="Pair" Dimensions="2"><DefaultData Format="Decorated"><Array DataType="Pair" Dimensions="2"><Element Index="[1]"><Structure DataType="Pair"><DataValueMember Name="Count" DataType="DINT" Value="37"/></Structure></Element></Array></DefaultData></LocalTag></LocalTags></AddOnInstructionDefinition>' });
    const entry = collection(index, 'First', 'Local Tags'), showRaw = vi.fn();
    render(<ACDSelectedContent index={index} source={source} selection={entry.selection as Extract<typeof entry.selection, { kind: 'collection' }>} showRaw={showRaw} />);
    const table = screen.getByRole('table', { name: 'First Local Tags' });
    expect(within(table).getAllByText('State')).toHaveLength(1);
    fireEvent.click(within(table).getByRole('button', { name: /State/ }));
    expect(await screen.findByRole('row', { name: 'Dimensions 2' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /Decorated/ }));
    fireEvent.click(within(screen.getByRole('table', { name: 'Decorated values' })).getByRole('button'));
    fireEvent.click(within(screen.getByRole('table', { name: 'Array elements' })).getByRole('button'));
    fireEvent.click(within(screen.getByRole('table', { name: 'Structures' })).getByRole('button'));
    fireEvent.click(within(screen.getByRole('table', { name: 'Members' })).getByRole('button'));
    expect(screen.getByRole('row', { name: 'Value 37' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'View original' }));
    expect(showRaw).toHaveBeenCalledWith(path('First'));
  });

  it('keeps absent, empty and unreadable AOI collections distinct while a healthy declaration remains usable', async () => {
    const { index, source } = await captured({ [path('First')]: '<AddOnInstructionDefinition Name="First"><Parameters/><LocalTags><LocalTag DataType="DINT"/><LocalTag Name="Healthy" DataType="DINT"><DefaultData Format="Decorated"><DataValue DataType="DINT" Value="7"/></DefaultData></LocalTag></LocalTags></AddOnInstructionDefinition>',
      [path('Absent')]: '<AddOnInstructionDefinition Name="Absent"/>' });
    const selected = collection(index, 'First', 'Local Tags');
    render(<ACDSelectedContent index={index} source={source} selection={selected.selection as Extract<typeof selected.selection, { kind: 'collection' }>} showRaw={vi.fn()} />);
    expect(screen.getByText(/Some declaration metadata is unavailable/)).toBeVisible();
    expect(screen.queryByText('Local Tags: Empty in the exported owner.')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Healthy/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Decorated/ }));
    fireEvent.click(within(screen.getByRole('table', { name: 'Decorated values' })).getByRole('button'));
    expect(screen.getByRole('row', { name: 'Value 7' })).toBeVisible();
    cleanup();
    const absent = collection(index, 'Absent', 'Local Tags');
    render(<ACDSelectedContent index={index} source={source} selection={absent.selection as Extract<typeof absent.selection, { kind: 'collection' }>} showRaw={vi.fn()} />);
    expect(screen.getByText('Local Tags: Not supplied in the exported owner.')).toBeVisible();
  });

  it('isolates equal local names across AOIs and leaves protected defaults explicit beside healthy entries', async () => {
    const { index, source } = await captured({
      [path('First')]: '<AddOnInstructionDefinition Name="First"><LocalTags><LocalTag Name="State" DataType="DINT"><EncodedData>protected</EncodedData></LocalTag><LocalTag Name="Healthy" DataType="DINT"><DefaultData Format="Decorated"><DataValue DataType="DINT" Value="7"/></DefaultData></LocalTag></LocalTags></AddOnInstructionDefinition>',
      [path('Other')]: '<AddOnInstructionDefinition Name="Other"><LocalTags><LocalTag Name="State" DataType="DINT"><DefaultData Format="Decorated"><DataValue DataType="DINT" Value="99"/></DefaultData></LocalTag></LocalTags></AddOnInstructionDefinition>',
    });
    const first = collection(index, 'First', 'Local Tags'), other = collection(index, 'Other', 'Local Tags');
    expect(first.id).not.toBe(other.id);
    const showRaw = vi.fn();
    const { rerender } = render(<ACDSelectedContent index={index} source={source} selection={first.selection as Extract<typeof first.selection, { kind: 'collection' }>} showRaw={showRaw} />);
    fireEvent.click(screen.getByRole('button', { name: /State/ }));
    expect(await screen.findByText('The selected declaration could not supply a supported model. Inspect its captured original file.')).toBeVisible();
    expect(screen.queryByRole('row', { name: 'Value 0' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Healthy/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Decorated/ }));
    fireEvent.click(within(screen.getByRole('table', { name: 'Decorated values' })).getByRole('button'));
    expect(screen.getByRole('row', { name: 'Value 7' })).toBeVisible();
    rerender(<ACDSelectedContent index={index} source={source} selection={other.selection as Extract<typeof other.selection, { kind: 'collection' }>} showRaw={showRaw} />);
    fireEvent.click(screen.getByRole('button', { name: /State/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Decorated/ }));
    fireEvent.click(within(screen.getByRole('table', { name: 'Decorated values' })).getByRole('button'));
    expect(screen.getByRole('row', { name: 'Value 99' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'View original' }));
    expect(showRaw).toHaveBeenLastCalledWith(path('Other'));
  });
});
