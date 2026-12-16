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
import type { ACDComparisonCapture } from '../../../../bindings/iofabrik/services/models';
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
const fullCommitId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const emptyTree = [] as const;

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

interface ACDReviewState {
  value?: BoundedCapturedComparison;
  error?: string;
  refreshing?: boolean;
  outdated?: boolean;
  monitoringError?: string;
  refresh: () => void;
}

interface PreviewGeneration {
  disabled: boolean;
  run: () => void;
}

function ACDDiffPresentation({ request, review, working, generation }: {
  request: DiffRenderRequest;
  review: ACDReviewState;
  working?: boolean;
  generation?: PreviewGeneration;
}) {
  const { theme } = useLayout();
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
  const { displayMode, sharedPlcNavigation } = request;
  const isShared = !!sharedPlcNavigation;
  const sharedSelection = sharedPlcNavigation?.selection;
  useEffect(() => {
    if (displayMode === 'raw' && sharedSelection !== undefined) viewRaw(() => {});
  }, [displayMode, sharedSelection, viewRaw]);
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
    const selection = !comparison.subjects.length || isShared ? selections[0] : undefined;
    return selection ? { selection } : undefined;
  }, [comparison, navigation, selectedPath, isShared]);
  const initialSelection = initialTarget?.selection;
  const sourcePath = comparison?.current.metadata.sourcePath;
  const canRecover = generation && comparison?.current.metadata.state === 'present'
    && ['missing', 'stale'].includes(comparison.current.metadata.status);
  const isDarkMode = theme === 'dark' || theme === 'system' && document.documentElement.classList.contains('dark');
  const showLoadingProgress = isPreviewProgressFile(request.filePath);
  const retry = request.capture && <Button size="sm" variant="outline" onClick={review.refresh}>Retry comparison</Button>;
  const pending = review.error ? <PlcProblemState actions={retry}><p>{review.error}</p></PlcProblemState>
    : <LoadingState message="Loading complete comparison…" showProgress={showLoadingProgress} />;
  const notice = comparison && (['previous', 'current'] as const).flatMap(side => {
    const revision = comparison[side].metadata;
    const label = side === 'previous' ? 'Previous version' : 'Current version';
    const indexed = comparison.bounded[side];
    if (revision.state === 'absent') return [];
    if (revision.state === 'present' && revision.status === 'verified') return indexed.state === 'unavailable'
      ? [<ACDParserStatus key={side} label={label} diagnostics={indexed.diagnostics} />] : [];
    const message = request.capture && revision.error ? revision.error
      : failures[revision.status] ?? 'The project context is unavailable. Use Raw to inspect captured files.';
    return [<p key={side}>{label}: {message}{side === 'current' && canRecover
      ? ' Generate preview for the current ACD, then refresh this comparison.' : ''}</p>];
  });
  const requestedAbsolutePath = request.newSide?.kind === 'working' ? request.newSide.absolutePath
    : request.oldSide?.kind === 'working' ? request.oldSide.absolutePath
      : !request.repoPath || /^(?:[a-z]:[\\/]|[\\/])/i.test(request.filePath) ? request.filePath
        : `${request.repoPath?.replace(/[\\/]+$/, '') ?? ''}/${request.filePath}`;
  const physicalMatches = comparison?.rawSubjects.filter(({ record }) => record.file.path.replace(/\\/g, '/') === selectedPath
    || record.file.oldPath?.replace(/\\/g, '/') === selectedPath);
  const physicalFile = physicalMatches?.length === 1 ? physicalMatches[0].record.file : undefined;
  const capturedPath = working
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
  const preparationState = comparison ? prettyUnavailable ? 'unavailable' : undefined : review.error ? 'unavailable' : 'loading';
  const onPrettyStateChange = request.onPrettyStateChange;
  const onTreeChange = sharedPlcNavigation?.onTreeChange;
  useEffect(() => {
    if (!preparationState) return;
    onPrettyStateChange?.(preparationState);
    onTreeChange?.(emptyTree);
  }, [onPrettyStateChange, onTreeChange, preparationState]);
  return <PlcModeViewer filePath={absolutePath} showLoadingProgress={showLoadingProgress} showHeader={request.showHeader}
    showOpenInDefaultApp={!request.capture} displayMode={displayMode} onDisplayModeChange={request.onDisplayModeChange}
    onPrettyError={onPrettyStateChange ? () => onPrettyStateChange('unavailable') : undefined}
    onViewRaw={viewRaw}
    actions={<>{generation && !prettyUnavailable && <Button variant="secondary" size="sm" onClick={generation.run}
      disabled={generation.disabled}>Generate preview</Button>}
      <Button variant="ghost" size="sm" aria-label="Refresh comparison" onClick={review.refresh} aria-busy={review.refreshing}><RefreshCw size={ICON_SIZES.sm} /></Button></>}
    notice={review.outdated || review.monitoringError || comparison && review.error ? <div role="status" className="shrink-0 border-b border-theme-default p-3 text-sm text-theme-secondary">{review.outdated && <p>This review is outdated. Refresh to inspect the latest project files.</p>}{review.monitoringError && <p>{review.monitoringError}</p>}{comparison && review.error && <p>{review.error}</p>}</div> : undefined}
    pretty={showRaw => comparison ? prettyUnavailable ? <PlcProblemState onShowRaw={hasRaw ? () => viewRaw(showRaw) : undefined} rawLabel="View Raw Diff"
      actions={canRecover ? <Button size="sm" onClick={generation.run}
        disabled={generation.disabled}>Generate preview</Button> : retry}>
      {notice?.length ? notice : <>
        <p>A structured view could not be built for these captured changes.</p>
        {requestedSubject?.summary?.diagnostics.length ? <ACDParserStatus label="Comparison" diagnostics={requestedSubject.summary.diagnostics} /> : null}
      </>}
    </PlcProblemState> : <ACDPrettyComparison key={comparison.identity} ref={prettyRef} comparison={comparison} navigation={navigation!}
      initialTarget={initialTarget} requestFilePath={selectedPath} isDarkMode={isDarkMode} hasRaw={hasRaw}
      sharedNavigation={sharedPlcNavigation} routineSelection={request.acdRoutineSelection} onPrettyStateChange={onPrettyStateChange}
      onRawSelect={setRawSelection} onShowRaw={showRaw} /> : pending}
    raw={comparison ? <ACDOriginalSource comparison={comparison} selectedId={rawSubject?.id} contextSource={rawContext}
      onSelect={setRawSelection} repoPath={request.repoPath ?? ''} onRawOpened={request.onRawOpened} onRetry={review.refresh} /> : pending}
  />;
}

