import { useCallback, useEffect, useState } from 'react';
import { useRepo } from '../../../context';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, Button, Dialog, DialogContent,
  DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '../../../shared/ui';
import GitHubDeviceFlowModal from '../../auth/components/GitHubDeviceFlowModal';
import { useGitHubDeviceFlow } from '../../auth/hooks/useGitHubDeviceFlow';

export default function GitHubDialog({ onClose }: { onClose: () => void }): JSX.Element {
  const { ghAuthStatus, isCheckingGhAuth, isOffline, checkGitHubAuth, logoutGitHub } = useRepo();
  const account = ghAuthStatus?.loggedIn ? ghAuthStatus.username || 'GitHub' : null;
  const [error, setError] = useState<{ account: string | null; message: string } | null>(null);
  const [disconnectAccount, setDisconnectAccount] = useState<string | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const cancelDisconnect = useCallback(() => setDisconnectAccount(null), []);
  const { deviceFlow, isStarting, startDeviceFlow, closeDeviceFlow, handleDeviceFlowOpenChange } =
    useGitHubDeviceFlow({ onStartError: message => setError({ account, message }) });

  // External sign-in changes invalidate prompts and failures for the previous account.
  useEffect(() => {
    if (!disconnecting && disconnectAccount && disconnectAccount !== account) setDisconnectAccount(null);
    if (error && error.account !== account) setError(null);
  }, [account, disconnectAccount, disconnecting, error]);

  if (deviceFlow.isOpen) {
    return (
      <GitHubDeviceFlowModal
        open
        userCode={deviceFlow.userCode}
        verificationUrl={deviceFlow.verificationUrl}
        onComplete={closeDeviceFlow}
        onOpenChange={handleDeviceFlowOpenChange}
      />
    );
  }

  if (disconnecting || (account && disconnectAccount === account)) {
    return (
      <AlertDialog open onOpenChange={cancelDisconnect} closeOnEscape={!disconnecting}>
        <AlertDialogContent size="sm" aria-labelledby="disconnect-github" aria-describedby="disconnect-github-impact">
          <AlertDialogHeader>
            <AlertDialogTitle id="disconnect-github">Disconnect GitHub?</AlertDialogTitle>
            <AlertDialogDescription id="disconnect-github-impact">
              IOFabrik will disconnect {disconnectAccount} on this computer. Your local saves and history stay available.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={disconnecting}>Cancel</AlertDialogCancel>
            <AlertDialogAction loading={disconnecting} onClick={async () => {
              setDisconnecting(true);
              const result = await logoutGitHub();
              if (!result.success) setError({ account, message: result.error || 'Could not disconnect GitHub. Try again.' });
              setDisconnecting(false);
            }}>
              {disconnecting ? 'Disconnecting…' : 'Disconnect'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  }

  let status = 'Connect GitHub to share work and access remote repositories.';
  if (ghAuthStatus?.loggedIn) {
    status = ghAuthStatus.username ? `Connected as ${ghAuthStatus.username} on this computer.` : 'Connected on this computer.';
  } else if (isOffline) {
    status = 'You’re offline. Connect to the internet to sign in to GitHub.';
  } else if (!ghAuthStatus) {
    status = isCheckingGhAuth ? 'Checking GitHub connection…' : 'Could not check your GitHub connection.';
  }

  return (
    <Dialog open onOpenChange={isStarting ? undefined : onClose}>
      <DialogContent size="sm" aria-labelledby="github-title" containerClassName="pointer-events-none" className="pointer-events-auto">
        <DialogHeader>
          <DialogTitle id="github-title">GitHub</DialogTitle>
          <DialogDescription className="break-words">{status}</DialogDescription>
          {error && error.account === account && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error.message}</p>}
        </DialogHeader>
        <DialogFooter>
          <Button variant="secondary" disabled={isStarting} onClick={onClose}>Close</Button>
          {account ? (
            <Button variant="outline" disabled={isStarting} onClick={() => { setError(null); setDisconnectAccount(account); }}>Disconnect…</Button>
          ) : !ghAuthStatus ? (
            <Button loading={isCheckingGhAuth} disabled={isOffline} onClick={checkGitHubAuth}>Try again</Button>
          ) : (
            <Button loading={isStarting} disabled={isOffline} onClick={() => { setError(null); void startDeviceFlow(); }}>
              {isStarting ? 'Connecting...' : 'Connect'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
