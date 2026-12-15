import { Fragment, memo, useMemo, useState, type ReactNode } from 'react';
import { ContinuousTable, MetadataTable, useMetadataRows, type ContinuousColumn } from 'ladder-visualizer';
import { formatMetadataValue } from '../../file/l5x/metadata-model';
import { SourceAttributeComparison, type SourceDocuments } from './SourceAttributeComparison';
import { tagChanges, type TagChange, type TagPair } from './tag-diff-rows';
import { declarationMetadataValues } from '../../file/l5x/declaration-metadata';
import { declarationHeaderIndex } from './declaration-header-index';

const labels: Record<string, string> = {
  dataType: 'Data type', value: 'Value', forceValue: 'Force mask', radix: 'Style', sourceData: 'Source data',
  uid: 'UID', parentUid: 'Parent UID', dataTypeUid: 'Data type UID',
};
const label = (key: string) => labels[key] ?? (key[0].toUpperCase() + key.slice(1)).replace(/[a-z][A-Z]/g, letters => letters[0] + ' ' + letters[1].toLowerCase());
interface PairRow { id: string; pair: TagPair; metadata: readonly unknown[] }
const pairKey = (row: PairRow) => row.id;
const ownerName = (row: PairRow) => (row.pair.current ?? row.pair.previous)!.name;
const tagUid = (tag: TagPair['current']) => tag && 'uid' in tag ? tag.uid : undefined;
const changeKey = (change: TagChange) => change.path;
const changeMetadata = (change: TagChange) => [change.path, change.previous?.dataType, change.current?.dataType];
const pairMetadata = (pair: TagPair) => [pair.collection, pair.previousUsage, pair.currentUsage,
  ...[pair.previous, pair.current].flatMap(tag => tag ? declarationMetadataValues(tag) : [])];
const searchValues = (row: PairRow) => row.metadata;

/** Member extraction belongs to the one expanded owner, never the complete collection. */
export function SelectedTagChanges({ pair, showUsage, sourceComparison, showSourceProperties = true, ...documents }: {
  pair: TagPair; showUsage: boolean; sourceComparison?: ReactNode; showSourceProperties?: boolean;
} & SourceDocuments) {
  const changes = useMemo(() => tagChanges(pair), [pair]);
  const [inspect, setInspect] = useState(false);
  const columns = useMemo<ContinuousColumn<TagChange>[]>(() => [
    { key: 'revision', label: 'Revision', style: { width: 100 } },
    { key: 'name', label: 'Tag path', value: change => change.path },
    ...[...new Set(['dataType', 'value', ...(showUsage ? ['usage'] : []), ...changes.flatMap(change => change.fields)])]
      .map(key => ({ key, label: label(key), value: key === 'dataType' ? (change: TagChange) =>
        String(change.current?.dataType ?? change.previous?.dataType ?? '') : undefined })),
  ], [changes, showUsage]);
  const { filtered, sort, setSort } = useMetadataRows({ rows: changes, getKey: changeKey, columns, searchValues: changeMetadata });
  return <div className="min-h-0 min-w-0 flex-1 space-y-3 overflow-auto">
    <div className="h-80 min-h-0">
      {changes.length ? <ContinuousTable count={filtered.length} rowAt={index => filtered[index]} getKey={changeKey}
        columns={columns} label="Member changes" sort={sort} onSort={setSort} estimateSize={68} renderRows={change => <Fragment>
          {(['previous', 'current'] as const).map(side => {
            const cells = change[side];
            if (!cells) return null;
            const previous = side === 'previous';
            const display: Record<string, unknown> = { ...cells, ...(showUsage ? { usage: previous ? pair.previousUsage : pair.currentUsage } : {}) };
            const owner = (pair.current ?? pair.previous)!.name;
            return <tr key={side} className={previous ? 'bg-theme-removed-subtle' : 'bg-theme-added-subtle'}>
              <td className={'whitespace-nowrap px-3 py-2 font-medium ' + (previous ? 'text-theme-removed' : 'text-theme-added')}>
                {previous ? '− Previous' : '+ Current'}</td>
              <td className="px-3 py-2">{showSourceProperties ? <button className="break-all text-left hover:underline" aria-label={owner === change.path
                ? 'Inspect changes for ' + owner : 'Inspect ' + owner + ' properties for ' + change.path}
                onClick={() => setInspect(true)}>{change.path}</button> : <span className="break-all">{change.path}</span>}
                {pair.collection && <small className="block text-theme-secondary">{pair.collection}</small>}
              </td>
              {columns.slice(2).map(column => <td key={column.key} className={'whitespace-pre-wrap break-words px-3 py-2 ' +
                (change.fields.includes(column.key) ? 'font-semibold ' + (previous ? 'bg-theme-removed' : 'bg-theme-added') : '')}>
                {display[column.key] === undefined ? '—' : formatMetadataValue(display[column.key])}</td>)}
            </tr>;
          })}
        </Fragment>} /> : <p className="text-theme-secondary">No tag or declaration changes.</p>}
    </div>
    {showSourceProperties && (sourceComparison !== undefined ? <details open={inspect} onToggle={event => setInspect(event.currentTarget.open)}>
      <summary className="cursor-pointer text-xs text-theme-secondary">Properties</summary>
      {inspect && sourceComparison}
    </details> : inspect && <SourceAttributeComparison {...documents} oldValue={pair.previous} newValue={pair.current} />)}
  </div>;
}

export const TagChangeTable = memo(function TagChangeTable({ pairs, title, showUsage = false, sourceComparison, ...documents }: {
  pairs: readonly TagPair[]; title: string; showUsage?: boolean; sourceComparison?: ReactNode;
} & SourceDocuments) {
  const rows = useMemo<PairRow[]>(() => {
    const previous = declarationHeaderIndex(documents.oldDocument), current = declarationHeaderIndex(documents.newDocument);
    return pairs.filter(pair => pair.previous || pair.current).map((pair, occurrence) => ({ pair,
      id: JSON.stringify([pair.collection, tagUid(pair.current) ?? tagUid(pair.previous), (pair.current ?? pair.previous)!.name, occurrence]),
      metadata: [...pairMetadata(pair), ...Object.values(pair.previous && previous.get(pair.previous) || {}),
        ...Object.values(pair.current && current.get(pair.current) || {})],
    }));
  }, [pairs, documents.oldDocument, documents.newDocument]);
  const columns = useMemo<ContinuousColumn<PairRow>[]>(() => [
    { key: 'name', label: 'Name', value: ownerName },
    { key: 'dataType', label: 'Data type', value: row => row.pair.current?.dataType ?? row.pair.previous?.dataType },
    ...(showUsage ? [{ key: 'usage', label: 'Usage', value: (row: PairRow) => row.pair.currentUsage ?? row.pair.previousUsage,
      render: (row: PairRow) => formatMetadataValue(row.pair.currentUsage ?? row.pair.previousUsage) }] : []),
    ...(rows.some(row => row.pair.collection !== undefined) ? [{ key: 'collection', label: 'Collection', value: (row: PairRow) => row.pair.collection }] : []),
  ], [rows, showUsage]);
  return <div className="h-full min-h-0 min-w-0 text-xs text-theme-primary">
    <MetadataTable rows={rows} getKey={pairKey} columns={columns} searchValues={searchValues}
      label={title} searchLabel="Filter tag changes" initialExpandedKey={rows.length === 1 ? rows[0].id : undefined}
      renderDetail={row => <SelectedTagChanges pair={row.pair} showUsage={showUsage} sourceComparison={sourceComparison} {...documents} />} />
  </div>;
});
