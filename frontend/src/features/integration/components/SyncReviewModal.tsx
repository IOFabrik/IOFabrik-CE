import { useState } from 'react';
import { toast } from 'sonner';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle, Button } from '../../../shared/ui';
import { useIntegrationSession } from '../context/IntegrationSessionContext';

export default function SyncReviewModal(): JSX.Element | null {
  const { session, closeReview, cancelReview, continueSync, isBusy, readError, refresh } = useIntegrationSession();
  const [error, setError] = useState('');
  const [closing, setClosing] = useState(false);
  if (session?.updateKind !== 'default-sync' || session.cancelAction !== 'saved') return null;
  const reconnect = session.canShare && session.destinationOid === '';

  async function complete(action: 'share' | 'saved' | 'without-acd'): Promise<void> {
    setError('');
    setClosing(false);
    const result = await (action === 'share' ? continueSync() : cancelReview(action));
    if (!result?.success) {
      setError(result?.error || 'Check the project and try again. Your work is still saved locally.');
      return;
    }
    toast.success(result.message);
  }

  if (closing && session.unsavedAcds) return <AlertDialog open onOpenChange={open => { if (!open) setClosing(false); }}>
    <AlertDialogContent size="sm">
      <AlertDialogHeader>
        <AlertDialogTitle>Close without the new ACD?</AlertDialogTitle>
        <AlertDialogDescription>
          The merge stays saved on {session.sourceBranch}, but the project folder will not contain the new ACD of {session.unsavedAcds}.
          IOFabrik will not offer this rebuild again. To keep the new ACD, go back, fix the problem with the folder, then choose Keep local.
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <Button variant="secondary" onClick={() => setClosing(false)}>Go back</Button>
        <Button variant="destructive" disabled={isBusy || Boolean(readError)} onClick={() => void complete('without-acd')}>Close without ACD</Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;

  return <AlertDialog open onOpenChange={open => { if (!open && !isBusy) closeReview(); }}>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{reconnect ? 'Check first Sync' : 'Saved locally'}</AlertDialogTitle>
        <AlertDialogDescription>
          Your changes are saved on {session.sourceBranch}. {reconnect
            ? <>Connect to {session.shareDestination} only if it has the same save. This check won’t send any changes.</>
            : session.canShare
            ? <>Choose Sync to share this result with {session.shareDestination}. Close to share later, or choose Keep local to end this review without sharing.</>
            : 'The sharing destination could not be verified. Choose Keep local, then start a new Sync to check where to share this work.'}
        </AlertDialogDescription>
      </AlertDialogHeader>
      {(readError || error || session.error || session.unsavedAcds) && <div className="flex flex-col items-start gap-3 px-6 pb-4 text-sm">
        {readError && <p role="alert" className="text-theme-error">
          {readError} <Button size="sm" onClick={() => void refresh()}>Refresh review</Button>
        </p>}
        {!readError && (error || session.error) && <p role="alert" className="text-theme-error">{error || session.error}</p>}
        {session.unsavedAcds && <Button size="sm" variant="secondary" disabled={isBusy || Boolean(readError)}
          onClick={() => setClosing(true)}>Close without the new ACD…</Button>}
      </div>}
      <AlertDialogFooter>
        <Button variant="ghost" disabled={isBusy} onClick={closeReview}>Close</Button>
        <Button variant="secondary" disabled={isBusy || Boolean(readError)} onClick={() => void complete('saved')}>Keep local</Button>
        {session.canShare && <Button disabled={isBusy || Boolean(readError)} onClick={() => void complete('share')}>
          {reconnect ? 'Check and connect' : 'Sync'}
        </Button>}
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}
