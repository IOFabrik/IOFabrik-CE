import { readFileSync } from 'node:fs';
import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ReadTextFile } from '../../../../bindings/iofabrik/services/filesystemservice';
import { onEvent } from '../../../shared/runtime/events';
import { clearViewerCache } from '../../registry/viewer-cache';
import { parseL5XDocument } from '../shared/l5x-document';
import { buildOrganizerTree, organizerSelectionId } from '../shared/l5x-organizer-model';
import L5XViewer from './L5XViewer';
import MetadataInspector from './l5x/MetadataInspector';
import { clearAllTabStates, useTabs } from './l5x/useTabs';
import type { MetadataTarget } from './l5x/metadata-model';

vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({ ReadTextFile: vi.fn() }));
vi.mock('../../../shared/runtime/events', () => ({ onEvent: vi.fn(() => vi.fn()) }));

const source = readFileSync('src/viewers/components/shared/__fixtures__/l5x/properties-catalog.L5X', 'utf8');
const filePath = '/repo/Properties.L5X';
const organizer = () => within(screen.getByRole('navigation', { name: 'Project entries' }));
const open = (name: string) => fireEvent.click(organizer().getByRole('button', { name }));

beforeEach(() => {
  vi.clearAllMocks();
  clearAllTabStates();
  clearViewerCache();
  vi.mocked(ReadTextFile).mockResolvedValue({ success: true, content: source });
});

