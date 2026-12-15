import { memo } from 'react';

import { useRepo } from '../../context';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../../shared/ui';

function SyncConfirmModal(): JSX.Element | null {
  const {
    syncPrompt,
    confirmSyncPrompt,
    cancelSyncPrompt,
  } = useRepo();

  if (!syncPrompt) {
    return null;
  }

  const { branch, destination, firstPublish } = syncPrompt;
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) cancelSyncPrompt();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {firstPublish ? `Publish ${branch}?` : `Sync ${branch}?`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {firstPublish
              ? `This creates ${destination} and shares the saved history of this branch. Future Syncs will use this connection.`
              : `Sync gets updates from ${destination}, then shares your saved work there. If files conflict, you’ll review them before sharing.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={cancelSyncPrompt}>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={confirmSyncPrompt}>
            {firstPublish ? 'Publish branch' : 'Continue Sync'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export default memo(SyncConfirmModal);
