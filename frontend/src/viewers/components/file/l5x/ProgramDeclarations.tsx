import { memo, useMemo, type ReactNode } from 'react';
import { findSourceElement, MetadataTable, SourceAttributeInspector, TagTable, type ContinuousColumn, type NormalizedController, type NormalizedProgram, type NormalizedTag, type PlcDocument } from 'ladder-visualizer';
import { DeclarationDetails, type Declaration } from './DeclarationView';
import { formatMetadataValue } from './metadata-model';
import { declarationMetadataValues } from './declaration-metadata';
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
    {row.kind === 'tag' ? <><div className="h-80"><TagTable tags={[row.value]} dataTypes={catalog} onTagSelect={onTagSelect} /></div>
      <div className="h-80"><SourceAttributeInspector tableOnly pinName className="l5x-attribute-table" document={document} value={row.value} initialPath={row.sourcePath} /></div></>
      : <DeclarationDetails declaration={row.value} catalog={catalog} onOpen={onOpen} document={document} sourcePath={row.sourcePath} />}
  </>;
});

export interface DeclarationCollectionRow {
  id?: string;
  metadata?: readonly unknown[];
  name: string;
  dataType?: string;
  usage?: string;
  collection?: string;
  valueSummary: string;
}

const rowIdentities = new WeakMap<object, string>();
let nextRowIdentity = 0;
const objectKey = (row: object) => {
  if (!rowIdentities.has(row)) rowIdentities.set(row, String(nextRowIdentity++));
  return rowIdentities.get(row)!;
};
const rowKey = (row: DeclarationCollectionRow) => row.id ?? objectKey(row);
const searchValues = (row: DeclarationCollectionRow) => [row.name, row.dataType, row.usage, row.collection, ...row.metadata ?? []];

/** Shared list controls for normalized L5X rows and bounded ACD index rows. */
function DeclarationCollectionView<Row extends DeclarationCollectionRow>({ rows, label = 'Program declarations', searchLabel = 'Find program declaration', children, onExpandedChange }: {
  rows: readonly Row[]; label?: string; searchLabel?: string; children: (row: Row) => ReactNode;
  onExpandedChange?: (row?: Row) => void;
}) {
  const collections = rows.some(row => row.collection !== undefined);
  const columns = useMemo<ContinuousColumn<Row>[]>(() => [
    { key: 'name', label: 'Name', value: row => row.name },
    { key: 'dataType', label: 'Data type', value: row => row.dataType, render: row => formatMetadataValue(row.dataType) },
    ...(collections ? [{ key: 'collection', label: 'Collection', value: (row: Row) => row.collection }] : []),
    { key: 'usage', label: 'Usage', value: row => row.usage, render: row => formatMetadataValue(row.usage) },
    { key: 'value', label: 'Value / default', render: row => row.valueSummary },
  ], [collections]);
  return <MetadataTable rows={rows} getKey={rowKey} searchValues={searchValues} columns={columns}
    label={label === 'Program declarations' ? 'Parameters and Local Tags' : label} searchLabel={searchLabel} renderDetail={children} onExpandedChange={onExpandedChange} />;
}

export const DeclarationCollection = memo(DeclarationCollectionView) as typeof DeclarationCollectionView;

function ProgramDeclarations({ program, document, catalog, onOpen, onTagSelect }: {
  program: NormalizedProgram; document?: PlcDocument; catalog: NormalizedController['dataTypes'];
  onOpen?: (data: TabData, title: string) => void;
  onTagSelect?: (tag: NormalizedTag) => void;
}) {
  const rows = useMemo(() => programDeclarationRows(program, document).map(row => ({
    ...row, id: row.sourcePath ?? objectKey(row.value),
    metadata: [...Object.values(row.sourceAttributes ?? {}), ...declarationMetadataValues(row.value)], name: row.value.name, dataType: row.value.dataType,
    get valueSummary() { return declarationSummaryValue(row); },
  })), [program, document]);
  return <DeclarationCollection rows={rows}>
    {row => <ProgramDeclarationDetails row={row} document={document} catalog={catalog} onOpen={onOpen} onTagSelect={onTagSelect} />}
  </DeclarationCollection>;
}

export default memo(ProgramDeclarations);
