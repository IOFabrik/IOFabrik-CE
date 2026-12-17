import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';
import { toast } from 'sonner';
import {
  ApplyLocalMergeReview, GetLocalMergeBranches, GetLocalMergeReviewStatus, PrepareLocalMergeReview,
} from '../../../../bindings/iofabrik/services/integrationsessionservice';
import type {
  LocalMergeBranches, LocalMergeReview, LocalMergeReviewStatus, LocalMergeVersion,
} from '../../../../bindings/iofabrik/services/models';
import { useRepo } from '../../../context';
import { ICON_SIZES } from '../../../shared/constants';
import { isFileKind } from '../../../shared/constants/file-types';
import { isImageFile } from '../../../shared/constants/file-utils';
import { Button } from '../../../shared/ui';
import LoadingState from '../../../shared/ui/LoadingState';
import { ReviewWorkspace } from '../../reviews/prototype/ReviewWorkspace';
import type { ReviewEvidence, ReviewFile, ReviewSession, ReviewSubject, ReviewVersion } from '../../reviews/prototype/review-state';

type RenderShell = (slots: { sidebar: ReactNode; main: ReactNode; dialog?: ReactNode }) => ReactNode;

const readBranches = async (project: string): Promise<LocalMergeBranches> => {
  try {
    return await GetLocalMergeBranches(project);
  } catch {
    return { sourceBranch: '', targets: [], error: 'Could not read the local branches. Try again.' };
  }
};

function versionFromGit(version: LocalMergeVersion): ReviewVersion {
  const { state, fingerprint, ref, path, error } = version;
  if (state === 'unavailable') return { state, error: error || 'Could not verify this version.' };
  return { state: state === 'absent' ? 'absent' : 'present', fingerprint, ref, path };
}

function evidenceFromGit(review: LocalMergeReview, repoPath: string): ReviewEvidence {
  const files = review.files.map((file): ReviewFile => {
    const format = [file.path, file.current.path, file.incoming.path, file.previousPath]
      .map(path => path?.split('.').pop()?.toLowerCase())
      .find(extension => extension === 'acd' || extension === 'l5x') ?? 'text';
    const status = file.status === 'added' || file.status === 'deleted' || file.status === 'renamed' ? file.status : 'modified';
    return {
      id: file.path,
      path: file.path,
      previousPath: file.previousPath || undefined,
      branchPaths: { current: file.current.path, incoming: file.incoming.path },
      format: isImageFile(file.path) || isFileKind(file.path, 'pdf') ? 'binary' : format,
      status,
      conflicted: file.conflicted,
      base: versionFromGit(file.base),
      current: versionFromGit(file.current),
      incoming: versionFromGit(file.incoming),
      merged: file.merged ? versionFromGit(file.merged) : undefined,
    };
  });
  return { revision: review.id, worktreeId: review.worktreeId, repoPath, files };
}

