import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { BoundedPreviewDetail, BoundedPreviewItem } from 'ladder-visualizer';
import { CaptureACDComparison } from '../../../../bindings/iofabrik/services/gitservice';
import { ICON_SIZES } from '../../../shared/constants';
import { Button } from '../../../shared/ui/button';
import { useRepo } from '../../../domain/repo/context/RepoContext';
import { getACDPreviewSourcePath } from '../../../domain/repo/preview-path';
import { isWindowsDesktop } from '../../../shared/runtime/window';
import { useCapturedPlcReview } from './useCapturedPlcReview';
import LoadingState from '../../../shared/ui/LoadingState';
import type { DiffRenderRequest } from '../../registry/diff-registry';
import PlcModeViewer from '../shared/PlcModeViewer';
import PlcViewerShell from '../shared/PlcViewerShell';
import { fileComparisonRequest } from './comparison-request';
import { buildBoundedCapturedACDNavigation, openBoundedCapturedACDComparison, type BoundedCapturedComparison } from './bounded-acd-comparison';
import { ACDBoundedDetails } from './ACDBoundedDetails';
import { ACDParserStatus } from './ACDParserStatus';
import { ACDOriginalSource } from './ACDOriginalSource';
import { L5XDiffNavigator } from './l5x-layout-diff/L5XDiffNavigator';
import { ACDIndexedCollection } from './ACDIndexedCollection';
import { PlcProblemState } from '../shared/PlcProblemState';
import { useDiffTabs } from './l5x-layout-diff/useDiffTabs';
import { useLayout } from '../../../context/LayoutContext';
import type { RoutineComparisonViewProps } from './l5x-layout-diff/types';

const reviewPaths = (comparison: BoundedCapturedComparison) => [comparison.previous.metadata.sourcePath, comparison.previous.metadata.previewPath,
  comparison.current.metadata.sourcePath, comparison.current.metadata.previewPath,
  ...comparison.rawSubjects.flatMap(subject => [subject.record.oldRevision.path, subject.record.newRevision.path])];
const normalizePath = (path: string) => path.replace(/\\/g, '/').toLowerCase();
function originalPaths(item?: BoundedPreviewItem): string[] {
  if (!item) return [];
  if (item.selection.type !== 'routine') return [item.path];
  return [item.path, item.selection.entry.structuredTextPath, ...item.selection.entry.structuredTextSources?.map(source => source.path) ?? []]
    .filter((path): path is string => !!path);
}

const failures: Record<string, string> = {
  missing: 'No generated preview was found for this version of the ACD.',
  stale: 'The preview belongs to a different version of this ACD.',
  untrusted: 'The preview has no trusted publisher signature.',
  invalid: 'The preview files do not match the signed manifest.',
  oversized: 'The preview exceeds the supported size or file limit.',
  unsafe: 'The preview contains an unsafe path or file.',
  changed: 'The ACD or preview changed while it was being read. Refresh to try again.',
  unreadable: 'The ACD or preview could not be read. Download the project files, then refresh.',
};

