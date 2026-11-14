import { memo, useMemo, useState, type ReactNode } from 'react';
import { findSourceElement, SourceAttributeInspector, TagTable, type NormalizedController, type NormalizedProgram, type NormalizedTag, type PlcDocument } from 'ladder-visualizer';
import { Button } from '../../../../shared/ui/button';
import { Input } from '../../../../shared/ui/input';
import { Select } from '../../../../shared/ui/select';
import { DeclarationDetails, type Declaration } from './DeclarationView';
import { formatMetadataValue } from './metadata-model';
import OrderedItems from './OrderedItems';
import type { TabData } from './useTabs';

export type ProgramDeclarationRow = ({
  kind: 'tag'; value: NormalizedTag; usage?: string;
} | {
  kind: 'local' | 'parameter'; value: Declaration; usage?: string;
}) & { sourceAttributes?: Record<string, string>; sourcePath?: string };

/** Preserve source collections and object identities: equal names are not duplicates. */
export function programDeclarationRows(program: NormalizedProgram, document?: PlcDocument): ProgramDeclarationRow[] {
  const parentPath = findSourceElement(document, program)?.sourcePath;
  const collectionPaths = new Map((document?.sourceElements ?? []).filter(element => element.parentPath === parentPath)
    .map(element => [element.sourcePath, element.name]));
  const declarations = new Map<string, NonNullable<PlcDocument['sourceElements']>>();
  for (const element of document?.sourceElements ?? []) {
    const collection = element.parentPath && collectionPaths.get(element.parentPath);
    if (!collection) continue;
    const key = JSON.stringify([collection, element.attributes.Name]);
    declarations.set(key, [...(declarations.get(key) ?? []), element]);
  }
  const source = (collection: string, name: string, uid?: string) => {
    if (!parentPath) return undefined;
    const candidates = (declarations.get(JSON.stringify([collection, name])) ?? [])
      .filter(element => uid === undefined || element.attributes.UId === uid);
    return candidates.length === 1 ? candidates[0] : undefined;
  };
  const attributes = (value: { name: string; uid?: string }, collection: string) => {
    const element = source(collection, value.name, value.uid);
    return { sourceAttributes: element?.attributes, sourcePath: element?.sourcePath, usage: element?.attributes.Usage };
  };
  return [
    ...program.tags.map(value => ({ kind: 'tag' as const, value, ...attributes(value, 'Tags') })),
    ...(program.localTags ?? []).map(value => ({ kind: 'local' as const, value, ...attributes(value, 'LocalTags') })),
    ...(program.parameters ?? []).map(value => {
      const exported = attributes(value, 'Parameters');
      return { kind: 'parameter' as const, value, ...exported, usage: exported.usage ?? value.usage };
    }),
  ];
}

export function declarationSummaryValue(row?: ProgramDeclarationRow): string {
  if (!row) return 'Not present';
  const value = row.kind === 'tag' ? row.value.value : 'defaultValue' in row.value ? row.value.defaultValue : undefined;
  if (value !== null && typeof value === 'object') return 'Inspect value';
  if (value === undefined && row.kind !== 'tag' && row.value.defaultData !== undefined) return 'Inspect defaults';
  return formatMetadataValue(value);
}

export const ProgramDeclarationDetails = memo(function ProgramDeclarationDetails({ row, document, catalog, onOpen, onTagSelect }: {
  row: ProgramDeclarationRow; document?: PlcDocument; catalog: NormalizedController['dataTypes'];
  onOpen?: (data: TabData, title: string) => void;
  onTagSelect?: (tag: NormalizedTag) => void;
}) {
  return <>
    {row.kind === 'tag' ? <><TagTable tags={[row.value]} dataTypes={catalog} onTagSelect={onTagSelect} />
      <div className="h-80"><SourceAttributeInspector tableOnly pinName className="l5x-attribute-table" document={document} value={row.value} initialPath={row.sourcePath} /></div></>
      : <DeclarationDetails declaration={row.value} catalog={catalog} onOpen={onOpen} document={document} sourcePath={row.sourcePath} />}
  </>;
});

