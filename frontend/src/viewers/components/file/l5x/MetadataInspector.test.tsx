import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { NormalizedController } from 'ladder-visualizer';
import MetadataInspector from './MetadataInspector';
import { resolveMetadataTarget, formatMetadataDimensions, formatMetadataValue, metadataTargetId, type MetadataTarget } from './metadata-model';
import { parseL5XDocument } from '../../shared/l5x-document';
import L5XEntityNavigator from '../../shared/L5XEntityNavigator';
import type { TabData } from './useTabs';
import { generateTabId } from './useTabs';

function controllerFixture(name = 'controller-rll-v35'): NormalizedController {
  const source = readFileSync(resolve('src/viewers/components/shared/__fixtures__/l5x', `${name}.L5X`), 'utf8');
  const { controller } = parseL5XDocument(source);
  if (!controller) throw new Error('Expected usable fixture controller');
  return controller;
}

function richController(): NormalizedController {
  const controller = controllerFixture();
  controller.programs = [{ name: 'Main', uid: '18446744073709551615', parentUid: '18446744073709551614',
    tags: [], localTags: [], parameters: [], routines: [{ name: 'Logic', type: 'RLL', rungs: [] }],
    mainRoutineName: 'Logic', executingTaskName: 'Cycle', verified: false, lastScanTime: 0,
    description: 'Program description', recipePhaseNames: 'PhaseA,PhaseB' },
    { name: 'Parent', uid: '18446744073709551614', tags: [], localTags: [], parameters: [], routines: [] }];
  controller.tasks = [{ name: 'Cycle', type: 'Periodic', rate: 0, watchdog: 0, inhibited: false,
    event: { timeoutEnabled: false }, scheduledProgramNames: ['Parent', 'Main', 'Missing'] }];
  controller.aois = [{ name: 'Motor', class: 'Standard', executePrescan: false, executePostscan: false,
    executeEnableInFalse: false, parameters: [], localTags: [], routines: [{ name: 'Logic', type: 'ST', rungs: [] }],
    createdDate: new Date('2026-10-03T10:00:00Z'), revisionNote: 'Line one\nLine two', helpText: 'Help '.repeat(100) }];
  controller.dataTypeCatalog = [{ name: 'Outer', class: 'User', resolution: 'Conflict', provenance: ['/one', '/two'],
    members: [{ name: 'Child', dataType: 'DINT', dimension: 0, dimensions: [2, 3], hidden: false,
      required: false, visible: false, defaultValue: 0 }] },
    { name: 'DINT', class: 'BuiltIn', resolution: 'Atomic', members: [] }];
  controller.modules = [{ name: 'Rack', id: 0, inhibited: false, majorFault: false, safetyEnabled: false,
    ports: [], connections: [] }, { name: 'Card', id: 1, parentModuleName: 'Rack',
    inhibited: false, majorFault: false, safetyEnabled: false, comments: ['first', 'second'],
    ports: [{ id: 0, type: 'Backplane', upstream: false, address: '0' }],
    connections: [{ name: 'Input', inputDataType: 'DINT', rpiMicroseconds: 0, unicast: false }] }];
  return controller;
}

