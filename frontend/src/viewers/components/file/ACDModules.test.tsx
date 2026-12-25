import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { indexExplodedPreview, type ExplodedPreviewIndex, type ExplodedPreviewPropertyEntry, type VerifiedExplodedPreviewSource } from 'ladder-visualizer';
import ACDSelectedContent from './ACDSelectedContent';
import { buildACDOrganizer } from './acd-organizer';
import type { OrganizerNode } from '../shared/l5x-organizer-model';

afterEach(cleanup);
const root = 'RSLogix5000Content';
const encode = (text: string) => Uint8Array.from(new TextEncoder().encode(text));
const descendants = (nodes: OrganizerNode[]): OrganizerNode[] => nodes.flatMap(node => [node, ...descendants(node.children ?? [])]);

async function moduleSource() {
  const module = `${root}/Modules/PhysicalDevice.xml`;
  const processor = `${root}/Modules/Local.xml`;
  const processorXML = '<Module Name="Local" CatalogNumber="1756-L73" ProductType="14" ParentModule="Local" ParentModPortId="1"><Ports><Port Id="1" Type="ICP" Address="0" Upstream="true"><Bus Size="17"/></Port></Ports></Module>';
  const projection = '<Module Name="Rack" CatalogNumber="1734-AENT" ParentModule="Local" ParentModPortId="1"><Ports><Port Id="1" Type="ICP" Address="2" Upstream="true"/><Port Id="2" Type="PointIO"><Bus Size="16"/></Port></Ports><Communications><ConfigTag ConfigSize="14" FutureConfig="actual"/><Connections><Connection Name="Main" RPI="12000" FutureConnection="exact"><InputTag DataType="AB:Input:I:0"/></Connection></Connections></Communications></Module>';
  const originals = { [module]: projection.replace('<ConfigTag ConfigSize="14" FutureConfig="actual"/>', '<ConfigTag ConfigSize="14" FutureConfig="actual"><Data>PRIVATE_VALUES</Data></ConfigTag>'), [processor]: processorXML };
  const files: Record<string, string> = {
    [`${root}/export-options.yaml`]: 'schema_version: 2\nserialization_format: Xml\nxml_attribute_per_line: false\nomit_export_date: true\nunsafe_skip_dependency_check: false\n',
    [`${root}/RSLogix5000Content.xml`]: '<RSLogix5000Content SoftwareRevision="34.01"><Controller Name="Controller" ProcessorType="1756-L73"/></RSLogix5000Content>',
    ...originals,
  };
  const readBytes = vi.fn(async (path: string, range: { offset: number; length: number }) => {
    if (path.includes('/Modules/')) throw new Error('Navigation and details must not read original module values.');
    return encode(files[path]).slice(range.offset, range.offset + range.length);
  });
  const source: VerifiedExplodedPreviewSource = {
    entries: Object.entries(files).map(([path, text]) => ({ path, sizeBytes: encode(text).length })), readBytes,
    readXmlMetadata: vi.fn(async path => encode(path === module ? projection : processorXML)),
    readXmlProperties: vi.fn(async path => encode(path === module ? projection : processorXML)),
  };
  const index = await indexExplodedPreview(source);
  return { source, index, module, projection };
}

describe('ACD modules through the installed package', () => {
  it('uses the canonical local backplane and actual parent bus while retaining physical module selection', async () => {
    const { index, source, module } = await moduleSource();
    const organizer = buildACDOrganizer(index);
    const tree = organizer.tree.find(node => node.label === 'I/O Configuration')!;
    expect(tree.children?.map(node => node.label)).toEqual(['Backplane (17 slots)']);
    const backplane = tree.children![0];
    expect(backplane.children?.map(node => node.label)).toEqual(['[0] 1756-L73 Controller', '[2] 1734-AENT Rack']);
    const rack = backplane.children![1];
    expect(rack.children?.map(node => node.label)).toEqual(['Point I/O (16 slots)']);
    expect(organizer.selections.get(rack.selectionId!)?.selection).toMatchObject({ kind: 'properties', entry: { sourcePath: module, name: 'Rack' } });
    expect(source.readXmlProperties).not.toHaveBeenCalled();
  });

  it('opens the captured module ports, buses, connections and configuration headers without loading values', async () => {
    const { index, source, module } = await moduleSource();
    const entry = index.propertyEntries!.find(entry => entry.sourcePath === module)!;
    const showRaw = vi.fn();
    render(<ACDSelectedContent index={index} source={source} selection={{ kind: 'properties', entry }} showRaw={showRaw} />);
    expect(await screen.findByRole('row', { name: 'CatalogNumber 1734-AENT' })).toBeVisible();
    expect(screen.queryByRole('textbox', { name: 'Find exported element' })).not.toBeInTheDocument();
    // The selected table uses module attributes. Keep nested exported metadata
    // in the bounded projection and preserve its physical Raw destination.
    const bytes = await vi.mocked(source.readXmlProperties!).mock.results[0].value;
    const xml = new DOMParser().parseFromString(new TextDecoder().decode(bytes), 'text/xml');
    expect(xml.querySelector('Port[Id="2"] > Bus')?.getAttribute('Size')).toBe('16');
    expect(xml.querySelector('Connection[Name="Main"]')?.getAttribute('FutureConnection')).toBe('exact');
    expect(xml.querySelector('ConfigTag')?.getAttribute('ConfigSize')).toBe('14');
    expect(xml.querySelector('ConfigTag')?.getAttribute('FutureConfig')).toBe('actual');
    expect(screen.queryByText('PRIVATE_VALUES')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View original' }));
    expect(showRaw).toHaveBeenCalledWith(module);
    expect(source.readXmlProperties).toHaveBeenCalledTimes(1);
  });

  it('keeps duplicate module names tied to distinct originals and leaves unreadable details reachable', async () => {
    const entry = (sourcePath: string): ExplodedPreviewPropertyEntry => ({ kind: 'module', name: 'Same', sourcePath, attributes: { Name: 'Same' } });
    const entries = [entry(`${root}/Modules/one.xml`), entry(`${root}/Modules/two.xml`)];
    const index: ExplodedPreviewIndex = { available: true, tasks: [], programs: [], unscheduledPrograms: [], aois: [], declarations: [], propertyEntries: entries, diagnostics: [] };
    const organizer = buildACDOrganizer(index);
    const nodes = descendants(organizer.tree.find(node => node.label === 'I/O Configuration')!.children ?? []);
    expect(new Set(nodes.filter(node => node.selectionId).map(node => node.selectionId)).size).toBe(2);
    expect(nodes.filter(node => node.selectionId).map(node => organizer.selections.get(node.selectionId!)?.selection.entry?.sourcePath)).toEqual(entries.map(entry => entry.sourcePath));
    expect(nodes.filter(node => node.selectionId).every(node => node.notice?.includes('unavailable'))).toBe(true);
    const source: VerifiedExplodedPreviewSource = { entries: entries.map(entry => ({ path: entry.sourcePath, sizeBytes: 1 })),
      readBytes: vi.fn(), readXmlProperties: vi.fn(async () => { throw new Error('unreadable'); }),
    };
    const showRaw = vi.fn();
    render(<ACDSelectedContent index={index} source={source} selection={{ kind: 'properties', entry: entries[1] }} showRaw={showRaw} />);
    expect(await screen.findByText(/The selected content could not be displayed/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
    expect(showRaw).toHaveBeenCalledWith(entries[1].sourcePath);
  });
});
