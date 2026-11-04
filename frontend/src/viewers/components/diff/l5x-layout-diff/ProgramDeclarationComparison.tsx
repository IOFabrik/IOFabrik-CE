import { TagChangeTable } from './TagChangeTable';
import { memo, useMemo } from 'react';
import type { ChangeKind, NormalizedController } from 'ladder-visualizer';
import { findProgram } from '../../file/l5x/program-identity';
import { programDeclarationRows, type ProgramDeclarationRow } from '../../file/l5x/ProgramDeclarations';
import type { TabData } from '../../file/l5x/useTabs';
import type { L5XDiffNavigationEntity } from './types';

interface Row { previous?: ProgramDeclarationRow; current?: ProgramDeclarationRow; change?: ChangeKind }
export const declarationProgram = (controller: NormalizedController, data?: TabData) => data && 'programIndex' in data
  ? findProgram(controller.programs, { name: data.programName, uid: data.programUid, index: data.programIndex, ambiguousUid: data.programUidAmbiguous }) : undefined;

export function comparisonDeclarationRows(entity: L5XDiffNavigationEntity): Row[] {
  const oldProgram = declarationProgram(entity.oldController, entity.oldData);
  const newProgram = declarationProgram(entity.newController, entity.newData);
  const previous = oldProgram ? programDeclarationRows(oldProgram, entity.oldDocument) : [];
  const current = newProgram ? programDeclarationRows(newProgram, entity.newDocument) : [];
  const key = (row: ProgramDeclarationRow) => JSON.stringify([row.kind, row.value.name]);
  const index = (items: ProgramDeclarationRow[]) => {
    const byKey = new Map<string, ProgramDeclarationRow[]>();
    for (const row of items) {
      const rowKey = key(row);
      const matches = byKey.get(rowKey);
      if (matches) matches.push(row);
      else byKey.set(rowKey, [row]);
    }
    return byKey;
  };
  const previousByKey = index(previous);
  const currentByKey = index(current);
  const changes = new Map<string, ChangeKind>();
  for (const entityChange of entity.changes) {
    if (entityChange.kind === 'program-tags') for (const diff of entityChange.changedTagDiffs) changes.set(JSON.stringify(['tag', diff.name]), diff.kind);
    if (entityChange.kind === 'program-local-tags') for (const diff of entityChange.changedLocalTagDiffs) changes.set(JSON.stringify(['local', diff.name]), diff.kind);
    if (entityChange.kind === 'parameter') changes.set(JSON.stringify(['parameter', entityChange.parameterDiff.name]), entityChange.parameterDiff.kind);
  }
  const paired = new Set<ProgramDeclarationRow>();
  const rows: Row[] = current.map(row => {
    const rowKey = key(row);
    const old = previousByKey.get(rowKey) ?? [];
    const change = changes.get(rowKey);
    const unique = old.length === 1 && currentByKey.get(rowKey)?.length === 1
      && change !== 'added' && change !== 'removed';
    if (unique) paired.add(old[0]);
    return { current: row, previous: unique ? old[0] : undefined };
  });
  previous.filter(row => !paired.has(row)).forEach(row => rows.push({ previous: row }));
  for (const row of rows) {
    const value = row.current ?? row.previous!;
    const rowKey = key(value);
    // Do not attach a name-based comparison result to ambiguous declarations.
    if ((previousByKey.get(rowKey)?.length ?? 0) <= 1 && (currentByKey.get(rowKey)?.length ?? 0) <= 1) row.change = changes.get(rowKey);
  }
  return rows;
}

export const ProgramDeclarationComparison = memo(function ProgramDeclarationComparison({ entity }: { entity: L5XDiffNavigationEntity }) {
  const pairs = useMemo(() => comparisonDeclarationRows(entity).filter(row =>
    row.change === 'modified' || (row.change === 'added' && row.current) || (row.change === 'removed' && row.previous)).map(row => ({
    previous: row.previous?.value, current: row.current?.value,
    previousUsage: row.previous?.usage, currentUsage: row.current?.usage,
    collection: { tag: 'Tag', local: 'Local tag', parameter: 'Parameter' }[(row.current ?? row.previous)!.kind],
  })), [entity]);
  return <section className="h-full overflow-auto p-4" aria-label="Parameters and Local Tags comparison">
    <TagChangeTable title="Program declaration changes" pairs={pairs} filterUsage
      oldDocument={entity.oldDocument} newDocument={entity.newDocument} />
  </section>;
});