function ACDDiffSession(request: DiffRenderRequest) {
  const { generatePreview, previewNotification, operationInProgress, ldsdkEnabled } = useRepo();
  const normalized = fileComparisonRequest(request);
  const captureRequest = useMemo(() => normalized,
    [normalized.kind, normalized.path, normalized.oldPath, normalized.oldRef, normalized.newRef, normalized.status]);
  // An omitted parent for a fixed commit is resolved from that commit's own header.
  const fixed = fullCommitId.test(captureRequest.newRef) && (
    captureRequest.kind === 'commit' && !captureRequest.oldRef
    || (captureRequest.kind === 'commit' || captureRequest.kind === 'refs') && fullCommitId.test(captureRequest.oldRef));
  const review = useCapturedPlcReview({ repoPath: request.repoPath, request: captureRequest, capture: CaptureACDComparison,
    watchMode: fixed ? 'none' : 'on-change',
    prepare: openBoundedCapturedACDComparison, paths: reviewPaths, reviewTabId: request.reviewTabId, isActive: request.isActive });
  const working = captureRequest.kind === 'working';
  const sourcePath = review.value?.current.metadata.sourcePath;
  const workingSource = sourcePath && request.repoPath && working && review.value?.current.metadata.sourceKind === 'file'
    ? /^(?:[a-z]:[\\/]|[\\/])/i.test(sourcePath) ? sourcePath : `${request.repoPath.replace(/[\\/]+$/, '')}/${sourcePath}` : undefined;
  const generationPath = workingSource && getACDPreviewSourcePath(workingSource, request.repoPath ?? null) ? workingSource : undefined;
  const [generating, setGenerating] = useState(false);
  const generationRunning = useRef(false);
  const generate = async () => {
    if (!generationPath || operationInProgress || generationRunning.current || previewNotification?.status === 'running') return;
    generationRunning.current = true;
    setGenerating(true);
    try { await generatePreview(generationPath); }
    finally { generationRunning.current = false; setGenerating(false); }
  };
  const generation = isWindowsDesktop() && ldsdkEnabled && generationPath ? {
    disabled: generating || operationInProgress || previewNotification?.status === 'running',
    run: () => void generate(),
  } : undefined;
  const lastPublication = useRef(previewNotification?.published ? previewNotification.operationId : undefined);
  useEffect(() => {
    if (!previewNotification?.published || lastPublication.current === previewNotification.operationId) return;
    if (!sourcePath || !request.repoPath || normalizePath(previewNotification.repoPath) !== normalizePath(request.repoPath)) return;
    const absolute = /^(?:[a-z]:[\\/]|[\\/])/i.test(sourcePath) ? sourcePath : `${request.repoPath.replace(/[\\/]+$/, '')}/${sourcePath}`;
    if (normalizePath(previewNotification.filePath) !== normalizePath(absolute)) return;
    lastPublication.current = previewNotification.operationId; review.revalidate();
  }, [previewNotification, request.repoPath, review.revalidate, sourcePath]);
  return <ACDDiffPresentation request={request} review={review} working={working} generation={generation} />;
}

function ACDPinnedDiffSession({ request, capture }: {
  request: DiffRenderRequest;
  capture: ACDComparisonCapture;
}) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ capture: ACDComparisonCapture; attempt: number; value?: BoundedCapturedComparison; error?: string }>();
  useEffect(() => {
    const controller = new AbortController();
    let prepared: BoundedCapturedComparison | undefined;
    void openBoundedCapturedACDComparison(capture, controller.signal, 'bytes').then(value => {
      if (controller.signal.aborted) { value.dispose(); return; }
      prepared = value;
      setResult({ capture, attempt, value });
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ capture, attempt, error: 'Cannot load the captured comparison. Retry to check the captured files again.' });
    });
    return () => { controller.abort(); prepared?.dispose(); };
  }, [attempt, capture]);
  const current = result?.capture === capture && result.attempt === attempt ? result : undefined;
  return <ACDDiffPresentation request={request} review={{ ...current, refreshing: !current,
    refresh: () => setAttempt(value => value + 1) }} />;
}

function ACDDiffViewer(request: DiffRenderRequest) {
  if (request.capture?.kind === 'acd') return <ACDPinnedDiffSession key={request.capture.value.identity} request={request} capture={request.capture.value} />;
  const identity = JSON.stringify([request.repoPath, fileComparisonRequest(request)]);
  return <ACDDiffSession key={identity} {...request} />;
}
export default memo(ACDDiffViewer);
