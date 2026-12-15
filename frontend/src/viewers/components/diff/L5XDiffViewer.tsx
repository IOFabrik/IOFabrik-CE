import { lazy, memo, useCallback, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { DocumentDiff, DocumentRevisionInput } from 'ladder-visualizer';
import { CaptureFileComparison } from '../../../../bindings/iofabrik/services/gitservice';
import type { ComparisonRevision, FileComparisonCapture, FileComparisonRequest } from '../../../../bindings/iofabrik/services/models';
import { ICON_SIZES } from '../../../shared/constants';
import { isPreviewProgressFile } from '../../../shared/constants/file-utils';
import LoadingState from '../../../shared/ui/LoadingState';
import { Button } from '../../../shared/ui/button';
import { useCapturedPlcReview } from './useCapturedPlcReview';
import type { DiffRenderRequest } from '../../registry/diff-registry';
import PlcModeViewer from '../shared/PlcModeViewer';
import { diffL5XDocuments } from '../shared/l5x-document';
import TextDiffViewer from './TextDiffViewer';
import { serializeDiffSide } from './diff-side-loaders';
import { L5XOriginalSource } from './L5XOriginalSource';
import { DocumentComparisonStatus } from './l5x-layout-diff/DocumentComparisonStatus';
import { fileComparisonRequest } from './comparison-request';

const L5XLayoutDiffViewer = lazy(() => import('./l5x-layout-diff/L5XLayoutDiffViewer'));
const CAPTURE_ERROR = 'Cannot load the comparison. Check that the files are available, then refresh to try again.';
const DOWNLOAD_REASON = "This file's content is unavailable. Download the project files, then refresh this comparison.";

function documentInput(revision: ComparisonRevision): DocumentRevisionInput {
  if (revision.state === 'present') return { state: 'present', source: revision.content };
  if (revision.state === 'absent') return { state: 'absent' };
  return { state: 'unavailable', reason: revision.sourceKind === 'lfs-pointer' ? DOWNLOAD_REASON
    : revision.sourceKind === 'file' ? 'This source is unavailable in the text view. Open it in the default app to inspect it.'
      : 'This revision could not be read. Refresh to try again.' };
}

interface CapturedPair {
  capture: FileComparisonCapture;
  identity: string;
  comparison: DocumentDiff;
}

const preparePair = (capture: FileComparisonCapture): CapturedPair => ({
  identity: capture.identity, capture,
  comparison: diffL5XDocuments(documentInput(capture.oldRevision), documentInput(capture.newRevision)),
});
const reviewPaths = (pair: CapturedPair) => [pair.capture.oldRevision.path, pair.capture.newRevision.path];

function L5XDiffSession(request: DiffRenderRequest): JSX.Element {
  const { repoPath, filePath, oldSide, newSide } = request;
  const normalizedRequest = fileComparisonRequest(request);
  const { kind, path, oldPath, oldRef, newRef, status } = normalizedRequest;
  const captureRequest = useMemo<FileComparisonRequest>(() => normalizedRequest, [kind, path, oldPath, oldRef, newRef, status]);

  const review = useCapturedPlcReview({ repoPath, request: captureRequest, capture: CaptureFileComparison,
    prepare: preparePair, paths: reviewPaths, reviewTabId: request.reviewTabId, isActive: request.isActive });
  const capturedWorkingPath = captureRequest.kind === 'working' && review.value?.capture.newRevision.path !== path
    ? review.value?.capture.newRevision.path : undefined;
  const absolutePath = capturedWorkingPath
    ? /^(?:[a-z]:[\\/]|[\\/])/i.test(capturedWorkingPath) ? capturedWorkingPath
      : `${repoPath?.replace(/[\\/]+$/, '') ?? ''}/${capturedWorkingPath}`
    : newSide?.kind === 'working' ? newSide.absolutePath
    : oldSide?.kind === 'working' ? oldSide.absolutePath
    : /^(?:[a-z]:[\\/]|[\\/])/i.test(filePath) ? filePath
    : `${repoPath?.replace(/[\\/]+$/, '') ?? ''}/${filePath}`;
  return <L5XComparisonViewer request={request} filePath={absolutePath} pair={review.value} refresh={review.refresh}
    refreshing={review.refreshing} error={review.error} outdated={review.outdated} monitoringError={review.monitoringError} />;
}

function L5XComparisonViewer({ request, filePath, pair, refresh, refreshing, error, outdated, monitoringError }: {
  request: DiffRenderRequest;
  filePath: string;
  pair?: CapturedPair;
  refresh: () => void;
  refreshing?: boolean;
  error?: string;
  outdated?: boolean;
  monitoringError?: string;
}): JSX.Element {
  const comparison = pair?.comparison;
  const pinned = request.capture?.kind === 'l5x';
  const showLoadingProgress = isPreviewProgressFile(request.filePath);
  const pendingContent = error ? <div className="p-4 text-sm text-theme-secondary" role="status">{error}</div>
    : <LoadingState message="Loading comparison…" showProgress={showLoadingProgress} />;
  const unavailable = comparison ? [{ label: 'Previous version', input: comparison.oldRevision }, { label: 'Current version', input: comparison.newRevision }]
    .flatMap(({ label, input }) => input.state === 'unavailable' ? [{ label, reason: input.reason }] : []) : [];
  const raw = pair ? <TextDiffViewer repoPath={request.repoPath ?? ''} filePath={pair.capture.fileDiff.path}
    fileStatus={pair.capture.fileDiff.status} oldPath={pair.capture.fileDiff.oldPath}
    fileDiff={pair.capture.fileDiff.hasError ? { ...pair.capture.fileDiff, error: pinned ? pair.capture.fileDiff.error : unavailable[0]?.reason ?? CAPTURE_ERROR } : pair.capture.fileDiff}
    onRetry={request.onRetryTextDiff ?? refresh} showHeader={false} /> : pendingContent;

  return (
    <PlcModeViewer
      filePath={filePath}
      showHeader={request.showHeader}
      showOpenInDefaultApp={!pinned}
      displayMode={request.displayMode}
      onDisplayModeChange={request.onDisplayModeChange}
      onPrettyError={request.onPrettyStateChange ? () => request.onPrettyStateChange?.('unavailable') : undefined}
      showLoadingProgress={showLoadingProgress}
      notice={outdated || monitoringError || pair && error || unavailable.length ? <div className="shrink-0 border-b border-theme-default p-3 text-sm text-theme-secondary" role="status">
        {outdated && <p>This review is outdated. Refresh to inspect the latest project files.</p>}
        {monitoringError && <p>{monitoringError}</p>}
        {pair && error && <p>{error}</p>}
        {unavailable.map(({ label, reason }) => <p key={label}>{label}: {reason}</p>)}
      </div> : undefined}
      actions={<Button variant="ghost" size="sm" aria-label="Refresh comparison" onClick={refresh} aria-busy={refreshing}><RefreshCw size={ICON_SIZES.sm} /></Button>}
      footerContent={comparison && <DocumentComparisonStatus comparison={comparison} onRetry={refresh} />}
      pretty={(onShowRaw, onParserNoticesChange) => pair ? (
        <L5XLayoutDiffViewer key={pair.identity} comparison={pair.comparison} captureIdentity={pair.identity}
          sharedNavigation={request.sharedPlcNavigation} onPrettyStateChange={request.onPrettyStateChange}
          routineSelection={request.l5xRoutineSelection}
          onRetry={pinned ? refresh : undefined} onShowRaw={pinned && !pair.capture.fileDiff.hasError ? onShowRaw : undefined}
          onParserNoticesChange={onParserNoticesChange} />
      ) : pendingContent}
      raw={comparison ? <L5XOriginalSource comparison={comparison} patch={raw}
        onRawOpened={pair && !pair.capture.fileDiff.hasError ? request.onRawOpened : undefined} /> : raw}
    />
  );
}

function PinnedL5XDiff({ request, capture }: { request: DiffRenderRequest; capture: FileComparisonCapture }): JSX.Element {
  const [attempt, setAttempt] = useState(0);
  const pair = useMemo(() => preparePair(capture), [capture, attempt]);
  const refresh = useCallback(() => setAttempt(current => current + 1), []);
  return <L5XComparisonViewer request={request} filePath={request.filePath} pair={pair} refresh={refresh} />;
}

function L5XDiffViewer(request: DiffRenderRequest): JSX.Element {
  if (request.capture?.kind === 'l5x') return <PinnedL5XDiff key={request.capture.value.identity} request={request} capture={request.capture.value} />;
  const identity = `${request.repoPath}|${request.filePath}|${serializeDiffSide(request.oldSide)}|${serializeDiffSide(request.newSide)}|${JSON.stringify(request.textDiffSource)}`;
  return <L5XDiffSession key={identity} {...request} />;
}

export default memo(L5XDiffViewer);
