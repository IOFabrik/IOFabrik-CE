import { useEffect, useState } from 'react';
import type { ReviewSubject } from '../prototype/review-state';
import { captureChangeRequestFile, checkChangeRequestContent } from '../lib/capture-change-request';
import type { ChangeRequestMergeFile } from '../../../../bindings/iofabrik/services/models';
import type { ReviewRead } from '../../../domain/repo/hooks/review-reads';
import type { ACDRoutineSelection, PlcDisplayMode } from '../../../viewers/registry/diff-registry';
import { changeRequestErrorCopy } from '../lib/change-request-presentation';
import { MergedReviewPreview, mergedReviewResult, type MergedReviewResult } from './MergedReviewPreview';

const unavailable = 'The merged file could not be verified. Try again or open the Change Request on GitHub.';

async function readResult(repoPath: string, subject: ReviewSubject, row: ChangeRequestMergeFile, signal: AbortSignal): Promise<MergedReviewResult> {
  const version = row.merged;
  if (!version || version.state !== 'present') return { error: version?.error || unavailable };
  const { path, ref } = version;
  if (row.contentRef && row.contentPath) {
    const content = await checkChangeRequestContent(repoPath, '', '', row.contentRef, row.contentPath);
    if (content && !content.comparable) return { error: changeRequestErrorCopy(content.errorCode).detail };
  }
  signal.throwIfAborted();
  // Read only the prepared tree. Even when the ACD blob matches one tip,
  // its generated files can contain changes from the other branch.
  const comparison = await captureChangeRequestFile(subject, {
    repoPath, filePath: path, baseRef: ref, headRef: ref, fileStatus: 'modified', view: 'merged', before: version, after: version,
  }, signal);
  return mergedReviewResult(comparison, unavailable);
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
  const [result, setResult] = useState<MergedReviewResult>();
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

  const preview = version?.state === 'present' ? result
    : version?.state === 'absent' ? { absent: true } as const : { error: version?.error || unavailable };
  return <MergedReviewPreview path={path} result={preview} mode={mode} onChangeMode={onChangeMode}
    routineSelection={routineSelection} onRetry={version?.state === 'present' ? () => setAttempt(value => value + 1) : undefined} />;
}
