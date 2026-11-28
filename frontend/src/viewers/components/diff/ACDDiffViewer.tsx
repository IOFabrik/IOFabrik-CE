import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { CaptureACDComparison } from '../../../../bindings/iofabrik/services/gitservice';
import { ICON_SIZES } from '../../../shared/constants';
import { isPreviewProgressFile } from '../../../shared/constants/file-utils';
import { Button } from '../../../shared/ui/button';
import { useRepo } from '../../../domain/repo/context/RepoContext';
import { getACDPreviewSourcePath } from '../../../domain/repo/preview-path';
import { isWindowsDesktop } from '../../../shared/runtime/window';
import { useCapturedPlcReview } from './useCapturedPlcReview';
import LoadingState from '../../../shared/ui/LoadingState';
import type { DiffRenderRequest } from '../../registry/diff-registry';
import PlcModeViewer from '../shared/PlcModeViewer';
import { fileComparisonRequest } from './comparison-request';
import { buildBoundedCapturedACDNavigation, openBoundedCapturedACDComparison, type BoundedCapturedComparison } from './bounded-acd-comparison';
import { ACDParserStatus } from './ACDParserStatus';
import { ACDPrettyComparison, type ACDPrettyHandle } from './ACDPrettyComparison';
import { ACDOriginalSource } from './ACDOriginalSource';
import type { ACDRawSelection } from './acd-comparison';
import { PlcProblemState } from '../shared/PlcProblemState';
import { useLayout } from '../../../context/LayoutContext';

