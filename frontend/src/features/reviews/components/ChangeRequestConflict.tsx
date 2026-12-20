import { useCallback, useEffect, useState } from 'react';
import type { LocalMergeFile } from '../../../../bindings/iofabrik/services/models';
import { mergeFileCapabilities } from '../../../viewers/registry/viewer-registry';
import LoadingState from '../../../shared/ui/LoadingState';
import { DiffRenderer } from '../../../viewers/components/shared/DiffRenderer';
import { captureChangeRequestFile, checkChangeRequestContent } from '../lib/capture-change-request';
import { changeRequestErrorCopy } from '../lib/change-request-presentation';
import { PairedReviewDiff, ReviewComparisonProblem } from '../prototype/PairedReviewDiff';
import type { ReviewComparison } from '../prototype/review-diff-request';
import type { ReviewPresentation } from '../../../domain/repo/hooks/change-request-state';
import type { ReviewRead } from '../../../domain/repo/hooks/review-reads';
import { fileModeChange, fileModeLabel, type ReviewSide, type ReviewSubject } from '../prototype/review-state';

async function compareSide(repoPath: string, conflict: LocalMergeFile, side: ReviewSide,
  subject: ReviewSubject, signal: AbortSignal): Promise<ReviewComparison> {
  const { base } = conflict;
  const version = conflict[side];
  const path = version.state === 'absent' ? base.path : version.path;
  const oldPath = base.state === 'absent' ? path : base.path;
  const status = base.state === 'absent' ? 'added' : version.state === 'absent' ? 'deleted'
    : oldPath === path ? 'modified' : 'renamed';
  const branch = side === 'current' ? subject.currentBranch : subject.incomingBranch;
  const heading = `Changes from ${branch}`;
  const pair = { side, heading, request: { filePath: path }, rawAvailable: false };
  if (base.state === 'unavailable' || version.state === 'unavailable' || !base.ref || !version.ref) {
    return { ...pair, error: 'This comparison could not be verified. Open the Change Request on GitHub.' };
  }
  try {
    const content = await checkChangeRequestContent(repoPath, base.ref, oldPath, version.ref, path);
    if (content && !content.comparable) return { ...pair, error: changeRequestErrorCopy(content.errorCode).detail };
    signal.throwIfAborted();
    const comparison = await captureChangeRequestFile(subject, {
      repoPath, filePath: path, oldPath: oldPath !== path ? oldPath : undefined, fileStatus: status,
      baseRef: base.ref, headRef: version.ref, showHeader: false, conflict, before: base, after: version,
    }, signal);
    return { ...comparison, side, heading };
  } catch {
    return { ...pair, error: 'Could not load this comparison. Try again.' };
  }
}

export function ChangeRequestConflict({ read, repoPath, conflict, subject, view, present }: {
  view: ReviewPresentation;
  present: (changes: Partial<ReviewPresentation>) => void;
  read: ReviewRead;
  repoPath: string;
  conflict: LocalMergeFile;
  subject: ReviewSubject;
}) {
  const [attempt, setAttempt] = useState(0);
  const [pairs, setPairs] = useState<ReviewComparison[] | null>();
  const retry = useCallback(() => setAttempt(value => value + 1), []);
  const onSelect = useCallback((selection: string | null, selectionTitle?: string) =>
    present({ routine: selection, routineTitle: selectionTitle }), [present]);
  const onChangeMode = useCallback((mode: ReviewPresentation['mode']) => present({ mode }), [present]);
  useEffect(() => {
    const controller = new AbortController();
    setPairs(undefined);
    void read('conflict:' + conflict.path, controller.signal, signal => Promise.all([
      compareSide(repoPath, conflict, 'current', subject, signal),
      compareSide(repoPath, conflict, 'incoming', subject, signal),
    ])).then(result => {
      if (!controller.signal.aborted) setPairs(result.map(pair => ({
        ...pair, request: { ...pair.request, onRetryTextDiff: retry },
      })));
    }).catch(() => {
      if (!controller.signal.aborted) setPairs(null);
    });
    return () => controller.abort();
  }, [attempt, conflict, read, repoPath, retry, subject]);
  if (pairs === null) return <ReviewComparisonProblem message={changeRequestErrorCopy('snapshot_unavailable').detail} onRetry={retry} />;
  if (!pairs) return <LoadingState message="Preparing comparisons…" />;

  const differentModes = fileModeChange(conflict.current, conflict.incoming);
  const header = (pair: ReviewComparison) => {
    const version = conflict[pair.side];
    const label = differentModes ? fileModeLabel(version) : fileModeChange(conflict.base, version);
    return <h3 className="shrink-0 break-all bg-theme-base px-3 py-2 text-sm font-medium">
      {pair.heading}{label && <span className="text-xs text-theme-secondary"> · {label}</span>}
    </h3>;
  };
  if (mergeFileCapabilities(conflict).pretty) return <PairedReviewDiff pairs={pairs} mode={view.mode} selection={view.routine}
    selectionTitle={view.routineTitle} onSelect={onSelect} onChangeMode={onChangeMode}
    onAvailability={() => {}} renderHeader={header} onRetry={retry} />;
  return (
    <div aria-label="File comparisons" className="grid h-full auto-rows-[minmax(9.5rem,1fr)] gap-4 overflow-auto bg-viewer-header p-4">
      {pairs.map(pair => (
        <section key={pair.side} aria-label={pair.heading} className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-md bg-theme-surface">
          {header(pair)}
          <div className="min-h-0 flex-1">
            {pair.error ? <ReviewComparisonProblem message={pair.error} onRetry={retry} />
              : <DiffRenderer {...pair.request} />}
          </div>
        </section>
      ))}
    </div>
  );
}
