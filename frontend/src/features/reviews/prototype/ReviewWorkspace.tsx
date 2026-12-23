import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { AlertCircle, ArrowLeft, ExternalLink, FileCode2, Files, FileText, GitMerge, Loader2, RefreshCw } from 'lucide-react';
import { System } from '@wailsio/runtime';

import { useLayout } from '../../../context';
import { ICON_SIZES } from '../../../shared/constants';
import { useWindowSize } from '../../../shared/hooks/useWindowSize';
import { openExternalUrl } from '../../../shared/runtime/browser';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle, Badge, Button, buttonVariants,
} from '../../../shared/ui';
import type { ACDRebuildPlan } from '../../../../bindings/iofabrik/services/models';
import { RebuildACDDialog } from '../../rebuild/RebuildACDDialog';
import { reviewStatusFromDecision, reviewStatusLabel } from '../lib/change-request-presentation';
import { ReviewFileViewer } from './ReviewFileViewer';
import { canChooseReviewSide, initialReviewState, reviewReducer, type ReviewEvidence, type ReviewFile, type ReviewSession, type ReviewSide, type ReviewSubject, type ReviewView } from './review-state';
import { ReviewSyncDialog, type ReviewSyncStage } from './ReviewSyncDialog';

const emptyFiles: readonly ReviewFile[] = [];
const filesHeadingId = 'review-prototype-files';
const getFileRowId = (path: string): string => `review-prototype-file:${encodeURIComponent(path)}`;
const fileName = (path: string): string => path.split('/').pop() || path;
const taskLabels = { merge: 'Local merge', 'change-request': 'Change Request', sync: 'Sync', 'merge-recovery': 'Merge recovery' };
const taskLabel = (subject: ReviewSubject): string =>
  taskLabels[subject.kind] + (subject.request ? ` #${subject.request.number}` : '');
const fileStatuses = {
  added: ['Added', 'text-theme-success'],
  modified: ['Modified', 'text-theme-secondary'],
  deleted: ['Deleted', 'text-theme-error'],
  renamed: ['Renamed', 'text-theme-secondary'],
  untracked: ['Added', 'text-theme-success'],
} as const;

export type ReviewTaskOutcome =
  | { kind: 'merge-saved' | 'merge-canceled'; branch: string; recovery: boolean }
  | { kind: 'sync-complete' | 'sync-canceled'; branch: string };

interface ReviewWorkspaceProps {
  subject: ReviewSubject | null;
  loadEvidence: (subject: ReviewSubject, refresh: boolean) => Promise<ReviewEvidence>;
  onBack: () => void;
  onTaskOutcome?: (outcome: ReviewTaskOutcome) => void;
  onApply?: (session: ReviewSession, verified: string[]) => Promise<void>;
  /** Finds the projects that need a new ACD before the merge is confirmed. */
  onPlanRebuild?: (session: ReviewSession) => Promise<ACDRebuildPlan>;
  onReviewRevisionChange?: (subjectId: string | undefined, revision: string | undefined) => void;
  staleRevision?: string;
  completedRevision?: string;
  blockedReason?: string;
  simulateBranchUpdates?: boolean;
  mergeTargets?: readonly string[];
  onMergeTargetChange?: (branch: string) => void;
  renderShell: (slots: { sidebar: ReactNode; main: ReactNode; dialog?: ReactNode; onSimulateBranchUpdate?: () => void }) => ReactNode;
}

