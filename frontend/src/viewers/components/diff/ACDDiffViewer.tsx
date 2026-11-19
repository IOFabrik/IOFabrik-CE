import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { BoundedPreviewDetail, BoundedPreviewItem } from 'ladder-visualizer';
import { CaptureACDComparison } from '../../../../bindings/iofabrik/services/gitservice';
import { ICON_SIZES } from '../../../shared/constants';
import { Button } from '../../../shared/ui/button';
import { useRepo } from '../../../domain/repo/context/RepoContext';
import { getACDPreviewSourcePath } from '../../../domain/repo/preview-path';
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
import { useDiffTabs } from './l5x-layout-diff/useDiffTabs';
import { useLayout } from '../../../context/LayoutContext';
import type { OrganizerNode } from '../shared/l5x-organizer-model';
import type { L5XDiffTabDescriptor, RoutineComparisonViewProps } from './l5x-layout-diff/types';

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
  const fileTabs = useMemo(() => comparison?.subjects.map<L5XDiffTabDescriptor>(subject => ({
    id: subject.id, semanticId: subject.id, kind: 'navigation',
    title: subject.record.file.path.split('/').pop() ?? subject.record.file.path,
  })) ?? [], [comparison]);
  const initialized = useRef<BoundedCapturedComparison>();
  useEffect(() => {
    if (!comparison || initialized.current === comparison) return;
    initialized.current = comparison;
    const valid = new Set([...fileTabs.map(tab => tab.id), ...navigation?.selections.keys() ?? []]);
    pruneTabs(valid);
    if (activeTabId && valid.has(activeTabId)) return;
    const initial = comparison.subjects.find(subject => subject.record.file.path === request.filePath || subject.record.file.oldPath === request.filePath)
      ?? comparison.subjects[0];
    const tab = fileTabs.find(tab => tab.id === initial?.id);
    if (tab) openTab(tab);
  }, [activeTabId, comparison, fileTabs, navigation, openTab, pruneTabs, request.filePath]);
  const select = useCallback((id: string) => {
    const indexed = navigation?.selections.get(id);
    const tab = fileTabs.find(tab => tab.id === id) ?? (indexed ? {
      id, semanticId: id, kind: 'navigation' as const, title: indexed.title,
    } : undefined);
    if (tab) openTab(tab);
  }, [fileTabs, navigation, openTab]);
  const tree = useMemo<OrganizerNode[]>(() => [{ key: 'changed-files', label: 'Changed files', icon: 'folder', defaultExpanded: true,
    children: comparison?.subjects.map(subject => ({ key: subject.id, selectionId: subject.id,
      label: subject.record.file.path, accessibleLabel: `Select file ${subject.record.file.path}`, icon: 'routine',
      change: { kind: subject.record.file.status === 'added' ? 'added' : ['deleted', 'removed'].includes(subject.record.file.status) ? 'removed' : 'modified' },
    })) ?? [],
  }, ...(navigation?.navigationTree ?? [])], [comparison, navigation]);
  const subject = comparison?.subjects.find(subject => subject.id === activeTabId);
  const selection = activeTabId ? navigation?.selections.get(activeTabId) : undefined;
  const [detail, setDetail] = useState<{ comparison: BoundedCapturedComparison; id: string; value?: BoundedPreviewDetail; failed?: boolean }>();
  useEffect(() => {
    if (!comparison || !activeTabId || selection?.collection || subject && !subject.summary) { setDetail(undefined); return; }
    const controller = new AbortController();
    const id = subject?.summary?.id ?? selection?.id;
    if (!id) { setDetail(undefined); return; }
    setDetail({ comparison, id });
    void comparison.bounded.resolve(id, controller.signal).then(value => {
      if (!controller.signal.aborted && value.identity === comparison.identity) setDetail({ comparison, id, value });
    }, () => { if (!controller.signal.aborted) setDetail({ comparison, id, failed: true }); });
    return () => controller.abort();
  }, [comparison, activeTabId, selection, subject]);
  const selectedDetail = detail && detail.comparison === comparison && detail.id === activeTabId ? detail : undefined;
  const showRawForSelection = useCallback((showRaw: () => void) => {
    if (comparison) {
      const selected = selectedDetail?.value?.entries[0];
      const previous = selected?.previous?.item ?? selection?.previous;
      const current = selected?.current?.item ?? selection?.current;
      const previousPaths = originalPaths(previous).map(path => `${comparison.previous.metadata.previewPath}/${path}`);
      const currentPaths = originalPaths(current).map(path => `${comparison.current.metadata.previewPath}/${path}`);
      const match = comparison.rawSubjects.find(candidate => candidate.record === subject?.record
        || previousPaths.includes(candidate.record.oldRevision.path) || currentPaths.includes(candidate.record.newRevision.path));
      if (match) setRawId(match.id);
    }
    showRaw();
  }, [comparison, selectedDetail, selection, subject]);
  const sourcePath = comparison?.current.metadata.sourcePath;
  const workingSource = sourcePath && request.repoPath && captureRequest.kind === 'working'
    && comparison.current.metadata.sourceKind === 'file'
    ? /^(?:[a-z]:[\\/]|[\\/])/i.test(sourcePath) ? sourcePath : `${request.repoPath.replace(/[\\/]+$/, '')}/${sourcePath}` : undefined;
  const generationPath = workingSource && getACDPreviewSourcePath(workingSource, request.repoPath ?? null) ? workingSource : undefined;
  const [generating, setGenerating] = useState(false);
  const generationRunning = useRef(false);
  const generate = useCallback(async () => {
    if (!generationPath || !ldsdkEnabled || operationInProgress || generationRunning.current
      || previewNotification?.status === 'running') return;
    generationRunning.current = true; setGenerating(true);
    try { await generatePreview(generationPath); }
    finally { generationRunning.current = false; setGenerating(false); }
  }, [generatePreview, generationPath, ldsdkEnabled, operationInProgress, previewNotification?.status]);
  const lastPublication = useRef(previewNotification?.published ? previewNotification.operationId : undefined);
  useEffect(() => {
    if (!previewNotification?.published || lastPublication.current === previewNotification.operationId) return;
    if (!sourcePath || !request.repoPath || normalizePath(previewNotification.repoPath) !== normalizePath(request.repoPath)) return;
    const absolute = /^(?:[a-z]:[\\/]|[\\/])/i.test(sourcePath) ? sourcePath : `${request.repoPath.replace(/[\\/]+$/, '')}/${sourcePath}`;
    if (normalizePath(previewNotification.filePath) !== normalizePath(absolute)) return;
    lastPublication.current = previewNotification.operationId; review.markOutdated();
  }, [previewNotification, request.repoPath, review.markOutdated, sourcePath]);
  const isDarkMode = theme === 'dark' || theme === 'system' && document.documentElement.classList.contains('dark');
  const pending = review.error ? <p role="status" className="p-4 text-sm text-theme-secondary">{review.error}</p>
    : <LoadingState message="Loading complete comparison…" />;
  const notice = comparison && (['previous', 'current'] as const).flatMap(side => {
    const revision = comparison[side].metadata;
    const label = side === 'previous' ? 'Previous version' : 'Current version';
    const indexed = comparison.bounded[side];
    if (revision.state === 'present' && revision.status === 'verified') return indexed.state === 'unavailable'
      ? [<ACDParserStatus key={side} label={label} diagnostics={indexed.diagnostics} />] : [];
    const message = revision.state === 'absent' ? 'This project is absent in the captured version.' : failures[revision.status] ?? 'The project context is unavailable. Use Raw to inspect captured files.';
    return [<p key={side}>{label}: {message}{side === 'current' && captureRequest.kind === 'working' && ['missing', 'stale'].includes(revision.status)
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
  return <PlcModeViewer filePath={absolutePath}
    actions={<>{generationPath && ldsdkEnabled && <Button variant="secondary" size="sm" onClick={() => void generate()}
      disabled={generating || operationInProgress || previewNotification?.status === 'running'}>Generate preview</Button>}
      <Button variant="ghost" size="sm" aria-label="Refresh comparison" onClick={review.refresh} aria-busy={review.refreshing}><RefreshCw size={ICON_SIZES.sm} /></Button></>}
    notice={review.outdated || review.monitoringError || comparison && review.error || notice?.length ? <div role="status" className="shrink-0 border-b border-theme-default p-3 text-sm text-theme-secondary">{review.outdated && <p>This review is outdated. Refresh to inspect the latest project files.</p>}{review.monitoringError && <p>{review.monitoringError}</p>}{comparison && review.error && <p>{review.error}</p>}{notice}</div> : undefined}
    pretty={showRaw => comparison ? <PlcViewerShell showNavigator={showNavigator} onToggleNavigator={() => setShowNavigator(value => !value)}
      navigator={<L5XDiffNavigator tree={tree} activeTabId={activeTabId} onSelect={select} />}
      tabs={tabs} tabsLabel="PLC comparisons" activeTabId={activeTabId} onTabSelect={selectTab} onTabClose={closeTab}>
      {activeTabId && <div key={activeTabId} className="h-full min-h-0">
        {selection?.collection ? <ACDIndexedCollection selection={selection} onSelect={select} />
          : <section aria-label={subject ? 'PLC file comparison' : 'PLC entry comparison'} className="flex h-full min-h-0 flex-col">
            {subject && <div className="shrink-0 space-y-2 border-b border-theme-default p-3 text-xs">
              <h2 className="break-all font-semibold">{subject.record.file.path}</h2>
              <p role="status">{subject.problem ?? (subject.summary?.state === 'changed' ? 'Supported changes are available.'
                : subject.summary?.state === 'source-only' ? 'Original source differs. No supported direct field changes were established.'
                  : subject.summary?.state === 'unchanged' ? 'No supported direct field changes.'
                    : 'This file comparison is unavailable. Use Raw to inspect its captured original files.')}</p>
              {subject.summary && <div aria-label="Owning PLC entries" className="flex flex-wrap gap-1">
                {[...subject.summary.currentIds, ...subject.summary.previousIds].map(id => navigation?.selections.get(id)).filter(Boolean).map(item =>
                  <Button key={item!.id} variant="ghost" size="sm" onClick={() => select(item!.id)}>Open {item!.title}</Button>)}
              </div>}
            </div>}
            <div className="min-h-0 flex-1">
              {selectedDetail?.value ? <ACDBoundedDetails detail={selectedDetail.value} isDarkMode={isDarkMode}
                fbdSheetIndexes={fbdSheetIndexes} onFbdSheetIndexChange={onFbdSheetIndexChange} />
                : subject?.problem || selectedDetail?.failed ? <p className="p-4 text-sm text-theme-secondary">A structured view is unavailable for this file. Use Raw to inspect its captured original bytes.</p>
                  : <LoadingState message="Loading captured PLC entry…" />}
              {(subject?.problem || selectedDetail?.failed || selectedDetail?.value?.state === 'unavailable') && comparison.rawSubjects.length > 0
                && <Button variant="secondary" size="sm" onClick={() => showRawForSelection(showRaw)}>View Raw Diff</Button>}
            </div>
          </section>}
      </div>}
      {!tabs.length && <p className="p-4 text-sm text-theme-secondary">{comparison.subjects.length
        ? 'Select a changed preview file.' : 'No changed preview files were captured for this project. The ACD source remains a binary file.'}</p>}
    </PlcViewerShell> : pending}
    raw={comparison ? <ACDOriginalSource comparison={comparison} selectedId={rawSubject?.id} onSelect={setRawId} repoPath={request.repoPath ?? ''} /> : pending}
  />;
}

function ACDDiffViewer(request: DiffRenderRequest) {
  const identity = JSON.stringify([request.repoPath, fileComparisonRequest(request)]);
  return <ACDDiffSession key={identity} {...request} />;
}
export default memo(ACDDiffViewer);
