import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { L5XNavigationTree } from '../../shared/L5XEntityNavigator';
import type { ExplodedPreviewIndex, ExplodedPreviewOwner } from 'ladder-visualizer';
import { ACDPreviewSnapshot, ACDPreviewStatus } from '../../../../../bindings/iofabrik/services/models';
import type { OrganizerNode } from '../../shared/l5x-organizer-model';
import type { CapturedComparison } from './useACDComparison';
import { buildRoutinePairs } from './model';
import { buildDeclarationPairs } from './declaration-model';
import { buildPropertyPairs } from './property-model';
import { applyACDNavigationSummaries, buildACDNavigation, type ACDNavigationSummary } from './navigation';

const owner = (name: string): ExplodedPreviewOwner => ({ kind: 'program', name, sourcePath: `${name}.xml`, routines: [
  { id: `${name}/Logic.xml`, sourcePath: `${name}/Logic.xml`, name: 'Logic', type: 'RLL' },
] });
const index = (): ExplodedPreviewIndex => ({ available: true, controllerName: 'Machine', programs: [owner('Main'), owner('Spare')],
  unscheduledPrograms: [owner('Spare')], aois: [{ ...owner('Valve'), kind: 'aoi' }],
  tasks: [{ name: 'Periodic', sourcePath: 'Task.xml', scheduledPrograms: ['Main'] }], diagnostics: [],
  declarations: [
    { name: 'Speed', kind: 'tag', scope: 'controller', sourcePath: 'Speed.xml', attributes: {} },
    { name: 'Ready', kind: 'tag', scope: 'program', ownerPath: 'Main.xml', sourcePath: 'Main.xml', attributes: {} },
    { name: 'Start', kind: 'parameter', scope: 'program', ownerPath: 'Main.xml', sourcePath: 'Main.xml', attributes: {} },
    { name: 'Enable', kind: 'parameter', scope: 'aoi', ownerPath: 'Valve.xml', sourcePath: 'Valve.xml', attributes: {} },
    { name: 'State', kind: 'localTag', scope: 'aoi', ownerPath: 'Valve.xml', sourcePath: 'Valve.xml', attributes: {} },
    { name: 'Position', kind: 'dataType', scope: 'controller', sourcePath: 'Position.xml', attributes: { Class: 'User' } },
  ], propertyEntries: [
    { name: 'Machine', kind: 'controller', sourcePath: 'Controller.xml', attributes: { Name: 'Machine' } },
    { name: 'Main', kind: 'program', sourcePath: 'Main.xml', attributes: { Name: 'Main', UId: '1', UseAsFolder: 'true' } },
    { name: 'Spare', kind: 'program', sourcePath: 'Spare.xml', attributes: { Name: 'Spare', UId: '2', ParentUId: '1' } },
    { name: 'Periodic', kind: 'task', sourcePath: 'Task.xml', attributes: { Name: 'Periodic' } },
    { name: 'Valve', kind: 'aoi', sourcePath: 'Valve.xml', attributes: { Name: 'Valve' } },
    { name: 'Local', kind: 'module', sourcePath: 'Local.xml', attributes: { Name: 'Local' } },
  ],
});
const pair = (previous = index(), current = index()): CapturedComparison => ({ key: 'capture',
  previous: { side: { kind: 'ref', path: 'Machine.ACD', ref: 'old' }, index: previous,
    snapshot: new ACDPreviewSnapshot({ status: ACDPreviewStatus.ACDPreviewVerified }) },
  current: { side: { kind: 'ref', path: 'Machine.ACD', ref: 'new' }, index: current,
    snapshot: new ACDPreviewSnapshot({ status: ACDPreviewStatus.ACDPreviewVerified }) },
});
const flatten = (tree: OrganizerNode[]): OrganizerNode[] => tree.flatMap(node => [node, ...flatten(node.children ?? [])]);
const settled = (comparison: CapturedComparison): Record<string, ACDNavigationSummary> => {
  const navigation = buildACDNavigation(comparison, {}, { complete: false });
  return Object.fromEntries([...navigation.destinations.values()].flatMap(destination => destination.pairIds)
    .map(id => [id, { available: true, changed: 0, sourceChanged: false }]));
};

