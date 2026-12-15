/** Windows application/title bar, independent of sidebar visibility and width. */
import { memo, useCallback, useEffect, useMemo, useState, type ReactNode, type Ref } from 'react';
import { ArrowDown, ArrowUp, GitBranch, Menu, RefreshCw, Undo2 } from 'lucide-react';
import { useLayout, useRepo } from '../../context';
import { useIntegrationSession } from '../../features/integration';
import { toast } from 'sonner';
import { VIEWS } from '../../shared/constants';
import { useWindowSize } from '../../shared/hooks';
import { Button, UndoLastSaveDialog } from '../../shared/ui';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../shared/ui/dropdown-menu';
import Combobox from '../../shared/ui/combobox';
import Wordmark from '../../shared/brand/Wordmark';
import { ICON_STYLES } from '../../shared/utils/gitHelpers';
import { isWindowsDesktop } from '../../shared/runtime/window';
import RepoSwitcher from '../../features/welcome/components/RepoSwitcher';
import BranchModal from './BranchModal';
import SwitchProjectModal from './SwitchProjectModal';
import WindowControls, {
  handleWindowTitleDoubleClick,
  windowControlProps,
  windowDragStyle,
} from './WindowControls';
import Skeleton from '../../shared/ui/Skeleton';

export function TopBarFrame({ children }: { children: ReactNode }): JSX.Element {
  const isWindows = isWindowsDesktop();
  return (
    <header
      className="app-top-bar flex h-11 shrink-0 items-center gap-2 bg-theme-elevated px-2 text-sm leading-5 select-none"
      style={isWindows ? windowDragStyle : undefined}
      onDoubleClick={isWindows ? handleWindowTitleDoubleClick : undefined}
      data-testid="top-bar"
    >
      <Wordmark />
      <span aria-hidden="true" className="w-2 shrink-0" />
      {children}
      <div className="min-w-2 flex-1 self-stretch" data-testid="window-drag-space" />
      {isWindows && <div className="-mr-2 h-full"><WindowControls /></div>}
    </header>
  );
}

export function SyncAction({ onClick, description, incoming, outgoing, disabled, syncing, buttonRef }: {
  onClick: () => void;
  description: string;
  incoming: number | null;
  outgoing: number;
  disabled: boolean;
  syncing: boolean;
  buttonRef?: Ref<HTMLButtonElement>;
}): JSX.Element {
  return (
    <span
      className="inline-flex"
      tabIndex={disabled ? 0 : undefined}
      aria-label={disabled ? description : undefined}
      title={disabled ? description : undefined}
    >
      <Button
        ref={buttonRef}
        variant="secondary"
        onClick={onClick}
        disabled={disabled}
        loading={syncing}
        aria-label={syncing ? 'Syncing changes' : 'Sync Changes'}
        title={disabled ? undefined : description}
      >
        {!syncing && <RefreshCw style={ICON_STYLES.sm} />}
        <span>{syncing ? 'syncing...' : 'sync'}</span>
        {incoming !== null && incoming > 0 && (
          <span className="ml-1 inline-flex items-center gap-0.5 text-theme-muted" aria-label={`${incoming} incoming saved changes`}>
            <ArrowDown style={ICON_STYLES.xs} />
            {incoming}
          </span>
        )}
        {outgoing > 0 && (
          <span className="inline-flex items-center gap-0.5 text-theme-muted" aria-label={`${outgoing} outgoing saved changes`}>
            <ArrowUp style={ICON_STYLES.xs} />
            {outgoing}
          </span>
        )}
      </Button>
    </span>
  );
}

