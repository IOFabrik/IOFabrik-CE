import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { MetadataTable, type BoundedPreviewDetail, type BoundedPreviewItem, type ContinuousColumn } from 'ladder-visualizer';
import type { BoundedCapturedComparison, IndexedACDSelection } from './bounded-acd-comparison';
import { ACDBoundedDetails, type ACDContextTagAction } from './ACDBoundedDetails';
import { formatMetadataValue } from '../file/l5x/metadata-model';
import LoadingState from '../../../shared/ui/LoadingState';
import { PlcProblemState } from '../shared/PlcProblemState';
import { acdContextDetail } from './acd-context-navigation';

interface IndexedRow {
  id: string;
  name: string;
  previous?: BoundedPreviewItem;
  current?: BoundedPreviewItem;
  subjectId?: string;
}
const declaration = (item?: BoundedPreviewItem) => item?.selection.type === 'declaration' ? item.selection.entry : undefined;
const identity = (item: BoundedPreviewItem) => JSON.stringify([item.kind, item.name]);
const uiIdentity = (item: BoundedPreviewItem, occurrence: number) => {
  const entry = declaration(item);
  return JSON.stringify([entry?.scope, item.ownerPath, item.path, item.kind, item.name, occurrence]);
};
const keyOf = (row: IndexedRow) => row.id;
const searchValues = (row: IndexedRow) => [row.previous, row.current].flatMap(item => {
  const entry = declaration(item);
  return entry ? [entry.name, entry.dataType, entry.scope, entry.kind, ...Object.values(entry.attributes)] : [];
});
const columns: ContinuousColumn<IndexedRow>[] = [
  { key: 'name', label: 'Name', value: row => row.name },
  { key: 'dataType', label: 'Data type', value: row => declaration(row.current)?.dataType ?? declaration(row.previous)?.dataType,
    render: row => formatMetadataValue(declaration(row.current)?.dataType ?? declaration(row.previous)?.dataType) },
  { key: 'usage', label: 'Usage', value: row => declaration(row.current)?.attributes.Usage ?? declaration(row.previous)?.attributes.Usage,
    render: row => formatMetadataValue(declaration(row.current)?.attributes.Usage ?? declaration(row.previous)?.attributes.Usage) },
];

/** Declaration collections retain metadata and one expanded captured detail pair. */
export const ACDIndexedCollection = memo(function ACDIndexedCollection({ selection, comparison, isDarkMode, showDeveloperDetails, initialExpandedId, onShowRaw, onSelectionChange, onTagSelect }: {
  selection: IndexedACDSelection; comparison: Pick<BoundedCapturedComparison, 'bounded' | 'identity'>; isDarkMode: boolean; showDeveloperDetails?: boolean; initialExpandedId?: string;
  onShowRaw?: (item?: BoundedPreviewItem, subjectId?: string) => void;
  onSelectionChange?: (item?: BoundedPreviewItem) => void;
  onTagSelect?: ACDContextTagAction;
}) {
  const rows = useMemo(() => {
    const collection = selection.collection;
    const current = collection?.side === 'current' ? collection.items : collection?.counterpartItems ?? [];
    const previous = collection?.side === 'previous' ? collection.items : collection?.counterpartItems ?? [];
    if (collection?.changes?.length) return collection.changes.map(pair => {
      const item = pair.current ?? pair.previous!;
      return { id: uiIdentity(item, 0), name: item.name, previous: pair.previous, current: pair.current, subjectId: pair.subjectId };
    });
    const groups = (items: readonly BoundedPreviewItem[]) => {
      const result = new Map<string, BoundedPreviewItem[]>();
      for (const item of items) result.set(identity(item), [...result.get(identity(item)) ?? [], item]);
      return result;
    };
    const before = groups(previous), after = groups(current);
    const used = new Set<BoundedPreviewItem>();
    const occurrences = new Map<string, number>();
    const stableId = (item: BoundedPreviewItem) => {
      const key = uiIdentity(item, 0), occurrence = occurrences.get(key) ?? 0;
      occurrences.set(key, occurrence + 1);
      return uiIdentity(item, occurrence);
    };
    const result: IndexedRow[] = current.map(item => {
      const old = before.get(identity(item));
      const matched = old?.length === 1 && after.get(identity(item))?.length === 1 ? old[0] : undefined;
      if (matched) used.add(matched);
      return { id: stableId(item), name: item.name, current: item, previous: matched };
    });
    for (const item of previous) if (!used.has(item)) result.push({ id: stableId(item), name: item.name, previous: item });
    return result;
  }, [selection]);
  const initial = initialExpandedId === undefined ? undefined
    : rows.find(row => row.current?.id === initialExpandedId || row.previous?.id === initialExpandedId)?.id;
  const [activeId, setActiveId] = useState<string | undefined>(initial);
  const [detail, setDetail] = useState<{ identity: string; id: string; value?: BoundedPreviewDetail; failed?: boolean }>();
  const expand = useCallback((row: IndexedRow | undefined) => setActiveId(row?.id), []);
  const activeRow = rows.find(row => row.id === activeId);
  useEffect(() => {
    onSelectionChange?.(activeRow?.current ?? activeRow?.previous);
    return () => onSelectionChange?.(undefined);
  }, [activeRow, onSelectionChange]);
  const capturedId = activeRow?.current?.id ?? activeRow?.previous?.id;
  useEffect(() => {
    setDetail(undefined);
    if (!activeId || !capturedId) { comparison.bounded.releaseDetail(); return; }
    const controller = new AbortController();
    void comparison.bounded.resolve(capturedId, controller.signal).then(value => {
      if (!controller.signal.aborted && value.identity === comparison.identity)
        setDetail({ identity: comparison.identity, id: activeId, value: acdContextDetail(value, selection.contextSide, capturedId) });
    }, () => { if (!controller.signal.aborted) setDetail({ identity: comparison.identity, id: activeId, failed: true }); });
    return () => { controller.abort(); comparison.bounded.releaseDetail(); };
  }, [activeId, capturedId, comparison, selection.contextSide]);
  return <div className="h-full min-h-0 p-4 text-theme-primary">
    <MetadataTable rows={rows} getKey={keyOf} columns={columns} searchValues={searchValues} label={selection.title}
      searchLabel="Find a declaration" initialExpandedKey={initial} onExpandedChange={expand} renderDetail={row => {
        const selected = detail?.id === row.id && detail.identity === comparison.identity ? detail : undefined;
        return <div className="h-[32rem] min-h-0">
          {selected?.value ? <ACDBoundedDetails detail={selected.value} isDarkMode={isDarkMode} showDeveloperDetails={showDeveloperDetails} onTagSelect={onTagSelect}
            onShowRaw={onShowRaw ? () => onShowRaw(row.current ?? row.previous, row.subjectId) : undefined} />
            : selected?.failed ? <PlcProblemState onShowRaw={onShowRaw ? () => onShowRaw(row.current ?? row.previous, row.subjectId) : undefined}
              rawLabel="View Raw Diff"><p>This declaration could not be displayed.</p></PlcProblemState>
              : <LoadingState message="Loading declaration…" />}
        </div>;
      }} />
  </div>;
});