describe('metadata values and relationships', () => {
  it('preserves absence, zero, false, strings, dates, and dimension order without guessing units', () => {
    expect([undefined, null, 0, false, '', '18446744073709551615'].map(formatMetadataValue))
      .toEqual(['Not supplied', 'Not supplied', '0', 'false', 'Empty string', '18446744073709551615']);
    expect(formatMetadataValue(new Date('2026-10-03T10:00:00Z'))).toBe('2026-10-03T10:00:00.000Z');
    expect(formatMetadataValue(new Date('invalid'))).toBe('Invalid date');
    expect(formatMetadataDimensions([3, 2])).toBe('[3][2]');
    expect(formatMetadataDimensions([], 0)).toBe('Scalar');
    expect(formatMetadataDimensions(undefined)).toBe('Not supplied');
  });

  it.each(['controller-rll-v35', 'program-rll-v35', 'aoi-v35', 'datatype-v35', 'module-v35',
    'document-envelope-v33', 'document-envelope-v34', 'document-envelope-v35'])
    ('resolves original objects from the sanitized %s fixture', fixture => {
      const controller = controllerFixture(fixture);
      const targets: MetadataTarget[] = [{ kind: 'controller' },
        ...controller.programs.map(program => ({ kind: 'program' as const, name: program.name, uid: program.uid })),
        ...controller.aois.map(aoi => ({ kind: 'aoi' as const, name: aoi.name })),
        ...(controller.dataTypeCatalog ?? controller.dataTypes).map(type => ({ kind: 'data-type' as const, name: type.name })),
        ...controller.modules.map(module => ({ kind: 'module' as const, name: module.name }))];
      for (const target of targets) {
        const model = resolveMetadataTarget(controller, target);
        expect(model).not.toBeNull();
        expect(model!.value).toHaveProperty('name');
      }
    });

  it('retains unsigned-long program IDs through the real public parser and inspector', () => {
    const parsed = parseL5XDocument(`<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="35.01" TargetType="Controller" TargetName="ExactIds">
      <Controller Name="ExactIds"><Programs><Program Name="Exact" UId="18446744073709551615" ParentUId="18446744073709551614" Verified="false" LastScanTime="0" /></Programs></Controller>
    </RSLogix5000Content>`);
    expect(parsed.controller?.programs[0].uid).toBe('18446744073709551615');
    render(<MetadataInspector document={parsed.data} controller={parsed.controller!} target={{ kind: 'program', name: 'Exact', uid: '18446744073709551615' }} onOpen={vi.fn()} />);
    expect(screen.getByRole('row', { name: 'UId 18446744073709551615' })).toBeInTheDocument();
    expect(screen.getByRole('row', { name: 'ParentUId 18446744073709551614' })).toBeInTheDocument();
    expect(screen.getByRole('row', { name: 'Verified false' })).toBeInTheDocument();
    expect(screen.getByRole('row', { name: 'LastScanTime 0' })).toBeInTheDocument();
  });

  it('uses a program UID after rename/reorder and never redirects a removed UID to a reused name', () => {
    const controller = richController();
    const target: MetadataTarget = { kind: 'program', name: 'Main', uid: '18446744073709551615' };
    const originalId = metadataTargetId(target);
    controller.programs.reverse();
    controller.programs[1].name = 'Renamed';
    expect(resolveMetadataTarget(controller, target)?.title).toBe('Renamed Metadata');
    expect(metadataTargetId({ ...target, name: 'Renamed' })).toBe(originalId);
    controller.programs[1].uid = '1';
    controller.programs[1].name = 'Main';
    expect(resolveMetadataTarget(controller, target)).toBeNull();
  });

  it('keeps duplicate-UID programs separate in a real partial document and leaves ambiguous parents unresolved', () => {
    const source = readFileSync(resolve('src/viewers/components/shared/__fixtures__/l5x/program-hierarchy-invalid-v35.L5X'), 'utf8');
    const parsed = parseL5XDocument(source);
    expect(parsed.success).toBe(true);
    expect(parsed.status).toBe('partial');
    const controller = parsed.controller!;
    const onSelect = vi.fn();
    render(<L5XEntityNavigator controller={controller} onOpen={onSelect} />);
    for (const name of ['DuplicateA', 'DuplicateB']) {
      fireEvent.click(screen.getByRole('button', { name }));
      const target = (onSelect.mock.lastCall![0] as Extract<TabData, { type: 'metadata' }>).target;
      expect(resolveMetadataTarget(controller, target)?.title).toBe(`${name} Metadata`);
    }
    const first = (onSelect.mock.calls[0][0] as Extract<TabData, { type: 'metadata' }>).target;
    const second = (onSelect.mock.calls[1][0] as Extract<TabData, { type: 'metadata' }>).target;
    expect(metadataTargetId(first)).not.toBe(metadataTargetId(second));
    expect(resolveMetadataTarget(controller, { kind: 'program', name: 'DuplicateB', uid: '10' })?.title).toBe('DuplicateB Metadata');
    controller.programs[2].parentUid = '10';
    const parent = resolveMetadataTarget(controller, { kind: 'program', name: 'MissingParent', uid: '11' })!
      .links.find(field => field.label === 'Parent UID');
    expect(parent).toMatchObject({ value: '10' });
    expect(parent?.link).toBeUndefined();
    controller.programs.reverse();
    expect(resolveMetadataTarget(controller, second)?.title).toBe('DuplicateB Metadata');
    controller.programs = controller.programs.filter(program => program.name !== 'DuplicateB');
    expect(resolveMetadataTarget(controller, second)).toBeNull();
  });

  it('links a data type and a parent module that are written in another letter case', () => {
    const controller = richController();
    controller.tags = [{ name: 'Level', tagType: 'Base', dataType: 'OUTER', scope: 'Controller' }];
    controller.modules[1].parentModuleName = 'RACK';
    controller.modules[1].connections[0].inputDataType = 'dint';
    expect(resolveMetadataTarget(controller, { kind: 'tag', name: 'Level' })!.links)
      .toContainEqual({ label: 'Data type', value: 'OUTER', link: { type: 'data-type', dataTypeName: 'Outer' } });
    const { links } = resolveMetadataTarget(controller, { kind: 'module', name: 'Card' })!;
    expect(links).toContainEqual({ label: 'Parent module', value: 'Rack', link: { type: 'metadata', target: { kind: 'module', name: 'Rack' } } });
    expect(links).toContainEqual({ label: 'Data type', value: 'dint', link: { type: 'data-type', dataTypeName: 'DINT' } });
  });

  it('disambiguates duplicate-UID routine and tag links by program name', () => {
    const controller = controllerFixture('program-hierarchy-invalid-v35');
    for (const program of controller.programs.slice(0, 2)) {
      program.mainRoutineName = 'Logic';
      program.routines = [{ name: 'Logic', type: 'RLL', rungs: [] }];
    }
    const first = resolveMetadataTarget(controller, { kind: 'program', name: 'DuplicateA', uid: '10' })!;
    const second = resolveMetadataTarget(controller, { kind: 'program', name: 'DuplicateB', uid: '10' })!;
    const linkedViews = (model: typeof first) => model.links.filter(field => field.link?.type === 'routine' || field.link?.type === 'program-declarations').map(field => field.link!);
    expect(linkedViews(second).map(link => link.type)).toEqual(['routine', 'program-declarations', 'program-declarations', 'program-declarations']);
    expect(linkedViews(second)).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'routine', programName: 'DuplicateB' }),
      expect.objectContaining({ type: 'program-declarations', programName: 'DuplicateB' }),
    ]));
    expect(linkedViews(first).map(generateTabId)).not.toEqual(linkedViews(second).map(generateTabId));
  });
});

