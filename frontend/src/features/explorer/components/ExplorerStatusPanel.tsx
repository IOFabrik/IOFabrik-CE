/**
 * ExplorerStatusPanel - Unified status panel for explorer sidebar.
 * 
 * Consolidates: SidebarNoRepoPanel, SidebarSyncedPanel, SidebarPushPanel, SidebarMergePanel
 * into a single component with consistent visual structure.
 * 
 * Visual structure:
 * - Icon in colored circle
 * - Title
 * - Subtitle
 * - Optional action button
 */
import { memo, useState, useCallback, type CSSProperties, type ReactNode } from 'react';
import { 
  AlertTriangle, 
  CheckCircle2, 
  GitBranch,
  Merge,
  CloudUpload,
  CloudCheck,
  Cloud,
  Upload,
  Github,
  GitPullRequest,
  type LucideIcon,
} from 'lucide-react';
import { ICON_STYLES } from '../../../shared/utils/gitHelpers';
import { getFolderNameFromPath } from '../../../shared/utils/path';
import { 
  Button, 
} from '../../../shared/ui';
import PublishToCloudModal from '../../welcome/components/PublishToCloudModal';
import type { GitHubAuthStatus, GitHubOrganizationsResult } from '../../../context';

// ============================================================================
// Types
// ============================================================================

type StatusType = 'noRepo' | 'synced' | 'push' | 'ready';

interface PanelConfig {
  Icon: LucideIcon;
  iconBg: string;
  iconColor: string;
}

interface PanelLayoutProps {
  type: StatusType;
  title: string;
  subtitle: ReactNode;
  children?: ReactNode;
}

interface ExplorerStatusPanelProps {
  status: StatusType;
  folderName?: string;
  branchName?: string;
  repoPath?: string;
  ahead?: number;
  hasUpstream?: boolean;
  hasRemote?: boolean;
  totalLocalCommits?: number;
  /** Result of a real shared-update check, separate from local file readiness. */
  sharedUpdateStatus?: 'pending' | 'checking' | 'ready' | 'error' | 'offline';
  /** A Sync or Restore review, when one is active. */
  review?: { state: string; message: string; error?: string; updateKind?: string; canFinish?: boolean; canShare?: boolean };
  isSyncReviewBusy?: boolean;
  onInitialize?: () => void;
  onInstallRequiredPackages?: () => Promise<boolean>;
  onSync?: () => void;
  onConnectGitHub?: () => void;
  onPublishToGitHub?: (name: string, isPrivate: boolean, owner: string) => Promise<void>;
  onOpenCombineChanges?: () => void;
  onCreateChangeRequest?: () => void;
  /** True when the current branch may open a Change Request. */
  canCreateChangeRequest?: boolean;
  /** Reason Create Change Request is unavailable, shown on the disabled button. */
  changeRequestDisabledReason?: string;
  /** True while eligibility is still being determined. */
  isCheckingChangeRequestEligibility?: boolean;
  /** True while resolving whether a request already exists for the branch. */
  isResolvingChangeRequest?: boolean;
  onLoadOrganizations?: () => Promise<GitHubOrganizationsResult>;
  isLoading?: boolean;
  isSyncing?: boolean;
  isPublishing?: boolean;
  /** True when any mutating git operation is running anywhere in the app */
  operationInProgress?: boolean;
  ghInstalled?: boolean;
  gitInstalled?: boolean;
  lfsInstalled?: boolean;
  isInstallingPackages?: boolean;
  ghAuthStatus?: GitHubAuthStatus | null;
}

// ============================================================================
// Configuration
// ============================================================================

// Panel type configurations
const PANEL_CONFIGS: Record<StatusType, PanelConfig> = {
  noRepo: {
    Icon: AlertTriangle,
    iconBg: 'bg-yellow-500/10',
    iconColor: 'text-yellow-500',
  },
  synced: {
    Icon: CheckCircle2,
    iconBg: 'bg-green-500/10',
    iconColor: 'text-green-400',
  },
  push: {
    Icon: CloudUpload,
    iconBg: 'bg-blue-500/10',
    iconColor: 'text-blue-400',
  },
  ready: {
    Icon: CloudCheck,
    iconBg: 'bg-green-500/10',
    iconColor: 'text-green-400',
  },
};

// ============================================================================
// Components
// ============================================================================

/**
 * Base panel layout - shared visual structure for all status types
 */
function PanelLayout({ type, title, subtitle, children }: PanelLayoutProps): JSX.Element {
  const config = PANEL_CONFIGS[type];
  const { Icon, iconBg, iconColor } = config;

  return (
    <div className="p-4 text-center">
      <div className={`inline-flex items-center justify-center w-12 h-12 rounded-full ${iconBg} mb-3`}>
        <Icon style={ICON_STYLES.lg as CSSProperties} className={iconColor} />
      </div>
      <p className="text-theme-primary text-sm font-medium mb-1">{title}</p>
      <p className="text-theme-muted text-xs mb-4">{subtitle}</p>
      {children}
    </div>
  );
}

