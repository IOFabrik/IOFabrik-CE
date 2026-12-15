import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Files } from 'lucide-react';
import { toast } from 'sonner';
import { GetSessionReview, SaveSessionChoice } from '../../../../bindings/iofabrik/services/integrationsessionservice';
import type { IntegrationSessionSnapshot, SessionReview } from '../../../../bindings/iofabrik/services/models';
import { useLayout, useRepo } from '../../../context';
import { ICON_SIZES } from '../../../shared/constants';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, Button } from '../../../shared/ui';
import LoadingState from '../../../shared/ui/LoadingState';
import { ReviewFileViewer } from '../../reviews/prototype/ReviewFileViewer';
import type { ReviewComparison } from '../../reviews/prototype/review-diff-request';
import type { ReviewSession, ReviewView } from '../../reviews/prototype/review-state';
import { useIntegrationSession } from '../context/IntegrationSessionContext';
import { captureSessionFile, reviewFile, reviewSubject } from '../session-review';

const initialView: ReviewView = { comparison: 'diff', mode: 'pretty', rawOpened: false };

export default function SessionConflictResolver({ session, renderShell }: {
  session: IntegrationSessionSnapshot;
  renderShell: (sidebar: ReactNode, main: ReactNode) => ReactNode;
}): ReactNode {
  const { repoPath } = useRepo();
  const { sidebarCollapsed, setSidebarCollapsed } = useLayout();
  const { closeReview, finishRecovery, cancelSync, isBusy } = useIntegrationSession();
  const { sessionId } = session;
  const recovery = session.updateKind === 'merge-recovery';
  const subject = useMemo(() => reviewSubject(session), [session]);
  const [{ review, view }, setSelection] = useState<{ review?: SessionReview; view: ReviewView }>({ view: initialView });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState<'draft' | 'restore'>();
  const [attempt, setAttempt] = useState(0);
  const [capture, setCapture] = useState<{ file: SessionReview['files'][number]; pairs: ReviewComparison[] }>();
  const showReview = useCallback((next: SessionReview) => {
    setSelection(previous => ({
      review: next,
      view: previous.review?.revision === next.revision && previous.review?.selectedPath === next.selectedPath
        ? previous.view : initialView,
    }));
  }, []);
  const savingRef = useRef(false);
  const request = useRef(0);
  const selectedRef = useRef<HTMLButtonElement>(null);
  const selected = review?.files.find(file => file.path === review.selectedPath);
  const pairs = capture && capture.file === selected ? capture.pairs : undefined;
  const file = useMemo(() => selected && reviewFile(selected), [selected]);
  const choices: ReviewSession['choices'] = Object.create(null);
  let outstanding = 0;
  for (const item of review?.files ?? []) {
    if (item.choice === 'current' || item.choice === 'incoming') choices[item.path] = item.choice;
    else if (item.conflicted) outstanding++;
  }
  const busy = isBusy || saving;
  const blocked = Boolean(!review || review.error || busy);
  const canCancel = !busy && Boolean(review && (!review.error || review.draft || review.ended));
  const changeView = useCallback((update: Partial<ReviewView>) => {
    setSelection(old => ({ ...old, view: { ...old.view, ...update } }));
  }, []);

  useEffect(() => {
    let active = true;
    const check = () => {
      if (savingRef.current) return;
      const sequence = ++request.current;
      void GetSessionReview(sessionId).then(next => {
        if (!active || savingRef.current || sequence !== request.current) return;
        showReview(next);
      }).catch(() => {
        if (active) setError('Could not check the review. Reopen it and try again.');
      });
    };
    check();
    window.addEventListener('focus', check);
    return () => { active = false; window.removeEventListener('focus', check); };
  }, [sessionId, attempt, session.state, showReview]);

  useEffect(() => {
    if (!selected || !repoPath) return;
    const controller = new AbortController();
    setCapture(undefined);
    void captureSessionFile(repoPath, subject, selected, controller.signal).then(result => {
      if (!controller.signal.aborted) setCapture({ file: selected, pairs: result });
    });
    return () => controller.abort();
  }, [repoPath, subject, selected, attempt]);

  async function saveChoice(path: string, choice: string): Promise<void> {
    if (!review || busy || savingRef.current) return;
    if (review.error) {
      if (choice === 'select' && path !== review.selectedPath) {
        showReview({ ...review, selectedPath: path });
      }
      return;
    }
    ++request.current;
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      const previous = review.files.find(item => item.path === path)?.choice ?? '';
      const result = await SaveSessionChoice(sessionId, review.revision, path, choice, previous);
      if (!result.success) {
        setError(result.error || 'Could not save your choice. Try again.');
        setAttempt(n => n + 1);
        return;
      }
      showReview({ ...review, selectedPath: path, files: review.files.map(item =>
        item.path !== path || choice === 'select' ? item : { ...item, choice }) });
    } catch {
      setError('Could not confirm your choice. Reopen the review and check the file.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function finish(cancel?: 'draft' | 'restore' | 'ended'): Promise<void> {
    if (savingRef.current || (cancel ? !canCancel : blocked || outstanding > 0)) return;
    setError('');
    const decisions = review?.files.filter(item => item.conflicted).map(item => item.choice || '') ?? [];
    const result = await (cancel ? cancelSync(cancel) : finishRecovery(...decisions));
    if (!result?.success) {
      setError(result?.error || 'Check the project and reopen this review.');
      setAttempt(n => n + 1);
    } else {
      toast.success(result.message);
    }
  }

  const operation = recovery ? 'merge' : 'Sync';
  const sidebar = <div className="flex h-full min-h-0 flex-col text-sm">
    <div className="space-y-1 border-b border-shell-divider px-4 pb-4">
      <h2 className="font-semibold">{subject.title}</h2>
      <p className="break-all">On {subject.currentBranch}</p>
      <p className="break-all text-xs text-theme-secondary">From {subject.incomingBranch}</p>
      {!recovery && session.shareDestination && <p className="break-all text-xs text-theme-secondary">Share with {session.shareDestination}</p>}
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto p-2" aria-label="Changed files">
      <h3 className="px-2 py-1 text-xs font-medium text-theme-secondary">Changed files ({review?.files.length ?? 0})</h3>
      {review?.files.map(item => <button key={item.path} type="button" disabled={busy}
        ref={item === selected ? selectedRef : undefined} aria-current={item === selected || undefined}
        onClick={() => void saveChoice(item.path, 'select')} title={item.path}
        className="flex w-full items-center gap-2 rounded-md border border-transparent px-2 py-2 text-left text-xs hover:bg-theme-muted aria-[current=true]:border-current">
        <span className="min-w-0 flex-1 truncate">{item.path}</span>
        {item.conflicted && <span className={item.choice ? 'text-theme-success' : 'text-theme-error'}>
          {item.choice ? 'Choice saved' : 'Conflict'}
        </span>}
      </button>)}
    </div>
    <footer className="space-y-2 border-t border-shell-divider p-4 text-xs text-theme-secondary">
      {!review?.ended && <>
        <p role="status">{outstanding ? `${outstanding} still need a choice.` : 'Save these changes on this computer.'}</p>
        <Button className="w-full" disabled={blocked || outstanding > 0} onClick={() => void finish()}>{subject.actionLabel}</Button>
      </>}
      {review?.ended
        ? <Button className="w-full" variant="secondary" disabled={busy} onClick={() => void finish('ended')}>Close ended review</Button>
        : <Button className="w-full" variant="secondary" disabled={!canCancel} onClick={() => setConfirm(review?.draft ? 'draft' : 'restore')}>Cancel {operation}</Button>}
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
    {(review?.error || error || session.error || pairs?.some(pair => pair.error)) &&
      <div role="alert" className="flex items-center justify-between gap-2 p-3 text-sm text-theme-secondary">
        {review?.ended && review.files.length > 0 ? 'This merge has ended. Close the review to keep the project as it is.'
          : review?.error || error || session.error || 'Some comparisons could not load.'}
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => {
          setError('');
          setAttempt(n => n + 1);
        }}>Refresh review</Button>
      </div>}
    {file && !file.conflicted && <p className="border-b border-shell-divider px-4 py-2 text-sm text-theme-secondary">
      Showing incoming changes from {subject.incomingBranch}. {subject.actionLabel} keeps the version already prepared for this file.
    </p>}
    {file && review && pairs ? <ReviewFileViewer key={file.id} file={file} captured={pairs}
      onRetry={() => setAttempt(n => n + 1)}
      session={{ subject, view, choices, selectedFileId: file.id, checking: busy || session.hasResult, stale: Boolean(review.error),
        attempt, evidence: { revision: review.revision, files: [file] } }}
      onView={changeView} onChoose={(side, checked) => void saveChoice(file.path, checked ? side : '')} />
      : review && !file ? <p className="p-4 text-sm">There are no files left to review.</p>
        : !error && <LoadingState message="Loading the review…" />}
    {file?.conflicted && !review?.ended && <p className="border-t border-shell-divider p-3 text-xs text-theme-secondary">
      {session.hasResult ? 'Your choices are locked. Retry saving or cancel this review.'
        : view.rawRequired && !view.rawOpened ? 'Open the raw diff before choosing a version.'
        : file.current.state === 'absent' || file.incoming.state === 'absent'
          ? 'Choosing the deleted version removes the entire file.'
          : 'Each choice keeps the whole file. You can change it until you save.'}
    </p>}
    {confirm && <AlertDialog open onOpenChange={open => { if (!open) setConfirm(undefined); }}>
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>Cancel {operation}?</AlertDialogTitle>
          <AlertDialogDescription>{confirm === 'draft'
            ? 'Discard the choices from this Sync. Your project files and saved work will stay as they are.'
            : <>Restore {subject.currentBranch} to its state before this {operation} started.
              This removes all choices made during this review.</>}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep reviewing</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={!canCancel} onClick={() => void finish(confirm)}>Cancel {operation}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>}
  </section>;
  return renderShell(sidebar, main);
}
