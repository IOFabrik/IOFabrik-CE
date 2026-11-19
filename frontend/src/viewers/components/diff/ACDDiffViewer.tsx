import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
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
import { buildCapturedACDNavigation, openCapturedACDComparison, type CapturedACDComparison } from './acd-comparison';
import { ACDSubjectComparison } from './ACDSubjectComparison';
import { ACDParserStatus } from './ACDParserStatus';
import { ACDOriginalSource } from './ACDOriginalSource';
import { L5XDiffNavigator } from './l5x-layout-diff/L5XDiffNavigator';
import { NavigationComparisonInspector } from './l5x-layout-diff/NavigationComparisonInspector';
import { useDiffTabs } from './l5x-layout-diff/useDiffTabs';
import { useLayout } from '../../../context/LayoutContext';
import type { OrganizerNode } from '../shared/l5x-organizer-model';
import type { TabData } from '../file/l5x/useTabs';
import type { L5XDiffNavigationEntity, L5XDiffTabDescriptor } from './l5x-layout-diff/types';

const reviewPaths = (comparison: CapturedACDComparison) => [comparison.previous.metadata.sourcePath, comparison.previous.metadata.previewPath,
  comparison.current.metadata.sourcePath, comparison.current.metadata.previewPath,
  ...comparison.subjects.flatMap(subject => [subject.record.oldRevision.path, subject.record.newRevision.path])];
