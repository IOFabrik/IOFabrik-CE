import { describe, expect, it } from 'vitest';
import type { ExplodedPreviewDeclaration, ExplodedPreviewIndex, ExplodedPreviewOwner } from 'ladder-visualizer';
import type { OrganizerNode } from '../shared/l5x-organizer-model';
import { buildACDOrganizer } from './acd-organizer';

const owner = (name: string, sourcePath: string, kind: 'program' | 'aoi' = 'program'): ExplodedPreviewOwner =>
  ({ name, sourcePath, kind, routines: [{ id: sourcePath + '/Logic.xml', name: 'Logic', type: 'RLL', sourcePath: sourcePath + '/Logic.xml' }] });
const index = (overrides: Partial<ExplodedPreviewIndex> = {}): ExplodedPreviewIndex => ({
  available: true, controllerName: 'Controller', tasks: [], programs: [], unscheduledPrograms: [], aois: [], declarations: [], diagnostics: [], ...overrides,
});
const tag = (name: string, motion?: ExplodedPreviewDeclaration['motion']): ExplodedPreviewDeclaration => ({
  kind: 'tag', name, scope: 'controller', sourcePath: `Tags/${name}.xml`, attributes: { Name: name }, ...(motion ? { motion } : {}),
});
const descendants = (nodes: OrganizerNode[]): OrganizerNode[] => nodes.flatMap(node => [node, ...descendants(node.children ?? [])]);

describe('ACD Organizer selection identities and motion relationships', () => {
  it('keeps equal names in controller, program and AOI scopes tied to their captured physical owners', () => {
    const program = owner('Main', 'Programs/physical-program/Main.xml');
    const other = owner('Main', 'Programs/other/Main.xml');
    const aoi = owner('Main', 'AddOnInstructionDefinitions/Main/Main.xml', 'aoi');
    const declarations: ExplodedPreviewDeclaration[] = [tag('Same'), ...[program, other, aoi].flatMap(owner =>
      (owner.kind === 'aoi' ? ['parameter', 'localTag'] as const : ['tag', 'parameter', 'localTag'] as const).map(kind => ({
        name: 'Same', kind, scope: owner.kind, sourcePath: owner.sourcePath, ownerPath: owner.sourcePath, inline: true as const, attributes: { Name: 'Same' },
      })))];
    const result = buildACDOrganizer(index({ programs: [program, other], aois: [aoi], declarations }));
    const selected = [...result.selections.values()].filter(item => item.selection.kind === 'declaration');
    expect(selected).toHaveLength(declarations.length);
    expect(new Set(selected.map(item => item.id)).size).toBe(declarations.length);
    expect(selected.map(item => item.selection.entry)).toEqual(expect.arrayContaining(declarations));
    for (const node of descendants(result.tree).filter(node => node.selectionId)) {
      expect(result.selections.has(node.selectionId!)).toBe(true);
    }
  });

  it('groups axes and coordinate systems by unambiguous exported membership and keeps unresolved destinations selectable', () => {
    const declarations = [
      tag('Motion', { kind: 'group', membership: 'unavailable' }),
      tag('Axis', { kind: 'axis', membership: 'named', groupName: ' motion ' }),
      tag('Coordinates', { kind: 'coordinateSystem', membership: 'named', groupName: 'MOTION' }),
      tag('FreeAxis', { kind: 'axis', membership: 'ungrouped' }),
      tag('MissingGroup', { kind: 'axis', membership: 'named', groupName: 'Absent' }),
      tag('UnknownMembership', { kind: 'coordinateSystem', membership: 'unavailable' }),
    ];
    const { tree, selections } = buildACDOrganizer(index({ declarations }));
    const motion = tree.find(node => node.label === 'Motion Groups')!;
    expect(motion.children?.map(node => [node.label, node.children?.map(child => child.label)])).toEqual([
      ['Motion', ['Axis', 'Coordinates']], ['Ungrouped Axes', ['FreeAxis']],
      ['Unresolved Motion Members', ['MissingGroup', 'UnknownMembership']],
    ]);
    const unresolved = motion.children![2].children!;
    expect(unresolved[0].notice).toMatch(/missing or has more than one match/);
    expect(unresolved[1].notice).toMatch(/was not supplied/);
    for (const node of descendants(motion.children ?? [])) if (node.selectionId) {
      expect(selections.get(node.selectionId)?.selection.kind).toBe('declaration');
    }
  });

  it('does not assign an axis to either of two case-insensitive duplicate motion groups', () => {
    const declarations = [tag('Motion', { kind: 'group', membership: 'unavailable' }),
      tag('MOTION', { kind: 'group', membership: 'unavailable' }),
      tag('Axis', { kind: 'axis', membership: 'named', groupName: 'Motion' })];
    const { tree } = buildACDOrganizer(index({ declarations }));
    const motion = tree.find(node => node.label === 'Motion Groups')!;
    expect(motion.children?.slice(0, 2).map(node => node.children)).toEqual([[], []]);
    expect(motion.children?.find(node => node.label === 'Unresolved Motion Members')?.children?.[0]).toMatchObject({ label: 'Axis', selectionId: expect.any(String) });
  });

  it('keeps ambiguous and unavailable scheduled owners visible without borrowing a routine', () => {
    const programs = [owner('Main', 'Programs/A/A.xml'), owner('MAIN', 'Programs/B/B.xml'),
      { ...owner('Unavailable', 'Programs/C/C.xml'), nameAvailable: false }];
    const { tree } = buildACDOrganizer(index({ programs, tasks: [{ name: 'Task', sourcePath: 'Tasks/Task.xml', scheduledPrograms: ['Main', 'main', 'Unavailable', 'Missing'] }] }));
    const tasks = tree.find(node => node.label === 'Tasks')!;
    expect(tasks.children?.[0].children?.map(node => node.label)).toEqual(['MAIN', 'UNAVAILABLE', 'MISSING']);
    expect(tasks.children?.[0].children?.every(node => node.notice && !node.selectionId && !node.children)).toBe(true);
    expect(tasks.children?.find(node => node.label === 'Unscheduled')?.children?.map(node => node.label)).toEqual(['Main', 'MAIN', 'Unavailable']);
  });

  it('resolves schedule names without duplicating a case-insensitive program reference', () => {
    const program = owner('ActualProgram', 'Programs/Physical/Physical.xml');
    const { tree } = buildACDOrganizer(index({ programs: [program], tasks: [{ name: 'Task', sourcePath: 'Tasks/Task.xml', scheduledPrograms: ['actualprogram', ' ACTUALPROGRAM '] }] }));
    const tasks = tree.find(node => node.label === 'Tasks')!;
    expect(tasks.children?.[0].children?.map(node => node.label)).toEqual(['ActualProgram']);
    expect(tasks.children?.[1].children).toEqual([]);
  });

  it('retains property source paths and does not claim unavailable collections are empty exports', () => {
    const { tree, selections } = buildACDOrganizer(index({ propertyEntries: [
      { kind: 'controller', name: 'Controller', sourcePath: 'RSLogix5000Content.xml', attributes: { Name: 'Controller' } },
      { kind: 'module', name: 'Drive', sourcePath: 'Modules/Physical.xml', attributes: { Name: 'Drive' } },
    ] }));
    const module = tree.find(node => node.label === 'I/O Configuration')!.children![0];
    expect(selections.get(module.selectionId!)?.selection.entry.sourcePath).toBe('Modules/Physical.xml');
    expect(tree.find(node => node.label === 'Data Types')?.notice).toBe('No browsable entries were found. Use Raw to inspect the captured files.');
  });
});
