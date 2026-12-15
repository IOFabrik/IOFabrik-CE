import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import type { GitHubChangeRequest } from '../../../domain/repo/context/RepoContext.types';
import { captureChangeRequestFile } from '../lib/capture-change-request';
import type { ACDComparisonRevision, ChangeRequestMergeFile } from '../../../../bindings/iofabrik/services/models';
import { EnsureChangeRequestFileContent } from '../../../domain/repo/services/repo-commands';
import { fileKindFromPath } from '../../../shared/constants/file-types';
import LoadingState from '../../../shared/ui/LoadingState';
import { DiffRenderer } from '../../../viewers/components/shared/DiffRenderer';
import { parseL5XDocument } from '../../../viewers/components/shared/l5x-document';
import type { ACDRoutineSelection, DiffSide, PlcDisplayMode } from '../../../viewers/registry/diff-registry';
import { changeRequestErrorCopy } from '../lib/change-request-presentation';
import { ReviewComparisonProblem } from '../prototype/PairedReviewDiff';

const CapturedACDPreview = lazy(() => import('../../../viewers/components/file/ACDPreviewViewer').then(module => ({ default: module.CapturedACDPreview })));
const L5XDocumentViewer = lazy(() => import('../../../viewers/components/file/L5XViewer').then(module => ({ default: module.L5XDocumentViewer })));
const CodeMirrorTextViewer = lazy(() => import('../../../viewers/components/text/CodeMirrorTextViewer'));

type Result = { error: string } | { acd: ACDComparisonRevision } | { text: string } | { media: Extract<DiffSide, { kind: 'captured-binary' }> };
const unavailable = 'The merged file could not be verified. Try again or open the Change Request on GitHub.';

async function readResult(repoPath: string, request: GitHubChangeRequest, row: ChangeRequestMergeFile, signal: AbortSignal): Promise<Result> {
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
  const comparison = await captureChangeRequestFile(request, {
    repoPath, filePath: path, baseRef: ref, headRef: ref, fileStatus: 'modified',
  }, signal);
  if (comparison.error) return { error: comparison.error };
  const { capture, newSide } = comparison.request;
  if (capture?.kind === 'acd' && capture.value.newRevision.state === 'present') return { acd: capture.value.newRevision };
  if (newSide?.kind === 'captured-binary') return { media: newSide };
  if (comparison.resultContent !== undefined) return { text: comparison.resultContent };
  return { error: unavailable };
}

export function ChangeRequestMergedPreview({ repoPath, request, row, mode, onChangeMode, routineSelection }: {
  repoPath: string;
  request: GitHubChangeRequest;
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
    void readResult(repoPath, request, row, controller.signal).catch(() => ({ error: unavailable })).then(next => {
      if (!controller.signal.aborted) setResult(next);
    });
    return () => controller.abort();
  }, [attempt, repoPath, request, row, version]);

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
          oldSide={{ kind: 'missing', path }} newSide={result.media} />
        : document && mode === 'pretty' ? <L5XDocumentViewer filePath={path} documentResult={document}
          openFirstRoutine routineSelection={routineSelection} onShowRaw={() => onChangeMode('raw')} />
        : <CodeMirrorTextViewer content={result.text} />}
    </Suspense>
  );
}
