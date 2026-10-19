import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Loader2, Share2, X } from 'lucide-react';
import { toast } from 'sonner';

import { ICON_SIZES } from '../../../shared/constants';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
} from '../../../shared/ui';
import { useIntegrationSession } from '../context/IntegrationSessionContext';
import SessionConflictResolver from './SessionConflictResolver';

const iconSm = { width: ICON_SIZES.sm, height: ICON_SIZES.sm };

interface SyncReviewModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function SyncReviewModal({ open, onOpenChange }: SyncReviewModalProps): JSX.Element {
  const {
    session,
    entries,
    isBusy,
    continueSync,
    finishRecovery,
    cancelSync,
  } = useIntegrationSession();
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const [actionError, setActionError] = useState('');
  const previousStateRef = useRef('');

  const state = session?.state ?? '';
  const isRecovery = session?.updateKind === 'merge-recovery';
  const operationName = isRecovery ? 'merge' : 'Sync';
  const needsDecisions = state === 'needs-decisions';
  const canShare = !isRecovery && state === 'updated';
  const canCloseReview = canShare;
  const canFinish = isRecovery && (state === 'ready' || state === 'failed');
  const canCancel = needsDecisions || state === 'failed' || (isRecovery && state === 'ready');
  const cancelLabel = canCloseReview ? 'Close review' : `Cancel ${operationName}`;

  useEffect(() => {
    if (!open) {
      previousStateRef.current = state;
      return;
    }
    if (previousStateRef.current === 'needs-decisions' && state === 'updated') {
      onOpenChange(false);
    }
    previousStateRef.current = state;
  }, [open, onOpenChange, state]);

  const handleShare = useCallback(async (): Promise<void> => {
    setActionError('');
    const result = await continueSync();
    if (result?.success) {
      toast.success(result.message);
      onOpenChange(false);
      return;
    }
    setActionError(
      result?.error
      || result?.message
      || 'Sharing could not finish. Keep this project open, then try again.',
    );
  }, [onOpenChange, continueSync]);

  const handleFinishRecovery = useCallback(async (): Promise<void> => {
    setActionError('');
    const result = await finishRecovery();
    if (result?.success) {
      toast.success(result.message);
      onOpenChange(false);
    } else {
      setActionError(result?.error || 'The merge could not be saved. Check the project and try again.');
    }
  }, [finishRecovery, onOpenChange]);

  const handleCancelSync = useCallback(async (): Promise<void> => {
    setShowCancelConfirm(false);
    setActionError('');
    const result = await cancelSync();
    if (result?.success) {
      toast.success(result.message);
      onOpenChange(false);
      return;
    }
    setActionError(
      result?.error
      || result?.message
      || (canCloseReview
        ? 'The Sync review could not close. Check local storage access and try again.'
        : `The ${operationName} wasn't cancelled. Close and reopen the project, then try again.`),
    );
  }, [cancelSync, canCloseReview, onOpenChange, operationName]);

  const title = needsDecisions
    ? 'Conflict Review'
    : canShare
      ? 'Continue Sync?'
      : isRecovery ? 'Recover interrupted merge' : 'Sync status';

  const description = needsDecisions
    ? session?.message
    : canShare
      ? 'Your work includes the shared changes. Continue Sync to share the saved result with your team.'
      : session?.error || session?.message || `This ${operationName} is no longer active. Close this window and check the project status.`;

  return (
    <>
      <AlertDialog open={open} onOpenChange={onOpenChange}>
        <AlertDialogContent
          size={needsDecisions ? '6xl' : 'md'}
          className={needsDecisions ? 'h-[min(92vh,860px)] p-0 flex flex-col overflow-hidden' : undefined}
        >
          <AlertDialogHeader className={needsDecisions ? 'border-b border-theme-default px-5 py-4' : undefined}>
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <AlertDialogTitle>{title}</AlertDialogTitle>
                  {needsDecisions && (
                    <Badge variant="warning">
                      {entries.length === 1 ? '1 file needs a decision' : `${entries.length} files need a decision`}
                    </Badge>
                  )}
                </div>
                <AlertDialogDescription className="mt-2">
                  {description}
                </AlertDialogDescription>
              </div>
              <Button variant="ghost" size="icon" onClick={() => onOpenChange(false)} aria-label="Close">
                <X style={iconSm} />
              </Button>
            </div>
            {(actionError || session?.error) && (
              <div className="mt-3 flex items-start gap-2 rounded-md border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300">
                <AlertTriangle style={iconSm} className="mt-0.5 shrink-0" />
                <span>{actionError || session?.error}</span>
              </div>
            )}
          </AlertDialogHeader>

          {needsDecisions && (
            <div className="flex-1 min-h-0 overflow-hidden px-5 py-4">
              <SessionConflictResolver />
            </div>
          )}

          <AlertDialogFooter className={needsDecisions ? 'border-t border-theme-default px-5 py-4' : undefined}>
            {(canCancel || canCloseReview) && (
              <Button variant="outline" onClick={() => setShowCancelConfirm(true)} disabled={isBusy}>
                {cancelLabel}
              </Button>
            )}
            <AlertDialogCancel disabled={isBusy}>Close</AlertDialogCancel>
            {canFinish && (
              <Button onClick={() => void handleFinishRecovery()} disabled={isBusy}>
                Finish merge
              </Button>
            )}
            {canShare && (
              <Button onClick={() => void handleShare()} disabled={isBusy}>
                {isBusy ? <Loader2 style={iconSm} className="animate-spin" /> : <Share2 style={iconSm} />}
                Continue Sync
              </Button>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={showCancelConfirm} onOpenChange={setShowCancelConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{canCloseReview ? 'Close this Sync review?' : `Cancel this ${operationName}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {canCloseReview
                ? 'Your saved work will stay on this computer. Close this review, then use Sync to get the latest updates before sharing again.'
                : <>IOFabrik will restore the project to exactly how it was before {isRecovery ? 'the merge' : 'Sync'} started.
                  Choices made in this review will be removed.</>}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep reviewing</AlertDialogCancel>
            <AlertDialogAction onClick={() => void handleCancelSync()}>
              {cancelLabel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export default memo(SyncReviewModal);
