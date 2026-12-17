import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import type { ReviewSubject } from '../prototype/review-state';
import { captureChangeRequestFile, checkChangeRequestContent } from '../lib/capture-change-request';
import type { ACDComparisonRevision, ChangeRequestMergeFile, FileBase64Result } from '../../../../bindings/iofabrik/services/models';
import { ReadChangeRequestMedia } from '../../../../bindings/iofabrik/services/gitservice';
import { mediaViewers, reviewCapabilities } from '../../../viewers/registry/viewer-registry';
import LoadingState from '../../../shared/ui/LoadingState';
import { parseL5XDocument } from '../../../viewers/components/shared/l5x-document';
import type { ReviewRead } from '../../../domain/repo/hooks/review-reads';
import type { ACDRoutineSelection, PlcDisplayMode } from '../../../viewers/registry/diff-registry';
import { changeRequestErrorCopy } from '../lib/change-request-presentation';
import { ReviewComparisonProblem } from '../prototype/PairedReviewDiff';

const CapturedACDPreview = lazy(() => import('../../../viewers/components/file/ACDPreviewViewer').then(module => ({ default: module.CapturedACDPreview })));
const L5XDocumentViewer = lazy(() => import('../../../viewers/components/file/L5XViewer').then(module => ({ default: module.L5XDocumentViewer })));
const CodeMirrorTextViewer = lazy(() => import('../../../viewers/components/text/CodeMirrorTextViewer'));

type Result = { error: string } | { acd: ACDComparisonRevision } | { text: string }
  | { kind: keyof typeof mediaViewers; media: FileBase64Result };
const unavailable = 'The merged file could not be verified. Try again or open the Change Request on GitHub.';

async function readResult(repoPath: string, subject: ReviewSubject, row: ChangeRequestMergeFile, signal: AbortSignal): Promise<Result> {
  const version = row.merged;
  if (!version || version.state !== 'present') return { error: version?.error || unavailable };
  const { path, ref } = version;
  if (row.contentRef && row.contentPath) {
    const content = await checkChangeRequestContent(repoPath, '', '', row.contentRef, row.contentPath);
    if (content && !content.comparable) return { error: changeRequestErrorCopy(content.errorCode).detail };
  }
  signal.throwIfAborted();
  const capabilities = reviewCapabilities(path, 'merged');
  if (capabilities.format === 'binary') {
    const media = await ReadChangeRequestMedia(repoPath, ref, path);
    return media.success && media.data ? { kind: capabilities.media, media } : { error: unavailable };
  }
  // Read only the prepared tree. Even when the ACD blob matches one tip,
  // its generated files can contain changes from the other branch.
  const comparison = await captureChangeRequestFile(subject, {
    repoPath, filePath: path, baseRef: ref, headRef: ref, fileStatus: 'modified', view: 'merged',
  }, signal);
  if (comparison.error) return { error: comparison.error };
  const { capture } = comparison.request;
  if (capture?.kind === 'acd' && capture.value.newRevision.state === 'present') return { acd: capture.value.newRevision };
  if (comparison.resultContent !== undefined) return { text: comparison.resultContent };
  return { error: unavailable };
}

export function ChangeRequestMergedPreview({ read, repoPath, subject, row, mode, onChangeMode, routineSelection }: {
  read: ReviewRead;
  repoPath: string;
  subject: ReviewSubject;
  row: ChangeRequestMergeFile;
  mode: PlcDisplayMode;
  onChangeMode: (mode: PlcDisplayMode) => void;
  routineSelection: ACDRoutineSelection;
}) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Result>();
  const version = row.merged;
  const path = version?.path ?? row.path;
  useEffect(() => {
    if (version?.state !== 'present') return;
    const controller = new AbortController();
    setResult(undefined);
    void read('merged:' + path, controller.signal, signal => readResult(repoPath, subject, row, signal)).catch(() => ({ error: unavailable })).then(next => {
      if (!controller.signal.aborted) setResult(next);
    });
    return () => controller.abort();
  }, [attempt, path, read, repoPath, subject, row, version]);

  const document = useMemo(() => result && 'text' in result && reviewCapabilities(path, 'merged').format === 'l5x'
    ? parseL5XDocument(result.text) : null, [path, result]);
  const loading = <LoadingState message="Loading merged preview…" />;
  if (version?.state !== 'present') {
    return <p role="status" className="p-4 text-sm text-theme-secondary">
      {version?.state === 'absent' ? 'The merged result removes this file.' : version?.error || unavailable}
    </p>;
  }
  if (!result) return loading;
  if ('error' in result) return <ReviewComparisonProblem message={result.error} onRetry={() => setAttempt(value => value + 1)} />;
  if ('media' in result) {
    const Viewer = mediaViewers[result.kind];
    return <Suspense fallback={loading}><Viewer filePath={path} captured={result.media} /></Suspense>;
  }
  return (
    <Suspense fallback={loading}>
      {'acd' in result ? <CapturedACDPreview filePath={path} revision={result.acd} mode={mode}
        onDisplayModeChange={onChangeMode} routineSelection={routineSelection} />
        : document && mode === 'pretty' ? <L5XDocumentViewer filePath={path} documentResult={document}
          openFirstRoutine routineSelection={routineSelection} onShowRaw={() => onChangeMode('raw')} />
        : <CodeMirrorTextViewer content={result.text} />}
    </Suspense>
  );
}
