import type { ChangeKind, NormalizedController, NormalizedProgram, NormalizedTag, TagDiff } from 'ladder-visualizer';
import { describe, expect, it } from 'vitest';
import { comparisonDeclarationRows } from './ProgramDeclarationComparison';
import type { L5XDiffNavigationEntity, L5XDiffProgramTagsEntity, L5XDiffTabKind } from './types';

const tag = (name: string, value = 0): NormalizedTag => ({ name, value, dataType: 'DINT', tagType: 'Base', scope: 'Program', programName: 'Main' });
const program = (declarations: Partial<NormalizedProgram> = {}): NormalizedProgram => ({
  name: 'Main', tags: [], localTags: [], parameters: [], routines: [], ...declarations,
});
const controller = (value?: NormalizedProgram): NormalizedController => ({
  name: 'Controller', programs: value ? [value] : [], tags: [], dataTypes: [], aois: [], modules: [], tasks: [], trends: [], quickWatchLists: [],
});
const base = (kind: L5XDiffTabKind) => ({
  semanticId: kind, navigatorItemId: kind, tab: { id: kind, semanticId: kind, kind, title: kind },
});
const tagChanges = (changedTagDiffs: TagDiff[]): L5XDiffProgramTagsEntity => ({
  ...base('program-tags'), kind: 'program-tags', changeKind: 'mixed', title: 'Main', programName: 'Main',
  oldTags: [], newTags: [], oldDataTypes: [], newDataTypes: [], changedTagDiffs,
});
function comparison(previous?: NormalizedProgram, current?: NormalizedProgram, changes: L5XDiffNavigationEntity['changes'] = []) {
  return comparisonDeclarationRows({
    ...base('navigation'), kind: 'navigation', changes, pairing: previous && current ? 'matched' : previous ? 'old-only' : 'new-only',
    oldContext: previous ? { state: 'available', controller: controller(previous) } : { state: 'absent' },
    newContext: current ? { state: 'available', controller: controller(current) } : { state: 'absent' },
    oldSelection: previous ? { data: { type: 'program-declarations', programIndex: 0, programName: previous.name }, value: previous, origins: [] } : undefined,
    newSelection: current ? { data: { type: 'program-declarations', programIndex: 0, programName: current.name }, value: current, origins: [] } : undefined,
  });
}