const reviewPaths = (comparison: BoundedCapturedComparison) => [comparison.previous.metadata.sourcePath, comparison.previous.metadata.previewPath,
  comparison.current.metadata.sourcePath, comparison.current.metadata.previewPath,
  ...comparison.rawSubjects.flatMap(subject => [subject.record.oldRevision.path, subject.record.newRevision.path])];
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
  const review = useCapturedPlcReview({ repoPath: request.repoPath, request: captureRequest, capture: CaptureACDComparison,
    prepare: openBoundedCapturedACDComparison, paths: reviewPaths, reviewTabId: request.reviewTabId, isActive: request.isActive });
  const comparison = review.value;
  const prettyRef = useRef<ACDPrettyHandle>(null);
  const selectedPath = request.filePath.replace(/\\/g, '/');
  const [rawSelection, setRawSelection] = useState<ACDRawSelection>();
  const rawId = typeof rawSelection === 'string' ? rawSelection : undefined;
  const rawContext = typeof rawSelection === 'object' ? rawSelection : undefined;
  const rawSubject = comparison?.rawSubjects.find(subject => subject.id === rawId)
    ?? comparison?.rawSubjects.find(subject => subject.record.file.path === selectedPath || subject.record.file.oldPath === selectedPath)
    ?? comparison?.rawSubjects[0];
  useEffect(() => setRawSelection(current => typeof current === 'object' ? current : rawSubject?.id), [rawSubject?.id]);
  const viewRaw = useCallback((showRaw: () => void) => {
    if (prettyRef.current) prettyRef.current.viewRaw(showRaw);
    else {
      const subject = comparison?.rawSubjects.find(subject => subject.record.file.path === selectedPath || subject.record.file.oldPath === selectedPath);
      if (subject) setRawSelection(subject.id);
      showRaw();
    }
  }, [comparison, selectedPath]);
  const navigation = useMemo(() => comparison ? buildBoundedCapturedACDNavigation(comparison) : undefined, [comparison]);
  const initialTarget = useMemo(() => {
    if (!comparison || !navigation) return;
    const selections = [...navigation.selections.values()];
    const explicit = comparison.subjects.filter(subject => subject.record.file.path === selectedPath || subject.record.file.oldPath === selectedPath);
    if (explicit.length === 1) {
      const summary = explicit[0].summary;
      const ids = [...summary?.currentIds ?? [], ...summary?.previousIds ?? []];
      for (const id of [...ids.filter(id => navigation.changedIds.has(id)), ...ids]) {
        const selection = navigation.selections.get(id) ?? selections.find(selection => selection.collection?.items.some(item => item.id === id));
        if (selection) return { selection, itemId: id };
      }
      return;
    }
    for (const selection of selections) {
      const id = [selection.current?.id, selection.previous?.id, ...selection.collection?.items.map(item => item.id) ?? [],
        ...selection.collection?.counterpartItems?.map(item => item.id) ?? []]
        .find((id): id is string => id !== undefined && navigation.changedIds.has(id));
      if (id) return { selection, itemId: id };
    }
    const selection = !comparison.subjects.length ? selections[0] : undefined;
    return selection ? { selection } : undefined;
  }, [comparison, navigation, selectedPath]);
  const initialSelection = initialTarget?.selection;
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
  const showLoadingProgress = isPreviewProgressFile(request.filePath);
  const pending = review.error ? <PlcProblemState><p>{review.error}</p></PlcProblemState>
    : <LoadingState message="Loading complete comparison…" showProgress={showLoadingProgress} />;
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
  const requestedSubject = comparison?.subjects.find(subject => subject.record.file.path === selectedPath
    || subject.record.file.oldPath === selectedPath) ?? comparison?.subjects[0];
  const hasRaw = !!comparison?.rawSubjects.length;
  const prettyUnavailable = !!(notice?.length || !navigation?.selections.size || !initialSelection);
  return <PlcModeViewer filePath={absolutePath} showLoadingProgress={showLoadingProgress}
    onViewRaw={viewRaw}
    actions={<>{canGenerate && !prettyUnavailable && <Button variant="secondary" size="sm" onClick={() => void generate()}
      disabled={generating || operationInProgress || previewNotification?.status === 'running'}>Generate preview</Button>}
      <Button variant="ghost" size="sm" aria-label="Refresh comparison" onClick={review.refresh} aria-busy={review.refreshing}><RefreshCw size={ICON_SIZES.sm} /></Button></>}
    notice={review.outdated || review.monitoringError || comparison && review.error ? <div role="status" className="shrink-0 border-b border-theme-default p-3 text-sm text-theme-secondary">{review.outdated && <p>This review is outdated. Refresh to inspect the latest project files.</p>}{review.monitoringError && <p>{review.monitoringError}</p>}{comparison && review.error && <p>{review.error}</p>}</div> : undefined}
    pretty={showRaw => comparison ? prettyUnavailable ? <PlcProblemState onShowRaw={hasRaw ? () => viewRaw(showRaw) : undefined} rawLabel="View Raw Diff"
      actions={canRecover && <Button size="sm" onClick={() => void generate()}
        disabled={generating || operationInProgress || previewNotification?.status === 'running'}>Generate preview</Button>}>
      {notice?.length ? notice : <>
        <p>A structured view could not be built for these captured changes.</p>
        {requestedSubject?.summary?.diagnostics.length ? <ACDParserStatus label="Comparison" diagnostics={requestedSubject.summary.diagnostics} /> : null}
      </>}
    </PlcProblemState> : <ACDPrettyComparison key={comparison.identity} ref={prettyRef} comparison={comparison} navigation={navigation!}
      initialTarget={initialTarget} requestFilePath={selectedPath} isDarkMode={isDarkMode} hasRaw={hasRaw}
      onRawSelect={setRawSelection} onShowRaw={showRaw} /> : pending}
    raw={comparison ? <ACDOriginalSource comparison={comparison} selectedId={rawSubject?.id} contextSource={rawContext} onSelect={setRawSelection} repoPath={request.repoPath ?? ''} /> : pending}
  />;
}

function ACDDiffViewer(request: DiffRenderRequest) {
  const identity = JSON.stringify([request.repoPath, fileComparisonRequest(request)]);
  return <ACDDiffSession key={identity} {...request} />;
}
export default memo(ACDDiffViewer);
