import { useState } from 'react';
import { toast } from 'sonner';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle, Button } from '../../../shared/ui';
import { useIntegrationSession } from '../context/IntegrationSessionContext';

export default function SyncReviewModal(): JSX.Element | null {
  const { session, closeReview, cancelSync, continueSync, isBusy } = useIntegrationSession();
  const [error, setError] = useState('');
  if (session?.updateKind !== 'default-sync' || session.state !== 'updated') return null;
  const reconnect = session.shareDestination && session.destinationOid === '';

  async function complete(share: boolean): Promise<void> {
    setError('');
    const result = await (share ? continueSync() : cancelSync('saved'));
    if (!result?.success) {
      setError(result?.error || 'Check the project and try again. Your work is still saved locally.');
      return;
    }
    toast.success(result.message);
  }

  return <AlertDialog open onOpenChange={open => { if (!open && !isBusy) closeReview(); }}>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{reconnect ? 'Check first Sync' : 'Saved locally'}</AlertDialogTitle>
        <AlertDialogDescription>
          Your changes are saved on {session.sourceBranch}. {reconnect
            ? <>Connect to {session.shareDestination} only if it has the same save. This check won’t send any changes.</>
            : session.shareDestination
            ? <>Choose Sync to share this result with {session.shareDestination}. Close to share later, or choose Keep local to end this review without sharing.</>
            : 'The sharing destination could not be verified. Choose Keep local, then start a new Sync to check where to share this work.'}
        </AlertDialogDescription>
      </AlertDialogHeader>
      {(error || session.error) && <p role="alert" className="text-sm text-theme-error">{error || session.error}</p>}
      <AlertDialogFooter>
        <Button variant="ghost" disabled={isBusy} onClick={closeReview}>Close</Button>
        <Button variant="secondary" disabled={isBusy} onClick={() => void complete(false)}>Keep local</Button>
        {session.shareDestination && <Button disabled={isBusy} onClick={() => void complete(true)}>
          {reconnect ? 'Check and connect' : 'Sync'}
        </Button>}
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}