describe('metadata inspector presentation', () => {
  it('renders one exported table, keeps links separate, and never falls back when headers are unavailable', () => {
    const parsed = parseL5XDocument(readFileSync('src/viewers/components/shared/__fixtures__/l5x/properties-catalog.L5X', 'utf8'));
    const onOpen = vi.fn();
    const target: MetadataTarget = { kind: 'program', name: 'Main' };
    const view = render(<MetadataInspector document={parsed.data} controller={parsed.controller!} target={target} onOpen={onOpen} />);
    expect(screen.getAllByRole('table')).toHaveLength(1);
    expect(screen.getByRole('row', { name: 'FutureProgram program-value' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /normalized details/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open Main routine: Logic' }));
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'routine', programName: 'Main', programUid: '100', routineName: 'Logic' }), 'Logic');
    view.rerender(<MetadataInspector document={{ ...parsed.data!, sourceElements: [] }} controller={parsed.controller!} target={target} onOpen={onOpen} />);
    expect(screen.getByText(/Exported attributes are unavailable/)).toBeVisible();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open Main routine: Logic' })).toBeVisible();
  });

  it('keeps parent navigation separate from property rendering', () => {
    const onOpen = vi.fn();
    render(<MetadataInspector controller={richController()} target={{ kind: 'program', name: 'Main' }} onOpen={onOpen} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open Parent UID: 18446744073709551614' }));
    expect(onOpen).toHaveBeenLastCalledWith({ type: 'metadata', target: { kind: 'program', name: 'Parent', uid: '18446744073709551614' } }, 'Parent Metadata');
  });

  it('preserves task schedule order and leaves unresolved references as text', () => {
    render(<MetadataInspector controller={richController()} target={{ kind: 'task', name: 'Cycle' }} onOpen={vi.fn()} />);
    const schedule = screen.getByRole('navigation', { name: 'Program schedule' });
    expect([...schedule.children].map(item => item.textContent)).toEqual(['Program 1: Parent', 'Program 2: Main', 'Program 3: Missing']);
    expect(within(schedule).queryByRole('button', { name: /Missing/ })).not.toBeInTheDocument();
  });

  it('uses the generic reference inspector for catalog provenance and keeps member navigation', async () => {
    const onOpen = vi.fn();
    render(<MetadataInspector controller={richController()} target={{ kind: 'data-type', name: 'Outer' }} onOpen={onOpen} />);
    expect(screen.getByRole('row', { name: 'resolution Conflict' })).toBeVisible();
    fireEvent.click(screen.getByText('provenance', { selector: 'summary' }));
    expect(await screen.findByRole('row', { name: '0 /one' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Open Member structure: 1' }));
    expect(onOpen).toHaveBeenCalledWith({ type: 'data-type', dataTypeName: 'Outer', view: 'table' }, 'Outer');
  });

  it('opens module parents and configuration without depending on array indexes', () => {
    const controller = richController();
    controller.modules.reverse();
    controller.modules[0].id = 17;
    const onOpen = vi.fn();
    render(<MetadataInspector controller={controller} target={{ kind: 'module', name: 'Card' }} onOpen={onOpen} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open Parent module: Rack' }));
    expect(onOpen).toHaveBeenLastCalledWith({ type: 'metadata', target: { kind: 'module', name: 'Rack' } }, 'Rack Metadata');
    fireEvent.click(screen.getByRole('button', { name: 'Open Module configuration: Card' }));
    expect(onOpen).toHaveBeenLastCalledWith({ type: 'module', moduleName: 'Card', moduleId: 17 }, 'Card');
  });

  it('bounds long schedules and resets visible links when the source refreshes', () => {
    const controller = richController();
    controller.tasks![0].scheduledProgramNames = Array.from({ length: 123 }, (_, i) => `Missing${i}`);
    const view = render(<MetadataInspector controller={controller} target={{ kind: 'task', name: 'Cycle' }} onOpen={vi.fn()} />);
    const links = within(screen.getByRole('navigation', { name: 'Program schedule' }));
    expect(links.queryByText('Program 51: Missing50')).not.toBeInTheDocument();
    fireEvent.click(links.getByRole('button', { name: 'Show next 50 links' }));
    expect(links.getByText('Program 51: Missing50')).toBeVisible();
    const updated = { ...controller, tasks: [{ ...controller.tasks![0], scheduledProgramNames: ['Main'] }] };
    view.rerender(<MetadataInspector controller={updated} target={{ kind: 'task', name: 'Cycle' }} onOpen={vi.fn()} />);
    expect(links.getByRole('button', { name: 'Open Program 1: Main' })).toBeVisible();
    expect(links.queryByRole('button', { name: 'Show next 50 links' })).not.toBeInTheDocument();
  });

  it('offers source inspection when a selected entity disappears', () => {
    const raw = vi.fn();
    render(<MetadataInspector controller={richController()} target={{ kind: 'task', name: 'Removed' }} onOpen={vi.fn()} onShowRaw={raw} />);
    expect(screen.getByText(/Select another item/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View Raw' }));
    expect(raw).toHaveBeenCalledOnce();
  });
});