describe('program declaration comparison rows', () => {
  it('keeps current order, appends unpaired previous declarations in source order, and retains original values', () => {
    const oldTags = [tag('RemovedA'), tag('Shared', 1), tag('RemovedB'), tag('Context', 2)];
    const newTags = [tag('Context', 3), tag('Added'), tag('Shared', 4)];
    const rows = comparison(program({ tags: oldTags }), program({ tags: newTags }), [tagChanges([
      { name: 'Shared', kind: 'modified' }, { name: 'Added', kind: 'added' },
      { name: 'RemovedA', kind: 'removed' }, { name: 'RemovedB', kind: 'removed' },
    ])]);

    expect(rows.map(row => (row.current ?? row.previous)!.value.name)).toEqual(['Added', 'Shared', 'RemovedA', 'RemovedB']);
    expect(rows.map(row => row.change)).toEqual(['added', 'modified', 'removed', 'removed']);
    expect(rows[1].previous?.value).toBe(oldTags[1]);
    expect(rows[1].current?.value).toBe(newTags[2]);
  });

  it('pairs equal names separately in ordinary tags, local tags, and parameters', () => {
    const declarations = (): NormalizedProgram => program({
      tags: [tag('Shared')],
      localTags: [{ name: 'Shared', dataType: 'BOOL', scope: 'Program', programName: 'Main', comments: [] }],
      parameters: [{ name: 'Shared', dataType: 'REAL', scope: 'Program', programName: 'Main', usage: 'Input', comments: [] }],
    });
    const previous = declarations();
    const current = declarations();
    const rows = comparison(previous, current, [
      tagChanges([{ name: 'Shared', kind: 'modified' }]),
      { ...base('program-local-tags'), kind: 'program-local-tags', programName: 'Main', changeKind: 'modified',
        changedLocalTagDiffs: [{ name: 'Shared', kind: 'modified' }], oldDataTypes: [], newDataTypes: [] },
      { ...base('parameter'), kind: 'parameter', programName: 'Main', changeKind: 'modified', parameterDiff: { name: 'Shared', kind: 'modified' } },
    ]);

    expect(rows.map(row => row.current?.kind)).toEqual(['tag', 'local', 'parameter']);
    expect(rows.map(row => row.change)).toEqual(['modified', 'modified', 'modified']);
    expect(rows.map(row => row.previous?.value)).toEqual([previous.tags[0], previous.localTags[0], previous.parameters[0]]);
    expect(rows.map(row => row.current?.value)).toEqual([current.tags[0], current.localTags[0], current.parameters[0]]);
  });

  it.each(['added', 'removed'] satisfies ChangeKind[])('keeps a comparator-reported %s declaration separate despite a unique equal name on both sides', kind => {
    const previous = tag('Shared', 1);
    const current = tag('Shared', 2);
    const rows = comparison(program({ tags: [previous] }), program({ tags: [current] }), [tagChanges([{ name: 'Shared', kind }])]);

    expect(rows).toHaveLength(1);
    expect(rows[0].current?.value).toBe(kind === 'added' ? current : undefined);
    expect(rows[0].previous?.value).toBe(kind === 'removed' ? previous : undefined);
    expect(rows[0].change).toBe(kind);
  });

  it.each(['added', 'removed'] satisfies ChangeKind[])('supports a missing program on the %s side', kind => {
    const value = tag('Only');
    const present = program({ tags: [value] });
    const rows = comparison(kind === 'added' ? undefined : present, kind === 'removed' ? undefined : present,
      [tagChanges([{ name: 'Only', kind }])]);

    expect(rows).toHaveLength(1);
    expect(rows[0].change).toBe(kind);
    expect(rows[0].previous?.value).toBe(kind === 'removed' ? value : undefined);
    expect(rows[0].current?.value).toBe(kind === 'added' ? value : undefined);
  });

  it.each(['previous', 'current', 'both'] as const)('preserves ambiguous names in the %s collections without pairing or marking an arbitrary declaration', side => {
    const previous = [tag('Duplicate', 1), ...(side !== 'current' ? [tag('Duplicate', 2)] : [])];
    const current = [tag('Duplicate', 3), ...(side !== 'previous' ? [tag('Duplicate', 4)] : [])];
    const rows = comparison(program({ tags: previous }), program({ tags: current }), [tagChanges([{ name: 'Duplicate', kind: 'modified' }])]);

    expect(rows).toEqual([]);
  });

  it('uses exact comparator snapshots for changed declarations with duplicate names', () => {
    const unchanged = tag('Same', 1), before = tag('Same', 2), after = tag('Same', 3);
    const rows = comparison(program({ tags: [unchanged, before] }), program({ tags: [after, unchanged] }),
      [tagChanges([{ name: 'Same', kind: 'modified', oldTag: before, newTag: after }])]);
    expect(rows).toHaveLength(1);
    expect(rows[0].previous?.value).toBe(before);
    expect(rows[0].current?.value).toBe(after);
  });

  it('matches a large declaration collection while preserving all current and previous values', () => {
    const previous = Array.from({ length: 5000 }, (_, index) => tag(`Tag${index}`, index));
    const current = [...previous].reverse().map(value => ({ ...value, value: Number(value.value) + 1 }));
    const rows = comparison(program({ tags: previous }), program({ tags: current }),
      [tagChanges(current.map(newTag => ({ name: newTag.name, kind: 'modified', newTag })))]);

    expect(rows).toHaveLength(current.length);
    rows.forEach((row, index) => {
      expect(row.current?.value).toBe(current[index]);
      expect(row.previous?.value).toBe(previous[previous.length - index - 1]);
      expect(row.change).toBe('modified');
    });
  });
});
