import { memo, useEffect, useMemo, useState } from 'react';
import { AlertCircle, ExternalLink, Loader2, RefreshCw } from 'lucide-react';

import type { ChangeRequestMerge } from '../../../../bindings/iofabrik/services/models';
import { acdComparisonPath } from '../../../viewers/components/diff/acd-comparison-path';
import type { ReviewSubject } from '../prototype/review-state';
import { fileKindFromPath } from '../../../shared/constants/file-types';
import { PlcModeActions } from '../../../viewers/components/shared/PlcModeViewer';
import type { PlcDisplayMode } from '../../../viewers/registry/diff-registry';
import { ChangeRequestConflict } from './ChangeRequestConflict';
import { ChangeRequestMergedPreview } from './ChangeRequestMergedPreview';
import { ICON_SIZES } from '../../../shared/constants';
import { isPreviewProgressFile } from '../../../shared/constants/file-utils';
import { Button } from '../../../shared/ui';
import PreviewLoadingProgress from '../../../shared/ui/PreviewLoadingProgress';
import { openExternalUrl } from '../../../shared/runtime/browser';
import { EnsureChangeRequestFileContent } from '../../../domain/repo/services/repo-commands';
import { DiffRenderer } from '../../../viewers/components/shared/DiffRenderer';
import type { ReviewComparison } from '../prototype/review-diff-request';
import { ReviewComparisonProblem } from '../prototype/PairedReviewDiff';
import { captureChangeRequestFile } from '../lib/capture-change-request';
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
          <AlertCircle size={ICON_SIZES.md} className="mt-0.5 shrink-0 text-amber-400" />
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
  repoPath, file, snapshot, isPreparingSnapshot, snapshotError, request, merge, onRetry,
}: ChangeRequestPreviewProps): JSX.Element {
  // Status changes must not restart reads of the displayed snapshot.
  const { number, title, body, baseRefName, headRefName, url } = request;
  const subject = useMemo<ReviewSubject>(() => ({
    id: String(number), kind: 'change-request', title, description: body ?? '',
    currentBranch: baseRefName, incomingBranch: headRefName,
    actionLabel: 'Open on GitHub', requestUrl: url, readOnly: true,
  }), [number, title, body, baseRefName, headRefName, url]);
  const [showMerged, setShowMerged] = useState(false);
  const [mode, setMode] = useState<PlcDisplayMode>('pretty');
  const [routine, setRoutine] = useState<string>();
  const routineSelection = useMemo(() => ({ id: routine, onSelect: setRoutine }), [routine]);

  if (!file) return <PreviewMessage>Select a changed file to see what is different.</PreviewMessage>;
  if (snapshotError) return <PreviewProblem code={snapshotError.code} requestUrl={request.url} onRetry={onRetry} />;
  if (isPreparingSnapshot || !snapshot) {
    return <PreviewPreparation label="Downloading the changed files" showProgress={isPreviewProgressFile(file.path)}
      testId="change-request-preview-preparing" />;
  }
  if (!repoPath || !snapshot.baseOid || !snapshot.headOid) {
    return <PreviewProblem code="snapshot_unavailable" requestUrl={request.url} onRetry={onRetry} />;
  }

  const revision = JSON.stringify([snapshot.baseOid, snapshot.headOid, snapshot.baseTipOid]);
  const row = merge?.files.find(item => item.path === file.path);
  if (row?.conflict) {
    return <ChangeRequestConflict key={revision} repoPath={repoPath} conflict={row.conflict} subject={subject} />;
  }

  const merged = Boolean(showMerged && row?.merged);
  const acd = acdComparisonPath(file.path);
  const plc = acd ? !merged || !acd.relative : fileKindFromPath(file.path) === 'l5x';
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-theme-default bg-viewer-header px-4 py-1">
        <div role="group" aria-label="Review comparison" className="flex gap-1">
          <Button size="sm" variant={!merged ? 'secondary' : 'ghost'} aria-pressed={!merged} onClick={() => setShowMerged(false)}>Diff</Button>
          <Button size="sm" variant={merged ? 'secondary' : 'ghost'} aria-pressed={merged} disabled={!row?.merged}
            onClick={() => setShowMerged(true)}>Merged Preview</Button>
        </div>
        {!merge && <span role="status" className="text-xs text-theme-secondary">Checking for conflicts…</span>}
        {merge?.error && <span role="status" className="text-xs text-theme-secondary">{merge.error}</span>}
        {merged && merge && merge.conflictCount > 0 && (
          <span className="text-xs text-theme-secondary">Other files have conflicts. This preview covers only the selected file.</span>
        )}
        {plc && <div className="ml-auto"><PlcModeActions mode={mode} onChange={setMode} /></div>}
      </div>
      <div className="min-h-0 flex-1">
        {merged && row ? (
          <section aria-label="Merged Preview" className="h-full">
            <ChangeRequestMergedPreview key={revision} repoPath={repoPath} subject={subject} row={row} mode={mode}
              onChangeMode={setMode} routineSelection={routineSelection} />
          </section>
        ) : (
          <ChangeRequestDiff key={revision} repoPath={repoPath} file={file} snapshot={snapshot}
            subject={subject} mode={mode} onChangeMode={setMode} routineSelection={routineSelection} />
        )}
      </div>
    </div>
  );
}

function ChangeRequestDiff({ repoPath, file, snapshot, subject, mode, onChangeMode, routineSelection }: {
  repoPath: string;
  file: GitHubChangeRequestFile;
  snapshot: ChangeRequestSnapshot;
  subject: ReviewSubject;
  mode: PlcDisplayMode;
  onChangeMode: (mode: PlcDisplayMode) => void;
  routineSelection: { id?: string; onSelect: (id: string) => void };
}): JSX.Element {
  const [contentCheck, setContentCheck] = useState<ContentCheck>({ state: 'idle' });
  const [attempt, setAttempt] = useState(0);
  const oldPath = file.previousPath || file.path;
  const { baseOid, headOid } = snapshot;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setContentCheck({ state: 'checking' });
    void EnsureChangeRequestFileContent(repoPath, baseOid, oldPath, headOid, file.path).then(async result => {
      if (signal.aborted) return;
      if (!result.comparable) return setContentCheck({ state: 'blocked', code: result.errorCode });
      const comparison = await captureChangeRequestFile(subject, {
        repoPath, filePath: file.path, baseRef: baseOid, headRef: headOid,
        oldPath: file.previousPath || undefined, fileStatus: file.status, showHeader: false,
      }, signal);
      if (!signal.aborted) setContentCheck({ state: 'ready', comparison });
    }).catch(() => {
      if (!signal.aborted) setContentCheck({ state: 'blocked', code: 'snapshot_unavailable' });
    });
    return () => controller.abort();
  }, [attempt, baseOid, file, headOid, oldPath, repoPath, subject]);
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
      <DiffRenderer {...comparison.request} loadingLabel="Loading diff viewer…" displayMode={mode} onDisplayModeChange={onChangeMode}
        acdRoutineSelection={routineSelection} l5xRoutineSelection={routineSelection} />
    </div>
  );
}

export default memo(ChangeRequestPreview);