export function ReviewWorkspace({ subject: review, loadEvidence, onBack, onTaskOutcome, onApply, onPlanRebuild, onReviewRevisionChange, staleRevision, completedRevision,
  blockedReason: taskBlockedReason, simulateBranchUpdates, mergeTargets, onMergeTargetChange, renderShell }: ReviewWorkspaceProps): ReactNode {
  const { sidebarCollapsed, setSidebarCollapsed } = useLayout();
  const { isCompactTopBar } = useWindowSize();
  const [state, dispatch] = useReducer(reviewReducer, initialReviewState);
  const [summaryFor, setSummaryFor] = useState<string>();
  const [focusRequest, setFocusRequest] = useState<{ path?: string }>();
  const [confirmation, setConfirmation] = useState<'merge' | 'cancel-recovery'>();
  const [plan, setPlan] = useState<ACDRebuildPlan>();
  const [applying, setApplying] = useState(false);
  const [applyFailure, setApplyFailure] = useState<{ evidence: ReviewEvidence; message: string }>();
  const [syncStage, setSyncStage] = useState<ReviewSyncStage>('review');
  const confirmationId = useId();
  const applyInFlight = useRef(false);
  const planRequest = useRef<object>();
  const activeReviewId = useRef<string>();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const session = review && state.activeSubjectId === review.id ? state.sessions[review.id] : undefined;
  const visibleRevision = session?.evidence?.revision;
  const files = session?.evidence?.files ?? emptyFiles;
  const stale = Boolean(session?.stale || staleRevision && staleRevision === visibleRevision);
  const file = files.find(item => item.id === session?.selectedFileId);
  const showingSummary = !file || summaryFor === review?.id;
  const plcVisible = review?.kind !== 'sync' && !showingSummary && (file?.format === 'acd' || file?.format === 'l5x');

  useEffect(() => {
    dispatch(review ? { type: 'open', subject: review } : { type: 'close' });
  }, [review]);
  useLayoutEffect(() => {
    activeReviewId.current = review?.id;
  }, [review?.id]);
  useEffect(() => {
    setSummaryFor(undefined);
    setConfirmation(undefined);
  }, [review?.id]);
  useEffect(() => {
    onReviewRevisionChange?.(review?.id, visibleRevision);
  }, [onReviewRevisionChange, review?.id, visibleRevision]);
  useEffect(() => {
    if (staleRevision && staleRevision === visibleRevision) dispatch({ type: 'mark-stale', revision: staleRevision });
  }, [staleRevision, visibleRevision]);
  const finish = useCallback((outcome: ReviewTaskOutcome): void => {
    if (!review) return;
    dispatch({ type: 'discard', subjectId: review.id, revision: visibleRevision });
    if (activeReviewId.current !== review.id) return;
    setConfirmation(undefined);
    if (review.kind === 'sync') setSyncStage('review');
    onTaskOutcome?.(outcome);
  }, [review, visibleRevision, onTaskOutcome]);
  useEffect(() => {
    if (review && completedRevision && completedRevision === visibleRevision) {
      finish({ kind: 'merge-saved', branch: review.currentBranch, recovery: false });
    }
  }, [completedRevision, visibleRevision, review, finish]);

  const load = useCallback((active: ReviewSession, refresh = false): void => {
    const subjectId = active.subject.id;
    const attempt = active.attempt + 1;
    dispatch({ type: 'start', subjectId, attempt });
    void loadEvidence(active.subject, refresh).then(
      evidence => dispatch({ type: 'succeeded', subjectId, attempt, evidence }),
      (error: unknown) => dispatch({
        type: 'failed', subjectId, attempt,
        error: error instanceof Error ? error.message : 'Could not load the review. Try again.',
      }),
    );
  }, [loadEvidence]);

  useEffect(() => {
    if (session && !session.evidence && !session.checking && !session.error) load(session);
  }, [session, load]);

  useEffect(() => {
    if (review?.kind !== 'sync' || session?.selectedFileId) return;
    const first = files.find(item => item.conflicted) ?? files[0];
    if (first) dispatch({ type: 'select-file', fileId: first.id });
  }, [files, review, session?.selectedFileId]);

  useEffect(() => {
    if (isCompactTopBar && plcVisible) setSidebarCollapsed(true);
  }, [file?.id, isCompactTopBar, plcVisible, setSidebarCollapsed]);

  useEffect(() => {
    if (!focusRequest) return;
    const frame = requestAnimationFrame(() => {
      const row = focusRequest.path && document.getElementById(getFileRowId(focusRequest.path));
      const destination = row || document.getElementById(filesHeadingId);
      destination?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [focusRequest]);

  const browse = (): void => {
    setSidebarCollapsed(false);
    setFocusRequest({ path: file?.path });
  };
  const back = (): void => {
    if (showingSummary) {
      onBack();
      return;
    }
    setSummaryFor(review?.id);
    requestAnimationFrame(() => headingRef.current?.focus());
  };
  const selectFile = (path: string | null): void => {
    const next = files.find(item => item.path === path);
    if (!next) return;
    dispatch({ type: 'select-file', fileId: next.id });
    setSummaryFor(undefined);
    if (isCompactTopBar && review?.kind !== 'sync' && (next.format === 'acd' || next.format === 'l5x')) {
      setSidebarCollapsed(true);
      requestAnimationFrame(() => backRef.current?.focus());
    }
  };
  const changeView = useCallback((view: Partial<ReviewView>) => {
    if (review && file) dispatch({ type: 'set-view', view, subjectId: review.id, file });
  }, [review, file]);
  const choose = useCallback((side: ReviewSide, checked: boolean) => {
    if (review && file && !stale && !applyInFlight.current) dispatch({ type: 'choose', side, checked, subjectId: review.id, file });
  }, [review, file, stale]);

  if (!review) return renderShell({ sidebar: null, main: null });

  const error = session?.error;
  const applyError = applyFailure?.evidence === session?.evidence ? applyFailure?.message : undefined;
  const waiting = !session?.evidence && !error;
  const conflicts = files.filter(item => item.conflicted);
  const pending = review.readOnly ? conflicts.length : conflicts.filter(item => !session?.choices[item.id]).length;
  const conflictLabel = `${pending} ${pending === 1 ? 'conflict' : 'conflicts'}`;
  const blockedConflict = conflicts.some(item =>
    !canChooseReviewSide(item, 'current', true) && !canChooseReviewSide(item, 'incoming', true));
  const isRecovery = review.kind === 'merge-recovery';
  const cancelRecovery = confirmation === 'cancel-recovery';
  const totalFileCount = session?.evidence?.totalFileCount ?? files.length;
  let blockedReason: string | undefined;
  if (!review.readOnly) {
    if (waiting || session?.checking) blockedReason = 'Checking changed files…';
    else if (stale) blockedReason = 'Refresh the review before applying changes.';
    else if (error) blockedReason = 'Retry the review before applying changes.';
    else if (applying) blockedReason = 'Merging changes…';
    else if (taskBlockedReason) blockedReason = taskBlockedReason;
    else if (blockedConflict) blockedReason = 'A file is blocked because no version is available to choose.';
    else if (pending) blockedReason = `${pending} ${pending === 1 ? 'file needs' : 'files need'} a choice.`;
  }
  const confirmMerge = (): void => {
    setApplyFailure(undefined);
    setPlan(undefined);
    setConfirmation('merge');
    if (!session || !onPlanRebuild) return;
    const request = {};
    planRequest.current = request;
    void onPlanRebuild(session).then(result => {
      if (planRequest.current === request) setPlan(result);
    });
  };
  const planning = Boolean(onPlanRebuild) && !plan;
  const apply = async (verified: string[] = []): Promise<void> => {
    if (!session?.evidence || blockedReason || applyInFlight.current) return;
    if (onApply) {
      applyInFlight.current = true;
      setApplying(true);
      setApplyFailure(undefined);
      try {
        await onApply(session, verified);
      } catch (error) {
        setApplyFailure({ evidence: session.evidence, message: error instanceof Error ? error.message : 'Could not save the merge. Try again.' });
        return;
      } finally {
        applyInFlight.current = false;
        setApplying(false);
      }
    }
    finish({ kind: 'merge-saved', branch: review.currentBranch, recovery: isRecovery });
  };
  const refresh = session ? () => load(session, true) : undefined;
  const onSimulateBranchUpdate = simulateBranchUpdates && session?.evidence && !stale && !session.checking
    ? () => dispatch({ type: 'mark-stale' }) : undefined;
  const fileViewer = file && session
    ? <ReviewFileViewer key={`${review.id}/${file.id}`} file={file}
        session={stale || applying ? { ...session, stale, checking: session.checking || applying } : session}
        onView={changeView} onChoose={choose} />
    : null;
  const choiceHelp = review.readOnly ? 'Selections stay in this review. Resolve conflicts on GitHub.'
    : session?.view.rawRequired && !session.view.rawOpened ? 'Open the raw diff to compare both versions before choosing.'
    : file?.current.state === 'absent' || file?.incoming.state === 'absent' ? 'Keeping the deleted version removes this file from the merge.'
    : 'Each choice applies to the whole file.';

  if (review.kind === 'sync') return renderShell({
    sidebar: null,
    main: null,
    onSimulateBranchUpdate,
    dialog: <ReviewSyncDialog subject={review} hasFile={Boolean(file)} waiting={waiting}
      blockedReason={blockedReason} stale={stale} error={error} refreshing={session?.checking} onRefresh={refresh}
      fileName={file?.path} stage={syncStage} onStageChange={setSyncStage}
      onCancel={() => finish({ kind: 'sync-canceled', branch: review.currentBranch })}
      onComplete={() => finish({ kind: 'sync-complete', branch: review.currentBranch })}
      onClose={onBack}>{fileViewer}</ReviewSyncDialog>,
  });

  const footer = review.requestUrl ? <>
    <p>{conflicts.length > 0 ? 'Resolve conflicts on GitHub.' : 'Comments, approvals, and merge are on GitHub.'}</p>
    <a className={buttonVariants({ variant: 'secondary', size: 'sm' })} href={review.requestUrl} target="_blank" rel="noreferrer"
      onClick={event => {
        if (System.IsDesktop()) {
          event.preventDefault();
          void openExternalUrl(event.currentTarget.href);
        }
      }}>
      <ExternalLink size={ICON_SIZES.sm} aria-hidden="true" /> {review.actionLabel}
    </a>
  </> : <>
    <p>{blockedReason ?? (isRecovery ? 'Saves the merge on this computer.' : 'Creates one local commit.')}</p>
    <div className="flex flex-wrap gap-2">
      <Button size="sm" disabled={Boolean(blockedReason)}
        onClick={review.kind === 'merge' ? confirmMerge : () => void apply()}>
        <GitMerge size={ICON_SIZES.sm} aria-hidden="true" /> {review.actionLabel}
      </Button>
      {isRecovery && <Button size="sm" variant="secondary" onClick={() => setConfirmation('cancel-recovery')}>Cancel merge</Button>}
    </div>
  </>;

  return renderShell({
    sidebar: <ReviewSidebar subject={review} files={files} selectedPath={showingSummary ? undefined : file?.path}
      choices={session?.choices} onSelect={selectFile} waiting={waiting} footer={footer}
      mergeTargets={mergeTargets} onMergeTargetChange={onMergeTargetChange} applying={applying} />,
    onSimulateBranchUpdate,
    main: (
      <section aria-label={review.title} className="flex h-full min-h-0 flex-col overflow-hidden">
        <header className="flex min-h-12 shrink-0 items-center gap-2 border-b border-shell-divider px-3">
          <Button ref={backRef} size="icon" variant="ghost" onClick={back} disabled={applying}
            aria-label={showingSummary ? 'Back' : 'Back to summary'} title={showingSummary ? 'Back' : 'Back to summary'}>
            <ArrowLeft size={ICON_SIZES.sm} aria-hidden="true" />
          </Button>
          <h1 ref={headingRef} tabIndex={-1} className="min-w-0 flex-1 truncate text-base font-semibold">
            {showingSummary ? 'Change summary' : fileName(file.path)}
          </h1>
          {(sidebarCollapsed || isCompactTopBar) && (
            <Button size="icon" variant="ghost" onClick={browse} disabled={!files.length}
              aria-label="Browse changed files" title="Browse changed files">
              <Files size={ICON_SIZES.sm} aria-hidden="true" />
            </Button>
          )}
          {stale ? <Badge variant="warning">Out of date</Badge>
            : waiting ? <span className="text-xs text-theme-muted">Checking</span>
            : pending > 0 ? <Badge variant="warning">{conflictLabel}</Badge>
            : !review.readOnly && !blockedReason && <Badge variant="success">Ready to merge</Badge>}
        </header>
        {totalFileCount > files.length && (
          <div className="flex shrink-0 items-center gap-3 border-b border-shell-divider bg-viewer-header px-4 py-2.5 text-sm text-theme-secondary" role="status">
            <AlertCircle size={ICON_SIZES.sm} className="shrink-0" aria-hidden="true" />
            <p>GitHub returned {files.length} of {totalFileCount} changed files. Open on GitHub to see the full list.</p>
          </div>
        )}
        {(stale || error) && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-shell-divider px-4 py-3 text-sm" role="status">
            <div className="flex min-w-0 items-center gap-3">
              <AlertCircle size={ICON_SIZES.sm} className="shrink-0 text-theme-warning" aria-hidden="true" />
              <div>
                <p className="font-medium">{stale ? 'This review is out of date' : 'Could not load the review'}</p>
                <p className="text-theme-secondary">{error ?? (review.kind === 'merge'
                  ? 'Previous choices were cleared. Save any changes, then refresh the review.'
                  : 'Branch updates aren’t shown in this review yet.')}</p>
              </div>
            </div>
            {refresh && (
              <Button size="sm" variant="secondary" loading={session?.checking} disabled={applying} onClick={refresh}>
                <RefreshCw size={ICON_SIZES.sm} aria-hidden="true" /> Refresh review
              </Button>
            )}
          </div>
        )}
        {applyError && <p role="alert" className="shrink-0 border-b border-shell-divider px-4 py-3 text-sm text-theme-error">{applyError}</p>}
        {showingSummary || !session ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-auto p-5">
            {waiting ? <div role="status" className="flex flex-1 flex-col items-center justify-center gap-2">
              <Loader2 size={ICON_SIZES.lg} className="text-theme-muted motion-safe:animate-spin" aria-hidden="true" />
              <p className="text-sm font-semibold">Checking for conflicts</p>
              <p className="text-sm text-theme-muted">{review.incomingBranch} → {review.currentBranch}</p>
            </div> : (
              <>
                <div className="shrink-0 rounded-lg border border-shell-divider p-5">
                  <p className="text-sm text-theme-muted">{taskLabel(review)}{review.request && ` · ${review.request.author}`}</p>
                  <h2 className="mt-1 text-xl font-semibold text-theme-primary">{review.title}</h2>
                  <p className="mt-2 text-sm text-theme-secondary">{review.description}</p>
                  <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-5 gap-y-1 text-sm">
                    <dt className="text-theme-muted">Source</dt><dd className="break-all font-mono">{review.incomingBranch}</dd>
                    <dt className="text-theme-muted">Target</dt><dd className="break-all font-mono">{review.currentBranch}</dd>
                    {review.request && <>
                      <dt className="text-theme-muted">Review status</dt>
                      <dd>{reviewStatusLabel(reviewStatusFromDecision(review.request.reviewDecision))}</dd>
                    </>}
                    <dt className="text-theme-muted">Changed files</dt><dd>{files.length}</dd>
                    <dt className="text-theme-muted">Merge conflicts</dt><dd>{pending}</dd>
                  </dl>
                </div>
                {files.length > 0 && <div className="flex min-h-32 flex-1 flex-col items-center justify-center gap-2 text-center text-sm text-theme-muted">
                  <Files size={ICON_SIZES.lg} aria-hidden="true" />
                  <p>Select a changed file to see its diff or merged preview.</p>
                </div>}
              </>
            )}
          </div>
        ) : (
          <>
            {fileViewer}
            {file.conflicted && <footer className="shrink-0 border-t border-shell-divider bg-viewer-header px-4 py-3 text-xs text-theme-secondary">
              {choiceHelp}
            </footer>}
          </>
        )}
        {confirmation === 'merge' && plan?.success && plan.projects.length > 0 && session?.evidence?.repoPath
          ? <RebuildACDDialog key={plan.tree} repoPath={session.evidence.repoPath} plan={plan}
            reason="Both branches changed this project, so neither ACD contains all of the merged changes. IOFabrik can build a new ACD from the merged files. Nothing is saved yet."
            skip={{ label: 'Merge without ACD', note: project => project.inGit
              ? `If you merge without a new ACD, ${review.currentBranch} keeps its current ACD. That ACD does not contain the changes from ${review.incomingBranch}.`
              : 'If you merge without a new ACD, only the project files are merged.' }}
            closeLabel="Back to review" saving={applying} blockedReason={blockedReason} error={applyError}
            onSave={verified => void apply(verified)} onClose={() => setConfirmation(undefined)} />
          : confirmation && <AlertDialog open onOpenChange={(open) => { if (!open && !applyInFlight.current) setConfirmation(undefined); }}>
          <AlertDialogContent size="sm" aria-labelledby={confirmationId} aria-describedby={confirmationId + '-description'}
            className="text-theme-primary">
            <AlertDialogHeader>
              <AlertDialogTitle id={confirmationId}>{cancelRecovery ? 'Cancel merge?' : `Merge into ${review.currentBranch}?`}</AlertDialogTitle>
              <AlertDialogDescription id={confirmationId + '-description'}>
                {cancelRecovery ? `Restore ${review.currentBranch} to the state it was in before this merge started.`
                  : `Save the reviewed changes from ${review.incomingBranch} as one local commit.`}
              </AlertDialogDescription>
              {!cancelRecovery && (planning || plan?.error) && <p role="status" className="text-sm text-theme-secondary">
                {planning ? 'Checking whether a project needs a new ACD…' : plan?.error}
              </p>}
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={applying}>{cancelRecovery ? 'Keep reviewing' : 'Back to review'}</AlertDialogCancel>
              {cancelRecovery ? <AlertDialogAction variant="destructive"
                onClick={() => finish({ kind: 'merge-canceled', branch: review.currentBranch, recovery: true })}>Cancel merge</AlertDialogAction>
                : <AlertDialogAction variant="default" disabled={planning || Boolean(blockedReason)} loading={applying} onClick={() => apply()}>Merge</AlertDialogAction>}
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>}
      </section>
    ),
  });
}

function ReviewSidebar({ subject, files, selectedPath, choices, onSelect, waiting, mergeTargets, onMergeTargetChange, footer, applying }: {
  subject: ReviewSubject;
  files: readonly ReviewFile[];
  selectedPath: string | undefined;
  choices: ReviewSession['choices'] | undefined;
  onSelect: (path: string | null) => void;
  waiting: boolean;
  mergeTargets?: readonly string[];
  onMergeTargetChange?: (branch: string) => void;
  footer: ReactNode;
  applying: boolean;
}): JSX.Element {
  const groups = useMemo(() => {
    const grouped = new Map<string, ReviewFile[]>();
    for (const file of files) {
      const directory = file.path.includes('/') ? file.path.split('/')[0] : '';
      const name = directory === 'logic' ? 'PLC' : directory && directory[0].toUpperCase() + directory.slice(1);
      const group = grouped.get(name);
      if (group) group.push(file);
      else grouped.set(name, [file]);
    }
    return [...grouped];
  }, [files]);
  return (
    <div className="flex h-full min-h-0 flex-col" aria-label="Review task">
      <div className="shrink-0 border-b border-shell-divider px-4 pb-4">
        <p className="text-xs text-theme-muted">{taskLabel(subject)}</p>
        <p className="mt-1 text-base font-semibold">{subject.kind === 'merge' ? 'Merge current branch' : subject.title}</p>
        <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-5 gap-y-2 text-xs">
          <dt className="text-theme-secondary">Source</dt>
          <dd className="truncate font-mono" title={subject.incomingBranch}>{subject.incomingBranch}</dd>
          <dt className="text-theme-secondary">Target</dt>
          <dd className="min-w-0">
            {subject.kind === 'merge' && mergeTargets?.length && onMergeTargetChange
              ? <select aria-label="Target branch" value={subject.currentBranch} disabled={applying} onChange={event => onMergeTargetChange(event.currentTarget.value)}
                  className="w-full max-w-48 rounded border border-shell-divider bg-theme-surface px-2 py-1.5 text-theme-primary">
                  {mergeTargets.map(branch => <option key={branch}>{branch}</option>)}
                </select>
              : <p className="truncate font-mono" title={subject.currentBranch}>{subject.currentBranch}</p>}
          </dd>
        </dl>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-2" aria-labelledby={filesHeadingId}>
        <h2 id={filesHeadingId} tabIndex={-1} className="flex items-center justify-between px-2 pb-2 pt-1.5 text-sm font-semibold">
          Changed files <span className="text-xs font-normal text-theme-muted">{waiting ? '–' : files.length}</span>
        </h2>
        {groups.map(([group, entries]) => <div key={group} className="mb-2">
          {group && <h3 className="px-2 py-1 text-xs font-medium text-theme-secondary">{group}</h3>}
          {entries.map(file => {
            const chosen = !subject.readOnly && choices?.[file.id];
            const [label, tone] = chosen ? ['Choice saved', 'text-theme-success']
              : file.conflicted ? ['Conflict', 'text-theme-error'] : fileStatuses[file.status];
            const Icon = file.format === 'acd' || file.format === 'l5x' ? FileCode2 : FileText;
            const id = getFileRowId(file.path);
            return <button key={file.id} id={id} type="button" aria-label={file.path} aria-describedby={id + '-status'}
              aria-current={file.path === selectedPath ? 'true' : undefined} onClick={() => onSelect(file.path)}
              className="flex min-h-8 w-full items-center gap-2 rounded border border-transparent px-2 text-left text-xs hover:bg-theme-muted focus-visible:outline focus-visible:outline-theme-accent aria-[current=true]:border-current">
              <Icon size={ICON_SIZES.sm} className="shrink-0 text-theme-muted" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate" title={file.path}>{fileName(file.path)}</span>
              <span id={id + '-status'} className={`flex shrink-0 items-center gap-1 text-[11px] ${tone}`}>
                {label === 'Conflict' && <AlertCircle size={ICON_SIZES.xs} aria-hidden="true" />}{label}
              </span>
            </button>;
          })}
        </div>)}
        {!files.length && <p className="px-2 py-2 text-sm text-theme-muted">{waiting ? 'Checking files…' : 'No files to show.'}</p>}
      </div>
      <footer role="group" aria-label="Review action"
        className="shrink-0 space-y-2 border-t border-shell-divider px-4 py-3 text-xs text-theme-secondary">{footer}</footer>
    </div>
  );
}