export default function LocalMergeReviewPage({ repoPath, onBack, renderShell }: {
  repoPath: string | null;
  onBack: () => void;
  renderShell: RenderShell;
}): ReactNode {
  const { projectDefaultBranch, repoStatus, operationInProgress, isSyncing, refreshAll, refreshBranches } = useRepo();
  const [discovery, setDiscovery] = useState<{ project: string; branches: LocalMergeBranches }>();
  const [discoveryAttempt, setDiscoveryAttempt] = useState(0);
  const [targetsBySource, setTargetsBySource] = useState<Record<string, string>>({});
  const [visibleReview, setVisibleReview] = useState<{ subjectId?: string; revision?: string }>({});
  const [checked, setChecked] = useState<{ revision: string; state: string; message: string }>();
  const unconfirmed = useRef(new Set<string>());
  const [completedRevision, setCompletedRevision] = useState<string>();
  const pendingRefresh = useRef<symbol>();
  const branches = discovery?.project === repoPath ? discovery?.branches : undefined;
  const source = branches?.sourceBranch;
  const sourceKey = JSON.stringify([repoPath, source]);
  const defaultBranch = projectDefaultBranch?.identity === 'known' ? projectDefaultBranch.effectiveBranch : '';
  const remembered = targetsBySource[sourceKey];
  const target = branches?.targets.includes(remembered) ? remembered
    : branches?.targets.includes(defaultBranch) ? defaultBranch
      : branches?.targets.length === 1 ? branches.targets[0] : undefined;
  const subject = useMemo<ReviewSubject | null>(() => repoPath && source && target ? {
    id: JSON.stringify([repoPath, source, target]),
    kind: 'merge',
    title: `Merge into ${target}`,
    description: 'Review the saved changes and choose a version for each conflict.',
    incomingBranch: source,
    currentBranch: target,
    actionLabel: 'Merge',
    readOnly: false,
  } : null, [repoPath, source, target]);
  useLayoutEffect(() => () => { pendingRefresh.current = undefined; }, [subject?.id]);

  useEffect(() => {
    setDiscovery(undefined);
    if (!repoPath) return;
    let active = true;
    void readBranches(repoPath).then(branches => {
      if (active) setDiscovery({ project: repoPath, branches });
    });
    return () => { active = false; };
  }, [repoPath, discoveryAttempt]);

  useEffect(() => {
    if (!target || target === remembered) return;
    setTargetsBySource(previous => branches?.targets.includes(previous[sourceKey])
      ? previous : { ...previous, [sourceKey]: target });
  }, [branches, remembered, sourceKey, target]);

  const selectTarget = useCallback((target: string) => {
    setTargetsBySource(previous => ({ ...previous, [sourceKey]: target }));
  }, [sourceKey]);

  const loadEvidence = useCallback(async (subject: ReviewSubject, refresh: boolean): Promise<ReviewEvidence> => {
    if (!repoPath) throw new Error('Open the project to start a merge.');
    if (refresh) {
      const request = Symbol();
      pendingRefresh.current = request;
      const branches = await readBranches(repoPath);
      // Preparing the same pair again would expire the newer draft on the backend.
      if (pendingRefresh.current !== request) throw new Error('The review changed.');
      if (branches.error) throw new Error(branches.error);
      setDiscovery({ project: repoPath, branches });
      if (branches.sourceBranch !== subject.incomingBranch || !branches.targets.includes(subject.currentBranch)) {
        throw new Error('The available branches changed. Choose a target for the current branch.');
      }
    }
    const review = await PrepareLocalMergeReview(repoPath, subject.incomingBranch, subject.currentBranch).catch(() => {
      throw new Error('Could not check the changed files. Refresh the review to try again.');
    });
    if (!review.id) throw new Error(review.status.error || review.status.message || 'Could not check the changed files. Try again.');
    return evidenceFromGit(review, repoPath);
  }, [repoPath]);

  const trackRevision = useCallback((subjectId?: string, revision?: string) => {
    setVisibleReview({ subjectId, revision });
  }, []);
  const revision = subject?.id === visibleReview.subjectId ? visibleReview.revision : undefined;
  const refreshStatus = useCallback((revision: string, status: Pick<LocalMergeReviewStatus, 'state' | 'message' | 'error'>) => {
    const message = status.error || status.message;
    setChecked(previous => {
      if (previous?.revision === revision
        && (previous.state === 'stale' || previous.state === status.state && previous.message === message)) return previous;
      return { revision, state: status.state, message };
    });
  }, []);

  const reportResult = useCallback((result: LocalMergeReviewStatus) => {
    if (result.state === 'applied') {
      toast.success(result.message);
      void Promise.all([refreshAll(), refreshBranches()]);
    } else {
      toast.info(result.message || 'There are no changes to save.');
    }
  }, [refreshAll, refreshBranches]);

  useLayoutEffect(() => {
    // Keep the draft, but never reuse readiness across visits or checkout changes.
    setChecked(undefined);
    if (!repoPath || !revision) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const check = async (): Promise<void> => {
      try {
        const status = await GetLocalMergeReviewStatus(repoPath, revision);
        // A lost reply can arrive as a completed status on the next visit.
        // An empty review also reports noop before any save was requested.
        if (active && (status.state === 'applied' || status.state === 'noop') && unconfirmed.current.delete(revision)) {
          setCompletedRevision(revision);
          reportResult(status);
          return;
        }
        if (active) refreshStatus(revision, status);
      } catch {
        if (active) refreshStatus(revision, { state: 'error', message: 'Could not check whether the merge is ready. Checking again.' });
      }
      if (active) timer = setTimeout(() => void check(), 2500);
    };
    void check();
    return () => { active = false; clearTimeout(timer); };
  }, [repoPath, revision, refreshStatus, reportResult, repoStatus?.branch, repoStatus?.hasChanges, operationInProgress, isSyncing]);

  const apply = useCallback(async (session: ReviewSession): Promise<void> => {
    if (!repoPath || !session.evidence) throw new Error('Refresh the review before merging.');
    const { revision, files } = session.evidence;
    const choices = files.flatMap(file => {
      const side = session.choices[file.id];
      return file.conflicted && side ? [{ path: file.path, side }] : [];
    });
    unconfirmed.current.delete(revision);
    const result = await ApplyLocalMergeReview(repoPath, revision, choices).catch(() => {
      unconfirmed.current.add(revision);
      throw new Error('Could not confirm whether the merge saved. Checking again.');
    });
    refreshStatus(revision, result);
    if (result.state !== 'applied' && result.state !== 'noop') {
      throw new Error(result.error || result.message || 'Could not save the merge. Try again.');
    }
    reportResult(result);
  }, [repoPath, reportResult, refreshStatus]);

  const status = checked?.revision === revision ? checked : undefined;
  const blockedReason = operationInProgress || isSyncing ? 'Wait for the current operation to finish.'
    : repoStatus?.hasChanges ? 'Return to Home to save or discard your unsaved changes, then reopen Merge.'
      : status?.state === 'ready' ? undefined : status?.message || 'Checking whether the merge is ready…';

  return <ReviewWorkspace
    subject={subject}
    loadEvidence={loadEvidence}
    onBack={onBack}
    onApply={apply}
    onTaskOutcome={onBack}
    onReviewRevisionChange={trackRevision}
    completedRevision={completedRevision}
    staleRevision={status?.state === 'stale' ? revision : undefined}
    blockedReason={blockedReason}
    mergeTargets={branches?.targets}
    onMergeTargetChange={selectTarget}
    renderShell={slots => {
      if (!repoPath || subject) return renderShell(slots);
      return renderShell({
        sidebar: null,
        main: <section className="flex min-h-0 flex-1 flex-col gap-4 p-5">
          <div className="flex items-center gap-2">
            <Button size="icon" variant="ghost" aria-label="Back to Home" onClick={onBack}>
              <ArrowLeft size={ICON_SIZES.sm} aria-hidden="true" />
            </Button>
            <h1 className="text-xl font-semibold">Local merge</h1>
          </div>
          {!branches ? <LoadingState message="Reading local branches…" />
            : branches.error ? <div role="status" className="space-y-2">
              <p>{branches.error}</p>
              <Button size="sm" variant="secondary" onClick={() => setDiscoveryAttempt(previous => previous + 1)}>Try again</Button>
            </div>
              : !source ? <p>Switch to a branch with saved work before merging.</p>
                : branches.targets.length === 0 ? <p>There are no other local branches to merge into.</p>
                  : <label className="flex max-w-sm flex-col gap-2">
                    <span>Merge {source} into</span>
                    <select aria-label="Target branch" className="rounded border border-theme-default bg-theme-base p-2"
                      value="" onChange={event => selectTarget(event.currentTarget.value)}>
                      <option value="" disabled>Choose a local branch</option>
                      {branches.targets.map(branch => <option key={branch}>{branch}</option>)}
                    </select>
                  </label>}
        </section>,
      });
    }}
  />;
}
