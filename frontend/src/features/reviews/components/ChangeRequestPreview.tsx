import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { requestDocument, type ReviewPresentation } from '../../../domain/repo/hooks/change-request-state';
import type { ReviewRead } from '../../../domain/repo/hooks/review-reads';
import { AlertCircle, ExternalLink, Loader2, RefreshCw } from 'lucide-react';

import type { ChangeRequestMerge, ChangeRequestMergeFile } from '../../../../bindings/iofabrik/services/models';
import { fileModeChange, fileModeLabel, type ReviewSubject } from '../prototype/review-state';
import { PlcModeActions } from '../../../viewers/components/shared/PlcModeViewer';
import type { PlcDisplayMode } from '../../../viewers/registry/diff-registry';
import { ChangeRequestConflict } from './ChangeRequestConflict';
import { ChangeRequestMergedPreview } from './ChangeRequestMergedPreview';
import { ICON_SIZES } from '../../../shared/constants';
import { isPreviewProgressFile } from '../../../shared/constants/file-utils';
import { Button } from '../../../shared/ui';
import PreviewLoadingProgress from '../../../shared/ui/PreviewLoadingProgress';
import { openExternalUrl } from '../../../shared/runtime/browser';
import { DiffRenderer } from '../../../viewers/components/shared/DiffRenderer';
import type { ReviewComparison } from '../prototype/review-diff-request';
import { ReviewComparisonProblem } from '../prototype/PairedReviewDiff';
import { captureChangeRequestFile, checkChangeRequestContent } from '../lib/capture-change-request';
import type {
  ChangeRequestSnapshot,
  GitHubChangeRequest,
  GitHubChangeRequestError,
  GitHubChangeRequestErrorCode,
  GitHubChangeRequestFile,
} from '../../../domain/repo/context/RepoContext.types';
import { changeRequestErrorCopy } from '../lib/change-request-presentation';

interface ChangeRequestPreviewProps {
  repoPath?: string | null;
  file: GitHubChangeRequestFile | null;
  snapshot: ChangeRequestSnapshot | null;
  isPreparingSnapshot: boolean;
  snapshotError: GitHubChangeRequestError | null;
  request: GitHubChangeRequest;
  merge: ChangeRequestMerge | null;
  onRetry: () => void;
  view: ReviewPresentation;
  present: (changes: Partial<ReviewPresentation>) => void;
  read?: ReviewRead;
}

type ContentCheck =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'ready'; comparison: ReviewComparison }
  | { state: 'blocked'; code: GitHubChangeRequestErrorCode };

function PreviewMessage({ children, testId }: { children: React.ReactNode; testId?: string }): JSX.Element {
  return (
    <div className="flex h-full min-h-0 items-center justify-center p-6 text-sm text-theme-muted" data-testid={testId}>
      {children}
    </div>
  );
}

function PreviewPreparation({ label, showProgress, testId }: {
  label: string;
  showProgress: boolean;
  testId?: string;
}): JSX.Element {
  return (
    <PreviewMessage testId={testId}>
      {showProgress ? <PreviewLoadingProgress label={label} /> : (
        <span className="inline-flex items-center gap-2">
          <Loader2 size={ICON_SIZES.sm} className="animate-spin" />
          {label}
        </span>
      )}
    </PreviewMessage>
  );
}

