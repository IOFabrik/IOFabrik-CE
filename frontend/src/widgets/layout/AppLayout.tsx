import { lazy, memo, Suspense, useCallback, useEffect, type ReactNode } from 'react';
import { useLayout, useRepo } from '../../context';
import { VIEWS } from '../../shared/constants';
import { Toaster, ProgressModal } from '../../shared/ui';
import RecoveryBanner from '../../shared/ui/RecoveryBanner';
import TopBar from './TopBar';
import ActivityBar from './ActivityBar';
import Sidebar, { SidebarPanel } from './Sidebar';
import MainArea, { MainPanel } from './MainArea';
import { useIntegrationSession } from '../../features/integration';
import GitHubStatusBanner from './GitHubStatusBanner';
import NonGitFolderPromptModal from './NonGitFolderPromptModal';
import AdditionalPackagesModal from './AdditionalPackagesModal';
import GitIdentityPromptModal from './GitIdentityPromptModal';
import ProjectDefaultBranchModal from './ProjectDefaultBranchModal';
import DefaultBranchSyncConfirmModal from './DefaultBranchSyncConfirmModal';
import PreviewGenerationNotification from './PreviewGenerationNotification';
import ProjectLoadingWorkspace from './ProjectLoadingWorkspace';

// Mounted only while open so the merge/conflict bundle (including the ladder
// visualizer) is fetched on demand and unrelated repo updates cannot re-render it.
const SessionConflictResolver = lazy(() => import('../../features/integration/components/SessionConflictResolver'));
const SyncReviewModal = lazy(() => import('../../features/integration/components/SyncReviewModal'));
const ExplorerMergeModal = lazy(() => import('../../features/merge/components/ExplorerMergeModal'));

export function AppShell({ topBar, notices, activityBar, sidebar, children, footer }: {
  topBar: ReactNode;
  notices?: ReactNode;
  activityBar: ReactNode;
  sidebar?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}): JSX.Element {
  return (
    <div className="h-screen w-screen flex flex-col bg-theme-elevated text-theme-primary overflow-hidden">
      {topBar}
      {notices}
      <div className="flex-1 flex overflow-hidden min-h-0 pb-2 pr-2 pt-1">
        {activityBar}
        <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden rounded-2xl bg-theme-surface" data-testid="workspace-container">
          {sidebar}
          {children}
        </div>
      </div>
      {footer}
    </div>
  );
}

/** Keep the shell mounted while project content loads or needs recovery. */
function AppLayout(): JSX.Element {
  const { progressModal, dismissSyncProgress, projectOpening, openRepo, closeRepo } = useRepo();
  const { explorerMergeModalOpen, setExplorerMergeModalOpen, activeView, setActiveView, setSidebarCollapsed, layoutReady } = useLayout();
  const { session, reviewOpen, closeReview } = useIntegrationSession();
  useEffect(() => () => closeReview(), [activeView, closeReview]);
  const projectUnavailable = Boolean(projectOpening && !['ready', 'idle'].includes(projectOpening.status));
  useEffect(() => {
    if (projectUnavailable && explorerMergeModalOpen) setExplorerMergeModalOpen(false);
  }, [projectUnavailable, explorerMergeModalOpen, setExplorerMergeModalOpen]);
  const showProjectLoading = (projectUnavailable || layoutReady === false)
    && activeView !== VIEWS.SETTINGS && activeView !== VIEWS.DEBUG;
  const retry = useCallback(() => {
    if (projectOpening?.path) void openRepo(projectOpening.path, true);
  }, [projectOpening?.path, openRepo]);
  const chooseAnother = useCallback(() => {
    void closeRepo();
    setActiveView(VIEWS.EXPLORER);
    setSidebarCollapsed(false);
  }, [closeRepo, setActiveView, setSidebarCollapsed]);

  const reviewing = reviewOpen && session && !projectUnavailable;
  const showFiles = reviewing && session.state !== 'updated' && session.state !== 'sharing';
  return (
    <AppShell
      topBar={<TopBar />}
      activityBar={<ActivityBar />}
      sidebar={showProjectLoading || showFiles ? null : <Sidebar />}
      footer={<GitHubStatusBanner />}
      notices={(
        <>
          {!projectUnavailable && <RecoveryBanner />}
          <Toaster />
          {reviewing && !showFiles && <Suspense fallback={null}><SyncReviewModal /></Suspense>}
          {/* Progress Modal for git operations */}
          <ProgressModal
            key={progressModal.operationId}
            open={progressModal.isOpen}
            operationId={progressModal.operationId || ''}
            logs={progressModal.logs}
            result={progressModal.result}
            onClose={dismissSyncProgress}
          />
          <NonGitFolderPromptModal />
          <PreviewGenerationNotification />
          <AdditionalPackagesModal />
          {!projectUnavailable && <>
            <GitIdentityPromptModal />
            <DefaultBranchSyncConfirmModal />
            <ProjectDefaultBranchModal />
          </>}
          {!projectUnavailable && explorerMergeModalOpen && (
            <Suspense fallback={null}>
              <ExplorerMergeModal
                open={explorerMergeModalOpen}
                onOpenChange={setExplorerMergeModalOpen}
              />
            </Suspense>
          )}
        </>
      )}
    >
      {showProjectLoading ? (
        <ProjectLoadingWorkspace
          key={`${projectOpening?.status}:${projectOpening?.path}`}
          error={projectOpening?.error ?? null}
          onRetry={projectOpening?.path ? retry : undefined}
          onChooseAnother={chooseAnother}
        />
      ) : showFiles && session ? (
        <Suspense fallback={null}>
          <SessionConflictResolver key={session.sessionId} session={session}
            renderShell={(sidebar, main) => <>
              <SidebarPanel title="Reviews" childScroll>{sidebar}</SidebarPanel>
              <MainPanel>{main}</MainPanel>
            </>} />
        </Suspense>
      ) : (
        <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
          <MainArea />
        </div>
      )}
    </AppShell>
  );
}

export default memo(AppLayout);
