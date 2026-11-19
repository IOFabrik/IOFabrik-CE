import { TagChangeTable } from './TagChangeTable';
import { memo, useMemo } from 'react';
import type { ChangeKind } from 'ladder-visualizer';
import { programDeclarationRows, type ProgramDeclarationRow } from '../../file/l5x/ProgramDeclarations';
import type { L5XDiffNavigationEntity } from './types';

interface Row { previous?: ProgramDeclarationRow; current?: ProgramDeclarationRow; change: ChangeKind }
function selectedProgram(entity: L5XDiffNavigationEntity, side: 'old' | 'new') {
  const context = side === 'old' ? entity.oldContext : entity.newContext;
  const selection = side === 'old' ? entity.oldSelection : entity.newSelection;
  return context.state === 'available' && selection?.data.type === 'program-declarations'
    ? context.controller.programs.find(program => program === selection.value) : undefined;
}

// Index exported declarations once per revision. A name-only comparison can
// resolve a unique entry; an explicit snapshot also identifies duplicates.
function declarationIndex(rows: ProgramDeclarationRow[]) {
  const byValue = new Map(rows.map(row => [row.value, row]));
  const byName = new Map<string, ProgramDeclarationRow | undefined>();
  for (const row of rows) {
    const key = JSON.stringify([row.kind, row.value.name]);
    byName.set(key, byName.has(key) ? undefined : row);
  }
  return (kind: ProgramDeclarationRow['kind'], name: string, value?: ProgramDeclarationRow['value']) =>
    value ? byValue.get(value) : byName.get(JSON.stringify([kind, name]));
}

export function comparisonDeclarationRows(entity: L5XDiffNavigationEntity): Row[] {
  const oldProgram = selectedProgram(entity, 'old'), newProgram = selectedProgram(entity, 'new');
  const oldDocument = entity.oldContext.state === 'available' ? entity.oldContext.document ?? entity.oldContext.preview?.parseResult.data : undefined;
  const newDocument = entity.newContext.state === 'available' ? entity.newContext.document ?? entity.newContext.preview?.parseResult.data : undefined;
  const previous = oldProgram ? programDeclarationRows(oldProgram, oldDocument) : [];
  const current = newProgram ? programDeclarationRows(newProgram, newDocument) : [];
  const oldEntry = declarationIndex(previous);
  const newEntry = declarationIndex(current);
  const rows = new Map<ProgramDeclarationRow, Row>();
  function add(kind: ProgramDeclarationRow['kind'], name: string, change: ChangeKind,
    before?: ProgramDeclarationRow['value'], after?: ProgramDeclarationRow['value']) {
    const oldRow = change === 'added' ? undefined : oldEntry(kind, name, before);
    const newRow = change === 'removed' ? undefined : newEntry(kind, name, after);
    if ((change !== 'added' && !oldRow) || (change !== 'removed' && !newRow)) return;
    rows.set((newRow ?? oldRow)!, { previous: oldRow, current: newRow, change });
  }
  for (const entry of entity.changes) {
    if (entry.kind === 'program-tags') for (const diff of entry.changedTagDiffs) add('tag', diff.name, diff.kind, diff.oldTag, diff.newTag);
    if (entry.kind === 'program-local-tags') for (const diff of entry.changedLocalTagDiffs) add('local', diff.name, diff.kind, diff.oldTag, diff.newTag);
    if (entry.kind === 'parameter') {
      const diff = entry.parameterDiff;
      add('parameter', diff.name, diff.kind, diff.oldParameter, diff.newParameter);
    }
  }
  return [...current, ...previous].flatMap(entry => rows.get(entry) ?? []);
}

export const ProgramDeclarationComparison = memo(function ProgramDeclarationComparison({ entity }: { entity: L5XDiffNavigationEntity }) {
  const pairs = useMemo(() => comparisonDeclarationRows(entity).map(row => ({
    previous: row.previous?.value, current: row.current?.value,
    previousUsage: row.previous?.usage, currentUsage: row.current?.usage,
    collection: { tag: 'Tag', local: 'Local tag', parameter: 'Parameter' }[(row.current ?? row.previous)!.kind],
  })), [entity]);
  return <section className="h-full min-h-0 overflow-hidden p-4" aria-label="Parameters and Local Tags comparison">
    <TagChangeTable title="Program declaration changes" pairs={pairs} showUsage
      oldDocument={entity.oldContext.state === 'available' ? entity.oldContext.document ?? entity.oldContext.preview?.parseResult.data : undefined}
      newDocument={entity.newContext.state === 'available' ? entity.newContext.document ?? entity.newContext.preview?.parseResult.data : undefined} />
  </section>;
});