/**
 * ExplorerStatusPanel - Renders the appropriate status panel based on repo state.
 */
function ExplorerStatusPanel({
  status,
  folderName,
  branchName,
  repoPath,
  ahead = 0,
  hasUpstream = true,
  hasRemote = true,
  totalLocalCommits = 0,
  sharedUpdateStatus = 'pending',
  review,
  isSyncReviewBusy = false,
  onInitialize,
  onInstallRequiredPackages,
  onSync,
  onConnectGitHub,
  onPublishToGitHub,
  onOpenCombineChanges,
  onCreateChangeRequest,
  canCreateChangeRequest = false,
  changeRequestDisabledReason,
  isCheckingChangeRequestEligibility = false,
  isResolvingChangeRequest = false,
  onLoadOrganizations,
  isLoading = false,
  isSyncing = false,
  isPublishing = false,
  operationInProgress = false,
  ghInstalled = false,
  gitInstalled = true,
  lfsInstalled = true,
  isInstallingPackages = false,
  ghAuthStatus = null,
}: ExplorerStatusPanelProps): JSX.Element {
  const [isPublishModalOpen, setIsPublishModalOpen] = useState(false);
  const needsTrackingPackages = !gitInstalled || !lfsInstalled;
  const canShowMergeAction = Boolean(branchName);

  const trackingButtonLabel = needsTrackingPackages
    ? 'Check supporting tools'
    : 'Start Tracking';

  const handleNoRepoAction = useCallback((): void => {
    if (needsTrackingPackages) {
      void onInstallRequiredPackages?.();
      return;
    }

    onInitialize?.();
  }, [needsTrackingPackages, onInstallRequiredPackages, onInitialize]);

  const handleOpenCombineChanges = useCallback((): void => {
    onOpenCombineChanges?.();
  }, [onOpenCombineChanges]);

  const mergeAction = canShowMergeAction && (
    <Button onClick={handleOpenCombineChanges} disabled={operationInProgress || isSyncing || isSyncReviewBusy} size="sm" variant="secondary" className="w-full">
      <Merge style={ICON_STYLES.sm as CSSProperties} />
      Merge into another branch
    </Button>
  );

  let panel: JSX.Element;
  switch (status) {
    case 'noRepo':
      panel = (
        <PanelLayout
          type="noRepo"
          title="No Version Control"
          subtitle={<><span className="font-medium">{folderName}</span> is not tracked</>}
        >
          <Button 
            onClick={handleNoRepoAction}
            loading={isLoading || isInstallingPackages}
            disabled={operationInProgress}
            size="sm"
            className="w-full"
          >
            <GitBranch style={ICON_STYLES.sm as CSSProperties} />
            {isInstallingPackages ? 'Checking Tools...' : trackingButtonLabel}
          </Button>
        </PanelLayout>
      );
      break;

    case 'push': {
      const pendingCount = hasUpstream ? ahead : totalLocalCommits;
      
      // Sync handles both the first publication and later updates.
      if (hasRemote) {
        panel = (
          <PanelLayout
            type="push"
            title={`${pendingCount} snapshot${pendingCount !== 1 ? 's' : ''} pending`}
            subtitle={hasUpstream ? 'Ready to sync' : 'Branch not published'}
          >
            <Button 
              onClick={onSync} 
              loading={isSyncing} 
              disabled={operationInProgress && !isSyncing}
              size="sm"
              className="w-full"
            >
              {hasUpstream ? (
                <Cloud style={ICON_STYLES.sm as CSSProperties} />
              ) : (
                <Upload style={ICON_STYLES.sm as CSSProperties} />
              )}
              Sync
            </Button>
            {mergeAction && <div className="mt-2">{mergeAction}</div>}
          </PanelLayout>
        );
        break;
      }
      
      // Case 2: No remote + feature branch - prioritize merge flow
      if (canShowMergeAction) {
        panel = (
          <PanelLayout
            type="ready"
            title="Saved on this computer"
            subtitle={<>On <span>{branchName}</span></>}
          >
            <Button
              onClick={handleOpenCombineChanges}
              disabled={operationInProgress}
              size="sm"
              className="w-full"
            >
              <Merge style={ICON_STYLES.sm as CSSProperties} />
              I am ready to merge
            </Button>
            <p className="text-theme-muted text-xs mt-2">
              Set up GitHub and use Sync when you’re ready to share.
            </p>
          </PanelLayout>
        );
        break;
      }

      // Case 3: No remote - show simple publish guidance + modal flow (same as setup banner)
      panel = (
        <>
          <div className="p-4 text-center">
            <div className="inline-flex items-center justify-center w-12 h-12 rounded-full bg-blue-500/10 mb-3">
              <Github style={ICON_STYLES.lg as CSSProperties} className="text-blue-400" />
            </div>
            <p className="text-theme-primary text-sm font-medium mb-1">Ready to choose where to keep your work?</p>
            <p className="text-theme-muted text-xs mb-3">
              This branch has {pendingCount} snapshot{pendingCount !== 1 ? 's' : ''} saved on this computer only.
            </p>
            <Button 
              onClick={() => setIsPublishModalOpen(true)}
              disabled={operationInProgress}
              size="sm"
              variant="secondary"
              className="w-full"
            >
              <CloudUpload style={ICON_STYLES.sm as CSSProperties} />
              Set up GitHub
            </Button>
            <p className="text-theme-muted text-xs mt-2">
              Create an empty repository. Choose Sync to share your saved work.
            </p>
          </div>

          <PublishToCloudModal
            open={isPublishModalOpen}
            onOpenChange={setIsPublishModalOpen}
            onPublishToGitHub={onPublishToGitHub}
            onConnectGitHub={onConnectGitHub}
            onLoadOrganizations={onLoadOrganizations}
            isPublishing={isPublishing}
            ghInstalled={ghInstalled}
            onInstallRequiredPackages={onInstallRequiredPackages}
            isInstallingPackages={isInstallingPackages}
            ghAuthStatus={ghAuthStatus}
            repoPath={repoPath}
          />
        </>
      );
      break;
    }

    case 'ready': {
      const [title, actionLabel] = !review
        ? ['All changes saved locally', 'I am ready to merge']
        : review.updateKind === 'restore'
          ? ['Restore in progress', 'Resume restore']
          : review.state === 'updated'
            ? [review.canShare ? 'Ready to finish Sync' : 'Saved locally', 'Review saved result']
            : review.canFinish
              ? ['Ready to save locally', 'Resume Sync']
              : review.state === 'needs-decisions' && !review.error
                ? ['Some files need a decision', 'Resume Sync']
                : ['Sync needs attention', 'Review Sync'];

      const showReviewAction = Boolean(review) || canShowMergeAction;

      panel = (
        <PanelLayout
          type="ready"
          title={title}
          subtitle={review
            ? <>On <span>{branchName}</span></>
            : <>No local changes in <span>{branchName}</span></>}
        >
          {review && (
            <p className={`text-xs mb-3 text-left ${review.error ? 'text-red-400' : 'text-theme-muted'}`}>
              {review.error || review.message}
            </p>
          )}
          {showReviewAction && (
            <Button
              onClick={handleOpenCombineChanges}
              disabled={operationInProgress || isSyncReviewBusy}
              loading={isSyncReviewBusy}
              size="sm"
              variant="secondary"
              className="w-full"
            >
              <Merge style={ICON_STYLES.sm as CSSProperties} />
              {actionLabel}
            </Button>
          )}
          {onCreateChangeRequest && (
            <span
              className="mt-2 block"
              title={!canCreateChangeRequest ? changeRequestDisabledReason : undefined}
            >
              <Button
                onClick={onCreateChangeRequest}
                disabled={operationInProgress || !canCreateChangeRequest || isCheckingChangeRequestEligibility}
                loading={isResolvingChangeRequest}
                size="sm"
                className="w-full"
              >
                <GitPullRequest style={ICON_STYLES.sm as CSSProperties} />
                Create Change Request
              </Button>
            </span>
          )}
        </PanelLayout>
      );
      break;
    }

    case 'synced':
    default: {
      const displayName = repoPath ? getFolderNameFromPath(repoPath) : 'Repository';
      panel = (
        <PanelLayout
          type="synced"
          title="No local changes"
          subtitle={<>No changes in <span className="font-medium">{displayName}</span></>}
        >
          {mergeAction}
        </PanelLayout>
      );
      break;
    }
  }

  const sharedUpdateMessage = !hasRemote
    ? 'This project is stored locally.'
    : {
      pending: 'Choose Sync to check for shared updates.',
      checking: 'Checking for shared updates…',
      ready: 'Shared updates checked.',
      error: 'Shared updates could not be checked. Try Sync again.',
      offline: "You're offline. Shared updates are unavailable.",
    }[sharedUpdateStatus];

  return (
    <>
      {panel}
      {status !== 'noRepo' && (
        <p role="status" className="mx-4 mb-4 flex h-12 items-center text-xs text-theme-muted">
          {sharedUpdateMessage}
        </p>
      )}
    </>
  );
}

export default memo(ExplorerStatusPanel);
