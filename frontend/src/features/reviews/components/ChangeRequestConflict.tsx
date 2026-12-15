import { useCallback, useEffect, useMemo, useState } from 'react';
import type { LocalMergeFile } from '../../../../bindings/iofabrik/services/models';
import { EnsureChangeRequestFileContent } from '../../../domain/repo/services/repo-commands';
import { fileKindFromPath } from '../../../shared/constants/file-types';
import LoadingState from '../../../shared/ui/LoadingState';
import { DiffRenderer } from '../../../viewers/components/shared/DiffRenderer';
import { acdComparisonPath } from '../../../viewers/components/diff/acd-comparison-path';
import type { GitHubChangeRequest } from '../../../domain/repo/context/RepoContext.types';
import { captureChangeRequestFile } from '../lib/capture-change-request';
import { changeRequestErrorCopy } from '../lib/change-request-presentation';
import { PairedReviewDiff, ReviewComparisonProblem } from '../prototype/PairedReviewDiff';
import type { ReviewComparison } from '../prototype/review-diff-request';
import type { ReviewSide, ReviewView } from '../prototype/review-state';

async function compareSide(repoPath: string, conflict: LocalMergeFile, side: ReviewSide,
  request: GitHubChangeRequest, signal: AbortSignal): Promise<ReviewComparison> {
  const { base } = conflict;
  const version = conflict[side];
  const path = version.state === 'absent' ? base.path : version.path;
  const oldPath = base.state === 'absent' ? path : base.path;
  const status = base.state === 'absent' ? 'added' : version.state === 'absent' ? 'deleted'
    : oldPath === path ? 'modified' : 'renamed';
  const branch = side === 'current' ? request.baseRefName : request.headRefName;
  const heading = `Changes from ${branch}`;
  const pair = { side, heading, request: { filePath: path }, rawAvailable: false };
  if (base.state === 'unavailable' || version.state === 'unavailable' || !base.ref || !version.ref) {
    return { ...pair, error: 'This comparison could not be verified. Open the Change Request on GitHub.' };
  }
  try {
    const result = await EnsureChangeRequestFileContent(repoPath, base.ref, oldPath, version.ref, path);
    if (!result.comparable) return { ...pair, error: changeRequestErrorCopy(result.errorCode).detail };
    signal.throwIfAborted();
    const comparison = await captureChangeRequestFile(request, {
      repoPath, filePath: path, oldPath: oldPath !== path ? oldPath : undefined, fileStatus: status,
      baseRef: base.ref, headRef: version.ref, showHeader: false,
    }, signal);
    return { ...comparison, side, heading };
  } catch {
    return { ...pair, error: 'Could not load this comparison. Try again.' };
  }
}

export function ChangeRequestConflict({ repoPath, conflict, request }: {
  repoPath: string;
  conflict: LocalMergeFile;
  request: GitHubChangeRequest;
}) {
  const [attempt, setAttempt] = useState(0);
  const [pairs, setPairs] = useState<ReviewComparison[]>();
  const [view, setView] = useState<ReviewView>({ mode: 'pretty', comparison: 'diff', rawOpened: false });
  const retry = () => setAttempt(value => value + 1);
  const onSelect = useCallback((selection: string | null, selectionTitle?: string) =>
    setView(previous => ({ ...previous, selection, selectionTitle })), []);
  const onChangeMode = useCallback((mode: ReviewView['mode']) => setView(previous => ({ ...previous, mode })), []);
  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      compareSide(repoPath, conflict, 'current', request, controller.signal),
      compareSide(repoPath, conflict, 'incoming', request, controller.signal),
    ]).then(result => { if (!controller.signal.aborted) setPairs(result); });
    return () => controller.abort();
  }, [attempt, conflict, repoPath, request]);
  const pairedPlc = useMemo(() => pairs?.every(pair =>
    acdComparisonPath(pair.request.filePath) || fileKindFromPath(pair.request.filePath) === 'l5x'), [pairs]);
  if (!pairs) return <LoadingState message="Preparing comparisons…" />;

  const header = (pair: ReviewComparison) => (
    <h3 className="shrink-0 break-all bg-theme-base px-3 py-2 text-sm font-medium">{pair.heading}</h3>
  );
  if (pairedPlc) return <PairedReviewDiff pairs={pairs} mode={view.mode} selection={view.selection}
    selectionTitle={view.selectionTitle} onSelect={onSelect} onChangeMode={onChangeMode}
    onAvailability={() => {}} renderHeader={header} onRetry={retry} />;
  return (
    <div aria-label="File comparisons" className="grid h-full auto-rows-[minmax(9.5rem,1fr)] gap-4 overflow-auto bg-viewer-header p-4">
      {pairs.map(pair => (
        <section key={pair.side} aria-label={pair.heading} className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-md bg-theme-surface">
          {header(pair)}
          <div className="min-h-0 flex-1">
            {pair.error ? <ReviewComparisonProblem message={pair.error} onRetry={retry} />
              : <DiffRenderer {...pair.request} onRetryTextDiff={retry} />}
          </div>
        </section>
      ))}
    </div>
  );
}