describe('exported properties in IOFabrik', () => {
  it.each<[MetadataTarget, string]>([
    [{ kind: 'controller' }, 'FutureController'],
    [{ kind: 'task', name: 'Cycle' }, 'FutureTask'],
    [{ kind: 'program', name: 'Main', uid: '100' }, 'FutureProgram'],
    [{ kind: 'aoi', name: 'Drive' }, 'FutureAOI'],
    [{ kind: 'data-type', name: 'Declared' }, 'FutureType'],
    [{ kind: 'module', name: 'Rack' }, 'FutureModule'],
    [{ kind: 'tag', name: 'Axis' }, 'FutureTag'],
  ])('uses original document objects for %j', (target, attribute) => {
    const parsed = parseL5XDocument(source);
    render(<MetadataInspector controller={parsed.controller!} document={parsed.data} target={target} />);
    const field = screen.getByRole('cell', { name: attribute });
    expect(field).toBeVisible();
    const table = within(field.closest('table')!);
    expect(table.getAllByRole('row')[1].firstElementChild).toHaveTextContent(/^Name$/);
    fireEvent.click(table.getByRole('columnheader', { name: /Attribute/ }));
    expect(table.getAllByRole('row')[1].firstElementChild).toHaveTextContent(/^Name$/);
    expect(screen.queryByRole('button', { name: 'Parent element' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Export root' })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Find exported element' })).not.toBeInTheDocument();
    expect(screen.queryByText('SchemaRevision')).not.toBeInTheDocument();
    expect(screen.queryByText(/\/RSLogix5000Content/)).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /^(Controller|Task|Program|AddOnInstructionDefinition|DataType|Module|Tag):/ })).not.toBeInTheDocument();
    expect(screen.queryByText('SoftwareRevision')).not.toBeInTheDocument();
    if (target.kind === 'controller') expect(screen.getByText('exact & value').textContent).toBe('  exact & value  ');
    if (target.kind === 'task') expect(screen.getByRole('row', { name: 'Rate 010.0' })).toBeVisible();
  });

  it('keeps the module configuration view inside the selected module', async () => {
    render(<L5XViewer filePath={filePath} />);
    await screen.findByRole('navigation', { name: 'Project entries' });
    fireEvent.change(screen.getByRole('textbox', { name: 'Find organizer entry' }), { target: { value: 'Rack' } });
    open('[0] 1756-L85E Rack');
    fireEvent.click(screen.getByRole('button', { name: 'Open Module configuration: Rack' }));
    const table = screen.getAllByRole('table', { name: 'Module: Rack attributes' }).find(item => !item.closest('.hidden'))!;
    expect(within(table).getByRole('row', { name: 'FutureModule module-value' })).toBeVisible();
    expect(within(table).getAllByRole('row')[1].firstElementChild).toHaveTextContent(/^Name$/);
    expect(screen.queryByRole('button', { name: /Ports/ })).not.toBeInTheDocument();
    expect(screen.queryByText('FuturePort')).not.toBeInTheDocument();
    expect(screen.queryByText('FutureController')).not.toBeInTheDocument();
    expect(screen.queryByText('FutureTask')).not.toBeInTheDocument();
    expect(screen.queryByText('SoftwareRevision')).not.toBeInTheDocument();
  });

  it('opens motion members and keeps unresolved references selectable', async () => {
    render(<L5XViewer filePath={filePath} />);
    await screen.findByRole('navigation', { name: 'Project entries' });
    fireEvent.click(organizer().getByRole('button', { name: 'Expand Motion' }));
    open('Axis');
    expect(screen.getByRole('region', { name: 'AxisParameters' })).toHaveTextContent('MaxSpeed010.0');
    expect(screen.getByRole('row', { name: 'FutureAxis ""'  })).toBeVisible();
    open('Orphan');
    expect(screen.getByRole('region', { name: 'CoordinateSystemParameters' })).toHaveTextContent('MotionGroupInstanceMissing');
    const tree = buildOrganizerTree(parseL5XDocument(source).controller!);
    const motion = tree.find(node => node.label === 'Motion Groups')!;
    expect(motion.children?.find(node => node.label === 'Unresolved Axes')?.children?.map(node => node.label)).toEqual(['Orphan']);
  });

  it('keeps same-name controller and program tags separate and resolves them after refresh', async () => {
    const properties = () => within(screen.getAllByRole('region', { name: 'Same Properties' })
      .find(region => !region.closest('.hidden'))!);
    render(<L5XViewer filePath={filePath} />);
    await screen.findByRole('navigation', { name: 'Project entries' });
    open('Controller Tags');
    fireEvent.click(screen.getAllByRole('row', { name: /^Same\s/ }).slice(-1)[0]);
    expect(properties().getByRole('row', { name: 'Marker controller' })).toBeVisible();
    fireEvent.click(organizer().getByRole('button', { name: 'Expand Main' }));
    open('Parameters and Local Tags');
    fireEvent.click(within(screen.getByRole('table', { name: 'Parameters and Local Tags' })).getByRole('button', { name: 'Expand Same' }));
    fireEvent.click(screen.getAllByRole('row', { name: /^Same\s/ }).slice(-1)[0]);
    expect(properties().getByRole('row', { name: 'Marker program' })).toBeVisible();
    vi.mocked(ReadTextFile).mockResolvedValue({ success: true, content: source.replace('Marker="program"', 'Marker="refreshed"') });
    const listener = vi.mocked(onEvent).mock.calls.find(call => call[0] === 'files-changed')![1];
    await act(async () => listener({ data: { path: filePath, eventType: 'write', isDir: false } }));
    expect(await properties().findByRole('row', { name: 'Marker refreshed' })).toBeVisible();
  });

  it('retains a tag owner through a rename followed by a UID collision', () => {
    const controller = parseL5XDocument(source).controller!;
    const original = controller.programs[0];
    const { result, rerender } = renderHook(({ programs }) => useTabs(filePath, programs), {
      initialProps: { programs: controller.programs },
    });
    act(() => result.current.openTab({ type: 'metadata', target: { kind: 'tag', name: 'Same', programName: 'Main', programUid: '100' } }, 'Same Properties'));
    const renamed = { ...original, name: 'Renamed' };
    rerender({ programs: [renamed] });
    expect(result.current.tabs[0].data).toMatchObject({ target: { programName: 'Renamed' } });
    const programs = [{ ...original, name: 'Other' }, renamed];
    rerender({ programs });
    const expected = { type: 'metadata' as const, target: { kind: 'tag' as const, name: 'Same', programName: 'Renamed', programUid: '100', ambiguousUid: true } };
    expect(organizerSelectionId({ ...controller, programs }, result.current.tabs[0].data, result.current.ambiguousProgramUids))
      .toBe(organizerSelectionId({ ...controller, programs }, expected, result.current.ambiguousProgramUids));
  });

  it('keeps routine content and its exact properties in the same tab', async () => {
    render(<L5XViewer filePath={filePath} />);
    await screen.findByRole('navigation', { name: 'Project entries' });
    fireEvent.click(organizer().getByRole('button', { name: 'Expand Main' }));
    open('Logic');
    const details = screen.getByText('Properties').closest('details')!;
    details.open = true;
    fireEvent(details, new Event('toggle'));
    const row = await screen.findByRole('row', { name: 'FutureRoutine routine-value' });
    expect(row).toBeVisible();
    expect(within(row.closest('table')!).getAllByRole('row')[1].firstElementChild).toHaveTextContent(/^Name$/);
    expect(screen.getByText('Value', { selector: 'span' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Routine: Logic' })).not.toBeInTheDocument();
    expect(screen.queryByText(/\/RSLogix5000Content/)).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Find exported element' })).not.toBeInTheDocument();
  });
});
