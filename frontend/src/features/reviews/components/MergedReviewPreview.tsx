import { lazy, Suspense, useMemo } from 'react';
import type { ACDComparisonRevision, FileBase64Result } from '../../../../bindings/iofabrik/services/models';
import LoadingState from '../../../shared/ui/LoadingState';
import ViewerErrorBoundary from '../../../viewers/components/shared/ViewerErrorBoundary';
import { parseL5XDocument } from '../../../viewers/components/shared/l5x-document';
import type { ACDRoutineSelection, PlcDisplayMode } from '../../../viewers/registry/diff-registry';
import { mediaViewers, reviewCapabilities } from '../../../viewers/registry/viewer-registry';
import { ReviewComparisonProblem } from '../prototype/PairedReviewDiff';
import type { ReviewComparison } from '../prototype/review-diff-request';

const CapturedACDPreview = lazy(() => import('../../../viewers/components/file/ACDPreviewViewer').then(module => ({ default: module.CapturedACDPreview })));
const L5XDocumentViewer = lazy(() => import('../../../viewers/components/file/L5XViewer').then(module => ({ default: module.L5XDocumentViewer })));
const CodeMirrorTextViewer = lazy(() => import('../../../viewers/components/text/CodeMirrorTextViewer'));

export type MergedReviewResult = { absent: true } | { error: string } | { acd: ACDComparisonRevision }
  | { text: string } | { media: FileBase64Result };

/** Retain only the prepared result. A failed capture must never fall back to the checkout. */
export function mergedReviewResult(pair: ReviewComparison, unavailable: string): MergedReviewResult {
  if (pair.error) return { error: pair.error };
  const { capture, newSide } = pair.request;
  if (capture?.kind === 'acd') {
    const revision = capture.value.newRevision;
    return revision.state === 'present' ? { acd: revision } : { error: 'Preview unavailable for this ACD.' };
  }
  if (newSide?.kind === 'captured-binary') {
    const { base64Data, mimeType, size } = newSide.payload;
    return { media: { success: true, data: base64Data, mimeType, size } };
  }
  return pair.resultContent !== undefined ? { text: pair.resultContent } : { error: unavailable };
}

export function MergedReviewPreview({ path, result, mode, onChangeMode, routineSelection, onRetry }: {
  path: string;
  result?: MergedReviewResult;
  mode: PlcDisplayMode;
  onChangeMode: (mode: PlcDisplayMode) => void;
  routineSelection?: ACDRoutineSelection;
  onRetry?: () => void;
}) {
  const capabilities = reviewCapabilities(path, 'merged');
  const text = result && 'text' in result ? result.text : undefined;
  const document = useMemo(() => capabilities.format === 'l5x' && text !== undefined
    ? parseL5XDocument(text) : null, [capabilities.format, text]);
  const loading = <LoadingState message="Loading merged preview…" />;
  if (!result) return loading;
  if ('absent' in result) return <p role="status" className="p-4 text-sm text-theme-secondary">The merged result removes this file.</p>;
  if ('error' in result) return <ReviewComparisonProblem message={result.error} onRetry={onRetry} />;

  let content;
  if ('media' in result) {
    if (capabilities.format !== 'binary') return <ReviewComparisonProblem message="The merged file content is unavailable." />;
    const Viewer = mediaViewers[capabilities.media];
    content = <Viewer filePath={path} captured={result.media} />;
  } else if ('acd' in result) {
    content = <CapturedACDPreview filePath={path} revision={result.acd} mode={mode}
      onDisplayModeChange={onChangeMode} routineSelection={routineSelection} />;
  } else if (document && mode === 'pretty') {
    content = <L5XDocumentViewer filePath={path} documentResult={document} openFirstRoutine
      routineSelection={routineSelection} onShowRaw={() => onChangeMode('raw')} />;
  } else {
    content = <CodeMirrorTextViewer content={result.text} />;
  }
  return <ViewerErrorBoundary filePath={path}><Suspense fallback={loading}>{content}</Suspense></ViewerErrorBoundary>;
}
