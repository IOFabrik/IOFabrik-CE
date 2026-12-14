import { useCallback, useId, useState, type ReactNode } from 'react';
import { AlertCircle, Check, Loader2, RefreshCw, X } from 'lucide-react';

import { ICON_SIZES } from '../../../shared/constants';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle, Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '../../../shared/ui';
import type { ReviewSubject } from './review-state';

export type ReviewSyncStage = 'review' | 'ready' | 'share-error';

interface ReviewSyncDialogProps {
  subject: ReviewSubject;
  hasFile: boolean;
  fileName?: string;
  children: ReactNode;
  waiting: boolean;
  blockedReason?: string;
  stale?: boolean;
  error?: string;
  refreshing?: boolean;
  onRefresh?: () => void;
  stage: ReviewSyncStage;
  onStageChange: (stage: ReviewSyncStage) => void;
  onCancel: () => void;
  onComplete: () => void;
  onClose: () => void;
}

export function ReviewSyncDialog({
  subject, hasFile, fileName, children, waiting, blockedReason, stale, error,
  refreshing, onRefresh, stage, onStageChange, onCancel, onComplete, onClose,
}: ReviewSyncDialogProps): JSX.Element {
  const titleId = useId();
  const descriptionId = useId();
  const cancelTitleId = useId();
  const cancelDescriptionId = useId();
  const [confirmCancel, setConfirmCancel] = useState(false);
  const handleOpenChange = useCallback((open: boolean) => {
    if (!open) onClose();
  }, [onClose]);
  const saved = stage !== 'review';
  const showFile = hasFile && !saved;
  const description = saved ? 'Your changes are saved on this computer. Sync to share them on GitHub.'
    : waiting ? `Checking for changes from ${subject.incomingBranch}.`
      : showFile ? 'Review both versions and choose which file to keep.' : undefined;

  function sync(): void {
    switch (stage) {
      case 'review': onStageChange('ready'); break;
      case 'ready': onStageChange('share-error'); break;
      case 'share-error': onComplete(); break;
    }
  }

  return (
    <>
      <Dialog open onOpenChange={handleOpenChange} closeOnInteractOutside={false}>
        <DialogContent
          size={showFile ? '6xl' : 'lg'}
          aria-labelledby={titleId}
          aria-describedby={description ? descriptionId : undefined}
          className="flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden bg-theme-elevated text-theme-primary"
        >
          <DialogHeader className="shrink-0 flex-row items-start justify-between gap-3">
            <div className="flex min-w-0 items-start gap-3">
              <RefreshCw aria-hidden="true" size={ICON_SIZES.sm} className="mt-1 shrink-0 text-theme-muted" />
              <div className="min-w-0 space-y-1">
                <DialogTitle id={titleId} className="break-all">Sync {subject.currentBranch}</DialogTitle>
                {description && <DialogDescription id={descriptionId}>{description}</DialogDescription>}
              </div>
            </div>
            {showFile && (
              <Button type="button" variant="ghost" size="icon" aria-label="Close Sync" onClick={onClose}>
                <X size={ICON_SIZES.sm} aria-hidden="true" />
              </Button>
            )}
          </DialogHeader>

          <div className="flex min-h-0 flex-col gap-3 px-6 pb-4">
            {waiting && !saved && (
              <div role="status" className="flex items-center gap-3 rounded-md border border-shell-divider px-3 py-3 text-sm text-theme-secondary">
                <Loader2 className="shrink-0 motion-safe:animate-spin" size={ICON_SIZES.sm} aria-hidden="true" />
                Checking for remote changes…
              </div>
            )}
            {stage === 'share-error' && (
              <div role="alert" className="flex items-start gap-3 rounded-md border border-theme-error bg-theme-removed-subtle px-3 py-3 text-sm">
                <AlertCircle size={ICON_SIZES.sm} className="mt-0.5 shrink-0 text-theme-error" aria-hidden="true" />
                <div>
                  <p className="font-semibold">Couldn’t share changes on GitHub</p>
                  <p className="mt-1 text-theme-secondary">Check your connection, then Sync to try sharing again.</p>
                </div>
              </div>
            )}
            {saved && (
              <div role="status" className="flex items-start gap-3 rounded-md border border-theme-success bg-theme-added-subtle px-3 py-3 text-sm">
                <Check size={ICON_SIZES.sm} className="mt-0.5 shrink-0 text-theme-success" aria-hidden="true" />
                <div>
                  <p className="font-semibold">Saved locally</p>
                  <p className="mt-1 text-theme-secondary">{fileName && `${fileName} is resolved. `}Your result is ready to share.</p>
                </div>
              </div>
            )}
            {(stale || error) && !saved && (
              <div role="status" className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-md border border-shell-divider px-3 py-2 text-sm text-theme-secondary">
                <span>{error || 'This review is out of date.'}</span>
                {onRefresh && (
                  <Button type="button" variant="secondary" size="sm" onClick={onRefresh} loading={refreshing}>
                    Refresh review
                  </Button>
                )}
              </div>
            )}
            {showFile && (
              <div className="flex h-[min(26rem,58dvh)] min-h-0 flex-col overflow-hidden rounded-md border border-shell-divider bg-theme-surface">
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>
              </div>
            )}
          </div>

          <DialogFooter className="shrink-0 flex-wrap items-center pt-2">
            {showFile && blockedReason && (
              <p className="mr-auto text-xs text-theme-muted" role="status">{blockedReason}</p>
            )}
            <Button type="button" size="sm" variant="secondary" onClick={saved ? onClose : () => setConfirmCancel(true)}>
              {saved ? 'Close' : 'Cancel Sync'}
            </Button>
            {(showFile || saved) && (
              <Button type="button" size="sm" onClick={sync} disabled={!saved && Boolean(blockedReason)}>
                <RefreshCw aria-hidden="true" size={ICON_SIZES.sm} /> {subject.actionLabel}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {confirmCancel && (
        <AlertDialog open onOpenChange={setConfirmCancel}>
          <AlertDialogContent aria-labelledby={cancelTitleId} aria-describedby={cancelDescriptionId}>
            <AlertDialogHeader>
              <AlertDialogTitle id={cancelTitleId}>Cancel Sync?</AlertDialogTitle>
              <AlertDialogDescription id={cancelDescriptionId}>
                Restore {subject.currentBranch} to its state before Sync started. File choices made during this Sync will be removed.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep reviewing</AlertDialogCancel>
              <AlertDialogAction onClick={onCancel}>Cancel Sync</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}
