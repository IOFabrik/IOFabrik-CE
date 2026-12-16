import { memo, useEffect, useRef } from 'react';
import { AlertDialog, AlertDialogAction, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '../../../shared/ui';
import SyncReviewModal from '../../integration/components/SyncReviewModal';
import { useIntegrationSession } from '../../integration';

interface ExplorerMergeModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function ExplorerMergeModal({ open, onOpenChange }: ExplorerMergeModalProps): JSX.Element | null {
  const { session } = useIntegrationSession();
  const hadSession = useRef(Boolean(session));

  useEffect(() => {
    if (open && !session && hadSession.current) onOpenChange(false);
    hadSession.current = Boolean(session);
  }, [open, session, onOpenChange]);

  if (session) return <SyncReviewModal open={open} onOpenChange={onOpenChange} />;
  if (hadSession.current) return null;

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>No active review</AlertDialogTitle>
          <AlertDialogDescription>
            Finish any pending operation in the project, then refresh it. Open Merge to review a local branch.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter><AlertDialogAction>Close</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export default memo(ExplorerMergeModal);