function TopBar(): JSX.Element {
  const {
    repoPath,
    repoInfo,
    repoStatus,
    branches,
    closeRepo,
    commits,
    undoLastCommit,
    operationInProgress,
    isLoading,
    isSyncing,
    hasRemote,
    syncRepo,
    switchBranch,
    refreshBranches,
    projectOpening,
  } = useRepo();
  const { setActiveView, setSidebarCollapsed } = useLayout();
  const { session, sync, isBusy, enabled } = useIntegrationSession();
  const { isCompactTopBar } = useWindowSize();
  const [createBranchOpen, setCreateBranchOpen] = useState(false);
  const [undoOpen, setUndoOpen] = useState(false);
  const [switchProjectOpen, setSwitchProjectOpen] = useState(false);
  const projectUnavailable = Boolean(projectOpening && !['ready', 'idle'].includes(projectOpening.status));
  useEffect(() => {
    if (projectUnavailable) {
      setCreateBranchOpen(false);
      setUndoOpen(false);
      setSwitchProjectOpen(false);
    }
  }, [projectUnavailable]);
  const isGitRepo = Boolean(repoPath && repoInfo?.isRepo && !projectUnavailable);
  const busy = operationInProgress || isLoading || isSyncing || projectUnavailable;
  const branchOptions = useMemo(
    () => [...new Set([repoInfo?.branch, ...(branches?.local || []).map(branch => branch.name)])]
      .filter((name): name is string => Boolean(name))
      .map(name => ({ value: name, label: name })),
    [repoInfo?.branch, branches?.local]
  );
  const tracking = isGitRepo && (repoStatus?.hasUpstream ?? false);
  const incoming = tracking ? (repoStatus?.behind ?? 0) : null;
  const outgoing = !isGitRepo ? 0 : tracking ? (repoStatus?.ahead ?? 0) : (repoStatus?.totalLocalCommits ?? 0);
  const syncDisabled = !isGitRepo || (!hasRemote && !session) || busy || isBusy || session?.updateKind === 'merge-recovery';
  const undoDisabled = !isGitRepo || !commits?.length || busy || Boolean(session);
  const syncDescription = session?.updateKind === 'merge-recovery' ? 'Finish or cancel the interrupted merge before syncing.'
    : session?.state === 'updated' && session.shareDestination ? `Share the saved result with ${session.shareDestination}.`
    : session ? 'Reopen this Sync review.'
    : !isGitRepo
    ? 'Open a tracked project to sync changes.'
    : !hasRemote
      ? 'Connect this project to a remote repository to sync changes.'
      : `Sync pulls shared updates and pushes saved work as needed. ${incoming === null ? 'Incoming count is unavailable until this branch tracks a remote branch.' : `${incoming} incoming saved changes, based on the last check.`} ${outgoing} outgoing saved changes. Counts describe saved snapshots, not uncommitted files.`;

  const handleSwitchProject = useCallback(async () => {
    if (operationInProgress || isSyncing) return;
    await closeRepo();
    setActiveView(VIEWS.EXPLORER);
    setSidebarCollapsed(false);
  }, [operationInProgress, isSyncing, closeRepo, setActiveView, setSidebarCollapsed]);
  const handleUndo = useCallback(async () => {
    await undoLastCommit();
  }, [undoLastCommit]);
  const handleSync = useCallback(() => {
    if (!enabled) void syncRepo();
    else void sync().then(result => { if (result?.success) toast.success(result.message); });
  }, [enabled, sync, syncRepo]);
  const handleRefreshBranches = useCallback(() => {
    void refreshBranches();
  }, [refreshBranches]);
  const handleCreateBranch = useCallback(() => {
    setCreateBranchOpen(true);
  }, []);
  const handleOpenSwitchProject = useCallback(() => {
    if (projectUnavailable) {
      void handleSwitchProject();
      return;
    }
    setSwitchProjectOpen(true);
  }, [projectUnavailable, handleSwitchProject]);
  return (
    <>
      <TopBarFrame>
        <div {...windowControlProps} className="flex min-w-0 items-center gap-1">
          <span className="shrink-0 text-sm leading-5 font-normal text-theme-secondary">Repository:</span>
          <RepoSwitcher onSwitchProjects={handleOpenSwitchProject} />
          <span className="ml-1 shrink-0 text-sm leading-5 font-normal text-theme-secondary">Branch:</span>
          {projectUnavailable ? <Skeleton className="h-8 w-44 max-w-[24vw]" /> : <Combobox
            value={isGitRepo ? repoInfo?.branch || '' : ''}
            options={branchOptions}
            label="Switch branch"
            placeholder="Search branches..."
            disabled={!isGitRepo || busy || Boolean(session)}
            icon={<GitBranch style={ICON_STYLES.sm} className="shrink-0" />}
            onSelect={switchBranch}
            onOpen={handleRefreshBranches}
            action={{ label: 'Create branch', onSelect: handleCreateBranch }}
            className="w-44 max-w-[24vw]"
          />}
        </div>
        <span
          role="separator"
          aria-orientation="vertical"
          className="mx-1 h-4 w-px shrink-0 bg-theme-muted"
        />
        <div {...windowControlProps} className="flex shrink-0 items-center gap-1">
          <SyncAction onClick={handleSync} disabled={syncDisabled} syncing={isSyncing} description={syncDescription} incoming={incoming} outgoing={outgoing} />
          {isCompactTopBar ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="secondary"
                  size="icon"
                  aria-label="Application actions"
                  title="Application actions"
                >
                  <Menu style={ICON_STYLES.sm} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem disabled={undoDisabled} onSelect={() => setUndoOpen(true)}>
                  <Undo2 style={ICON_STYLES.sm} />
                  undo
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <Button
              variant="secondary"
              aria-label="Undo Last Save"
              title="Undo Last Save"
              disabled={undoDisabled}
              onClick={() => setUndoOpen(true)}
            >
              <Undo2 style={ICON_STYLES.sm} />
              <span>undo</span>
            </Button>
          )}
        </div>
      </TopBarFrame>
      {!projectUnavailable && <>
      <BranchModal
        open={createBranchOpen}
        onOpenChange={setCreateBranchOpen}
        initialMode="create"
      />
      <UndoLastSaveDialog open={undoOpen} onOpenChange={setUndoOpen} onConfirm={handleUndo} />
      <SwitchProjectModal
        open={switchProjectOpen}
        onOpenChange={setSwitchProjectOpen}
        onConfirm={handleSwitchProject}
      />
      </>}
    </>
  );
}

export default memo(TopBar);