function ACDDiffSession(request: DiffRenderRequest) {
  const { theme } = useLayout();
  const { generatePreview, previewNotification, operationInProgress, ldsdkEnabled } = useRepo();
  const normalized = fileComparisonRequest(request);
  const captureRequest = useMemo(() => normalized,
    [normalized.kind, normalized.path, normalized.oldPath, normalized.oldRef, normalized.newRef, normalized.status]);
  const { tabs, activeTabId, openTab, closeTab: closeInnerTab, selectTab, pruneTabs } = useDiffTabs();
  const [routineViews, setRoutineViews] = useState<{ identity: string; tabs: Record<string, RoutineComparisonViewProps['fbdSheetIndexes']> }>();
  const closeTab = useCallback((id: string) => {
    closeInnerTab(id);
    setRoutineViews(current => {
      if (!current?.tabs[id]) return current;
      const { [id]: _closed, ...remaining } = current.tabs;
      return { ...current, tabs: remaining };
    });
  }, [closeInnerTab]);
  const [showNavigator, setShowNavigator] = useState(true);
  const review = useCapturedPlcReview({ repoPath: request.repoPath, request: captureRequest, capture: CaptureACDComparison,
    prepare: openBoundedCapturedACDComparison, paths: reviewPaths, reviewTabId: request.reviewTabId, isActive: request.isActive });
  const comparison = review.value;
  const [rawId, setRawId] = useState<string>();
  const rawSubject = comparison?.rawSubjects.find(subject => subject.id === rawId)
    ?? comparison?.rawSubjects.find(subject => subject.record.file.path === request.filePath || subject.record.file.oldPath === request.filePath)
    ?? comparison?.rawSubjects[0];
  useEffect(() => setRawId(rawSubject?.id), [rawSubject?.id]);
  const fbdSheetIndexes = comparison && routineViews?.identity === comparison.identity ? routineViews.tabs[activeTabId ?? ''] : undefined;
  const onFbdSheetIndexChange = useCallback<NonNullable<RoutineComparisonViewProps['onFbdSheetIndexChange']>>((side, index) => {
    if (!comparison || !activeTabId) return;
    setRoutineViews(current => {
      const currentTabs = current?.identity === comparison.identity ? current.tabs : {};
      return { identity: comparison.identity, tabs: { ...currentTabs, [activeTabId]: { ...currentTabs[activeTabId], [side]: index } } };
    });
  }, [activeTabId, comparison]);
  const navigation = useMemo(() => comparison ? buildBoundedCapturedACDNavigation(comparison) : undefined, [comparison]);
  const initialTarget = useMemo(() => {
    if (!comparison || !navigation) return;
    const subject = comparison.subjects.find(subject => subject.record.file.path === request.filePath || subject.record.file.oldPath === request.filePath)
      ?? comparison.subjects.find(subject => subject.summary?.state !== 'unavailable');
    const ids = [...subject?.summary?.itemChanges.flatMap(pair => [pair.currentId, pair.previousId].filter((id): id is string => !!id)) ?? [],
      ...subject?.summary?.currentIds ?? [], ...subject?.summary?.previousIds ?? []];
    for (const id of ids) {
      const selection = navigation.selections.get(id) ?? [...navigation.selections.values()].find(selection =>
        selection.collection?.items.some(item => item.id === id));
      if (selection) return { selection, itemId: id };
    }
    const selection = !subject && !comparison.subjects.length ? navigation.selections.values().next().value : undefined;
    return selection ? { selection } : undefined;
  }, [comparison, navigation, request.filePath]);
  const initialSelection = initialTarget?.selection;
  const initialized = useRef<BoundedCapturedComparison>();
  useEffect(() => {
    if (!comparison || !navigation || initialized.current === comparison) return;
    initialized.current = comparison;
    const valid = new Set(navigation.selections.keys());
    pruneTabs(valid);
    if (activeTabId && valid.has(activeTabId)) return;
    const initial = initialSelection;
    if (initial) openTab({ id: initial.id, semanticId: initial.id, kind: 'navigation', title: initial.title });
  }, [activeTabId, comparison, initialSelection, navigation, openTab, pruneTabs]);
  const select = useCallback((id: string) => {
    const indexed = navigation?.selections.get(id);
    const tab = indexed ? {
      id, semanticId: id, kind: 'navigation' as const, title: indexed.title,
    } : undefined;
    if (tab) openTab(tab);
  }, [navigation, openTab]);
  const selection = activeTabId ? navigation?.selections.get(activeTabId) : undefined;
  const [detail, setDetail] = useState<{ comparison: BoundedCapturedComparison; id: string; value?: BoundedPreviewDetail; failed?: boolean }>();
  useEffect(() => {
    if (!comparison || !selection || selection.collection) { setDetail(undefined); return; }
    const controller = new AbortController();
    const id = selection.id;
    setDetail({ comparison, id });
    void comparison.bounded.resolve(id, controller.signal).then(value => {
      if (!controller.signal.aborted && value.identity === comparison.identity) setDetail({ comparison, id, value });
    }, () => { if (!controller.signal.aborted) setDetail({ comparison, id, failed: true }); });
    return () => { controller.abort(); comparison.bounded.releaseDetail(); };
  }, [comparison, selection]);
  const selectedDetail = detail && detail.comparison === comparison && detail.id === activeTabId ? detail : undefined;
  const [collectionSource, setCollectionSource] = useState<{ identity: string; id: string | null; itemId: string; path: string }>();
  const onCollectionSelectionChange = useCallback((item?: BoundedPreviewItem) => {
    setCollectionSource(item && comparison ? { identity: comparison.identity, id: activeTabId, itemId: item.id, path: item.path } : undefined);
  }, [comparison, activeTabId]);
  const firstEntry = selectedDetail?.value?.entries[0];
  const sourcePath = comparison?.current.metadata.sourcePath;
  const workingSource = sourcePath && request.repoPath && captureRequest.kind === 'working'
    && comparison.current.metadata.sourceKind === 'file'
    ? /^(?:[a-z]:[\\/]|[\\/])/i.test(sourcePath) ? sourcePath : `${request.repoPath.replace(/[\\/]+$/, '')}/${sourcePath}` : undefined;
  const generationPath = workingSource && getACDPreviewSourcePath(workingSource, request.repoPath ?? null) ? workingSource : undefined;
  const canGenerate = isWindowsDesktop() && !!generationPath && ldsdkEnabled;
  const canRecover = canGenerate && comparison?.current.metadata.state === 'present'
    && ['missing', 'stale'].includes(comparison.current.metadata.status);
  const [generating, setGenerating] = useState(false);
  const generationRunning = useRef(false);
  const generate = useCallback(async () => {
    if (!canGenerate || !generationPath || operationInProgress || generationRunning.current
      || previewNotification?.status === 'running') return;
    generationRunning.current = true; setGenerating(true);
    try { await generatePreview(generationPath); }
    finally { generationRunning.current = false; setGenerating(false); }
  }, [canGenerate, generatePreview, generationPath, operationInProgress, previewNotification?.status]);
  const lastPublication = useRef(previewNotification?.published ? previewNotification.operationId : undefined);
  useEffect(() => {
    if (!previewNotification?.published || lastPublication.current === previewNotification.operationId) return;
    if (!sourcePath || !request.repoPath || normalizePath(previewNotification.repoPath) !== normalizePath(request.repoPath)) return;
    const absolute = /^(?:[a-z]:[\\/]|[\\/])/i.test(sourcePath) ? sourcePath : `${request.repoPath.replace(/[\\/]+$/, '')}/${sourcePath}`;
    if (normalizePath(previewNotification.filePath) !== normalizePath(absolute)) return;
    lastPublication.current = previewNotification.operationId; review.revalidate();
  }, [previewNotification, request.repoPath, review.revalidate, sourcePath]);
  const isDarkMode = theme === 'dark' || theme === 'system' && document.documentElement.classList.contains('dark');
  const pending = review.error ? <PlcProblemState><p>{review.error}</p></PlcProblemState>
    : <LoadingState message="Loading complete comparison…" />;
  const notice = comparison && (['previous', 'current'] as const).flatMap(side => {
    const revision = comparison[side].metadata;
    const label = side === 'previous' ? 'Previous version' : 'Current version';
    const indexed = comparison.bounded[side];
    if (revision.state === 'absent') return [];
    if (revision.state === 'present' && revision.status === 'verified') return indexed.state === 'unavailable'
      ? [<ACDParserStatus key={side} label={label} diagnostics={indexed.diagnostics} />] : [];
    const message = failures[revision.status] ?? 'The project context is unavailable. Use Raw to inspect captured files.';
    return [<p key={side}>{label}: {message}{side === 'current' && canRecover
      ? ' Generate preview for the current ACD, then refresh this comparison.' : ''}</p>];
  });
  const requestedAbsolutePath = request.newSide?.kind === 'working' ? request.newSide.absolutePath
    : request.oldSide?.kind === 'working' ? request.oldSide.absolutePath
      : /^(?:[a-z]:[\\/]|[\\/])/i.test(request.filePath) ? request.filePath
        : `${request.repoPath?.replace(/[\\/]+$/, '') ?? ''}/${request.filePath}`;
  const selectedPath = request.filePath.replace(/\\/g, '/');
  const physicalMatches = comparison?.rawSubjects.filter(({ record }) => record.file.path.replace(/\\/g, '/') === selectedPath
    || record.file.oldPath?.replace(/\\/g, '/') === selectedPath);
  const physicalFile = physicalMatches?.length === 1 ? physicalMatches[0].record.file : undefined;
  const capturedPath = captureRequest.kind === 'working'
    ? getACDPreviewSourcePath(requestedAbsolutePath, request.repoPath ?? null) ? sourcePath
      : physicalFile?.status === 'renamed' && physicalFile.oldPath?.replace(/\\/g, '/') === selectedPath ? physicalFile.path : undefined
    : undefined;
  const absolutePath = capturedPath && capturedPath.replace(/\\/g, '/') !== selectedPath
    ? /^(?:[a-z]:[\\/]|[\\/])/i.test(capturedPath) ? capturedPath
      : `${request.repoPath?.replace(/[\\/]+$/, '') ?? ''}/${capturedPath}`
    : requestedAbsolutePath;
  const requestedSubject = comparison?.subjects.find(subject => subject.record.file.path === request.filePath
    || subject.record.file.oldPath === request.filePath) ?? comparison?.subjects[0];
  const showRawForSelection = useCallback((showRaw: () => void, item?: BoundedPreviewItem, subjectId?: string) => {
    if (comparison) {
      const expanded = collectionSource?.identity === comparison.identity && collectionSource.id === activeTabId ? collectionSource.path : undefined;
      const selectedPair = selection?.collection?.changes?.find(pair => pair.current?.id === (item?.id ?? collectionSource?.itemId)
        || pair.previous?.id === (item?.id ?? collectionSource?.itemId));
      const source = comparison.subjects.find(subject => subject.id === (subjectId ?? (expanded || item ? selectedPair?.subjectId : undefined)));
      const previous = item ?? firstEntry?.previous?.item ?? selection?.previous;
      const current = item ?? firstEntry?.current?.item ?? selection?.current;
      const previousPaths = (expanded && !item ? [expanded] : originalPaths(previous)).map(path => `${comparison.previous.metadata.previewPath}/${path}`);
      const currentPaths = (expanded && !item ? [expanded] : originalPaths(current)).map(path => `${comparison.current.metadata.previewPath}/${path}`);
      const match = comparison.rawSubjects.find(subject => source ? subject.record === source.record : previousPaths.includes(subject.record.oldRevision.path)
        || currentPaths.includes(subject.record.newRevision.path)
        || !selection && !previous && !current && (subject.record.file.path === request.filePath || subject.record.file.oldPath === request.filePath));
      if (match) setRawId(match.id);
    }
    showRaw();
  }, [activeTabId, collectionSource, comparison, firstEntry, request.filePath, selection]);
  const hasRaw = !!comparison?.rawSubjects.length;
  const projectChange = comparison?.previous.metadata.state === 'absent' ? 'Added project'
    : comparison?.current.metadata.state === 'absent' ? 'Removed project' : undefined;
  const prettyUnavailable = !!(notice?.length || !navigation?.selections.size || !initialSelection && !tabs.length);
  return <PlcModeViewer filePath={absolutePath}
    onViewRaw={showRawForSelection}
    actions={<>{canGenerate && !prettyUnavailable && <Button variant="secondary" size="sm" onClick={() => void generate()}
      disabled={generating || operationInProgress || previewNotification?.status === 'running'}>Generate preview</Button>}
      <Button variant="ghost" size="sm" aria-label="Refresh comparison" onClick={review.refresh} aria-busy={review.refreshing}><RefreshCw size={ICON_SIZES.sm} /></Button></>}
    notice={review.outdated || review.monitoringError || comparison && review.error ? <div role="status" className="shrink-0 border-b border-theme-default p-3 text-sm text-theme-secondary">{review.outdated && <p>This review is outdated. Refresh to inspect the latest project files.</p>}{review.monitoringError && <p>{review.monitoringError}</p>}{comparison && review.error && <p>{review.error}</p>}</div> : undefined}
    pretty={showRaw => comparison ? prettyUnavailable ? <PlcProblemState onShowRaw={hasRaw ? () => showRawForSelection(showRaw) : undefined} rawLabel="View Raw Diff"
      actions={canRecover && <Button size="sm" onClick={() => void generate()}
        disabled={generating || operationInProgress || previewNotification?.status === 'running'}>Generate preview</Button>}>
      {notice?.length ? notice : <>
        <p>A structured view could not be built for these captured changes.</p>
        {requestedSubject?.summary?.diagnostics.length ? <ACDParserStatus label="Comparison" diagnostics={requestedSubject.summary.diagnostics} /> : null}
      </>}
    </PlcProblemState> : <PlcViewerShell showNavigator={showNavigator} onToggleNavigator={() => setShowNavigator(value => !value)}
      navigator={<L5XDiffNavigator tree={navigation?.navigationTree ?? []} activeTabId={activeTabId} onSelect={select} />}
      tabs={tabs} tabsLabel="PLC comparisons" activeTabId={activeTabId} onTabSelect={selectTab} onTabClose={closeTab}>
      <div className="flex h-full min-h-0 flex-col">
      {projectChange && <p role="status" className="shrink-0 border-b border-theme-default p-3 text-sm font-medium">{projectChange}</p>}
      {activeTabId && <div key={activeTabId} className="min-h-0 flex-1">
        {selection?.collection ? <ACDIndexedCollection selection={selection} comparison={comparison} isDarkMode={isDarkMode}
          onSelectionChange={onCollectionSelectionChange}
          initialExpandedId={selection.id === initialSelection?.id ? initialTarget?.itemId : undefined}
          onShowRaw={hasRaw ? (item, subjectId) => showRawForSelection(showRaw, item, subjectId) : undefined} />
          : <section aria-label="PLC entry comparison" className="flex h-full min-h-0 flex-col">
            <div className="min-h-0 flex-1">
              {selectedDetail?.value ? <ACDBoundedDetails detail={selectedDetail.value} isDarkMode={isDarkMode}
                fbdSheetIndexes={fbdSheetIndexes} onFbdSheetIndexChange={onFbdSheetIndexChange} onShowRaw={hasRaw ? () => showRawForSelection(showRaw) : undefined} />
                : selectedDetail?.failed ? <PlcProblemState onShowRaw={hasRaw ? () => showRawForSelection(showRaw) : undefined} rawLabel="View Raw Diff"><p>The selected PLC details could not be loaded.</p></PlcProblemState>
                  : <LoadingState message="Loading captured PLC entry…" />}

            </div>
          </section>}
      </div>}
      {!tabs.length && <p className="p-4 text-sm text-theme-secondary">Select an entry in the Project Organizer.</p>}
      </div>
    </PlcViewerShell> : pending}
    raw={comparison ? <ACDOriginalSource comparison={comparison} selectedId={rawSubject?.id} onSelect={setRawId} repoPath={request.repoPath ?? ''} /> : pending}
  />;
}

function ACDDiffViewer(request: DiffRenderRequest) {
  const identity = JSON.stringify([request.repoPath, fileComparisonRequest(request)]);
  return <ACDDiffSession key={identity} {...request} />;
}
export default memo(ACDDiffViewer);
