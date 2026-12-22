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
  const { ghAuthStatus, isCheckingGhAuth, isOffline, checkGitHubAuth, cancelGitHubLogin, logoutGitHub } = useRepo();
  const account = ghAuthStatus?.loggedIn ? ghAuthStatus.username || 'GitHub' : null;
  const [error, setError] = useState('');
  const [disconnectAccount, setDisconnectAccount] = useState<string | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const cancelDisconnect = useCallback(() => setDisconnectAccount(null), []);
  const { deviceFlow, isStarting, startDeviceFlow, closeDeviceFlow, handleDeviceFlowOpenChange } =
    useGitHubDeviceFlow({ onStartError: setError });
  const close = useCallback(() => {
    // A slow connection must not hold the dialog open until the request times out.
    if (isStarting) void cancelGitHubLogin();
    onClose();
  }, [isStarting, cancelGitHubLogin, onClose]);

  // External sign-in changes invalidate prompts and failures for the previous account.
  useEffect(() => {
    if (!disconnecting && disconnectAccount && disconnectAccount !== account) setDisconnectAccount(null);
    if (account) setError('');
  }, [account, disconnectAccount, disconnecting]);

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
              await logoutGitHub();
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
    <Dialog open onOpenChange={close}>
      <DialogContent size="sm" aria-labelledby="github-title" containerClassName="pointer-events-none" className="pointer-events-auto">
        <DialogHeader>
          <DialogTitle id="github-title">GitHub</DialogTitle>
          <DialogDescription className="break-words">{status}</DialogDescription>
          {!account && error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
        </DialogHeader>
        <DialogFooter>
          <Button variant="secondary" onClick={close}>Close</Button>
          {account ? (
            <Button variant="outline" disabled={isStarting} onClick={() => setDisconnectAccount(account)}>Disconnect…</Button>
          ) : (
            <>
              {!ghAuthStatus && (
                <Button variant="outline" loading={isCheckingGhAuth} disabled={isOffline || isStarting} onClick={checkGitHubAuth}>Try again</Button>
              )}
              {/* A rejected account can fail every check. Connecting again is the way to replace it. */}
              <Button loading={isStarting} disabled={isOffline} onClick={() => { setError(''); void startDeviceFlow(); }}>
                {isStarting ? 'Connecting...' : 'Connect'}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
