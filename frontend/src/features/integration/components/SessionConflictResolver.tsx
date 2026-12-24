import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Files } from 'lucide-react';
import { toast } from 'sonner';
import type { ACDRebuildPlan, IntegrationSessionSnapshot } from '../../../../bindings/iofabrik/services/models';
import { useLayout, useRepo } from '../../../context';
import { ICON_SIZES } from '../../../shared/constants';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, Button } from '../../../shared/ui';
import LoadingState from '../../../shared/ui/LoadingState';
import { RebuildACDDialog } from '../../rebuild/RebuildACDDialog';
import { ReviewFileViewer } from '../../reviews/prototype/ReviewFileViewer';
import type { ReviewSession, ReviewView } from '../../reviews/prototype/review-state';
import { useIntegrationSession } from '../context/IntegrationSessionContext';
import { reviewFile, reviewSubject } from '../session-review';

const initialView: ReviewView = { comparison: 'diff', mode: 'pretty', rawOpened: false };

export default function SessionConflictResolver({ session, renderShell }: {
  session: IntegrationSessionSnapshot;
  renderShell: (sidebar: ReactNode, main: ReactNode) => ReactNode;
}): ReactNode {
  const { repoPath } = useRepo();
  const { sidebarCollapsed, setSidebarCollapsed } = useLayout();
  const { closeReview, planRebuild, finishReview, cancelReview, saveChoice, isBusy: busy, readError, refresh } = useIntegrationSession();
  const { review, outstanding, cancelAction } = session;
  const subject = useMemo(() => reviewSubject(session), [session]);
  const restore = session.updateKind === 'restore';
  const cancelLabel = restore ? 'Cancel restore' : 'Cancel Sync';
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState<{ action: 'draft' | 'restore'; choices: string[] }>();
  const [rebuild, setRebuild] = useState<ACDRebuildPlan>();
  const [planning, setPlanning] = useState(false);
  const [planError, setPlanError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const selectedRef = useRef<HTMLButtonElement>(null);
  const [inspected, setInspected] = useState('');
  const selectedPath = !session.canChoose && inspected ? inspected : review?.selectedPath;
  const selected = review?.files.find(file => file.path === selectedPath);
  const file = useMemo(() => selected && reviewFile(selected), [selected]);
  const key = JSON.stringify([review?.revision, selectedPath]);
  const [display, setDisplay] = useState({ key, view: initialView });
  const view = display.key === key ? display.view : initialView;
  const changeView = useCallback((update: Partial<ReviewView>) => {
    setDisplay(old => ({ key, view: { ...(old.key === key ? old.view : initialView), ...update } }));
  }, [key]);

  const choices: ReviewSession['choices'] = Object.create(null);
  for (const item of review?.files ?? []) {
    if (item.choice === 'current' || item.choice === 'incoming') choices[item.path] = item.choice;
  }
  const blocked = busy || planning || Boolean(readError);
  const canCancel = !blocked && Boolean(cancelAction);
  const decisions = review?.files.filter(item => item.conflicted).map(item => item.choice || '') ?? [];

  async function choose(path: string, choice: string): Promise<void> {
    if (!review || busy) return;
    if (!session.canChoose || readError) {
      if (choice === 'select') setInspected(path);
      return;
    }
    setInspected('');
    setError('');
    const previous = review.files.find(item => item.path === path)?.choice ?? '';
    const result = await saveChoice(review.revision, path, choice, previous);
    if (result && !result.success) setError(result.error || 'Could not save your choice. Try again.');
  }

  async function finish(cancel?: 'draft' | 'restore' | 'ended', confirmedChoices: string[] = [], verified?: string[]): Promise<void> {
    if (blocked || (cancel ? cancel !== cancelAction : !session.canFinish)) return;
    setError('');
    const result = await (cancel ? cancelReview(cancel, ...confirmedChoices) : finishReview(decisions, verified));
    if (!result?.success) {
      setError(result?.error || 'Check the project and reopen this review.');
      setAttempt(n => n + 1);
    } else {
      setRebuild(undefined);
      toast.success(result.message);
    }
  }

  async function save(): Promise<void> {
    if (restore) return finish();
    setError('');
    setPlanning(true);
    const plan = await planRebuild(...decisions);
    setPlanning(false);
    // Without a tree the review itself cannot be read, so it cannot be saved either.
    if (!plan.success) (plan.tree ? setPlanError : setError)(plan.error || 'Could not check whether a project needs a new ACD.');
    else if (plan.projects.length) setRebuild(plan);
    else await finish();
  }

  const sidebar = <div className="flex h-full min-h-0 flex-col text-sm">
    <div className="space-y-1 border-b border-shell-divider px-4 pb-4">
      <h2 className="font-semibold">{subject.title}</h2>
      <p className="break-all">On {subject.currentBranch}</p>
      <p className="break-all text-xs text-theme-secondary">{restore ? 'Undo the selected save' : `From ${subject.incomingBranch}`}</p>
      {session.shareDestination && <p className="break-all text-xs text-theme-secondary">Share with {session.shareDestination}</p>}
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto p-2" aria-label="Changed files">
      <h3 className="px-2 py-1 text-xs font-medium text-theme-secondary">Changed files ({review?.files.length ?? 0})</h3>
      {review?.files.map(item => <button key={item.path} type="button" disabled={busy}
        ref={item === selected ? selectedRef : undefined} aria-current={item === selected || undefined}
        onClick={() => void choose(item.path, 'select')} title={item.path}
        className="flex w-full items-center gap-2 rounded-md border border-transparent px-2 py-2 text-left text-xs hover:bg-theme-muted aria-[current=true]:border-current">
        <span className="min-w-0 flex-1 truncate">{item.path}</span>
        {item.conflicted && <span className={item.choice ? 'text-theme-success' : 'text-theme-error'}>
          {item.choice ? 'Choice saved' : 'Conflict'}
        </span>}
      </button>)}
    </div>
    <footer className="space-y-2 border-t border-shell-divider p-4 text-xs text-theme-secondary">
      {!review?.ended && !review?.restoreOnly && <>
        {!review?.error && <p role="status">{planning ? 'Checking whether a project needs a new ACD…'
          : outstanding ? `${outstanding} still need a choice.` : 'Save these changes on this computer.'}</p>}
        <Button className="w-full" disabled={blocked || !session.canFinish} onClick={() => void save()}>{subject.actionLabel}</Button>
      </>}
      {cancelAction === 'ended'
        ? <Button className="w-full" variant="secondary" disabled={!canCancel} onClick={() => void finish('ended')}>Close ended review</Button>
        : <Button className="w-full" variant="secondary" disabled={!canCancel} onClick={() => setConfirm(
          cancelAction === 'draft' ? { action: 'draft', choices: decisions } : { action: 'restore', choices: [] }
        )}>{cancelLabel}</Button>}
    </footer>
  </div>;

  const main = <section className="flex min-h-0 flex-1 flex-col">
    <div className="flex items-center gap-3 border-b border-shell-divider px-4 py-2">
      <Button variant="ghost" size="icon" aria-label="Close review" onClick={closeReview} disabled={busy}>
        <ArrowLeft size={ICON_SIZES.sm} aria-hidden="true" />
      </Button>
      <h1 className="min-w-0 flex-1 truncate font-semibold">{subject.title} · {subject.currentBranch}</h1>
      {sidebarCollapsed && <Button variant="secondary" size="sm" onClick={() => {
        setSidebarCollapsed(false);
        requestAnimationFrame(() => selectedRef.current?.focus());
      }}><Files size={ICON_SIZES.sm} aria-hidden="true" />Browse changed files</Button>}
    </div>
    {(readError || review?.error || error || session.error) &&
      <div role="alert" className="flex items-center justify-between gap-2 p-3 text-sm text-theme-secondary">
        {review?.ended && review.files.length > 0 ? 'This review has ended. Close the review to keep the project as it is.'
          : readError || review?.error || error || session.error}
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => {
          setError('');
          void refresh();
          setAttempt(n => n + 1);
        }}>Refresh review</Button>
      </div>}
    {file && review && repoPath ? <ReviewFileViewer key={file.id} file={file}
      session={{ subject, view, choices, selectedFileId: file.id, checking: blocked || !session.canChoose, stale: Boolean(review.error || readError),
        attempt, evidence: { revision: review.revision, repoPath, files: [file] } }}
      onView={changeView} onChoose={(side, checked) => void choose(file.path, checked ? side : '')} />
      : review?.restoreOnly && !review.ended ? <p className="p-4 text-sm">
        {restore ? 'Cancellation stopped while updating files. Choose Cancel restore to finish returning to your saved files.'
          : 'Sync stopped while updating files. Cancel Sync to restore your saved files before trying again.'}
      </p> : review && !file ? <p className="p-4 text-sm">There are no files left to review.</p>
        : !error && <LoadingState message="Loading the review…" />}
    {file?.conflicted && !review?.error && !review?.ended && <p className="border-t border-shell-divider p-3 text-xs text-theme-secondary">
      {session.hasResult ? 'Your choices are locked. Retry saving or cancel this review.'
        : view.rawRequired && !view.rawOpened ? 'Open the raw diff before choosing a version.'
        : file.current.state === 'absent' || file.incoming.state === 'absent'
          ? 'Choosing the deleted version removes the entire file.'
          : 'Each choice keeps the whole file. You can change it until you save.'}
    </p>}
    {/* A save that stopped halfway fixed its files, so the ACD can no longer change. */}
    {rebuild && !session.hasResult && repoPath && <RebuildACDDialog key={rebuild.tree} repoPath={repoPath} plan={rebuild}
      reason="Both your saved work and the shared changes contain changes to this project, so neither ACD contains all of them. IOFabrik can build a new ACD from the merged files. Nothing is saved yet."
      skip={{ label: 'Merge without ACD', note: project => project.inGit
        ? `If you merge without a new ACD, the ACD on ${subject.currentBranch} does not contain all of the merged changes.`
        : 'If you merge without a new ACD, only the project files are merged.' }}
      closeLabel="Back to review" saving={busy} error={error}
      blockedReason={session.canFinish && !readError ? undefined : readError || review?.error || 'Refresh the review before saving.'}
      onSave={verified => void finish(undefined, undefined, verified)} onClose={() => setRebuild(undefined)} />}
    {/* A failed check blocks only the rebuild, as in Local Merge. */}
    {planError && <AlertDialog open onOpenChange={open => { if (!open) setPlanError(''); }}>
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>Save without a new ACD?</AlertDialogTitle>
          <AlertDialogDescription>
            {planError} If you save now, an ACD on {subject.currentBranch} may not contain all of the merged changes.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep reviewing</AlertDialogCancel>
          <AlertDialogAction disabled={blocked || !session.canFinish} onClick={() => void finish()}>{subject.actionLabel}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>}
    {confirm && <AlertDialog open onOpenChange={open => { if (!open) setConfirm(undefined); }}>
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>{cancelLabel}?</AlertDialogTitle>
          <AlertDialogDescription>{confirm.action === 'draft'
            ? 'Discard your choices from this review. Your project files and saved work will stay as they are.'
            : <>Restore {subject.currentBranch} to its state before this review started.
              {!review?.restoreOnly && ' This removes all choices made during this review.'}</>}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep reviewing</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={!canCancel || confirm.action !== cancelAction} onClick={() => void finish(confirm.action, confirm.choices)}>{cancelLabel}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>}
  </section>;
  return renderShell(sidebar, main);
}
