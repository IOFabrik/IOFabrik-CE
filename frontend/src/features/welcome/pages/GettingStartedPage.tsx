import { memo, useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Circle } from 'lucide-react';
import { useLayout, useRepo } from '../../../context';
import { ICON_SIZES, VIEWS } from '../../../shared/constants';
import { Button } from '../../../shared/ui';
import { OpenFolderDialog } from '../../../../bindings/iofabrik/services/filedialogservice';
import { GetUserProfile } from '../../../../bindings/iofabrik/services/settingsservice';
import { GetCommitGraph } from '../../../../bindings/iofabrik/services/gitservice';
import { useGitHubDeviceFlow } from '../../auth/hooks/useGitHubDeviceFlow';
import GitHubDeviceFlowModal from '../../auth/components/GitHubDeviceFlowModal';
import PublishToCloudModal from '../components/PublishToCloudModal';
import NewProjectPage from './NewProjectPage';

function GettingStartedPage(): JSX.Element {
  const { setActiveView, updateOnboarding } = useLayout();
  const {
    repoPath, repoInfo, commits, openRepo, createProject, configureGitIdentity,
    gitInstalled, lfsInstalled, ghInstalled, ghAuthStatus, isCheckingGhAuth,
    installRequiredPackages, isInstallingPackages, operationInProgress,
    hasRemote, publishToGitHub, loadUserOrganizations, refreshRemotes,
  } = useRepo();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [setupOpen, setSetupOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [check, setCheck] = useState(0);
  const [verified, setVerified] = useState<{ path: string; snapshot: boolean; identity: boolean } | null>(null);
  const { deviceFlow, isStarting, startDeviceFlow, closeDeviceFlow, handleDeviceFlowOpenChange } = useGitHubDeviceFlow({ onStartError: setError });
  const disabled = busy || isInstallingPackages || !!operationInProgress;
  const current = verified?.path === repoPath ? verified : null;
  const localReady = !!current?.snapshot && !!current.identity;

  useEffect(() => {
    let cancelled = false;
    setVerified(null);
    if (!repoPath || !repoInfo?.isRepo) return;
    void Promise.all([GetUserProfile(repoPath), GetCommitGraph(repoPath, 1)]).then(([identity, history]) => {
      if (cancelled) return;
      if (history.hasError) {
        setError('Could not check saved history. Check the project folder and retry.');
        return;
      }
      setVerified({ path: repoPath, snapshot: !!history.commits?.length, identity: !!identity.name.trim() && !!identity.email.trim() });
    }).catch(() => {
      if (!cancelled) setError('Could not check project setup. Check the project folder and retry.');
    });
    return () => { cancelled = true; };
  }, [repoPath, repoInfo?.isRepo, commits[0]?.hash, check]);

  const run = useCallback(async (action: () => Promise<void>) => {
    setBusy(true);
    setError('');
    await updateOnboarding('active');
    try { await action(); }
    catch { setError('This step could not finish. Check your connection or folder access and try again.'); }
    finally { setBusy(false); setCheck(value => value + 1); }
  }, [updateOnboarding]);

  const chooseFolder = useCallback(() => void run(async () => {
    const folder = await OpenFolderDialog();
    if (folder.selected && folder.path && !await openRepo(folder.path)) setError('Could not open that folder. Check its location and permissions, then try again.');
  }), [openRepo, run]);
  const connect = useCallback(() => { updateOnboarding('active'); void startDeviceFlow(); }, [startDeviceFlow, updateOnboarding]);
  const finishSetup = useCallback(() => void run(async () => {
    const result = await createProject({ path: repoPath!, remote: { skip: true } });
    if (!result.success) setError(result.error || 'Could not save the first snapshot. Try again.');
  }), [createProject, repoPath, run]);
  const returnToChecklist = useCallback(() => { setSetupOpen(false); setCheck(value => value + 1); }, []);
  const continueWorking = useCallback(() => { updateOnboarding('active'); setActiveView(VIEWS.EXPLORER); }, [setActiveView, updateOnboarding]);
  const skip = useCallback(() => { updateOnboarding('paused'); setActiveView(VIEWS.EXPLORER); }, [setActiveView, updateOnboarding]);
  const skipGitHub = useCallback(() => { document.getElementById(repoPath ? 'onboarding-snapshot' : 'onboarding-folder')?.focus(); }, [repoPath]);
  const publish = useCallback(async (name: string, isPrivate: boolean, owner: string) => {
    await run(async () => {
      const result = await publishToGitHub(name, '', isPrivate, owner);
      if (!result.success) setError('Publishing did not finish. Your local snapshot is safe. Check the project remote and connection before retrying.');
      await refreshRemotes();
    });
  }, [publishToGitHub, refreshRemotes, run]);

  if (setupOpen) return <div className="flex flex-col min-h-0 flex-1">
    <div className="p-3"><Button variant="ghost" onClick={returnToChecklist}>Back to Getting started</Button></div>
    <NewProjectPage localOnly prefillPath={repoPath || ''} onCreated={returnToChecklist} />
  </div>;

  return <div className="flex-1 overflow-y-auto p-6">
    <div className="max-w-3xl mx-auto space-y-5">
      <div className="flex items-start justify-between gap-4">
        <div><h1 className="text-xl font-semibold">Getting started</h1><p className="mt-2 text-sm text-theme-secondary">Set up your first PLC project. You can skip this guide and return here anytime.</p></div>
        <Button variant="ghost" onClick={skip} disabled={disabled}>Skip for now</Button>
      </div>
      <p className="text-sm text-theme-secondary">Edit in Logix Designer → review changes here → Save Changes → share through GitHub. A saved snapshot stays on this device until you share it.</p>
      {error && <div role="alert" className="rounded-lg border border-red-500/30 p-3 text-sm text-red-400">{error} <Button variant="ghost" size="sm" onClick={() => { setError(''); setCheck(value => value + 1); }}>Retry check</Button></div>}
      <Step title="Supporting tools" done={gitInstalled && lfsInstalled}>
        <p>Git and Git LFS are needed to save this project. GitHub support is only needed for connecting and sharing.</p>
        <Button size="sm" variant="secondary" disabled={disabled} loading={isInstallingPackages} onClick={() => void run(async () => { await installRequiredPackages(false); })}>Check supporting tools</Button>
      </Step>
      <Step id="onboarding-folder" title="Your project folder" done={!!repoPath}>
        <p className="break-all">{repoPath || 'Choose the existing folder containing your PLC project.'}</p>
        <p>Keep editing the same files in Logix Designer. This guide does not move or copy them.</p>
        <Button size="sm" variant="secondary" disabled={disabled} onClick={chooseFolder}>{repoPath ? 'Choose another folder' : 'Choose project folder'}</Button>
      </Step>
      <Step title="Connect GitHub (optional)" done={!!ghAuthStatus?.loggedIn}>
        <p>{ghAuthStatus?.loggedIn ? `Connected as ${ghAuthStatus.username}. Connecting alone does not upload files.` : 'Connect before your first save to suggest your GitHub author details, or set up later. Local work does not require an account.'}</p>
        {!ghAuthStatus?.loggedIn && <>
          <Button size="sm" variant="secondary" disabled={disabled || isStarting || isCheckingGhAuth} loading={isStarting} onClick={ghInstalled ? connect : () => void run(async () => { await installRequiredPackages(); })}>{ghInstalled ? 'Connect GitHub' : 'Check GitHub support'}</Button>
          <Button size="sm" variant="ghost" disabled={disabled} onClick={skipGitHub}>Set up later</Button>
        </>}
      </Step>
      <Step title="Git author details" done={!!current?.identity}>
        <p>{current?.identity ? 'Your configured name and email will be reused.' : 'If details are missing, confirm your name and email before saving. Suggestions are editable and apply to this project unless you choose all projects.'}</p>
        {repoInfo?.isRepo && current && !current.identity && <Button size="sm" variant="secondary" disabled={disabled} onClick={() => void run(async () => { await configureGitIdentity(); })}>Set author details</Button>}
      </Step>
      <Step id="onboarding-snapshot" title="First saved snapshot" done={!!current?.snapshot}>
        <p>{current?.snapshot ? 'Saved history is available. No extra commit is needed to finish setup.' : 'Create Project tracks this folder and automatically saves its first snapshot using existing ignore rules. Nothing is uploaded.'}</p>
        {!current?.snapshot && <Button size="sm" disabled={disabled || !repoPath || !gitInstalled || !lfsInstalled || (!!repoInfo?.isRepo && !current)} onClick={repoInfo?.isRepo ? finishSetup : () => { updateOnboarding('active'); setSetupOpen(true); }}>{repoInfo?.isRepo ? 'Retry first snapshot' : 'Set up project'}</Button>}
      </Step>
      <Step title="Publish to GitHub (optional)" done={hasRemote}>
        <p>{hasRemote ? 'This project already has a remote. Use Sync to share saved work and get team updates.' : 'After saving locally, you can publish for backup and collaboration. You choose the owner, name, and visibility; new repositories default to private.'}</p>
        {!hasRemote && <Button size="sm" variant="secondary" disabled={disabled || !current?.snapshot || !ghAuthStatus?.loggedIn} onClick={() => setPublishOpen(true)}>Publish project</Button>}
      </Step>
      <p role="status" className="text-sm text-theme-secondary">{localReady ? 'Local setup is complete. GitHub steps can wait.' : 'Local setup is complete when author details are configured and a saved snapshot is verified.'}</p>
      <Button onClick={continueWorking} disabled={disabled || !repoPath}>Continue to project</Button>
    </div>
    <GitHubDeviceFlowModal open={deviceFlow.isOpen} userCode={deviceFlow.userCode} verificationUrl={deviceFlow.verificationUrl} onComplete={closeDeviceFlow} onOpenChange={handleDeviceFlowOpenChange} />
    <PublishToCloudModal open={publishOpen} onOpenChange={setPublishOpen} onPublishToGitHub={publish} onConnectGitHub={connect} onLoadOrganizations={loadUserOrganizations} isPublishing={busy} ghInstalled={ghInstalled} onInstallRequiredPackages={installRequiredPackages} isInstallingPackages={isInstallingPackages} ghAuthStatus={ghAuthStatus} repoPath={repoPath || undefined} />
  </div>;
}

const Step = memo(function Step({ id, title, done, children }: { id?: string; title: string; done: boolean; children: React.ReactNode }) {
  const Icon = done ? CheckCircle2 : Circle;
  return <section id={id} tabIndex={-1} aria-label={title} className="rounded-lg border border-theme-default bg-theme-surface p-4">
    <h2 className="flex items-center gap-2 text-sm font-semibold"><Icon size={ICON_SIZES.sm} aria-hidden="true" /><span>{title}</span>{done && <span className="text-xs text-theme-muted">Ready</span>}</h2>
    <div className="mt-2 space-y-2 text-sm text-theme-secondary">{children}</div>
  </section>;
});

export default memo(GettingStartedPage);