export interface DeclarationCollectionRow {
  name: string;
  dataType?: string;
  usage?: string;
  collection?: string;
  valueSummary: string;
}

/** Shared list controls for normalized L5X rows and bounded ACD index rows. */
function DeclarationCollectionView<Row extends DeclarationCollectionRow>({ rows, label = 'Program declarations', searchLabel = 'Find program declaration', children }: {
  rows: readonly Row[]; label?: string; searchLabel?: string; children: (row: Row) => ReactNode;
}) {
  const [query, setQuery] = useState('');
  const [usage, setUsage] = useState('all');
  const [sort, setSort] = useState<'source' | 'ascending' | 'descending'>('source');
  const usageKey = (value: string | undefined) => JSON.stringify([value ?? null]);
  const options = useMemo(() => [
    { value: 'all', label: 'All usages' },
    ...Array.from(new Set(rows.map(row => row.usage))).map(value => ({ value: usageKey(value), label: formatMetadataValue(value) })),
  ], [rows]);
  const filtered = useMemo(() => {
    const visible = rows.filter(row => (usage === 'all' || usageKey(row.usage) === usage)
      && `${row.name} ${row.dataType ?? ''} ${row.usage ?? ''}`.toLowerCase().includes(query.trim().toLowerCase()));
    if (sort !== 'source') visible.sort((left, right) => left.name.localeCompare(right.name) * (sort === 'ascending' ? 1 : -1));
    return visible;
  }, [rows, usage, query, sort]);
  const collections = rows.some(row => row.collection !== undefined);
  return <section aria-label={label === 'Program declarations' ? 'Parameters and Local Tags' : label} className="space-y-3">
    <div className="flex flex-wrap gap-2">
      <Input aria-label={searchLabel} placeholder="Find a name or data type" className="h-9 min-w-40 flex-1 text-xs"
        value={query} onChange={event => setQuery(event.target.value)} />
      <div className="min-w-40" role="group" aria-label="Filter by Usage"><Select value={usage} onValueChange={setUsage} options={options} /></div>
      <Button size="sm" variant="secondary" aria-label="Sort by name" onClick={() => setSort(sort === 'ascending' ? 'descending' : 'ascending')}>
        Name {sort === 'ascending' ? 'ascending' : sort === 'descending' ? 'descending' : 'source order'}
      </Button>
    </div>
    <OrderedItems items={filtered} label={label} summaryHeader="Name" summary={row => row.name} columns={[
      { header: 'Data type', render: row => formatMetadataValue(row.dataType) },
      ...(collections ? [{ header: 'Collection', render: (row: Row) => row.collection }] : []),
      { header: 'Usage', render: row => formatMetadataValue(row.usage) },
      { header: 'Value / default', render: row => row.valueSummary },
    ]}>
      {children}
    </OrderedItems>
    {!filtered.length && <p className="text-xs text-theme-secondary">No matching declarations. Change the filters or select another collection.</p>}
  </section>;
}

export const DeclarationCollection = memo(DeclarationCollectionView) as typeof DeclarationCollectionView;

function ProgramDeclarations({ program, document, catalog, onOpen, onTagSelect }: {
  program: NormalizedProgram; document?: PlcDocument; catalog: NormalizedController['dataTypes'];
  onOpen?: (data: TabData, title: string) => void;
  onTagSelect?: (tag: NormalizedTag) => void;
}) {
  const rows = useMemo(() => programDeclarationRows(program, document).map(row => ({
    ...row, name: row.value.name, dataType: row.value.dataType, valueSummary: declarationSummaryValue(row),
  })), [program, document]);
  return <DeclarationCollection rows={rows}>
    {row => <ProgramDeclarationDetails row={row} document={document} catalog={catalog} onOpen={onOpen} onTagSelect={onTagSelect} />}
  </DeclarationCollection>;
}

export default memo(ProgramDeclarations);