describe('ACD metadata organizer', () => {
  it('builds L5X destinations before comparing without flattening declarations or showing packaging files', () => {
    const { tree, destinations } = buildACDNavigation(pair(), {}, { complete: false });
    expect(tree.map(node => node.label)).toEqual(['Controller Machine', 'Tasks', 'Assets', 'Logical Model', 'I/O Configuration']);
    const tasks = tree.find(node => node.label === 'Tasks')!;
    expect(tasks.children?.map(node => node.label)).toEqual(['Periodic', 'Unscheduled']);
    expect(tasks.children?.[0].children?.map(node => node.label)).toEqual(['Main']);
    expect(tasks.children?.[1].children?.map(node => node.label)).toEqual(['Spare']);
    const main = flatten(tasks.children ?? []).find(node => node.label === 'Main')!;
    expect(main.selectionId).toBeDefined();
    expect(main.children?.map(node => node.label)).toEqual(['Parameters and Local Tags', 'Logic']);
    const grouped = destinations.get(main.children![0].selectionId!)!;
    expect(grouped.kind).toBe('declarations');
    expect(grouped.pairIds).toHaveLength(2);
    const aoi = flatten(tree).find(node => node.label === 'Valve')!;
    expect(aoi.children?.map(node => node.label)).toEqual(['Parameters', 'Local Tags', 'Routines']);
    expect(flatten(tree).some(node => /manifest|generator|original|packaging/i.test(node.label))).toBe(false);
    expect(flatten(tree).find(node => node.label === 'Position')?.selectionId).toBeDefined();
    expect(flatten(tree).find(node => node.label === 'Local')?.selectionId).toBeDefined();
  });

  it('keeps all entries stable during scanning, then filters unchanged but retains unavailable and source-only entries', () => {
    const comparison = pair(), summaries = settled(comparison);
    const routines = buildRoutinePairs(comparison.previous.index, comparison.current.index);
    summaries[routines.find(routine => routine.ownerName === 'Main')!.id] = { available: true, changed: 0, sourceChanged: true };
    summaries[routines.find(routine => routine.ownerName === 'Spare')!.id] = { available: false, changed: 0, sourceChanged: false };
    const pending = buildACDNavigation(comparison, summaries, { complete: false });
    expect(flatten(pending.tree).filter(node => node.label === 'Logic')).toHaveLength(3);
    expect(flatten(pending.tree).map(node => node.key)).toEqual(flatten(buildACDNavigation(comparison, {}, { complete: false }).tree).map(node => node.key));
    const complete = buildACDNavigation(comparison, summaries, { complete: true });
    const visible = flatten(complete.tree);
    expect(visible.filter(node => node.label === 'Logic')).toHaveLength(4); // Tasks and Logical Model destinations.
    expect(visible.some(node => node.label === 'Controller Tags')).toBe(false);
    expect(visible.filter(node => node.label === 'Logic' && node.notice === 'Source changed')).toHaveLength(2);
    expect(visible.filter(node => node.label === 'Logic').every(node => node.change === undefined)).toBe(true);
    expect(visible.some(node => node.notice === 'Comparison unavailable')).toBe(true);
    const context = buildACDNavigation(comparison, summaries, { complete: true, showUnchanged: true });
    expect(flatten(context.tree).some(node => node.label === 'Controller Tags')).toBe(true);
  });

  it('shows visible comparison statuses without inventing PLC change counts', () => {
    const comparison = pair(), summaries = settled(comparison);
    const routines = buildRoutinePairs(comparison.previous.index, comparison.current.index);
    summaries[routines.find(routine => routine.ownerName === 'Main')!.id] = { available: true, changed: 0, sourceChanged: true };
    summaries[routines.find(routine => routine.ownerName === 'Spare')!.id] = { available: false, changed: 0, sourceChanged: false };
    delete summaries[routines.find(routine => routine.ownerName === 'Valve')!.id];
    const navigation = buildACDNavigation(comparison, summaries, { complete: false });
    const all = flatten(navigation.tree);
    expect(all.find(node => node.label === 'Logic' && node.notice === 'Not compared')?.statusLabel).toBe('Pending');
    render(createElement(L5XNavigationTree, { tree: navigation.tree, onSelect: () => {} }));
    fireEvent.click(screen.getByRole('button', { name: 'Expand Main' }));
    fireEvent.click(screen.getByRole('button', { name: 'Expand Spare' }));
    const sourceOnly = screen.getByRole('button', { name: 'Program Main / Logic' });
    expect(within(sourceOnly).getByText('Source changed')).toBeVisible();
    expect(sourceOnly).toHaveAccessibleDescription('Source changed');
    expect(within(sourceOnly).queryByText(/Modified|Added|Removed/)).toBeNull();
    expect(within(screen.getByRole('button', { name: 'Program Spare / Logic' })).getByText('Unavailable')).toBeVisible();
  });

  it('counts one routine and each changed declaration, without counting source-only differences', () => {
    const comparison = pair(), summaries = settled(comparison);
    for (const routine of buildRoutinePairs(comparison.previous.index, comparison.current.index)) {
      summaries[routine.id] = { available: true, changed: 24, sourceChanged: false, kind: 'modified' };
    }
    for (const declaration of buildDeclarationPairs(comparison.previous.index, comparison.current.index).filter(item => item.scope === 'program')) {
      summaries[declaration.id] = { available: true, changed: 8, sourceChanged: false, kind: 'modified' };
    }
    const tree = buildACDNavigation(comparison, summaries, { complete: false }).tree;
    expect(flatten(tree).find(node => node.label === 'Logic')?.change?.count).toBe(1);
    expect(flatten(tree).find(node => node.label === 'Parameters and Local Tags')?.change?.count).toBe(2);
  });

  it('enriches logical relationships only after completion and retains removed entities', () => {
    const previous = index(), current = { ...index(), programs: [owner('Main')], unscheduledPrograms: [] };
    const comparison = pair(previous, current);
    const initial = buildACDNavigation(comparison, {}, { complete: false });
    expect(initial.tree.find(node => node.label === 'Logical Model')?.children).toEqual([]);
    const complete = buildACDNavigation(comparison, {}, { complete: true, showUnchanged: true });
    const logical = complete.tree.find(node => node.label === 'Logical Model')!;
    expect(logical.children?.map(node => node.label)).toEqual(['Main']);
    expect(logical.children?.[0].children?.some(node => node.label === 'Spare')).toBe(true);
    expect(flatten(complete.tree).some(node => node.label === 'Spare')).toBe(true);
  });

  it('keeps property entries reachable when relationship metadata is unavailable', () => {
    const original = index();
    const partial = { ...original, programs: [], aois: [], tasks: [] };
    const navigation = buildACDNavigation(pair(partial, partial), {}, { complete: false });
    const ids = new Set([...navigation.destinations.values()].flatMap(destination => destination.pairIds));
    const entries = flatten(navigation.tree);
    expect(entries.some(node => node.label === 'Periodic' && node.selectionId)).toBe(true);
    expect(entries.some(node => node.label === 'Main' && node.selectionId)).toBe(true);
    expect(entries.some(node => node.label === 'Valve' && node.selectionId)).toBe(true);
    expect(buildPropertyPairs(partial, partial).every(property => ids.has(property.id))).toBe(true);
  });

  it('reuses captured navigation without rereading metadata and clears old annotations', () => {
    const comparison = pair();
    const base = buildACDNavigation(comparison, {}, { complete: false });
    const summaries = settled(comparison);
    const routineId = buildRoutinePairs(comparison.previous.index, comparison.current.index)[0].id;
    for (const side of [comparison.previous, comparison.current]) Object.defineProperty(side, 'index', {
      get: () => { throw new Error('Progress must not rebuild captured metadata'); },
    });
    const changed = applyACDNavigationSummaries(base, { [routineId]: { available: true, changed: 3, sourceChanged: false } }, { complete: false });
    expect(changed.destinations).toBe(base.destinations);
    expect(flatten(changed.tree).find(node => node.selectionId === routineId)?.change?.count).toBe(1);
    const unchanged = applyACDNavigationSummaries(changed, summaries, { complete: false });
    const node = flatten(unchanged.tree).find(entry => entry.selectionId === routineId)!;
    expect(node.change).toBeUndefined();
    expect(node.statusLabel).toBeUndefined();
    expect(node.notice).toBeUndefined();
    expect(flatten(base.tree).find(entry => entry.selectionId === routineId)?.statusLabel).toBe('Pending');
  });

  it('applies changed-only filtering to cached metadata while retaining unavailable and source-only destinations', () => {
    const comparison = pair(), summaries = settled(comparison);
    const base = buildACDNavigation(comparison, {}, { complete: true, showUnchanged: true });
    const routines = buildRoutinePairs(comparison.previous.index, comparison.current.index);
    summaries[routines[0].id] = { available: true, changed: 0, sourceChanged: true };
    summaries[routines[1].id] = { available: false, changed: 0, sourceChanged: false };
    const result = applyACDNavigationSummaries(base, summaries, { complete: true });
    expect(flatten(result.tree).some(node => node.label === 'Controller Tags')).toBe(false);
    expect(flatten(result.tree).some(node => node.statusLabel === 'Source changed')).toBe(true);
    expect(flatten(result.tree).some(node => node.statusLabel === 'Unavailable')).toBe(true);
    const context = applyACDNavigationSummaries(result, summaries, { complete: true, showUnchanged: true });
    expect(flatten(context.tree).some(node => node.label === 'Controller Tags')).toBe(true);
  });

  it('preserves relationship notices through repeated summary updates', () => {
    const original = index();
    const properties = original.propertyEntries!.map(entry => entry.kind === 'program' && entry.name === 'Spare'
      ? { ...entry, attributes: { ...entry.attributes, ParentUId: 'unknown' } } : entry);
    const comparison = pair({ ...original, propertyEntries: properties }, { ...original, propertyEntries: properties });
    const base = buildACDNavigation(comparison, {}, { complete: true, showUnchanged: true });
    const updated = applyACDNavigationSummaries(base, settled(comparison), { complete: true, showUnchanged: true });
    const unresolved = flatten(updated.tree).find(node => node.label === 'Unresolved relationships')!;
    expect(unresolved.children?.find(node => node.label === 'Spare')?.notice).toMatch(/parent could not be resolved/);
  });

  it('keeps ambiguous declarations reachable without assigning them to an unrelated owner', () => {
    const original = index();
    const ambiguous = { ...original, programs: [...original.programs, owner('Main')] };
    const navigation = buildACDNavigation(pair(ambiguous, ambiguous), {}, { complete: false });
    const ids = new Set([...navigation.destinations.values()].flatMap(destination => destination.pairIds));
    expect(buildDeclarationPairs(ambiguous, ambiguous).every(declaration => ids.has(declaration.id))).toBe(true);
    expect(flatten(navigation.tree).some(node => node.label === 'Unresolved declarations')).toBe(true);
  });
});
