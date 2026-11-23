import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { BoundedPreviewDetail, BoundedPreviewItem, BoundedPreviewValue } from 'ladder-visualizer';
import { Button } from '../../../shared/ui/button';
import LoadingState from '../../../shared/ui/LoadingState';
import PlcViewerShell from '../shared/PlcViewerShell';
import { PlcProblemState } from '../shared/PlcProblemState';
import { ACDBoundedDetails, type ACDContextTagAction } from './ACDBoundedDetails';
import { ACDIndexedCollection } from './ACDIndexedCollection';
import { L5XDiffNavigator } from './l5x-layout-diff/L5XDiffNavigator';
import { useDiffTabs } from './l5x-layout-diff/useDiffTabs';
import type { RoutineComparisonViewProps } from './l5x-layout-diff/types';
import type { BoundedCapturedComparison, IndexedACDSelection, buildBoundedCapturedACDNavigation } from './bounded-acd-comparison';
import type { ACDRawSelection } from './acd-comparison';
import { acdContextTagTarget, acdContextDataTypeNotice, acdContextDataTypeTarget, acdContextDetail, acdRelatedViews, acdScheduledProgramTarget, type ACDContextSide } from './acd-context-navigation';

export interface ACDPrettyHandle { viewRaw(showRaw: () => void): void }

function originalPaths(item?: BoundedPreviewItem): string[] {
  if (!item) return [];
  if (item.selection.type !== 'routine') return [item.path];
  return [item.path, item.selection.entry.structuredTextPath, ...item.selection.entry.structuredTextSources?.map(source => source.path) ?? []]
    .filter((path): path is string => !!path);
}

