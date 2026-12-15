import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Files } from 'lucide-react';
import { CancelLocalRecovery, FinishLocalRecovery, GetLocalRecovery, ResolveRecoveryFile } from '../../../../bindings/iofabrik/services/gitservice';
import type { LocalRecoveryReview, OperationResult } from '../../../../bindings/iofabrik/services/models';
import { useLayout, useRepo } from '../../../context';
import { ICON_SIZES } from '../../../shared/constants';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, Button } from '../../../shared/ui';
import EmptyState from '../../../shared/ui/EmptyState';
import LoadingState from '../../../shared/ui/LoadingState';
import { ReviewFileViewer } from '../../reviews/prototype/ReviewFileViewer';
import type { ReviewSession, ReviewSide, ReviewSubject, ReviewView } from '../../reviews/prototype/review-state';
import { reviewFile } from '../session-review';

const initialView: ReviewView = { comparison: 'diff', mode: 'pretty', rawOpened: false };
type Selection = { review?: LocalRecoveryReview; path?: string; view: ReviewView };
type Action = { run: () => Promise<OperationResult>; choice?: { path: string; side: ReviewSide } };

export default function LocalRecovery({ repoPath, onClose, renderShell }: {
  repoPath: string;
  onClose: () => void;
  renderShell: (sidebar: ReactNode, main: ReactNode) => ReactNode;
}): ReactNode {
  const { refreshAll, clearConflicts, operationInProgress, isSyncing } = useRepo();
  const { sidebarCollapsed, setSidebarCollapsed } = useLayout();
  const [{ review, path, view }, setSelection] = useState<Selection>({ view: initialView });
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState<LocalRecoveryReview>();
  const sequence = useRef(0);
  const writing = useRef(false);
  const selectedRef = useRef<HTMLButtonElement>(null);

  const check = useCallback(async (action?: Action) => {
    if (writing.current) return;
    const request = ++sequence.current;
    writing.current = Boolean(action);
    setChecking(true);
    setError('');
    try {
      // The write may have completed even if its reply was lost. Only a
      // fresh read can unlock another action against the current index.
      const result = action ? await action.run().catch(() => undefined) : undefined;
      if (request !== sequence.current) return;
      const next = await GetLocalRecovery(repoPath);
      if (request !== sequence.current) return;
      setConfirm(previous => previous && previous.token === next.token && previous.revision === next.revision ? previous : undefined);
      setSelection(previous => {
        const selected = next.files.find(item => item.path === previous.path);
        const nextPath = selected && !(action?.choice && selected.choice) ? selected.path
          : next.files.find(item => !item.choice)?.path ?? selected?.path ?? next.files[0]?.path;
        const same = previous.review && previous.review.token === next.token && previous.review.revision === next.revision
          && previous.path === nextPath;
        return { review: next, path: nextPath, view: same ? previous.view : initialView };
      });
      if (action && !next.ended && !next.error) {
        const choice = action.choice;
        const applied = choice && next.files.some(item => item.path === choice.path && item.choice === choice.side);
        if (!applied) setError(result?.error || 'The operation is still in progress. Review the current files before trying again.');
      }
    } catch {
      if (request !== sequence.current) return;
      setSelection({ view: initialView });
      setConfirm(undefined);
      setError('Could not check the project. Refresh the review before continuing.');
    } finally {
      if (request === sequence.current) {
        writing.current = false;
        setChecking(false);
      }
    }
  }, [repoPath]);

  useEffect(() => {
    const refresh = () => { void check(); };
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      ++sequence.current;
      writing.current = false;
      window.removeEventListener('focus', refresh);
    };
  }, [check]);

  useEffect(() => {
    if (!review?.ended) return;
    clearConflicts();
    void refreshAll();
    onClose();
  }, [review?.ended, clearConflicts, refreshAll, onClose]);

  const operation = review?.restore ? 'restore' : 'merge';
  const subject = useMemo<ReviewSubject | undefined>(() => review && ({
    id: review.token, kind: 'merge-recovery', title: review.restore ? 'Resume restore' : 'Resume merge',
    currentBranch: review.currentBranch, incomingBranch: review.incomingBranch,
    description: 'Choose a complete version for each conflict.', actionLabel: `Finish ${operation}`, readOnly: false,
  }), [review, operation]);
  const selected = review?.files.find(item => item.path === path);
  const file = useMemo(() => selected && reviewFile(selected), [selected]);
  const changeView = useCallback((update: Partial<ReviewView>) => {
    setSelection(previous => ({ ...previous, view: { ...previous.view, ...update } }));
  }, []);
  const choices: ReviewSession['choices'] = Object.create(null);
  let outstanding = 0;
  for (const item of review?.files ?? []) {
    if (item.choice === 'current' || item.choice === 'incoming') choices[item.path] = item.choice;
    else if (item.choice !== 'staged') outstanding++;
  }
  const busy = checking || Boolean(operationInProgress || isSyncing);
  const blocked = busy || !review?.token || !review.revision || Boolean(review.error || review.ended);

  const sidebar = <div className="flex h-full min-h-0 flex-col text-sm">
    {subject && <div className="max-h-[35%] shrink-0 space-y-1 overflow-y-auto border-b border-shell-divider px-4 pb-4">
      <h2 className="font-semibold">{subject.title}</h2>
      <p className="break-all">On {subject.currentBranch}</p>
      <p className="break-all text-xs text-theme-secondary">From {subject.incomingBranch}</p>
    </div>}
    <div className="min-h-0 flex-1 overflow-y-auto p-2" aria-label="Files under review">
      {review?.files.map(item => <button key={item.path} type="button" disabled={busy}
        ref={item === selected ? selectedRef : undefined} aria-current={item === selected || undefined}
        onClick={() => setSelection({ review, path: item.path, view: initialView })} title={item.path}
        aria-label={item.path + (item.choice ? ' Staged' : ' Conflict')}
        className="flex w-full items-center gap-2 rounded-md border border-transparent px-2 py-2 text-left text-xs hover:bg-theme-muted aria-[current=true]:border-current">
        <span className="min-w-0 flex-1 truncate">{item.path}</span>
        <span className={item.choice ? 'text-theme-success' : 'text-theme-error'}>{item.choice ? 'Staged' : 'Conflict'}</span>
      </button>)}
    </div>
    {review && subject && !review.ended && <footer className="shrink-0 space-y-2 border-t border-shell-divider p-3 text-xs text-theme-secondary">
      <p role="status">{outstanding ? `Files still needing a choice (${outstanding})` : 'Finish to save on this computer.'}</p>
      <Button className="h-auto w-full whitespace-normal" disabled={blocked || outstanding > 0}
        onClick={() => void check({ run: () => FinishLocalRecovery(repoPath, review.token, review.revision) })}>
        {subject.actionLabel}
      </Button>
      <Button className="h-auto w-full whitespace-normal" variant="secondary" disabled={blocked} onClick={() => setConfirm(review)}>Cancel {operation}</Button>
    </footer>}
  </div>;

  const main = <section className="flex min-h-0 min-w-0 flex-1 flex-col">
    <div className="flex flex-wrap items-center gap-3 border-b border-shell-divider px-4 py-2">
      <Button variant="ghost" size="icon" aria-label="Close review" onClick={onClose} disabled={busy}>
        <ArrowLeft size={ICON_SIZES.sm} aria-hidden="true" />
      </Button>
      <h1 className="min-w-0 flex-1 truncate font-semibold">{subject ? `${subject.title} · ${subject.currentBranch}` : 'Resume review'}</h1>
      {sidebarCollapsed && <Button variant="secondary" size="sm" onClick={() => {
        setSidebarCollapsed(false);
        requestAnimationFrame(() => selectedRef.current?.focus());
      }}><Files size={ICON_SIZES.sm} aria-hidden="true" />Show review sidebar</Button>}
    </div>
    {(review?.error || error) && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm text-theme-secondary">
      {review?.error || error}
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => void check()}>Refresh review</Button>
    </div>}
    {review && subject && file && <ReviewFileViewer key={file.id} file={file}
      session={{ subject, view, choices, selectedFileId: file.id, checking: blocked || Boolean(selected?.choice),
        stale: Boolean(review.error), attempt: sequence.current, evidence: { revision: review.revision, repoPath, files: [file] } }}
      onView={changeView} onChoose={(side, checked) => {
        if (!checked || blocked || selected?.choice) return;
        void check({ choice: { path: file.path, side },
          run: () => ResolveRecoveryFile(repoPath, review.token, review.revision, file.path, side) });
      }} />}
    {!review && checking && <LoadingState message="Checking the project…" />}
    {review && !review.error && !review.ended && !file && <EmptyState
      customMessage={`No conflicts remain. Finish the ${operation} to save on this computer.`} />}
    {file && <p className="border-t border-shell-divider p-3 text-xs text-theme-secondary">
      {selected?.choice === 'staged' ? 'The staged file differs from both versions shown. Finish to keep the staged file.'
        : selected?.choice ? 'This file is staged. You can no longer change it here.'
        : file.current.state === 'unavailable' && file.incoming.state === 'unavailable'
          ? 'Neither version can be verified. Check the local files or cancel this ' + operation + '.'
        : view.rawRequired && !view.rawOpened ? 'Open the raw diff before choosing a version.'
        : file.current.state === 'absent' || file.incoming.state === 'absent'
          ? 'Choosing the deleted version removes the whole file immediately.'
          : 'Choosing a version replaces the whole file immediately. You cannot change this choice here.'}
    </p>}
    {confirm && <AlertDialog open onOpenChange={open => { if (!open) setConfirm(undefined); }}>
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>Cancel {operation}?</AlertDialogTitle>
          <AlertDialogDescription>Return <strong className="break-all">{confirm.currentBranch}</strong> to its state before
            this {operation} started. This discards the choices and changes made during the {operation}.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep reviewing</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={blocked}
            onClick={() => void check({ run: () => CancelLocalRecovery(repoPath, confirm.token, confirm.revision) })}>
            Cancel {operation}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>}
  </section>;
  return renderShell(sidebar, main);
}
