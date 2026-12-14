import { useCallback, useId, type ReactNode } from 'react';
import { Check, Loader2, RefreshCw, X } from 'lucide-react';

import { ICON_SIZES } from '../../../shared/constants';
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../../shared/ui';
import type { ReviewSubject } from './review-state';

interface ReviewSyncDialogProps {
  subject: ReviewSubject;
  hasFile: boolean;
  children: ReactNode;
  waiting: boolean;
  blockedReason?: string;
  stale?: boolean;
  error?: string;
  refreshing?: boolean;
  onRefresh?: () => void;
  complete?: boolean;
  onApply: () => void;
  onClose: () => void;
}

export function ReviewSyncDialog({
  subject, hasFile, children, waiting, blockedReason, stale, error,
  refreshing, onRefresh, complete, onApply, onClose,
}: ReviewSyncDialogProps): JSX.Element {
  const titleId = useId();
  const descriptionId = useId();
  const handleOpenChange = useCallback((open: boolean) => {
    if (!open) onClose();
  }, [onClose]);
  const showFile = hasFile && !complete;
  const description = waiting ? `Checking for changes from ${subject.incomingBranch}.`
    : showFile ? 'Review both versions and choose which file to keep.' : undefined;

  return (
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

        <div className="flex min-h-0 flex-col px-6 pb-2">
          {waiting && (
            <div role="status" className="flex items-center gap-3 rounded-md border border-theme-default px-3 py-3 text-sm text-theme-secondary">
              <Loader2 className="shrink-0 motion-safe:animate-spin" size={ICON_SIZES.sm} aria-hidden="true" />
              Checking for remote changes…
            </div>
          )}
          {complete && (
            <div role="status" className="flex items-center gap-3 rounded-md border border-theme-success bg-theme-success px-3 py-3 text-sm text-theme-success">
              <Check size={ICON_SIZES.sm} aria-hidden="true" />
              Sync fixture review complete
            </div>
          )}
          {(stale || error) && !complete && (
            <div role="status" className="mb-3 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-md border border-theme-default px-3 py-2 text-sm text-theme-secondary">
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
          <Button type="button" size="sm" variant="secondary" onClick={onClose}>{complete ? 'Close' : 'Cancel Sync'}</Button>
          {showFile && (
            <Button type="button" size="sm" onClick={onApply} disabled={Boolean(blockedReason)}>
              <RefreshCw aria-hidden="true" size={ICON_SIZES.sm} /> {subject.actionLabel}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