const normalizePath = (path: string) => path.replace(/\\/g, '/').toLowerCase();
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
  const { tabs, activeTabId, openTab, closeTab, selectTab, pruneTabs } = useDiffTabs();
  const [showNavigator, setShowNavigator] = useState(true);
  const review = useCapturedPlcReview({ repoPath: request.repoPath, request: captureRequest, capture: CaptureACDComparison,
    prepare: openCapturedACDComparison, paths: reviewPaths, reviewTabId: request.reviewTabId, isActive: request.isActive });
  const comparison = review.value;
  const navigation = useMemo(() => comparison ? buildCapturedACDNavigation(comparison) : undefined, [comparison]);
  const fileTabs = useMemo(() => comparison?.subjects.map<L5XDiffTabDescriptor>(subject => ({
    id: subject.id, semanticId: subject.id, kind: 'navigation',
    title: subject.record.file.path.split('/').pop() ?? subject.record.file.path,
  })) ?? [], [comparison]);
  const initialized = useRef<CapturedACDComparison>();
  useEffect(() => {
    if (!comparison || initialized.current === comparison) return;
    initialized.current = comparison;
    const valid = new Set([...fileTabs.map(tab => tab.id), ...Object.keys(navigation?.entitiesByTabId ?? {})]);
    pruneTabs(valid);
    if (activeTabId && valid.has(activeTabId)) return;
    const initial = comparison.subjects.find(subject => subject.record.file.path === request.filePath || subject.record.file.oldPath === request.filePath)
      ?? comparison.subjects[0];
    const tab = fileTabs.find(tab => tab.id === initial?.id);
    if (tab) openTab(tab);
  }, [activeTabId, comparison, fileTabs, navigation, openTab, pruneTabs, request.filePath]);
  const select = useCallback((id: string) => {
    const tab = fileTabs.find(tab => tab.id === id) ?? navigation?.entitiesByTabId[id]?.tab;
    if (tab) openTab(tab);
  }, [fileTabs, navigation, openTab]);
  const openData = useCallback((data: TabData, _title: string, original?: object, side?: 'old' | 'new') => {
    const candidates = original && side ? navigation?.selectionIdsFor(side, original) ?? [] : [];
    const matches = Object.values(navigation?.entitiesByTabId ?? {}).filter((entity): entity is L5XDiffNavigationEntity => entity.kind === 'navigation')
      .filter(entity => {
        if (!original || !side) return entity.oldSelection?.data === data || entity.newSelection?.data === data;
        if (!candidates.includes(entity.tab.id)) return false;
        const selection = side === 'old' ? entity.oldSelection : entity.newSelection;
        return selection?.data.type === data.type && (data.type !== 'data-type'
          || selection.data.type === 'data-type' && (selection.data.view ?? 'other') === (data.view ?? 'other'));
      });
    if (matches.length === 1) select(matches[0].tab.id);
  }, [navigation, select]);
  const tree = useMemo<OrganizerNode[]>(() => [{ key: 'changed-files', label: 'Changed files', icon: 'folder', defaultExpanded: true,
    children: comparison?.subjects.map(subject => ({ key: subject.id, selectionId: subject.id,
      label: subject.record.file.path, accessibleLabel: `Select file ${subject.record.file.path}`, icon: 'routine',
      change: { kind: subject.record.file.status === 'added' ? 'added' : ['deleted', 'removed'].includes(subject.record.file.status) ? 'removed' : 'modified' },
    })) ?? [],
  }, ...(navigation?.navigationTree ?? [])], [comparison, navigation]);
  const subject = comparison?.subjects.find(subject => subject.id === activeTabId);
  const activeEntity = activeTabId ? navigation?.entitiesByTabId[activeTabId] : undefined;
  const selection = activeEntity?.kind === 'navigation' ? activeEntity : undefined;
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
    const preview = comparison[side].preview;
    if (revision.state === 'present' && revision.status === 'verified') return preview && !preview.parseResult.success
      ? [<ACDParserStatus key={side} label={label} diagnostics={preview.diagnostics} />] : [];
    const message = revision.state === 'absent' ? 'This project is absent in the captured version.' : failures[revision.status] ?? 'The project context is unavailable. Use Raw to inspect captured files.';
    return [<p key={side}>{label}: {message}{side === 'current' && captureRequest.kind === 'working' && ['missing', 'stale'].includes(revision.status)
      ? ' Generate preview for the current ACD, then refresh this comparison.' : ''}</p>];
  });
  const requestedAbsolutePath = request.newSide?.kind === 'working' ? request.newSide.absolutePath
    : request.oldSide?.kind === 'working' ? request.oldSide.absolutePath
      : /^(?:[a-z]:[\\/]|[\\/])/i.test(request.filePath) ? request.filePath
        : `${request.repoPath?.replace(/[\\/]+$/, '') ?? ''}/${request.filePath}`;
  const selectedPath = request.filePath.replace(/\\/g, '/');
  const physicalMatches = comparison?.subjects.filter(({ record }) => record.file.path.replace(/\\/g, '/') === selectedPath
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
    pretty={comparison ? <PlcViewerShell showNavigator={showNavigator} onToggleNavigator={() => setShowNavigator(value => !value)}
      navigator={<L5XDiffNavigator tree={tree} activeTabId={activeTabId} onSelect={select} />}
      tabs={tabs} tabsLabel="PLC comparisons" activeTabId={activeTabId} onTabSelect={selectTab} onTabClose={closeTab}>
      {tabs.map(tab => {
        const item = comparison.subjects.find(subject => subject.id === tab.id);
        const entity = navigation?.entitiesByTabId[tab.id];
        const owners = navigation?.subjectEntities.get(tab.id) ?? [];
        return <div key={tab.id} hidden={activeTabId !== tab.id} className="h-full min-h-0">
          {item ? <ACDSubjectComparison subject={item} entities={owners} onOpen={select} onOpenData={openData} />
            : entity?.kind === 'navigation' ? <NavigationComparisonInspector entity={entity} isDarkMode={isDarkMode} onOpen={openData} /> : null}
        </div>;
      })}
      {!tabs.length && <p className="p-4 text-sm text-theme-secondary">{comparison.subjects.length
        ? 'Select a changed preview file.' : 'No changed preview files were captured for this project. The ACD source remains a binary file.'}</p>}
    </PlcViewerShell> : pending}
    raw={comparison && (subject || selection) ? <ACDOriginalSource comparison={comparison} subject={subject} selection={selection} repoPath={request.repoPath ?? ''} />
      : comparison ? <p className="p-4 text-sm text-theme-secondary">Select a captured preview file to inspect its original sources.</p> : pending}
  />;
}

function ACDDiffViewer(request: DiffRenderRequest) {
  const identity = JSON.stringify([request.repoPath, fileComparisonRequest(request)]);
  return <ACDDiffSession key={identity} {...request} />;
}
export default memo(ACDDiffViewer);
