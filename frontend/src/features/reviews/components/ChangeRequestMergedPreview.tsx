import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { CaptureACDComparison, CaptureFileComparison } from '../../../../bindings/iofabrik/services/gitservice';
import type { ACDComparisonRevision, ChangeRequestMergeFile } from '../../../../bindings/iofabrik/services/models';
import { EnsureChangeRequestFileContent } from '../../../domain/repo/services/repo-commands';
import { isACDPreviewSourcePath } from '../../../domain/repo/preview-path';
import { fileKindFromPath } from '../../../shared/constants/file-types';
import LoadingState from '../../../shared/ui/LoadingState';
import { DiffRenderer } from '../../../viewers/components/shared/DiffRenderer';
import { parseL5XDocument } from '../../../viewers/components/shared/l5x-document';
import type { ACDRoutineSelection, PlcDisplayMode } from '../../../viewers/registry/diff-registry';
import { changeRequestErrorCopy } from '../lib/change-request-presentation';
import { ReviewComparisonProblem } from '../prototype/PairedReviewDiff';

const CapturedACDPreview = lazy(() => import('../../../viewers/components/file/ACDPreviewViewer').then(module => ({ default: module.CapturedACDPreview })));
const L5XDocumentViewer = lazy(() => import('../../../viewers/components/file/L5XViewer').then(module => ({ default: module.L5XDocumentViewer })));
const CodeMirrorTextViewer = lazy(() => import('../../../viewers/components/text/CodeMirrorTextViewer'));

type Result = { error: string } | { acd: ACDComparisonRevision } | { text: string } | { media: true };
const unavailable = 'The merged file could not be verified. Try again or open the Change Request on GitHub.';

async function readResult(repoPath: string, row: ChangeRequestMergeFile, signal: AbortSignal): Promise<Result> {
  const version = row.merged;
  if (!version || version.state !== 'present') return { error: version?.error || unavailable };
  const { path, ref } = version;
  if (row.contentRef && row.contentPath) {
    const content = await EnsureChangeRequestFileContent(repoPath, '', '', row.contentRef, row.contentPath);
    if (!content.comparable) return { error: changeRequestErrorCopy(content.errorCode).detail };
  }
  signal.throwIfAborted();
  // Read only the prepared tree. Even when the ACD blob matches one tip,
  // its generated files can contain changes from the other branch.
  const pair = { kind: 'local-merge', path, oldPath: path, oldRef: ref, newRef: ref, status: 'modified' };
  if (isACDPreviewSourcePath(path)) {
    const capture = await CaptureACDComparison(repoPath, pair).cancelOn(signal);
    if (capture.hasError || capture.newRevision.state !== 'present') return { error: unavailable };
    return { acd: capture.newRevision };
  }
  const kind = fileKindFromPath(path);
  if (kind === 'image' || kind === 'pdf' || kind === 'model3d') {
    return row.contentRef ? { media: true } : { error: unavailable };
  }
  const capture = await CaptureFileComparison(repoPath, pair).cancelOn(signal);
  if (capture.hasError || capture.newRevision.state !== 'present') return { error: capture.newRevision.error || unavailable };
  if (capture.fileDiff.binary) return { error: 'Merged Preview is unavailable for this binary file.' };
  return { text: capture.newRevision.content };
}

export function ChangeRequestMergedPreview({ repoPath, row, mode, onChangeMode, routineSelection }: {
  repoPath: string;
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
    void readResult(repoPath, row, controller.signal).catch(() => ({ error: unavailable })).then(next => {
      if (!controller.signal.aborted) setResult(next);
    });
    return () => controller.abort();
  }, [attempt, repoPath, row, version]);

  const document = useMemo(() => result && 'text' in result && fileKindFromPath(path) === 'l5x'
    ? parseL5XDocument(result.text) : null, [path, result]);
  const loading = <LoadingState message="Loading merged preview…" />;
  if (version?.state !== 'present') {
    return <p role="status" className="p-4 text-sm text-theme-secondary">
      {version?.state === 'absent' ? 'The merged result removes this file.' : version?.error || unavailable}
    </p>;
  }
  if (!result) return loading;
  if ('error' in result) return <ReviewComparisonProblem message={result.error} onRetry={() => setAttempt(value => value + 1)} />;
  return (
    <Suspense fallback={loading}>
      {'acd' in result ? <CapturedACDPreview filePath={path} revision={result.acd} mode={mode}
        onDisplayModeChange={onChangeMode} routineSelection={routineSelection} />
        : 'media' in result ? <DiffRenderer repoPath={repoPath} filePath={path} cacheContents={false} showHeader={false}
          oldSide={{ kind: 'missing', path }} newSide={{ kind: 'ref', ref: version.ref, path }} />
        : document && mode === 'pretty' ? <L5XDocumentViewer filePath={path} documentResult={document}
          openFirstRoutine routineSelection={routineSelection} onShowRaw={() => onChangeMode('raw')} />
        : <CodeMirrorTextViewer content={result.text} />}
    </Suspense>
  );
}
