/**
 * GitHubDeviceFlowModal - Reusable GitHub device flow authentication modal.
 * Can be triggered from anywhere in the app.
 */
import { memo, useState, useCallback, useEffect, useRef } from 'react';
import { Github, Check, Loader2, Copy, ExternalLink } from 'lucide-react';
import { useRepo } from '../../../context';
import { openExternalUrl } from '../../../shared/runtime/browser';
import { Button } from '../../../shared/ui';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogCancel,
} from '../../../shared/ui/alert-dialog';

const AUTH_POLL_INTERVAL = 2000;

export interface GitHubDeviceFlowModalProps {
  /** Whether the modal is open */
  open: boolean;
  /** The user code to display */
  userCode: string;
  /** The verification URL to open */
  verificationUrl: string;
  /** Called when authentication completes successfully */
  onComplete: () => void;
  /** Called when the modal open state changes */
  onOpenChange: (open: boolean) => void;
}

function GitHubDeviceFlowModal({
  open,
  userCode,
  verificationUrl,
  onComplete,
  onOpenChange,
}: GitHubDeviceFlowModalProps) {
  const { completeGitHubLogin, cancelGitHubLogin } = useRepo();
  
  const [isWaiting, setIsWaiting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancellingRef = useRef(false);

  // Copy verification code
  const handleCopyCode = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(userCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error('Failed to copy code:', err);
    }
  }, [userCode]);

  const handleOpenGitHub = useCallback(async () => {
    const didOpen = await openExternalUrl(verificationUrl);
    if (!didOpen) {
      setError('GitHub could not open. Close this window and try connecting again.');
      return;
    }
    setIsWaiting(true);
  }, [verificationUrl]);

  useEffect(() => {
    if (!isWaiting || !open) return;
    let active = true;
    const poll = async (): Promise<void> => {
      const result = await completeGitHubLogin();
      if (!active || cancellingRef.current) return;
      if (result.pending) {
        timer = window.setTimeout(() => void poll(), AUTH_POLL_INTERVAL);
        return;
      }
      setIsWaiting(false);
      if (result.success) {
        onComplete();
      } else {
        setError(result.error || 'GitHub sign-in did not finish. Close this window and try connecting again.');
      }
    };
    let timer = window.setTimeout(() => void poll(), AUTH_POLL_INTERVAL);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [isWaiting, open, completeGitHubLogin, onComplete]);

  useEffect(() => {
    if (!open) return;
    cancellingRef.current = false;
    setIsWaiting(false);
    setCopied(false);
    setError(null);
  }, [open]);

  const handleCancelFlow = useCallback(async () => {
    if (cancellingRef.current) return;
    cancellingRef.current = true;
    setIsWaiting(false);
    await cancelGitHubLogin();
    onOpenChange(false);
  }, [cancelGitHubLogin, onOpenChange]);

  const handleDialogOpenChange = useCallback((nextOpen: boolean): void => {
    if (nextOpen) {
      onOpenChange(true);
      return;
    }

    void handleCancelFlow();
  }, [handleCancelFlow, onOpenChange]);

  const handleOpenGitHubAction = useCallback((event: React.MouseEvent<HTMLButtonElement>): void => {
    event.preventDefault();
    void handleOpenGitHub();
  }, [handleOpenGitHub]);

  return (
    <AlertDialog open={open} onOpenChange={handleDialogOpenChange}>
      <AlertDialogContent className="max-w-md" aria-labelledby="connect-github" aria-describedby="connect-github-steps">
        <AlertDialogHeader>
          <AlertDialogTitle id="connect-github" className="flex items-center gap-2">
            <Github size={24} />
            Connect to GitHub
          </AlertDialogTitle>
          <div className="space-y-4 pt-2 text-sm text-theme-secondary">
            <AlertDialogDescription id="connect-github-steps">
              Copy this code and enter it on GitHub:
            </AlertDialogDescription>

            <div className="bg-theme-elevated rounded-lg p-4 border border-theme-default">
              <div className="flex items-center justify-between gap-3">
                <code className="text-2xl font-bold text-theme-primary tracking-widest">
                  {userCode}
                </code>
                <Button variant="secondary" size="sm" onClick={handleCopyCode} className="shrink-0">
                  {copied ? (
                    <>
                      <Check size={16} className="text-theme-success" />
                      <span className="ml-1 text-theme-success">Copied!</span>
                    </>
                  ) : (
                    <>
                      <Copy size={16} />
                      <span className="ml-1">Copy</span>
                    </>
                  )}
                </Button>
              </div>
            </div>

            {isWaiting && (
              <div role="status" className="border border-theme-default bg-theme-elevated rounded-lg p-3 flex items-center gap-2">
                <Loader2 className="text-theme-accent shrink-0 animate-spin" size={16} />
                <span className="text-theme-primary text-sm">Waiting for authentication...</span>
              </div>
            )}

            {error ? (
              <p role="alert" className="text-sm text-theme-error">{error}</p>
            ) : (
              <p className="text-sm">
                {isWaiting
                  ? 'This window will close automatically once you sign in.'
                  : 'Click below to open GitHub, then paste the code.'}
              </p>
            )}
          </div>
        </AlertDialogHeader>
        
        <AlertDialogFooter className="flex-col sm:flex-row gap-2">
          <AlertDialogCancel className="w-full sm:w-auto">{error ? 'Close' : 'Cancel'}</AlertDialogCancel>
          <AlertDialogAction
            variant="default"
            onClick={handleOpenGitHubAction}
            className="w-full sm:w-auto"
            disabled={isWaiting || Boolean(error)}
          >
            {isWaiting ? (
              <>
                <Loader2 className="animate-spin" size={16} />
                <span className="ml-2">Waiting...</span>
              </>
            ) : (
              <>
                <ExternalLink size={16} />
                <span className="ml-2">Open GitHub</span>
              </>
            )}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export default memo(GitHubDeviceFlowModal);
