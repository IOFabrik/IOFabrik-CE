import { memo, useMemo, useState } from 'react';
import type { ChangeKind, NormalizedController } from 'ladder-visualizer';
import { Input } from '../../../../shared/ui/input';
import { Select } from '../../../../shared/ui/select';
import { findProgram } from '../../file/l5x/program-identity';
import { programDeclarationRows, ProgramDeclarationDetails, declarationSummaryValue, type ProgramDeclarationRow } from '../../file/l5x/ProgramDeclarations';
import { formatMetadataValue } from '../../file/l5x/metadata-model';
import OrderedItems from '../../file/l5x/OrderedItems';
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
  const rows = useMemo(() => comparisonDeclarationRows(entity), [entity]);
  const [query, setQuery] = useState('');
  const [usage, setUsage] = useState('all');
  const usageKey = (value: string | undefined) => JSON.stringify([value ?? null]);
  const options = useMemo(() => [{ value: 'all', label: 'All usages' }, ...Array.from(new Set(rows.flatMap(row =>
    [row.previous, row.current].filter((side): side is ProgramDeclarationRow => !!side).map(side => side.usage))))
    .map(value => ({ value: usageKey(value), label: formatMetadataValue(value) }))], [rows]);
  const filtered = useMemo(() => rows.filter(row => [row.previous, row.current].some(side => side
    && (usage === 'all' || usageKey(side.usage) === usage)
    && `${side.value.name} ${side.value.dataType} ${side.usage ?? ''}`.toLowerCase().includes(query.trim().toLowerCase()))), [rows, query, usage]);
  return <section className="h-full space-y-3 overflow-auto p-4 text-theme-primary" aria-label="Parameters and Local Tags comparison">
    <h2 className="text-sm font-semibold">Parameters and Local Tags</h2>
    <p className="text-xs text-theme-secondary">Change markers come from supported comparisons. Unmarked declarations are context; some exported fields may not be compared.</p>
    <div className="flex flex-wrap gap-2"><Input aria-label="Find program declaration" placeholder="Find a name or data type" value={query}
      onChange={event => setQuery(event.target.value)} className="min-w-40 flex-1" />
      <div role="group" aria-label="Filter by Usage" className="min-w-40"><Select value={usage} onValueChange={setUsage} options={options} /></div></div>
    <OrderedItems items={filtered} label="Program declaration changes" summaryHeader="Name" summary={row => (row.current ?? row.previous)!.value.name} columns={[
      { header: 'Change', render: row => row.change ?? 'Context' },
      { header: 'Usage (previous → current)', render: row => `${row.previous ? formatMetadataValue(row.previous.usage) : 'Not present'} → ${row.current ? formatMetadataValue(row.current.usage) : 'Not present'}` },
      { header: 'Previous value / default', render: row => declarationSummaryValue(row.previous) },
      { header: 'Current value / default', render: row => declarationSummaryValue(row.current) },
    ]}>
      {row => <div className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-2">
        {[{ label: 'Previous version', value: row.previous, document: entity.oldDocument, controller: entity.oldController },
          { label: 'Current version', value: row.current, document: entity.newDocument, controller: entity.newController }].map(side =>
          <section key={side.label} className="min-w-0 space-y-2" aria-label={side.label}><h3 className="text-xs font-semibold">{side.label}</h3>
            {side.value ? <ProgramDeclarationDetails row={side.value} document={side.document} catalog={side.controller.dataTypeCatalog ?? side.controller.dataTypes} />
              : <p className="text-xs text-theme-secondary">Not present in this collection.</p>}
          </section>)}
      </div>}
    </OrderedItems>
  </section>;
});
