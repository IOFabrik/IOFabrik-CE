import { lazy, memo, Suspense, useCallback, useEffect } from 'react';
import { useLayout, useRepo } from '../../context';
import { VIEWS } from '../../shared/constants';
import { Toaster, ProgressModal } from '../../shared/ui';
import RecoveryBanner from '../../shared/ui/RecoveryBanner';
import TopBar from './TopBar';
import ActivityBar from './ActivityBar';
import Sidebar from './Sidebar';
import MainArea from './MainArea';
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
const ExplorerMergeModal = lazy(() => import('../../features/merge/components/ExplorerMergeModal'));

/** Keep the shell mounted while project content loads or needs recovery. */
function AppLayout(): JSX.Element {
  const { progressModal, dismissSyncProgress, projectOpening, openRepo, closeRepo } = useRepo();
  const { explorerMergeModalOpen, setExplorerMergeModalOpen, activeView, setActiveView, setSidebarCollapsed, layoutReady } = useLayout();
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

  return (
    <div className="h-screen w-screen flex flex-col bg-theme-elevated text-theme-primary overflow-hidden">
      <TopBar />
      {!projectUnavailable && <RecoveryBanner />}
      <Toaster />
      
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
      
      <div className="flex-1 flex overflow-hidden min-h-0 pb-2 pr-2 pt-1">
        <ActivityBar />
        <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden rounded-2xl bg-theme-surface" data-testid="workspace-container">
          {showProjectLoading ? (
            <ProjectLoadingWorkspace
              key={`${projectOpening?.status}:${projectOpening?.path}`}
              error={projectOpening?.error ?? null}
              onRetry={projectOpening?.path ? retry : undefined}
              onChooseAnother={chooseAnother}
            />
          ) : <>
            <Sidebar />
            <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
              <MainArea />
            </div>
          </>}
        </div>
      </div>
      <GitHubStatusBanner />
    </div>
  );
}

export default memo(AppLayout);