function PreviewProblem({
  code,
  requestUrl,
  onRetry,
}: {
  code: GitHubChangeRequestErrorCode;
  requestUrl?: string;
  onRetry: () => void;
}): JSX.Element {
  const copy = changeRequestErrorCopy(code);

  return (
    <div className="flex h-full min-h-0 items-center justify-center p-6" data-testid="change-request-preview-problem">
      <section className="w-full max-w-xl border border-theme-default bg-theme-surface p-6">
        <div className="flex items-start gap-3">
          <AlertCircle size={ICON_SIZES.md} className="mt-0.5 shrink-0 text-theme-warning" />
          <div>
            <h2 role="alert" className="text-base font-medium text-theme-primary">{copy.title}</h2>
            <p className="mt-2 text-sm leading-6 text-theme-muted">{copy.detail}</p>
          </div>
        </div>
        <div className="mt-5 flex flex-wrap gap-2">
          {requestUrl && (
            <Button variant="secondary" size="sm" onClick={() => void openExternalUrl(requestUrl)}>
              <ExternalLink size={ICON_SIZES.sm} />
              Open on GitHub
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={onRetry}>
            <RefreshCw size={ICON_SIZES.sm} />
            Try again
          </Button>
        </div>
      </section>
    </div>
  );
}

function ChangeRequestPreview({
  repoPath, file, snapshot, isPreparingSnapshot, snapshotError, request, merge, onRetry, view, present, read,
}: ChangeRequestPreviewProps): JSX.Element {
  // Status changes must not restart reads of the displayed snapshot.
  const { number, title, body, baseRefName, headRefName, url } = request;
  const subject = useMemo<ReviewSubject>(() => ({
    id: String(number), kind: 'change-request', title, description: body ?? '',
    currentBranch: baseRefName, incomingBranch: headRefName,
    actionLabel: 'Open on GitHub', requestUrl: url, readOnly: true,
  }), [number, title, body, baseRefName, headRefName, url]);
  const { merged: showMerged, mode, routine } = view;
  const setMode = useCallback((mode: PlcDisplayMode) => present({ mode }), [present]);
  const routineSelection = useMemo(() => ({
    id: routine ?? undefined, onSelect: (id: string) => present({ routine: id }),
  }), [routine, present]);

  if (!file) return <PreviewMessage>Select a changed file to see what is different.</PreviewMessage>;
  if (snapshotError) return <PreviewProblem code={snapshotError.code} requestUrl={request.url} onRetry={onRetry} />;
  if (isPreparingSnapshot || !snapshot) {
    return <PreviewPreparation label="Downloading the changed files" showProgress={isPreviewProgressFile(file.path)}
      testId="change-request-preview-preparing" />;
  }
  if (!read || !repoPath || !snapshot.baseOid || !snapshot.headOid) {
    return <PreviewProblem code="snapshot_unavailable" requestUrl={request.url} onRetry={onRetry} />;
  }

  const revision = JSON.stringify([snapshot.handle, snapshot.baseOid, snapshot.headOid, snapshot.baseTipOid, file.path, file.previousPath]);
  const row = merge?.files.find(item => item.path === file.path);
  const { conflict, merged, capabilities } = requestDocument(file, row, showMerged);
  const modeChange = fileModeChange(row?.before, row?.after);
  const modeDescription = merged
    ? (modeChange || fileModeChange(row?.after, row?.merged)) && fileModeLabel(row?.merged)
    : modeChange;
  if (conflict) {
    return <ChangeRequestConflict key={revision} repoPath={repoPath} conflict={conflict} subject={subject}
      view={view} present={present} read={read} />;
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-theme-default bg-viewer-header px-4 py-1">
        <div role="group" aria-label="Review comparison" className="flex gap-1">
          <Button size="sm" variant={!merged ? 'secondary' : 'ghost'} aria-pressed={!merged} onClick={() => present({ merged: false })}>Diff</Button>
          <Button size="sm" variant={merged ? 'secondary' : 'ghost'} aria-pressed={merged} disabled={!row?.merged}
            onClick={() => present({ merged: true })}>Merged Preview</Button>
        </div>
        {!merge && <span role="status" className="text-xs text-theme-secondary">Checking for conflicts…</span>}
        {modeDescription && <span className="text-xs text-theme-secondary">{modeDescription}</span>}
        {row?.conflict && <span role="status" className="text-xs text-theme-secondary">
          This file conflicts. IOFabrik could not verify a shared base for both branches. Diff shows the captured Change Request.
        </span>}
        {merge?.errorCode && <span role="status" className="text-xs text-theme-secondary">{changeRequestErrorCopy(merge.errorCode).detail}</span>}
        {merged && merge && merge.conflictCount > 0 && (
          <span className="text-xs text-theme-secondary">Other files have conflicts. This preview covers only the selected file.</span>
        )}
        {capabilities.pretty && <div className="ml-auto"><PlcModeActions mode={mode} onChange={setMode} /></div>}
      </div>
      <div className="min-h-0 flex-1">
        {merged && row ? (
          <section aria-label="Merged Preview" className="h-full">
            <ChangeRequestMergedPreview read={read} key={revision} repoPath={repoPath} subject={subject} row={row} mode={mode}
              onChangeMode={setMode} routineSelection={routineSelection} />
          </section>
        ) : (
          <ChangeRequestDiff row={row} read={read} key={revision} repoPath={repoPath} file={file} snapshot={snapshot}
            subject={subject} mode={mode} onChangeMode={setMode} routineSelection={routineSelection} />
        )}
      </div>
    </div>
  );
}

function ChangeRequestDiff({ row: initialRow, read, repoPath, file, snapshot, subject, mode, onChangeMode, routineSelection }: {
  row?: ChangeRequestMergeFile;
  read: ReviewRead;
  repoPath: string;
  file: GitHubChangeRequestFile;
  snapshot: ChangeRequestSnapshot;
  subject: ReviewSubject;
  mode: PlcDisplayMode;
  onChangeMode: (mode: PlcDisplayMode) => void;
  routineSelection: { id?: string; onSelect: (id: string) => void };
}): JSX.Element {
  // The key pins this file and both revisions. A later preparation result
  // can enable Merged Preview without repeating the same captured Diff.
  const [row] = useState(initialRow);
  const [contentCheck, setContentCheck] = useState<ContentCheck>({ state: 'idle' });
  const [attempt, setAttempt] = useState(0);
  const oldPath = file.previousPath || file.path;
  const { baseOid, headOid } = snapshot;
  useEffect(() => {
    const controller = new AbortController();
    setContentCheck({ state: 'checking' });
    void read<ContentCheck>('diff:' + file.path, controller.signal, async signal => {
      const content = await checkChangeRequestContent(repoPath, baseOid, oldPath, headOid, file.path);
      signal.throwIfAborted();
      if (content && !content.comparable) return { state: 'blocked', code: content.errorCode };
      const comparison = await captureChangeRequestFile(subject, {
        repoPath, filePath: file.path, baseRef: baseOid, headRef: headOid, before: row?.before ?? undefined, after: row?.after ?? undefined,
        oldPath: file.previousPath || undefined, fileStatus: file.status, showHeader: false,
      }, signal);
      return { state: 'ready', comparison };
    }).then(next => {
      if (!controller.signal.aborted) setContentCheck(next);
    }).catch(() => {
      if (!controller.signal.aborted) setContentCheck({ state: 'blocked', code: 'snapshot_unavailable' });
    });
    return () => controller.abort();
  }, [attempt, baseOid, file, headOid, oldPath, read, repoPath, row, subject]);
  if (contentCheck.state === 'blocked') {
    return <PreviewProblem code={contentCheck.code} requestUrl={subject.requestUrl} onRetry={() => setAttempt(value => value + 1)} />;
  }
  if (contentCheck.state !== 'ready') {
    return <PreviewPreparation label="Preparing this file" showProgress={isPreviewProgressFile(file.path)} />;
  }
  const { comparison } = contentCheck;
  if (comparison.error) return <ReviewComparisonProblem message={comparison.error} onRetry={() => setAttempt(value => value + 1)} />;
  return (
    <div className="h-full min-h-0 overflow-auto" data-testid="change-request-preview-diff">
      <DiffRenderer {...comparison.request} loadingLabel="Loading diff viewer…" onRetryTextDiff={() => setAttempt(value => value + 1)}
        displayMode={mode} onDisplayModeChange={onChangeMode}
        acdRoutineSelection={routineSelection} l5xRoutineSelection={routineSelection} />
    </div>
  );
}

export default memo(ChangeRequestPreview);