/** Pretty state belongs to one published capture. Mode and Raw selection live outside this boundary. */
export const ACDPrettyComparison = forwardRef<ACDPrettyHandle, {
  comparison: BoundedCapturedComparison;
  navigation: ReturnType<typeof buildBoundedCapturedACDNavigation>;
  initialTarget?: { selection: IndexedACDSelection; itemId?: string };
  requestFilePath: string;
  isDarkMode: boolean;
  hasRaw: boolean;
  onRawSelect: (selection: ACDRawSelection) => void;
  onShowRaw: () => void;
}>(function ACDPrettyComparison({ comparison, navigation, initialTarget, requestFilePath, isDarkMode, hasRaw, onRawSelect, onShowRaw: showRaw }, ref) {
  const initialSelection = initialTarget?.selection;
  const [relatedSelections, setRelatedSelections] = useState<Record<string, IndexedACDSelection>>({});
  const { tabs, activeTabId, openTab, closeTab: closeInnerTab, selectTab } = useDiffTabs();
  const [routineViews, setRoutineViews] = useState<Record<string, RoutineComparisonViewProps['fbdSheetIndexes']>>({});
  const closeTab = useCallback((id: string) => {
    closeInnerTab(id);
    setRoutineViews(current => {
      if (!current[id]) return current;
      const { [id]: _closed, ...remaining } = current;
      return remaining;
    });
  }, [closeInnerTab]);
  const [showNavigator, setShowNavigator] = useState(true);
  const fbdSheetIndexes = routineViews[activeTabId ?? ''];
  const onFbdSheetIndexChange = useCallback<NonNullable<RoutineComparisonViewProps['onFbdSheetIndexChange']>>((side, index) => {
    if (!activeTabId) return;
    setRoutineViews(current => ({ ...current, [activeTabId]: { ...current[activeTabId], [side]: index } }));
  }, [activeTabId]);
  const initialized = useRef(false);
  useEffect(() => {
    if (initialized.current || !initialSelection) return;
    initialized.current = true;
    openTab({ id: initialSelection.id, semanticId: initialSelection.id, kind: 'navigation', title: initialSelection.title });
  }, [initialSelection, openTab]);
  const select = useCallback((id: string) => {
    const indexed = navigation?.selections.get(id);
    const tab = indexed ? {
      id, semanticId: id, kind: 'navigation' as const, title: indexed.title,
    } : undefined;
    if (tab) openTab(tab);
  }, [navigation, openTab]);
  const openRelated = useCallback((target: IndexedACDSelection) => {
    setRelatedSelections(current => current[target.id] ? current : { ...current, [target.id]: target });
    openTab({ id: target.id, semanticId: target.id, kind: 'navigation', title: target.title });
  }, [openTab]);
  const renderContextActions = useCallback((value: BoundedPreviewValue, side: ACDContextSide) => {
    const actions = acdRelatedViews(comparison, side, value.item);
    return actions.length ? <nav aria-label="Related views" className="flex flex-wrap gap-1">
      {actions.map(action => action.target ? <Button key={action.label} size="sm" variant="ghost" onClick={() => openRelated(action.target!)}>{action.label}</Button>
        : <span key={action.label}>{action.label}: {action.notice}</span>)}
    </nav> : null;
  }, [comparison, openRelated]);
  const dataTypeNavigation = useCallback((value: BoundedPreviewValue, side: ACDContextSide) => ({
    allDataTypes: (value.declaration?.dataTypeCatalog ?? []).filter(type => acdContextDataTypeTarget(comparison, side, value, type.name)),
    onDataTypeSelect: (type: { name: string }) => {
      const target = acdContextDataTypeTarget(comparison, side, value, type.name);
      if (target) openRelated(target);
    },
    referenceNotice: (name: string) => acdContextDataTypeNotice(comparison, side, value, name),
  }), [comparison, openRelated]);
  const renderScheduledProgram = useCallback((value: BoundedPreviewValue, side: ACDContextSide, name: string) => {
    const target = acdScheduledProgramTarget(comparison, side, value.item, name);
    return target ? <Button variant="ghost" size="sm" aria-label={`Open scheduled program ${name}`} onClick={() => openRelated(target)}>{name}</Button>
      : <span>{name} <span className="text-theme-secondary">Program properties unavailable or ambiguous.</span></span>;
  }, [comparison, openRelated]);
  const onTagSelect = useCallback<ACDContextTagAction>((value, side, tag) => {
    const target = acdContextTagTarget(comparison, side, value, tag);
    if (target) openRelated(target);
  }, [comparison, openRelated]);
  const selection = activeTabId ? relatedSelections[activeTabId] ?? navigation?.selections.get(activeTabId) : undefined;
  const [detail, setDetail] = useState<{ comparison: BoundedCapturedComparison; id: string; value?: BoundedPreviewDetail; failed?: boolean }>();
  useEffect(() => {
    if (!comparison || !selection || selection.collection) { setDetail(undefined); return; }
    const controller = new AbortController();
    const id = selection.id;
    setDetail({ comparison, id });
    const capturedId = selection.contextSide ? selection[selection.contextSide]?.id ?? id : id;
    void comparison.bounded.resolve(capturedId, controller.signal).then(value => {
      if (!controller.signal.aborted && value.identity === comparison.identity) setDetail({ comparison, id, value: acdContextDetail(value, selection.contextSide, capturedId) });
    }, () => { if (!controller.signal.aborted) setDetail({ comparison, id, failed: true }); });
    return () => { controller.abort(); comparison.bounded.releaseDetail(); };
  }, [comparison, selection]);
  const selectedDetail = detail && detail.comparison === comparison && detail.id === activeTabId ? detail : undefined;
  const [collectionSource, setCollectionSource] = useState<{ identity: string; id: string | null; itemId: string; path: string; side: ACDContextSide }>();
  const onCollectionSelectionChange = useCallback((item?: BoundedPreviewItem) => {
    setCollectionSource(item && comparison ? { identity: comparison.identity, id: activeTabId, itemId: item.id, path: item.path,
      side: selection?.contextSide ?? (comparison.bounded.current.items.includes(item) ? 'current' : 'previous') } : undefined);
  }, [comparison, activeTabId, selection?.contextSide]);
  const firstEntry = selectedDetail?.value?.entries[0];
  const showRawForSelection = useCallback((showRaw: () => void, item?: BoundedPreviewItem, subjectId?: string) => {
    if (comparison) {
      const expandedSource = !item && collectionSource?.identity === comparison.identity && collectionSource.id === activeTabId ? collectionSource : undefined;
      const pair = selection?.collection?.changes?.find(change => change.current?.id === (item?.id ?? expandedSource?.itemId)
        || change.previous?.id === (item?.id ?? expandedSource?.itemId));
      const pairedSource = !selection?.contextSide ? comparison.subjects.find(subject => subject.id === (subjectId ?? pair?.subjectId)) : undefined;
      const sourceSide = selection?.contextSide ?? (item ? comparison.bounded.previous.items.includes(item) ? 'previous' : 'current'
        : expandedSource?.side);
      const previous = item ?? firstEntry?.previous?.item ?? selection?.previous;
      const current = item ?? firstEntry?.current?.item ?? selection?.current;
      const previousPaths = (expandedSource ? [expandedSource.path] : originalPaths(previous)).map(path => `${comparison.previous.metadata.previewPath}/${path}`);
      const currentPaths = (expandedSource ? [expandedSource.path] : originalPaths(current)).map(path => `${comparison.current.metadata.previewPath}/${path}`);
      const matches = comparison.rawSubjects.filter(subject => pairedSource ? subject.record === pairedSource.record : sourceSide !== 'current' && previousPaths.includes(subject.record.oldRevision.path)
        && (sourceSide === undefined || subject.record.oldRevision.state === 'present')
        || sourceSide !== 'previous' && currentPaths.includes(subject.record.newRevision.path)
        && (sourceSide === undefined || subject.record.newRevision.state === 'present')
        || !selection && !previous && !current && (subject.record.file.path === requestFilePath || subject.record.file.oldPath === requestFilePath));
      const match = matches.length === 1 ? matches[0] : undefined;
      if (match) onRawSelect(match.id);
      else {
        const side = sourceSide ?? (current ? 'current' : 'previous');
        const target = item ?? firstEntry?.[side]?.item ?? selection?.[side];
        const path = expandedSource?.path ?? (target?.selection.type === 'routine'
          ? target.selection.entry.structuredTextPath ?? target.path : target?.path);
        if (path) onRawSelect({ side, path: `${comparison[side].metadata.previewPath}/${path}` });
      }
    }
    showRaw();
  }, [activeTabId, collectionSource, comparison, firstEntry, onRawSelect, requestFilePath, selection]);
  useImperativeHandle(ref, () => ({ viewRaw: showRawForSelection }), [showRawForSelection]);
  const projectChange = comparison?.previous.metadata.state === 'absent' ? 'Added project'
    : comparison?.current.metadata.state === 'absent' ? 'Removed project' : undefined;
  return <PlcViewerShell showNavigator={showNavigator} onToggleNavigator={() => setShowNavigator(value => !value)}
      navigator={<L5XDiffNavigator tree={navigation?.navigationTree ?? []} activeTabId={activeTabId} onSelect={select} />}
      tabs={tabs} tabsLabel="PLC comparisons" activeTabId={activeTabId} onTabSelect={selectTab} onTabClose={closeTab}>
      <div className="flex h-full min-h-0 flex-col">
      {projectChange && <p role="status" className="shrink-0 border-b border-theme-default p-3 text-sm font-medium">{projectChange}</p>}
      {activeTabId && <div key={activeTabId} className="min-h-0 flex-1">
        {selection?.collection ? <ACDIndexedCollection selection={selection} comparison={comparison} isDarkMode={isDarkMode}
          onSelectionChange={onCollectionSelectionChange} onTagSelect={onTagSelect}
          initialExpandedId={selection.id === initialSelection?.id ? initialTarget?.itemId : undefined}
          onShowRaw={hasRaw ? (item, subjectId) => showRawForSelection(showRaw, item, subjectId) : undefined} />
          : <section aria-label="PLC entry comparison" className="flex h-full min-h-0 flex-col">
            <div className="min-h-0 flex-1">
              {selectedDetail?.value ? <ACDBoundedDetails detail={selectedDetail.value} isDarkMode={isDarkMode}
                renderContextActions={renderContextActions} dataTypeNavigation={dataTypeNavigation} renderScheduledProgram={renderScheduledProgram} onTagSelect={onTagSelect}
                fbdSheetIndexes={fbdSheetIndexes} onFbdSheetIndexChange={onFbdSheetIndexChange} onShowRaw={hasRaw ? () => showRawForSelection(showRaw) : undefined} />
                : selectedDetail?.failed ? <PlcProblemState onShowRaw={hasRaw ? () => showRawForSelection(showRaw) : undefined} rawLabel="View Raw Diff"><p>The selected PLC details could not be loaded.</p></PlcProblemState>
                  : <LoadingState message="Loading captured PLC entry…" />}

            </div>
          </section>}
      </div>}
      {!tabs.length && <p className="p-4 text-sm text-theme-secondary">Select an entry in the Project Organizer.</p>}
      </div>
    </PlcViewerShell>;
});
