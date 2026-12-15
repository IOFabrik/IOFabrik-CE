/**
 * RepoContext - Repository state management for Git operations.
 * 
 * Manages:
 * - Repository path, info, and status
 * - Commit history and selected commit details
 * - File diffs for working tree and commits
 * - Branch list and operations
 * - Loading states for async operations
 * - User feedback messages
 * - File selection state
 * - Automatic status polling
 */
import { 
  createContext, 
  useContext, 
  useState, 
  useCallback, 
  useMemo, 
  useEffect, 
  useRef 
} from 'react';
import { toast } from 'sonner';
import { 
  DetectRepo,
  Status,
  LocalStatus,
  GetCommitGraph,
  ShowCommit,
  DiffWorkingRaw,
  DiffCommitFileRaw,
  Branches,
  CheckBranchConflicts,
  ListMergeReviewFiles,
  DiffMergeReviewFileRaw,
  GetParentBranch,
  GetMergeState,
  GetConflictedFiles,
  GetConflictResolutionData,
  GetConflictSidesInfo,
  GetBisectState,
  GetGitVersion,
  IsGHInstalled,
  GetAuthenticatedUser,
  GetChangeRequest,
  GetChangeRequestRepository,
  ListChangeRequests,
  ListChangeRequestFiles,
  ListChangeRequestTargets,
  FindOpenChangeRequestForBranch,
  RepoList,
  ListUserOrganizations,
  IsLFSInstalled,
  GetPresetPatterns,
  GetRemotes,
  GetSettings,
  GetFeatures,
} from '../services/repo-queries';
import {
  DiscardPreview,
  CommitAll,
  CommitFiles,
  RestoreFileAtCommit,
  CheckoutBranch,
  CreateBranchAndCheckout,
  StashAndSwitchBranch,
  RenameBranch,
  DeleteBranch,
  ResetSoftHead,
  ResetHardHead,
  DiscardAll,
  DiscardFile,
  InitRepo,
  StartMergeWithOptions,
  EnsureChangeRequestSnapshotsLocal,
  ClearChangeRequestSnapshot,
  ClearChangeRequestSnapshots,
  ResolveConflictKeepOurs,
  ResolveConflictKeepTheirs,
  ResolveConflictKeepBoth,
  ResolveConflictWithDecisions,
  AbortMerge,
  CompleteMerge,
  AbortCurrentOperation,
  AbortCherryPick,
  ContinueCherryPick,
  SkipCherryPickCommit,
  AbortRevert,
  ContinueRevert,
  SkipRevertCommit,
  RevertCommit,
  AbortBisect,
  AbortAM,
  SkipAMPatch,
  CreateBranchFromDetached,
  RemoveAllStaleLocks,
  Pull,
  AuthLogin,
  AuthLoginStart,
  AuthLoginComplete,
  AuthLoginCancel,
  AuthLogout,
  RepoClone,
  RepoCreateFromLocal,
  CreateChangeRequest,
  InitializeLFS,
  TrackPattern,
  EnsurePortableToolchainIfNeeded,
  SyncWithProgress,
  GetAppSettings,
  SaveAppSettings,
  GetUserProfile,
  SetUserProfile,
  WriteRepoLocalConfig,
  StartBackgroundTasks,
  StopBackgroundTasks,
  ApplyGitignoreTemplate,
  RevealInFinder,
  OpenInTerminal,
} from '../services/repo-commands';
import { usePreviewGeneration } from '../hooks/usePreviewGeneration';
import { useProjectDefaultBranch } from '../hooks/useProjectDefaultBranch';
import { useStatusPolling } from '../polling/useStatusPolling';
import { useGitHubAuthStatus } from '../polling/useGitHubAuthStatus';
import { useAuth } from '../../auth/context/AuthContext';
import { WatchDirectory, StopWatching } from '../../../../bindings/iofabrik/services/filewatcherservice';
import { RequiresSyncConfirmation } from '../../../../bindings/iofabrik/services/integrationsessionservice';
import { ListSessions, GetSessionConflicts } from '../../../../bindings/iofabrik/services/integrationsessionservice';
import { ListDirectoryWithOptions } from '../../../../bindings/iofabrik/services/filesystemservice';
import { isVisibleSession, SESSION_NEEDS_DECISIONS } from '../../../features/integration/session-state';
import { onEvent } from '../../../shared/runtime/events';
import { CLOSE_ALL_PREVIEW_TABS_EVENT, EXPLORER_PREVIEWS_INVALIDATED_EVENT } from '../../../shared/runtime/explorer-preview-events';
import { createSyncOutput, formatSyncOutput } from '../lib/sync-output';
import { addRecentFolder } from '../../../shared/utils/recentFolders';
import { clearViewerCache } from '../../../viewers/registry/viewer-cache';
import { clearAllTabStates } from '../../../viewers/components/file/l5x';
import { acdComparisonPath } from '../../../viewers/components/diff/acd-comparison-path';

import type {
  RepoContextValue,
  ProjectOpening,
  InitialProjectData,
  RepoProviderProps,
  RepoInfo,
  RepoStatus,
  GraphCommit,
  CommitDetail,
  BranchList,
  FileDiff,
  MergeReviewFile,
  MergeReviewDiffResult,
  ConflictedFile,
  BranchConflictCheckResult,
  MergeState,
  DetectedParentBranch,
  ConflictSidesInfo,
  ProgressModalState,
  FileResolutionsMap,
  ResolutionStrategy,
  LiveMergePhase,
  MessageType,
  MergeOptions,
  StartMergeResult,
  ParentBranchResult,
  BisectState,
  GitIdentityPromptReason,
  GitIdentityPromptState,
  DefaultBranchSyncPromptState,
  GitHubAuthResult,
  GitHubDeviceFlowResult,
  GitHubRepo,
  GitHubRepoListResult,
  GitHubCloneResult,
  GitHubRepoCreateResult,
  GitHubOrganizationsResult,
  GitHubChangeRequest,
  GitHubChangeRequestFile,
  GitHubChangeRequestError,
  GitHubChangeRequestErrorCode,
  GitHubChangeRequestRepository,
  ChangeRequestSnapshot,
  ChangeRequestCreateEligibility,
  GitHubChangeRequestTargetsResult,
  GitHubFindChangeRequestResult,
  GitHubCreateChangeRequestOptions,
  GitHubCreateChangeRequestResult,
  CreateProjectOptions,
  CreateProjectResult,
} from './RepoContext.types';
import { mapConflictResolutionData, toConflictDecisionPayload } from '../../../features/conflict/types';
import type { ConflictRegionDecision } from '../../../features/conflict/types';
import type { ConflictResolutionData } from '../../../features/conflict/types';

function normalizeMergeReviewDiffResult(
  filePath: string,
  targetRef: string,
  sourceRef: string,
  result: Partial<MergeReviewDiffResult> | null | undefined,
): MergeReviewDiffResult | null {
  if (!result) {
    return null;
  }

  return {
    path: result.path ?? filePath,
    oldPath: result.oldPath,
    status: (result.status ?? 'modified') as MergeReviewDiffResult['status'],
    binary: result.binary,
    rawDiff: result.rawDiff,
    hasError: result.hasError,
    error: result.error,
    targetRef: result.targetRef ?? targetRef,
    sourceRef: result.sourceRef ?? sourceRef,
  };
}

// Polling interval for status updates (in ms)
const STATUS_POLL_INTERVAL = 30000;
const STARTUP_AUTO_PULL_DELAY_MS = 10000;
const LIVE_CONFLICT_RETRY_DELAY_MS = 150;
const CLOSED_SYNC_PROGRESS: ProgressModalState = { isOpen: false, operationId: null, logs: '' };
const EMPTY_SAVE_EXCLUSIONS: ReadonlySet<string> = new Set();

function getGitIdentityPromptMessage(reason: GitIdentityPromptReason): {
  successLocal: string;
  successGlobal: string;
  cancel: string;
} {
  switch (reason) {
    case 'initial-commit':
      return {
        successLocal: 'Name and email saved for this project. IOFabrik can make the first saved revision now.',
        successGlobal: 'Name and email saved for all projects on this device. IOFabrik can make the first saved revision now.',
        cancel: 'The first saved revision was skipped until a name and email are added.',
      };
    case 'merge-complete':
      return {
        successLocal: 'Name and email saved for this project. You can finish the merge now.',
        successGlobal: 'Name and email saved for all projects on this device. You can finish the merge now.',
        cancel: 'Merge completion was cancelled until a name and email are added.',
      };
    case 'branch-save':
      return {
        successLocal: 'Name and email saved for this project. IOFabrik can save to the new branch now.',
        successGlobal: 'Name and email saved for all projects on this device. IOFabrik can save to the new branch now.',
        cancel: 'Branch save was cancelled until a name and email are added.',
      };
    case 'save':
    default:
      return {
        successLocal: 'Name and email saved for this project. IOFabrik can save changes now.',
        successGlobal: 'Name and email saved for all projects on this device. IOFabrik can save changes now.',
        cancel: 'Save was cancelled until a name and email are added.',
      };
  }
}

// Create context with null default
const RepoContext = createContext<RepoContextValue | null>(null);

export function RepoProvider({ children }: RepoProviderProps) {
  const { userName, userEmail, isLoading: isAuthLoading } = useAuth();

  // ===== Repository State =====
  const [repoPath, setRepoPath] = useState<string | null>(null);
  const [repoInfo, setRepoInfo] = useState<RepoInfo | null>(null);
  const [repoStatus, setRepoStatus] = useState<RepoStatus | null>(null);
  const [graphCommits, setGraphCommits] = useState<GraphCommit[]>([]);
  const [historyStatus, setHistoryStatus] = useState<RepoContextValue['historyStatus']>('loading');
  const [branches, setBranches] = useState<BranchList | null>(null);
  const [projectOpening, setProjectOpening] = useState<ProjectOpening>({ status: 'restoring', path: null, error: null });
  const [initialProjectData, setInitialProjectData] = useState<InitialProjectData | null>(null);
  const [projectWatcherReady, setProjectWatcherReady] = useState(false);
  const [sharedUpdateStatus, setSharedUpdateStatus] = useState<RepoContextValue['sharedUpdateStatus']>('pending');
  
  // ===== Selection State (v2) =====
  const [selectedFileIndex, setSelectedFileIndex] = useState<number | null>(null);
  const [selectedCommit, setSelectedCommit] = useState<CommitDetail | null>(null);
  const [selectedCommitFile, setSelectedCommitFile] = useState<string | null>(null);
  const [currentDiff, setCurrentDiff] = useState<FileDiff | null>(null);

  // Settings replaces the Explorer sidebar. Keep the selection with the current working changes.
  const [excludedSavePaths, setExcludedSavePaths] = useState(EMPTY_SAVE_EXCLUSIONS);
  useEffect(() => {
    setExcludedSavePaths(EMPTY_SAVE_EXCLUSIONS);
  }, [repoPath, repoStatus?.branch, repoStatus?.hasChanges]);
  const toggleSavePath = useCallback((path: string): void => {
    setExcludedSavePaths((current) => {
      const next = new Set(current);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  }, []);
  
  // ===== Conflict State (v2 Merge Changes) =====
  const [conflictedFiles, setConflictedFiles] = useState<ConflictedFile[]>([]);
  const [selectedConflictFile, setSelectedConflictFile] = useState<string | null>(null);
  const [conflictCheckResult, setConflictCheckResult] = useState<BranchConflictCheckResult | null>(null);
  const [mergeReviewFiles, setMergeReviewFiles] = useState<MergeReviewFile[]>([]);
  const [isLoadingMergeReviewFiles, setIsLoadingMergeReviewFiles] = useState(false);
  const [isCheckingConflicts, setIsCheckingConflicts] = useState(false);
  const [detectedParentBranch, setDetectedParentBranch] = useState<DetectedParentBranch | null>(null);
  const [fileResolutions, setFileResolutions] = useState<FileResolutionsMap>({});
  const [mergeState, setMergeState] = useState<MergeState | null>(null);
  const [isResolvingConflict, setIsResolvingConflict] = useState(false);
  const [conflictSidesInfo, setConflictSidesInfo] = useState<ConflictSidesInfo | null>(null);
  const [isSquashMerge, setIsSquashMerge] = useState(true);
  
  // ===== Loading States =====
  const [isLoading, setIsLoading] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isCommitting, setIsCommitting] = useState(false);
  const [isDiffLoading, setIsDiffLoading] = useState(false);
  const [nonGitFolderPromptPath, setNonGitFolderPromptPath] = useState<string | null>(null);
  const [gitIdentityPrompt, setGitIdentityPrompt] = useState<GitIdentityPromptState | null>(null);
  const [defaultBranchSyncPrompt, setDefaultBranchSyncPrompt] = useState<DefaultBranchSyncPromptState | null>(null);

  // ===== Global Operation Lock =====
  // Prevents concurrent mutating git operations and provides UI feedback.
  const [operationInProgress, setOperationInProgress] = useState(false);
  const [ldsdkEnabled, setLDSDKEnabled] = useState(false);
  const [operationLabel, setOperationLabel] = useState<string | null>(null);
  
  // ===== Repository Settings State =====
  const [repoSettings, setRepoSettings] = useState<{
    fetchPrune: boolean;
    fetchTags: boolean;
  } | null>(null);

  // ===== Remote State =====
  const [hasRemote, setHasRemote] = useState(false);
  
  // ===== GitHub State (Phase 2) =====
  const [gitInstalled, setGitInstalled] = useState(true);
  const [lfsInstalled, setLfsInstalled] = useState(true);
  const [isInstallingPackages, setIsInstallingPackages] = useState(false);
  const [packagesInstallMessage, setPackagesInstallMessage] = useState('');
  const [packagesInstallPercent, setPackagesInstallPercent] = useState<number | null>(null);

  const {
    ghInstalled, setGhInstalled, ghVersion, ghAuthStatus, isCheckingGhAuth,
    isOffline, checkGitHubAuth, resetGitHubAuth,
  } = useGitHubAuthStatus();
  const [isStartingGitHubLogin, setIsStartingGitHubLogin] = useState(false);
  const gitHubLoginStartRef = useRef(false);
  const [ghRepos, setGhRepos] = useState<GitHubRepo[]>([]);
  const [isLoadingGhRepos, setIsLoadingGhRepos] = useState(false);
  const [changeRequestRepository, setChangeRequestRepository] = useState<GitHubChangeRequestRepository | null>(null);
  const [changeRequestViewerLogin, setChangeRequestViewerLogin] = useState('');
  const [changeRequests, setChangeRequests] = useState<GitHubChangeRequest[]>([]);
  const [omittedExternalChangeRequestCount, setOmittedExternalChangeRequestCount] = useState(0);
  const [changeRequestsMayHaveMore, setChangeRequestsMayHaveMore] = useState(false);
  const [isLoadingChangeRequests, setIsLoadingChangeRequests] = useState(false);
  const [changeRequestError, setChangeRequestError] = useState<GitHubChangeRequestError | null>(null);
  const [selectedChangeRequest, setSelectedChangeRequest] = useState<GitHubChangeRequest | null>(null);
  const [changeRequestFiles, setChangeRequestFiles] = useState<GitHubChangeRequestFile[]>([]);
  const [changeRequestTotalFiles, setChangeRequestTotalFiles] = useState(0);
  const [isChangeRequestFilesTruncated, setIsChangeRequestFilesTruncated] = useState(false);
  const [selectedChangeRequestFilePath, setSelectedChangeRequestFilePath] = useState<string | null>(null);
  const [isLoadingChangeRequestDetail, setIsLoadingChangeRequestDetail] = useState(false);
  const [changeRequestDetailError, setChangeRequestDetailError] = useState<GitHubChangeRequestError | null>(null);
  const [changeRequestSnapshot, setChangeRequestSnapshot] = useState<ChangeRequestSnapshot | null>(null);
  const [isPreparingChangeRequestSnapshot, setIsPreparingChangeRequestSnapshot] = useState(false);
  const [changeRequestSnapshotError, setChangeRequestSnapshotError] = useState<GitHubChangeRequestError | null>(null);
  const [changeRequestCreateEligibility, setChangeRequestCreateEligibility] = useState<ChangeRequestCreateEligibility>({ status: 'unknown' });
  const [isCreatingChangeRequest, setIsCreatingChangeRequest] = useState(false);
  
  // ===== Progress Modal State =====
  const [progressModal, setProgressModal] = useState<ProgressModalState>(CLOSED_SYNC_PROGRESS);
  
  // ===== Refs =====
  const operationIdCounter = useRef(0);
  const repoRefreshSession = useRef<{ path: string | null }>({ path: null });
  const statusRefreshOrder = useRef({ requested: 0, applied: 0 });
  const projectOpenRequest = useRef<{ pending: boolean; path: string | null }>({ pending: false, path: null });
  const activeRepoPath = useRef<string | null>(null);
  const repositoryLifecycle = useRef<Promise<void>>(Promise.resolve());
  const startupRestoreStarted = useRef(false);
  const startupRestoreSession = useRef(projectOpenRequest.current);
  const toolchainInitializationStarted = useRef(false);
  const projectDefaultState = useProjectDefaultBranch(repoPath, repoRefreshSession);
  const { clearProjectDefaultBranch, refreshProjectDefaultBranch } = projectDefaultState;
  const savePendingRef = useRef(false);
  const startupAutoPullDueRef = useRef(false);
  const startupAutoPullDoneRef = useRef(false);
  const startupAutoPullDeadlineRef = useRef<number>(Date.now() + STARTUP_AUTO_PULL_DELAY_MS);
  const gitIdentityPromptResolverRef = useRef<((value: boolean) => void) | null>(null);
  const defaultBranchSyncPromptResolverRef = useRef<((value: boolean) => void) | null>(null);
  const changeRequestLoadIdRef = useRef(0);
  const changeRequestDetailLoadIdRef = useRef(0);
  const changeRequestFileSelectionIdRef = useRef(0);
  const changeRequestAuthStateRef = useRef<boolean | null>(null);
  const selectedChangeRequestRef = useRef<GitHubChangeRequest | null>(null);
  selectedChangeRequestRef.current = selectedChangeRequest;

  const clearChangeRequestState = useCallback((): void => {
    changeRequestLoadIdRef.current += 1;
    changeRequestDetailLoadIdRef.current += 1;
    setChangeRequestRepository(null);
    setChangeRequestViewerLogin('');
    setChangeRequests([]);
    setOmittedExternalChangeRequestCount(0);
    setChangeRequestsMayHaveMore(false);
    setIsLoadingChangeRequests(false);
    setChangeRequestError(null);
    setSelectedChangeRequest(null);
    setChangeRequestFiles([]);
    setChangeRequestTotalFiles(0);
    setIsChangeRequestFilesTruncated(false);
    setSelectedChangeRequestFilePath(null);
    setIsLoadingChangeRequestDetail(false);
    setChangeRequestDetailError(null);
    setChangeRequestSnapshot(null);
    setIsPreparingChangeRequestSnapshot(false);
    setChangeRequestSnapshotError(null);
    setChangeRequestCreateEligibility({ status: 'unknown' });
    setIsCreatingChangeRequest(false);
  }, []);

  const isWindowsPlatform = useCallback((): boolean => {
    return navigator.userAgent.toLowerCase().includes('win');
  }, []);

  // ===== Core Handlers =====

  // Show a toast notification using sonner
  const showMessage = useCallback((type: MessageType, text: string, duration = 5000) => {
    const options = { duration };
    
    switch (type) {
      case 'success':
        toast.success(text, options);
        break;
      case 'error':
        toast.error(text, options);
        break;
      case 'info':
      default:
        toast.info(text, options);
        break;
    }
  }, []);

  const invalidateAllExplorerPreviews = useCallback(() => {
    if (!repoPath || activeRepoPath.current !== repoPath) return;
    window.dispatchEvent(new CustomEvent(EXPLORER_PREVIEWS_INVALIDATED_EVENT, { detail: { repoPath } }));
  }, [repoPath]);

  const closeAllExplorerPreviews = useCallback(() => {
    window.dispatchEvent(new CustomEvent(CLOSE_ALL_PREVIEW_TABS_EVENT));
  }, []);

  /**
   * withOperationLock — wraps a mutating git operation so that:
   *  1. If another operation is already running, shows a toast and returns early.
   *  2. Sets operationInProgress + operationLabel for the duration.
   *  3. Resets them in a finally-block regardless of success/failure.
   *
   * Usage: const result = await withOperationLock('Pushing...', async () => { ... });
   */
  const activeOperation = useRef<string | null>(null);
  const withOperationLock = useCallback(
    async <T,>(label: string, fn: () => Promise<T>, background = false): Promise<T | null> => {
      if (activeOperation.current) {
        if (!background) toast.info(`Please wait — ${activeOperation.current} is in progress`);
        return null;
      }
      activeOperation.current = label;
      try {
        const path = activeRepoPath.current;
        if (path) {
          const sessions = await ListSessions(path).catch(() => null);
          if (path !== activeRepoPath.current) return null;
          if (!sessions) {
            if (!background) toast.error('Could not check for an active review. Reopen this project and try again.');
            return null;
          }
          if (sessions.some(isVisibleSession)) {
            if (!background) toast.info('Finish or cancel the current review before changing this project.');
            return null;
          }
        }
        setOperationInProgress(true);
        setOperationLabel(label);
        return await fn();
      } finally {
        activeOperation.current = null;
        setOperationInProgress(false);
        setOperationLabel(null);
      }
    },
    [],
  );

  const invalidateExplorerPreviewsForFile = useCallback((relativePath: string) => {
    if (!relativePath || !repoPath || activeRepoPath.current !== repoPath) return;
    window.dispatchEvent(new CustomEvent(EXPLORER_PREVIEWS_INVALIDATED_EVENT, {
      detail: { repoPath, relativePath },
    }));
  }, [repoPath]);

  const pruneResolvedConflictCache = useCallback((activeConflicts: ConflictedFile[]) => {
    const activeConflictPaths = new Set(activeConflicts.map((file) => file.path));
    setFileResolutions((previous) => {
      const nextEntries = Object.entries(previous).filter(([filePath]) => !activeConflictPaths.has(filePath));
      if (nextEntries.length === Object.keys(previous).length) {
        return previous;
      }

      return Object.fromEntries(nextEntries) as FileResolutionsMap;
    });
  }, []);

  const reconcileLiveMergeState = useCallback(async (
    targetBranch: string,
    sourceBranch: string,
    options: {
      squash?: boolean;
      preserveConflictPreview?: boolean;
    } = {},
  ): Promise<{
    liveMergePhase: LiveMergePhase;
    mergeState: MergeState;
    conflictedFiles: ConflictedFile[];
  }> => {
    if (!repoPath) {
      throw new Error('No repository open');
    }

    const readLiveState = async (): Promise<{ mergeState: MergeState; conflictedFiles: ConflictedFile[] }> => {
      const [nextMergeState, nextConflictedFiles] = await Promise.all([
        GetMergeState(repoPath),
        GetConflictedFiles(repoPath),
      ]);

      return {
        mergeState: nextMergeState as MergeState,
        conflictedFiles: (nextConflictedFiles || []) as ConflictedFile[],
      };
    };

    let liveState = await readLiveState();
    const expectedConflicts = options.preserveConflictPreview && (
      Boolean(conflictCheckResult?.hasConflicts)
      || Boolean(conflictCheckResult?.conflictedFiles?.length)
      || conflictedFiles.length > 0
    );

    if (liveState.conflictedFiles.length === 0 && (liveState.mergeState.hasConflicts || expectedConflicts)) {
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, LIVE_CONFLICT_RETRY_DELAY_MS);
      });
      liveState = await readLiveState();
    }

    const confirmedConflictFree = !liveState.mergeState.hasConflicts && liveState.conflictedFiles.length === 0;
    const fallbackConflicts = options.preserveConflictPreview
      ? (((conflictCheckResult?.conflictedFiles?.length ? conflictCheckResult.conflictedFiles : conflictedFiles) || []) as ConflictedFile[])
      : conflictedFiles;
    const authoritativeConflicts = liveState.conflictedFiles.length > 0
      ? liveState.conflictedFiles
      : confirmedConflictFree
        ? []
        : fallbackConflicts;
    const liveMergePhase: LiveMergePhase = liveState.conflictedFiles.length > 0
      ? 'resolving'
      : confirmedConflictFree
        ? 'ready-to-complete'
        : 'starting';

    setMergeState(liveState.mergeState);
    setConflictedFiles(authoritativeConflicts);
    pruneResolvedConflictCache(authoritativeConflicts);
    setSelectedConflictFile((previous) => {
      if (authoritativeConflicts.length === 0) {
        return null;
      }

      return authoritativeConflicts.some((file) => file.path === previous)
        ? previous
        : authoritativeConflicts[0].path;
    });
    setConflictCheckResult((previous) => {
      const baseResult: BranchConflictCheckResult = previous ?? {
        hasConflicts: authoritativeConflicts.length > 0,
        conflictedFiles: authoritativeConflicts,
        parentBranch: targetBranch,
        targetBranch,
        sourceBranch,
        success: true,
      };

      return {
        ...baseResult,
        success: true,
        error: undefined,
        targetBranch: baseResult.targetBranch || targetBranch,
        parentBranch: baseResult.parentBranch || targetBranch,
        sourceBranch: baseResult.sourceBranch || sourceBranch,
        isSquashMerge: options.squash ?? baseResult.isSquashMerge,
        mergeStarted: true,
        hasConflicts: !confirmedConflictFree,
        conflictedFiles: authoritativeConflicts,
        alreadyUpToDate: false,
        autoCompleted: false,
        liveMergePhase,
      };
    });

    return {
      liveMergePhase,
      mergeState: liveState.mergeState,
      conflictedFiles: authoritativeConflicts,
    };
  }, [repoPath, conflictCheckResult, conflictedFiles, pruneResolvedConflictCache]);

  const refreshToolchainStatus = useCallback(async (): Promise<{ hasGit: boolean; hasGh: boolean; hasLfs: boolean }> => {
    let hasGit = false;
    let hasGh = false;
    let hasLfs = false;

    try {
      const gitVersion = await GetGitVersion();
      hasGit = !!gitVersion;
    } catch {
      hasGit = false;
    }

    try {
      hasGh = await IsGHInstalled();
    } catch {
      hasGh = false;
    }

    try {
      hasLfs = await IsLFSInstalled();
    } catch {
      hasLfs = false;
    }

    setGitInstalled(hasGit);
    setGhInstalled(hasGh);
    setLfsInstalled(hasLfs);

    return { hasGit, hasGh, hasLfs };
  }, []);

  const installRequiredPackages = useCallback(async (requireGitHub = true): Promise<boolean> => {
    setIsInstallingPackages(true);
    setPackagesInstallMessage('Checking supporting tools...');
    setPackagesInstallPercent(null);
    try {
      if (isWindowsPlatform()) await EnsurePortableToolchainIfNeeded();
      const status = await refreshToolchainStatus();
      const ready = status.hasGit && status.hasLfs && (!requireGitHub || status.hasGh);
      if (!ready) {
        showMessage('error', isWindowsPlatform()
          ? 'Required supporting tools are unavailable. Reinstall IOFabrik using the full installer, then check again.'
          : `Install Git and Git LFS${requireGitHub ? ' and GitHub CLI' : ''}, then check supporting tools again.`);
      }
      return ready;
    } catch {
      showMessage('error', 'Supporting tools could not be checked. Restart IOFabrik and try again.');
      return false;
    } finally {
      setIsInstallingPackages(false);
    }
  }, [isWindowsPlatform, refreshToolchainStatus, showMessage]);

  // Fetch repo status from Git
  const refreshStatus = useCallback(async (): Promise<void> => {
    if (!repoPath) return;
    const session = repoRefreshSession.current;
    if (session.path !== repoPath) return;
    const order = statusRefreshOrder.current;
    const request = ++order.requested;
    
    try {
      const status = await Status(repoPath);
      if (session !== repoRefreshSession.current || request < order.applied) return;
      if (status.hasError) {
        console.error('Status error:', status.error);
        return;
      }
      order.applied = request;
      setRepoStatus(status as RepoStatus);
      setExcludedSavePaths((current) => {
        if (current.size === 0) return current;

        const remaining = new Set<string>();
        for (const { path } of status.changedFiles ?? []) {
          if (current.has(path)) remaining.add(path);
        }
        return remaining.size === current.size ? current : remaining;
      });
      
      // Update repoInfo.branch if it changed
      if (status.branch && status.branch !== repoInfo?.branch) {
        setRepoInfo(prev => prev ? { ...prev, branch: status.branch } : prev);
      }
    } catch (err) {
      console.error('Failed to refresh status:', err);
    }
  }, [repoPath, repoInfo?.branch]);

  // Fetch commits with graph data
  const refreshCommits = useCallback(async (): Promise<void> => {
    if (!repoPath) return;
    const session = repoRefreshSession.current;
    if (session.path !== repoPath) return;
    setHistoryStatus(previous => previous === 'error' ? 'loading' : previous);
    
    try {
      const result = await GetCommitGraph(repoPath, 50);
      if (session !== repoRefreshSession.current) return;
      if (result.hasError) {
        setHistoryStatus('error');
        console.error('Failed to fetch graph commits:', result.error);
        return;
      }
      setGraphCommits((result.commits || []) as GraphCommit[]);
      setHistoryStatus('ready');
    } catch (err) {
      if (session !== repoRefreshSession.current) return;
      setHistoryStatus('error');
      console.error('Failed to fetch graph commits:', err);
    }
  }, [repoPath]);

  // Refresh all repository data
  const refreshFeatures = useCallback(async () => {
    try { setLDSDKEnabled((await GetFeatures()).ldsdk.enabled); }
    catch { setLDSDKEnabled(false); }
  }, []);
  useEffect(() => { void refreshFeatures(); }, [refreshFeatures, repoPath, operationInProgress]);

  const refreshAll = useCallback(async (): Promise<void> => {
    await Promise.all([refreshStatus(), refreshCommits(), refreshProjectDefaultBranch()]);
  }, [refreshStatus, refreshCommits, refreshProjectDefaultBranch]);

  const { previewNotification, dismissPreviewNotification, generatePreview } = usePreviewGeneration(repoPath, refreshAll);

  // Check if repository has remotes configured
  const refreshRemotes = useCallback(async (): Promise<boolean> => {
    if (!repoPath) {
      setHasRemote(false);
      return false;
    }
    
    const session = repoRefreshSession.current;
    try {
      const remotes = await GetRemotes(repoPath);
      if (session !== repoRefreshSession.current) return false;
      await refreshProjectDefaultBranch();
      if (session !== repoRefreshSession.current) return false;
      const hasRemoteConfigured = remotes && remotes.length > 0;
      setHasRemote(hasRemoteConfigured);
      return hasRemoteConfigured;
    } catch (err) {
      if (session !== repoRefreshSession.current) return false;
      console.error('Failed to check remotes:', err);
      setHasRemote(false);
      return false;
    }
  }, [repoPath, refreshProjectDefaultBranch]);

  // Refresh repository-level settings (protected branches, fetch options)
  const refreshRepoSettings = useCallback(async (pathOverride?: string): Promise<void> => {
    const targetPath = pathOverride || repoPath;
    if (!targetPath) return;

    const session = repoRefreshSession.current;
    try {
      const settings = await GetSettings(targetPath);
      if (session !== repoRefreshSession.current) return;
      setRepoSettings({
        fetchPrune: settings.fetchSettings?.pruneStaleBranches ?? true,
        fetchTags: settings.fetchSettings?.fetchTags ?? true,
      });
    } catch (err) {
      if (session !== repoRefreshSession.current) return;
      console.warn('Failed to load repo settings, using defaults:', err);
      setRepoSettings({
        fetchPrune: true,
        fetchTags: true,
      });
    }
  }, [repoPath]);

  // ===== Repo Operations =====

  // Clear repository-specific conflict state.
  const mergeCheckRequest = useRef(0);
  const clearConflicts = useCallback(() => {
    mergeCheckRequest.current += 1;
    setIsCheckingConflicts(false);
    setConflictedFiles([]);
    setSelectedConflictFile(null);
    setConflictCheckResult(null);
    setMergeReviewFiles([]);
    setIsLoadingMergeReviewFiles(false);
    setDetectedParentBranch(null);
    setFileResolutions({});
    setMergeState(null);
    setConflictSidesInfo(null);
  }, []);

  // Keep global watcher changes and settings writes in order without holding
  // the first local view behind background task shutdown or online discovery.
  const queueRepositoryLifecycle = useCallback((task: () => Promise<void>): void => {
    repositoryLifecycle.current = repositoryLifecycle.current.then(task).catch((err) => {
      console.error('Failed to update project lifecycle:', err);
    });
  }, []);

  const clearRepository = useCallback((): void => {
    const hadProject = activeRepoPath.current !== null;
    activeRepoPath.current = null;
    setProgressModal(CLOSED_SYNC_PROGRESS);
    clearProjectDefaultBranch();
    setRepoPath(null);
    setRepoInfo(null);
    setRepoStatus(null);
    setGraphCommits([]);
    setHistoryStatus('loading');
    setBranches(null);
    setSelectedFileIndex(null);
    setSelectedCommit(null);
    setSelectedCommitFile(null);
    setCurrentDiff(null);
    setRepoSettings(null);
    setHasRemote(false);
    clearConflicts();
    if (hadProject) closeAllExplorerPreviews();
    clearChangeRequestState();
    setInitialProjectData(null);
    setProjectWatcherReady(false);
    setIsSyncing(false);
    setSharedUpdateStatus('pending');
    gitIdentityPromptResolverRef.current?.(false);
    gitIdentityPromptResolverRef.current = null;
    setGitIdentityPrompt(null);
    defaultBranchSyncPromptResolverRef.current?.(false);
    defaultBranchSyncPromptResolverRef.current = null;
    setDefaultBranchSyncPrompt(null);

    // Clear viewer cache and L5X tab states when closing repo to free memory
    clearViewerCache();
    clearAllTabStates();
  }, [clearChangeRequestState, clearConflicts, closeAllExplorerPreviews, clearProjectDefaultBranch]);

  const stopRepository = useCallback(async (path: string | null): Promise<void> => {
    if (!path) return;
    try { await DiscardPreview(path); }
    catch (err) { console.warn('Failed to discard preview publication:', err); }
    try { await StopBackgroundTasks(path); }
    catch (err) { console.warn('Failed to stop background tasks:', err); }
    try { await StopWatching(); }
    catch (err) { console.error('Failed to stop file watcher:', err); }
  }, []);

  // Closing invalidates pending reads immediately, including startup restore.
  const closeRepo = useCallback(async (): Promise<void> => {
    const previousPath = activeRepoPath.current;
    const session = { path: null };
    projectOpenRequest.current = { pending: false, path: null };
    repoRefreshSession.current = session;
    clearRepository();
    setIsLoading(false);
    setNonGitFolderPromptPath(null);
    setProjectOpening({ status: 'idle', path: null, error: null });
    queueRepositoryLifecycle(async () => {
      await stopRepository(previousPath);
      if (session !== repoRefreshSession.current) return;
      const settings = await GetAppSettings();
      if (session === repoRefreshSession.current) await SaveAppSettings({ ...settings, lastRepoPath: '' });
    });
  }, [clearRepository, queueRepositoryLifecycle, stopRepository]);

  // One owner prepares the first local view. The optional tracking prompt is
  // used only by openFolder; explicit opens also support untracked folders.
  const openRepo = useCallback(async (path: string, reload = false, promptForTracking = false): Promise<boolean> => {
    if (!projectOpenRequest.current.pending && projectOpenRequest.current.path === path
        && path === activeRepoPath.current && repoRefreshSession.current.path === path && !reload) return true;
    const request = { pending: true, path: path as string | null };
    projectOpenRequest.current = request;
    const session = { path };
    setProjectOpening({ status: 'loading', path, error: null });
    setIsLoading(true);
    setNonGitFolderPromptPath(null);

    try {
      const info = await DetectRepo(path);
      if (request !== projectOpenRequest.current) return false;
      if (!info || info.hasError) throw new Error('Project detection failed');
      if (promptForTracking && !info.isRepo) {
        request.pending = false;
        request.path = activeRepoPath.current;
        setNonGitFolderPromptPath(path);
        setProjectOpening({ status: activeRepoPath.current ? 'ready' : 'idle', path: activeRepoPath.current, error: null });
        setIsLoading(false);
        return false;
      }

      const previousPath = activeRepoPath.current;
      // A tracking prompt can leave the current project open. Retire its
      // reads and queued watcher setup only once a replacement is accepted.
      repoRefreshSession.current = session;
      clearRepository();
      queueRepositoryLifecycle(() => stopRepository(previousPath));

      // These calls read local files/configuration. Remote discovery and
      // sharing are intentionally outside the reveal boundary.
      const [status, directory, remotes, state, sessions] = await Promise.all([
        info.isRepo ? LocalStatus(path) : Promise.resolve(null),
        ListDirectoryWithOptions(path, false),
        info.isRepo ? GetRemotes(path) : Promise.resolve([]),
        info.isRepo ? GetMergeState(path) : Promise.resolve(null),
        info.isRepo ? ListSessions(path) : Promise.resolve([]),
      ]);
      if (request !== projectOpenRequest.current) return false;
      if ((info.isRepo && (!status || status.hasError)) || !directory || directory.error) {
        throw new Error('Local project data is unavailable');
      }
      const recovery = [...sessions].reverse().find(isVisibleSession) ?? null;
      const [sessionConflicts, mergeFiles] = await Promise.all([
        recovery?.state === SESSION_NEEDS_DECISIONS ? GetSessionConflicts(recovery.sessionId) : Promise.resolve(null),
        state?.hasConflicts ? GetConflictedFiles(path) : Promise.resolve([]),
      ]);
      if (request !== projectOpenRequest.current) return false;
      if (sessionConflicts?.error) throw new Error('Local recovery data is unavailable');

      request.pending = false;
      activeRepoPath.current = path;
      setRepoPath(path);
      setRepoInfo({ ...info, branch: status?.branch || info.branch } as RepoInfo);
      setRepoStatus(status as RepoStatus | null);
      setHasRemote(remotes.length > 0);
      setMergeState(state as MergeState | null);
      setConflictedFiles((mergeFiles || []) as ConflictedFile[]);
      setInitialProjectData({ path, files: directory.entries || [], session: recovery, conflicts: sessionConflicts });
      setProjectOpening({ status: 'ready', path, error: null });
      setIsLoading(false);
      addRecentFolder(path);

      queueRepositoryLifecycle(async () => {
        if (session !== repoRefreshSession.current) return;
        try {
          const settings = await GetAppSettings();
          if (session !== repoRefreshSession.current) return;
          await SaveAppSettings({ ...settings, lastRepoPath: path });
        } catch (err) {
          console.error('Failed to save project settings:', err);
        }
        if (session !== repoRefreshSession.current) return;
        try {
          const watched = await WatchDirectory(path);
          if (session === repoRefreshSession.current && watched.success) setProjectWatcherReady(true);
        } catch (err) { console.error('Failed to start file watcher:', err); }
        if (session !== repoRefreshSession.current || !info.isRepo) return;
        await StartBackgroundTasks(path);
      });
      if (info.isRepo) {
        void refreshRepoSettings(path);
      }
      return true;
    } catch (err) {
      if (request !== projectOpenRequest.current) return false;
      request.pending = false;
      console.error('Failed to read local project:', err);
      setProjectOpening({ status: 'error', path, error: 'This project could not be loaded. Try again or choose another project.' });
      setIsLoading(false);
      return false;
    }
  }, [clearRepository, queueRepositoryLifecycle, stopRepository, refreshRepoSettings]);

  /**
   * Open folder entrypoint for user-driven folder selection.
   * If the selected folder is not initialized as a git repository, show
   * a modal prompt instead of opening it directly.
   */
  const openFolder = useCallback(async (path: string): Promise<boolean> => {
    if (operationInProgress) return false;
    return openRepo(path, false, true);
  }, [openRepo, operationInProgress]);

  const dismissNonGitFolderPrompt = useCallback((): void => {
    setNonGitFolderPromptPath(null);
  }, []);

  const resolveGitIdentityPrompt = useCallback((value: boolean): void => {
    const resolver = gitIdentityPromptResolverRef.current;
    gitIdentityPromptResolverRef.current = null;
    setGitIdentityPrompt(null);
    resolver?.(value);
  }, []);

  const promptForGitIdentityIfMissing = useCallback(async (
    path: string,
    reason: GitIdentityPromptReason,
  ): Promise<boolean> => {
    const session = repoRefreshSession.current;
    // Only configured Git values can bypass confirmation; account details are suggestions.
    const profile = await GetUserProfile(path);
    let suggestedName = (profile.name || '').trim();
    let suggestedEmail = (profile.email || '').trim();
    if (suggestedName && suggestedEmail) {
      return true;
    }

    if (ghAuthStatus?.loggedIn) {
      try {
        const result = await GetAuthenticatedUser();
        if (result.success && result.user) {
          suggestedName ||= result.user.name?.trim() || result.user.login;
          if (/^\d+$/.test(result.user.id) && /^[a-zA-Z0-9-]+$/.test(result.user.login)) {
            suggestedEmail ||= `${result.user.id}+${result.user.login}@users.noreply.github.com`;
          }
        }
      } catch {
        // A failed lookup must leave manual author entry available, including offline.
      }
    } else {
      suggestedName ||= (userName || '').trim();
      suggestedEmail ||= (userEmail || '').trim();
    }

    if (session !== repoRefreshSession.current) return false;
    gitIdentityPromptResolverRef.current?.(false);

    return new Promise<boolean>((resolve) => {
      gitIdentityPromptResolverRef.current = resolve;
      setGitIdentityPrompt({
        isOpen: true,
        repoPath: path,
        name: suggestedName,
        email: suggestedEmail,
        reason,
      });
    });
  }, [userName, userEmail, ghAuthStatus?.loggedIn]);

  const configureGitIdentity = useCallback(async (): Promise<boolean> => {
    if (!repoPath) return false;
    return promptForGitIdentityIfMissing(repoPath, 'save');
  }, [repoPath, promptForGitIdentityIfMissing]);

  const submitGitIdentityPrompt = useCallback(async (
    name: string,
    email: string,
    saveGlobally: boolean,
  ): Promise<boolean> => {
    if (!gitIdentityPrompt) {
      return false;
    }

    const trimmedName = name.trim();
    const trimmedEmail = email.trim();

    if (!trimmedName || !trimmedEmail) {
      showMessage('error', 'Name and email are required before IOFabrik can save changes.');
      return false;
    }

    const targetPath = saveGlobally ? '' : gitIdentityPrompt.repoPath;
    const result = await SetUserProfile(targetPath, { name: trimmedName, email: trimmedEmail }, saveGlobally);

    if (!result.success) {
      showMessage('error', result.error || 'Failed to save name and email');
      return false;
    }

    const messages = getGitIdentityPromptMessage(gitIdentityPrompt.reason);
    showMessage('success', saveGlobally ? messages.successGlobal : messages.successLocal);
    resolveGitIdentityPrompt(true);
    return true;
  }, [gitIdentityPrompt, resolveGitIdentityPrompt, showMessage]);

  const cancelGitIdentityPrompt = useCallback((): void => {
    if (!gitIdentityPrompt) {
      return;
    }

    const messages = getGitIdentityPromptMessage(gitIdentityPrompt.reason);
    showMessage('info', messages.cancel);
    resolveGitIdentityPrompt(false);
  }, [gitIdentityPrompt, resolveGitIdentityPrompt, showMessage]);

  const resolveDefaultBranchSyncPrompt = useCallback((value: boolean): void => {
    const resolver = defaultBranchSyncPromptResolverRef.current;
    defaultBranchSyncPromptResolverRef.current = null;
    setDefaultBranchSyncPrompt(null);
    resolver?.(value);
  }, []);

  const promptForDefaultBranchSync = useCallback((branch: string): Promise<boolean> => {
    defaultBranchSyncPromptResolverRef.current?.(false);
    return new Promise<boolean>((resolve) => {
      defaultBranchSyncPromptResolverRef.current = resolve;
      setDefaultBranchSyncPrompt({ isOpen: true, branch });
    });
  }, []);

  const confirmDefaultBranchSync = useCallback((): void => {
    resolveDefaultBranchSyncPrompt(true);
  }, [resolveDefaultBranchSyncPrompt]);

  const cancelDefaultBranchSync = useCallback((): void => {
    resolveDefaultBranchSyncPrompt(false);
  }, [resolveDefaultBranchSyncPrompt]);

  useEffect(() => () => resolveDefaultBranchSyncPrompt(false), [repoPath, resolveDefaultBranchSyncPrompt]);

  /**
   * Start tracking a folder with version control.
   * This is the main entry point for the "Start Tracking" button.
   *
   * Process:
   * 1. Initialize git in the directory
   * 2. Initialize LFS & add all known LFS attributes by default
   * 3. Add .gitignore for .env by default
   * 4. Ensure git identity is set (auto-set from Supabase login if missing)
   */

  // ===== Commit & Sync Operations =====

  // Save on the active branch.
  const commitChanges = useCallback(async (message: string, _force = false, paths?: string[]): Promise<boolean> => {
    if (paths?.length === 0) return false;
    if (!repoPath) {
      showMessage('error', 'No repository open');
      return false;
    }

    if (!message || !message.trim()) {
      showMessage('error', 'Commit message is required');
      return false;
    }

    if (savePendingRef.current) return false;
    savePendingRef.current = true;
    try {
      const request = projectOpenRequest.current;
      const session = repoRefreshSession.current;
      if (request.pending || session.path !== repoPath) return false;
      const hasIdentity = await promptForGitIdentityIfMissing(repoPath, 'save');
      if (!hasIdentity || request !== projectOpenRequest.current || session !== repoRefreshSession.current) {
        return false;
      }

      const result = await withOperationLock('Saving changes', async () => {
        if (session !== repoRefreshSession.current) return false;
        setIsCommitting(true);

        try {
          const result = await (paths ? CommitFiles(repoPath, message, paths) : CommitAll(repoPath, message));
          if (session !== repoRefreshSession.current) return false;

          if (!result.success) {
            showMessage('error', result.error || 'Failed to save changes');
            return false;
          }

          invalidateAllExplorerPreviews();

          showMessage('success', 'Changes saved successfully');
          await refreshAll();
          return session === repoRefreshSession.current;
        } catch (err) {
          const error = err as Error;
          showMessage('error', `Failed to save: ${error.message || err}`);
          return false;
        } finally {
          setIsCommitting(false);
        }
      });
      return result ?? false;
    } finally {
      savePendingRef.current = false;
    }
  }, [repoPath, showMessage, refreshAll, invalidateAllExplorerPreviews, withOperationLock, promptForGitIdentityIfMissing]);

  // Generate unique operation ID

const generateOperationId = useCallback((): string => {
    operationIdCounter.current += 1;
    return `op-${Date.now()}-${operationIdCounter.current}`;
  }, []);

  // Dismiss only the presentation of a completed Sync, never the operation.
  const dismissSyncProgress = useCallback(() => {
    setProgressModal((current) => current.result ? CLOSED_SYNC_PROGRESS : current);
  }, []);

  const runStartupAutoPull = useCallback(async (): Promise<void> => {
    if (!startupAutoPullDueRef.current || startupAutoPullDoneRef.current) return;
    if (!repoPath || !repoInfo?.isRepo || !hasRemote) return;

    const session = repoRefreshSession.current;
    if (session.path !== repoPath || projectOpening.status !== 'ready' || projectOpenRequest.current.pending) return;
    if (activeOperation.current) return;
    // A pending review consumes this startup attempt. Finishing the review
    // later must never trigger a deferred pull.
    startupAutoPullDoneRef.current = true;
    await withOperationLock('Pulling latest changes', async () => {
      if (session !== repoRefreshSession.current || session.path !== activeRepoPath.current) return false;
      setSharedUpdateStatus('checking');
      try {
        const pullResult = await Pull(repoPath);
        if (session !== repoRefreshSession.current) return false;
        if (!pullResult.success) {
          setSharedUpdateStatus('error');
          console.warn('Startup auto-pull failed:', pullResult.error || 'unknown error');
          return false;
        }
        await refreshAll();
        if (session === repoRefreshSession.current) setSharedUpdateStatus('ready');
        return true;
      } catch (err) {
        if (session === repoRefreshSession.current) setSharedUpdateStatus('error');
        console.warn('Startup auto-pull failed:', err);
        return false;
      }
    }, true);
  }, [repoPath, repoInfo?.isRepo, hasRemote, projectOpening.status, withOperationLock, refreshAll]);

  // Sync repository with progress
  const syncRepo = useCallback(async (): Promise<boolean> => {
    if (projectOpening.status !== 'ready' || projectOpenRequest.current.pending) return false;
    if (!repoPath) {
      showMessage('error', 'No repository open');
      return false;
    }
    
    const session = repoRefreshSession.current;
    if (session.path !== repoPath) return false;
    const request = projectOpenRequest.current;
    const branch = repoInfo?.branch ?? '';
    let needsConfirmation = true;
    try {
      needsConfirmation = await RequiresSyncConfirmation(repoPath);
    } catch {
      // A failed classification must not bypass confirmation.
    }
    if (request !== projectOpenRequest.current || session !== repoRefreshSession.current) return false;
    if (needsConfirmation) {
      const confirmed = await promptForDefaultBranchSync(branch || 'the current branch');
      if (!confirmed || request !== projectOpenRequest.current || session !== repoRefreshSession.current) {
        return false;
      }
    }

    const result = await withOperationLock('Syncing', async () => {
      const session = repoRefreshSession.current;
      const operationId = generateOperationId();
      setSharedUpdateStatus('checking');
      let logs = '';
      const appendOutput = createSyncOutput();
      setIsSyncing(true);
      setProgressModal({ isOpen: true, operationId, logs: '' });
      let unsubscribe = () => {};
      let syncResult: { success: boolean; outcome?: string; error?: string; output?: string };
      try {
        // Subscribe before invoking the backend, including for very fast commands.
        unsubscribe = onEvent('git-progress', (event: { data: { operationId: string; output?: string } }) => {
          if (event.data.operationId !== operationId || !event.data.output || session !== repoRefreshSession.current) return;
          logs = appendOutput(event.data.output);
          setProgressModal((current) => current.operationId === operationId && !current.result
            ? { ...current, logs }
            : current);
        });
        // Apply fetch settings from repo configuration (prune stale branches, fetch tags)
        const prune = repoSettings?.fetchPrune ?? true;
        const tags = repoSettings?.fetchTags ?? true;
        syncResult = await SyncWithProgress(repoPath, operationId, prune, tags, branch, needsConfirmation);
      } catch (err) {
        syncResult = { success: false, error: err instanceof Error ? err.message : String(err) };
      } finally {
        unsubscribe();
        setIsSyncing(false);
      }

      if (session !== repoRefreshSession.current) {
        setProgressModal((current) => current.operationId === operationId ? CLOSED_SYNC_PROGRESS : current);
        return false;
      }

      if (syncResult.outcome === 'needs-decisions') {
        setSharedUpdateStatus('ready');
        setProgressModal(CLOSED_SYNC_PROGRESS);
        await refreshAll();
        return false;
      }

      // The final snapshot covers events still in transit when the call returns.
      if (syncResult.output !== undefined) logs = formatSyncOutput(syncResult.output);
      const error = formatSyncOutput(syncResult.error ?? '');
      if (!syncResult.success && error && !logs.includes(error)) {
        logs += `${logs ? '\n' : ''}${error}`;
      }
      setProgressModal((current) => current.operationId === operationId
        ? { ...current, logs, result: { success: syncResult.success } }
        : current);
      if (!syncResult.success) setSharedUpdateStatus('error');
      showMessage(syncResult.success ? 'success' : 'error', syncResult.success
        ? 'Synced successfully'
        : 'Sync could not finish. View logs for details.');
      await refreshAll();
      if (syncResult.success && session === repoRefreshSession.current) setSharedUpdateStatus('ready');
      return syncResult.success;
    });
    return result ?? false;
  }, [repoPath, repoInfo, repoSettings, projectOpening.status, showMessage, generateOperationId, withOperationLock, refreshAll, promptForDefaultBranchSync]);

  // ===== Diff Operations =====

  // Load diff for a working tree file
  const loadWorkingDiff = useCallback(async (filePath: string): Promise<void> => {
    if (!repoPath || !filePath) {
      setCurrentDiff(null);
      return;
    }
    
    setIsDiffLoading(true);
    setSelectedCommit(null);
    setSelectedCommitFile(null);
    
    try {
      const diff = await DiffWorkingRaw(repoPath, filePath);
      setCurrentDiff(diff as FileDiff);
    } catch (err) {
      const error = err as Error;
      console.error('Failed to load diff:', err);
      setCurrentDiff({ hasError: true, error: error.message || 'Failed to load diff' } as FileDiff);
    } finally {
      setIsDiffLoading(false);
    }
  }, [repoPath]);

  // Load commit details
  const selectCommit = useCallback(async (commitHash: string): Promise<void> => {
    if (!repoPath || !commitHash) {
      setSelectedCommit(null);
      setCurrentDiff(null);
      return;
    }
    
    setIsDiffLoading(true);
    setSelectedFileIndex(null);
    setSelectedCommitFile(null);
    setCurrentDiff(null);
    
    try {
      const detail = await ShowCommit(repoPath, commitHash);
      if (detail.hasError) {
        showMessage('error', detail.error || 'Failed to load commit');
        setSelectedCommit(null);
      } else {
        setSelectedCommit(detail as CommitDetail);
      }
    } catch (err) {
      const error = err as Error;
      console.error('Failed to load commit:', err);
      showMessage('error', `Failed to load commit: ${error.message || err}`);
      setSelectedCommit(null);
    } finally {
      setIsDiffLoading(false);
    }
  }, [repoPath, showMessage]);

  // Load diff for a file within a selected commit
  const loadCommitFileDiff = useCallback(async (filePath: string): Promise<void> => {
    if (!repoPath || !selectedCommit || !filePath) {
      return;
    }
    
    setSelectedCommitFile(filePath);
    if (acdComparisonPath(filePath)) {
      setCurrentDiff(null);
      setIsDiffLoading(false);
      return;
    }
    setIsDiffLoading(true);
    
    try {
      const diff = await DiffCommitFileRaw(repoPath, selectedCommit.hash, filePath);
      setCurrentDiff(diff as FileDiff);
    } catch (err) {
      const error = err as Error;
      console.error('Failed to load commit file diff:', err);
      setCurrentDiff({ hasError: true, error: error.message || 'Failed to load diff' } as FileDiff);
    } finally {
      setIsDiffLoading(false);
    }
  }, [repoPath, selectedCommit]);

  // Clear all selections
  const clearSelection = useCallback(() => {
    setSelectedFileIndex(null);
    setSelectedCommit(null);
    setSelectedCommitFile(null);
    setCurrentDiff(null);
  }, []);

  // ===== Branch Operations =====

  // Fetch branches
  const refreshBranches = useCallback(async (): Promise<void> => {
    if (!repoPath) return;
    const session = repoRefreshSession.current;
    if (session.path !== repoPath) return;
    
    try {
      const branchList = await Branches(repoPath);
      if (session !== repoRefreshSession.current) return;
      if (!branchList.hasError) {
        setBranches(branchList as BranchList);
      }
    } catch (err) {
      console.error('Failed to fetch branches:', err);
    }
  }, [repoPath]);

  // Switch to existing branch
  const switchBranch = useCallback(async (branchName: string): Promise<boolean> => {
    if (!repoPath) {
      showMessage('error', 'No repository open');
      return false;
    }
    
    const result = await withOperationLock('Switching branch', async () => {
      try {
        const result = await CheckoutBranch(repoPath, branchName);
        
        if (!result.success) {
          showMessage('error', result.error || 'Failed to switch branch');
          return false;
        }

        invalidateAllExplorerPreviews();
        
        showMessage('success', result.message || `Switched to ${branchName}`);
        clearSelection();
        await refreshAll();
        await refreshBranches();
        return true;
      } catch (err) {
        const error = err as Error;
        showMessage('error', `Failed to switch branch: ${error.message || err}`);
        return false;
      }
    });
    return result ?? false;
  }, [repoPath, showMessage, clearSelection, refreshAll, refreshBranches, invalidateAllExplorerPreviews, withOperationLock]);

  // Create new branch and switch to it
  const createBranch = useCallback(async (branchName: string): Promise<boolean> => {
    if (!repoPath) {
      showMessage('error', 'No repository open');
      return false;
    }
    
    const result = await withOperationLock('Creating branch', async () => {
      try {
        const result = await CreateBranchAndCheckout(repoPath, branchName);
        
        if (!result.success) {
          showMessage('error', result.error || 'Failed to create branch');
          return false;
        }

        invalidateAllExplorerPreviews();
        
        showMessage('success', result.message || `Created branch ${branchName}`);
        clearSelection();
        await refreshAll();
        await refreshBranches();
        return true;
      } catch (err) {
        const error = err as Error;
        showMessage('error', `Failed to create branch: ${error.message || err}`);
        return false;
      }
    });
    return result ?? false;
  }, [repoPath, showMessage, clearSelection, refreshAll, refreshBranches, invalidateAllExplorerPreviews, withOperationLock]);

  // Rename an existing branch (local + remote when upstream exists)
  const renameBranch = useCallback(async (oldName: string, newName: string): Promise<boolean> => {
    if (!repoPath) {
      showMessage('error', 'No repository open');
      return false;
    }

    try {
      const result = await RenameBranch(repoPath, oldName, newName, true);
      if (!result.success) {
        showMessage('error', result.error || 'Failed to rename branch');
        return false;
      }

      showMessage('success', result.message || `Renamed branch '${oldName}' to '${newName}'`);
      await refreshAll();
      await refreshBranches();
      return true;
    } catch (err) {
      const error = err as Error;
      showMessage('error', `Failed to rename branch: ${error.message || err}`);
      return false;
    }
  }, [repoPath, showMessage, refreshAll, refreshBranches]);

  // Delete an existing branch (local + remote when upstream exists)
  const deleteBranch = useCallback(async (branchName: string): Promise<boolean> => {
    if (!repoPath) {
      showMessage('error', 'No repository open');
      return false;
    }

    try {
      const result = await DeleteBranch(repoPath, branchName, true);
      if (!result.success) {
        showMessage('error', result.error || 'Failed to delete branch');
        return false;
      }

      showMessage('success', result.message || `Deleted branch '${branchName}'`);
      await refreshAll();
      await refreshBranches();
      return true;
    } catch (err) {
      const error = err as Error;
      showMessage('error', `Failed to delete branch: ${error.message || err}`);
      return false;
    }
  }, [repoPath, showMessage, refreshAll, refreshBranches]);

  // Create new branch, switch to it, and commit changes
  const branchAndCommit = useCallback(async (branchName: string, message: string, paths?: string[]): Promise<boolean> => {
    if (paths?.length === 0) return false;
    if (!repoPath) {
      showMessage('error', 'No repository open');
      return false;
    }

    if (!branchName || !branchName.trim()) {
      showMessage('error', 'Branch name is required');
      return false;
    }

    if (!message || !message.trim()) {
      showMessage('error', 'Commit message is required');
      return false;
    }

    if (savePendingRef.current) return false;
    savePendingRef.current = true;
    try {
      const request = projectOpenRequest.current;
      const session = repoRefreshSession.current;
      if (request.pending || session.path !== repoPath) return false;
      const hasIdentity = await promptForGitIdentityIfMissing(repoPath, 'branch-save');
      if (!hasIdentity || request !== projectOpenRequest.current || session !== repoRefreshSession.current) {
        return false;
      }

      const result = await withOperationLock('Saving to new branch', async () => {
        if (session !== repoRefreshSession.current) return false;
        const status = await Status(repoPath);
        if (session !== repoRefreshSession.current) return false;
        if (status.hasError) {
          showMessage('error', 'The project could not be checked. Refresh the project and try again.');
          return false;
        }
        const info = await DetectRepo(repoPath);
        if (session !== repoRefreshSession.current) return false;
        const fromBranch = info.branch || '';
        if (info.hasError || !fromBranch || fromBranch === 'HEAD') {
          showMessage('error', 'Switch to a branch before branching and saving.');
          return false;
        }

        setIsCommitting(true);
        try {
          const switchResult = await StashAndSwitchBranch(repoPath, branchName.trim(), true);
          if (session !== repoRefreshSession.current) return false;

          if (!switchResult.success) {
            showMessage('error', switchResult.error || 'Failed to create branch and move changes');
            return false;
          }

          const commitResult = await (paths ? CommitFiles(repoPath, message.trim(), paths) : CommitAll(repoPath, message.trim()));
          if (session !== repoRefreshSession.current) return false;

          if (!commitResult.success) {
            showMessage('error', commitResult.error || 'Branch created but failed to save changes');
            return false;
          }

          invalidateAllExplorerPreviews();

          showMessage('success', `Created branch "${branchName}" and saved changes`);
          clearSelection();
          await refreshAll();
          if (session !== repoRefreshSession.current) return false;
          await refreshBranches();
          return session === repoRefreshSession.current;
        } catch (err) {
          const error = err as Error;
          showMessage('error', `Failed: ${error.message || err}`);
          return false;
        } finally {
          setIsCommitting(false);
        }
      });
      return result ?? false;
    } finally {
      savePendingRef.current = false;
    }
  }, [repoPath, showMessage, clearSelection, refreshAll, refreshBranches, invalidateAllExplorerPreviews, withOperationLock, promptForGitIdentityIfMissing]);

// ===== Recovery Operations =====

  // Undo last commit
  const undoLastCommit = useCallback(async (): Promise<boolean> => {
    if (!repoPath) {
      showMessage('error', 'No repository open');
      return false;
    }
    
    const result = await withOperationLock('Undoing last commit', async () => {
      try {
        const result = await ResetSoftHead(repoPath, 1, true);
        
        if (!result.success) {
          showMessage('error', result.error || 'Failed to undo last commit');
          return false;
        }

        showMessage('success', result.message || 'Undid last commit');
        clearSelection();
        await refreshAll();
        return true;
      } catch (err) {
        const error = err as Error;
        showMessage('error', `Failed to undo: ${error.message || err}`);
        return false;
      }
    });
    return result ?? false;
  }, [repoPath, showMessage, clearSelection, refreshAll, withOperationLock]);

  // Discard all changes
  const discardAllChanges = useCallback(async (): Promise<boolean> => {
    if (!repoPath) {
      showMessage('error', 'No repository open');
      return false;
    }
    
    const result = await withOperationLock('Discarding changes', async () => {
      try {
        const result = await DiscardAll(repoPath, true);
        
        if (!result.success) {
          showMessage('error', result.error || 'Failed to discard changes');
          return false;
        }

        showMessage('success', result.message || 'All changes discarded');
        clearSelection();
        await refreshAll();
        return true;
      } catch (err) {
        const error = err as Error;
        showMessage('error', `Failed to discard: ${error.message || err}`);
        return false;
      }
    });
    return result ?? false;
  }, [repoPath, showMessage, clearSelection, refreshAll, withOperationLock]);

  // Rewind to last snapshot
  const rewindToLastSnapshot = useCallback(async (): Promise<boolean> => {
    if (!repoPath) {
      showMessage('error', 'No repository open');
      return false;
    }
    
    const result = await withOperationLock('Rewinding', async () => {
      try {
        const result = await ResetHardHead(repoPath, true);
        
        if (!result.success) {
          showMessage('error', result.error || 'Failed to rewind');
          return false;
        }
        
        showMessage('success', result.message || 'Rewound to last snapshot');
        clearSelection();
        await refreshAll();
        return true;
      } catch (err) {
        const error = err as Error;
        showMessage('error', `Failed to rewind: ${error.message || err}`);
        return false;
      }
    });
    return result ?? false;
  }, [repoPath, showMessage, clearSelection, refreshAll, withOperationLock]);

  // Discard changes to a single file
  const discardFileChanges = useCallback(async (filePath: string): Promise<boolean> => {
    if (!repoPath) {
      showMessage('error', 'No repository open');
      return false;
    }
    
    const result = await withOperationLock('Discarding file changes', async () => {
      try {
        const result = await DiscardFile(repoPath, filePath, true);
        
        if (!result.success) {
          showMessage('error', result.error || 'Failed to discard file changes');
          return false;
        }

        showMessage('success', result.message || `Discarded changes to ${filePath}`);
        setSelectedFileIndex(null);
        setCurrentDiff(null);
        await refreshStatus();
        return true;
      } catch (err) {
        const error = err as Error;
        showMessage('error', `Failed to discard: ${error.message || err}`);
        return false;
      }
    });
    return result ?? false;
  }, [repoPath, showMessage, refreshStatus, withOperationLock]);

  // ===== Conflict Checking Operations =====

  const loadMergeReviewFiles = useCallback(async (
    targetBranch = '',
    sourceBranch = '',
  ): Promise<MergeReviewFile[]> => {
    if (!repoPath) {
      return [];
    }

    const target = targetBranch || conflictCheckResult?.targetBranch || conflictCheckResult?.parentBranch;
    const source = sourceBranch || conflictCheckResult?.sourceBranch || repoInfo?.branch;

    if (!target || !source) {
      setMergeReviewFiles([]);
      return [];
    }

    setIsLoadingMergeReviewFiles(true);
    const request = mergeCheckRequest.current;
    try {
      const files = await ListMergeReviewFiles(repoPath, target, source);
      if (request !== mergeCheckRequest.current) return [];
      const normalized = (files || []) as MergeReviewFile[];
      setMergeReviewFiles(normalized);
      return normalized;
    } catch (err) {
      const error = err as Error;
      console.error('Failed to load merge review files:', error.message || err);
      if (request === mergeCheckRequest.current) setMergeReviewFiles([]);
      return [];
    } finally {
      if (request === mergeCheckRequest.current) setIsLoadingMergeReviewFiles(false);
    }
  }, [repoPath, conflictCheckResult, repoInfo?.branch]);

  const loadMergeReviewFileDiff = useCallback(async (
    filePath: string,
    targetBranch = '',
    sourceBranch = '',
  ): Promise<MergeReviewDiffResult | null> => {
    if (!repoPath || !filePath) {
      return null;
    }

    const target = targetBranch || conflictCheckResult?.targetBranch || conflictCheckResult?.parentBranch;
    const source = sourceBranch || conflictCheckResult?.sourceBranch || repoInfo?.branch;

    if (!target || !source) {
      return null;
    }

    try {
      const result = await DiffMergeReviewFileRaw(repoPath, target, source, filePath);
      return normalizeMergeReviewDiffResult(
        filePath,
        target,
        source,
        result as Partial<MergeReviewDiffResult> | null,
      );
    } catch (err) {
      const error = err as Error;
      console.error('Failed to load merge review diff:', error.message || err);
      return null;
    }
  }, [repoPath, conflictCheckResult, repoInfo?.branch]);

  // Check for merge conflicts (DRY-RUN ONLY)
  const checkConflictsOnly = useCallback(async (
    targetBranch = '', 
    sourceBranch = '', 
    options: MergeOptions = {}
  ): Promise<BranchConflictCheckResult | null> => {
    const { squash = isSquashMerge } = options;
    
    if (!repoPath) {
      showMessage('error', 'No repository open');
      return null;
    }
    
    const request = ++mergeCheckRequest.current;
    setIsCheckingConflicts(true);
    setConflictedFiles([]);
    setSelectedConflictFile(null);
    setConflictCheckResult(null);
    setConflictSidesInfo(null);
    setMergeReviewFiles([]);
    
    try {
      const result = await CheckBranchConflicts(repoPath, targetBranch, sourceBranch);
      if (request !== mergeCheckRequest.current) return null;
      
      const resultWithSquash = { ...result, isSquashMerge: squash, liveMergePhase: 'dry-run' } as BranchConflictCheckResult;
      setConflictCheckResult(resultWithSquash);
      
      if (result.targetBranch || result.parentBranch) {
        try {
          const sidesInfo = await GetConflictSidesInfo(repoPath, result.targetBranch || result.parentBranch);
          if (request !== mergeCheckRequest.current) return null;
          if (sidesInfo.success) {
            setConflictSidesInfo(sidesInfo as ConflictSidesInfo);
          }
        } catch (sidesErr) {
          console.error('Failed to get conflict sides info:', sidesErr);
        }
      }
      if (request !== mergeCheckRequest.current) return null;
      
      if (!result.success) {
        showMessage('error', result.error || 'Failed to check conflicts');
        return resultWithSquash;
      }

      await loadMergeReviewFiles(result.targetBranch || result.parentBranch, result.sourceBranch || repoInfo?.branch || '');
      if (request !== mergeCheckRequest.current) return null;
      
      const target = result.targetBranch || result.parentBranch;
      const source = result.sourceBranch || repoInfo?.branch;
      
      if (result.hasConflicts) {
        setConflictedFiles((result.conflictedFiles || []) as ConflictedFile[]);

        showMessage('info', `Found ${result.conflictedFiles?.length || 0} potential conflict(s) when merging ${source} → ${target}`);
      }
      
      return resultWithSquash;
    } catch (err) {
      if (request !== mergeCheckRequest.current) return null;
      const error = err as Error;
      showMessage('error', `Failed to check conflicts: ${error.message || err}`);
      return null;
    } finally {
      if (request === mergeCheckRequest.current) setIsCheckingConflicts(false);
    }
  }, [repoPath, showMessage, isSquashMerge, repoInfo?.branch, loadMergeReviewFiles]);

  // Start the actual merge process
  const startMerge = useCallback(async (
    targetBranch = '', 
    sourceBranch = '', 
    options: MergeOptions = {}
  ): Promise<StartMergeResult | null> => {
    const {
      squash = isSquashMerge,
      selective = false,
      selectedFiles = [],
    } = options;
    
    if (!repoPath) {
      showMessage('error', 'No repository open');
      return null;
    }
    
    const target = targetBranch || conflictCheckResult?.targetBranch || conflictCheckResult?.parentBranch;
    const source = sourceBranch || conflictCheckResult?.sourceBranch || repoInfo?.branch;
    const mergeType = squash ? 'Squash merge' : 'Merge';
    
    if (!target) {
      showMessage('error', 'No target branch specified. Please check for conflicts first.');
      return null;
    }
    
    setIsCheckingConflicts(true);
    
    try {
      const mergeResult = await StartMergeWithOptions(repoPath, target, source || '', {
        squash,
        selective,
        selectedFiles,
      });
      
      if (!mergeResult.success) {
        const errorMsg = mergeResult.error || mergeResult.message || 'Failed to start merge';
        showMessage('error', errorMsg);
        setConflictCheckResult(prev => prev ? { ...prev, success: false, error: errorMsg, mergeStarted: false, liveMergePhase: 'dry-run' } : null);
        setIsCheckingConflicts(false);
        return null;
      }
      
      if (mergeResult.error === 'already_up_to_date') {
        showMessage('info', `${target} already contains all changes from ${source} - nothing to merge`);
        setConflictCheckResult(prev => prev ? { ...prev, success: true, alreadyUpToDate: true, mergeStarted: false, liveMergePhase: 'dry-run' } : null);
        setIsCheckingConflicts(false);
        return { success: true, alreadyUpToDate: true, liveMergePhase: 'dry-run' };
      }
      
      if (mergeResult.error === 'auto_completed') {
        showMessage('success', `Merged ${source} into ${target} successfully`);
        setConflictCheckResult(prev => prev ? {
          ...prev,
          success: true,
          autoCompleted: true,
          mergeStarted: true,
          liveMergePhase: 'auto-completed',
        } : null);
        await refreshAll();
        setIsCheckingConflicts(false);
        return { success: true, autoCompleted: true, liveMergePhase: 'auto-completed' };
      }

      setConflictCheckResult((previous) => previous ? {
        ...previous,
        mergeStarted: true,
        liveMergePhase: 'starting',
      } : {
        hasConflicts: false,
        conflictedFiles: [],
        parentBranch: target,
        targetBranch: target,
        sourceBranch: source || '',
        success: true,
        isSquashMerge: squash,
        mergeStarted: true,
        liveMergePhase: 'starting',
      });

      const reconciledMerge = await reconcileLiveMergeState(target, source || '', {
        squash,
        preserveConflictPreview: true,
      });

      if (reconciledMerge.liveMergePhase === 'resolving') {
        showMessage(
          'info',
          `${mergeType} started: ${source} → ${target} with ${reconciledMerge.conflictedFiles.length} conflict(s) to resolve`,
        );
      } else if (reconciledMerge.liveMergePhase === 'ready-to-complete') {
        showMessage('success', `${mergeType} started - ready to complete`);
      } else {
        showMessage('info', 'Merge started. Preparing the conflict list...');
      }

      setIsCheckingConflicts(false);
      return {
        success: true,
        hasConflicts: reconciledMerge.liveMergePhase !== 'ready-to-complete',
        liveMergePhase: reconciledMerge.liveMergePhase,
      };
    } catch (err) {
      const error = err as Error;
      showMessage('error', `Failed to start merge: ${error.message || err}`);
      setIsCheckingConflicts(false);
      return null;
    }
  }, [repoPath, showMessage, isSquashMerge, conflictCheckResult, repoInfo?.branch, refreshAll, reconcileLiveMergeState]);

  // Legacy function for backward compatibility
  const checkBranchConflicts = useCallback(async (
    targetBranch = '', 
    sourceBranch = '', 
    options: MergeOptions = {}
  ): Promise<BranchConflictCheckResult | null> => {
    const checkResult = await checkConflictsOnly(targetBranch, sourceBranch, options);
    if (!checkResult || !checkResult.success) {
      return checkResult;
    }
    const mergeResult = await startMerge(targetBranch, sourceBranch, options);
    if (!mergeResult) {
      return null;
    }
    return { ...checkResult, ...mergeResult };
  }, [checkConflictsOnly, startMerge]);

  // Get parent branch info
  const fetchParentBranch = useCallback(async (): Promise<ParentBranchResult | null> => {
    if (!repoPath) return null;
    
    try {
      const result = await GetParentBranch(repoPath);
      if (result.parentBranch) {
        setDetectedParentBranch({
          name: result.parentBranch,
          source: result.source || 'auto-detected',
        });
        return result as ParentBranchResult;
      }
      setDetectedParentBranch(null);
      return null;
    } catch (err) {
      console.error('Failed to detect parent branch:', err);
      return null;
    }
  }, [repoPath]);

  useEffect(() => {
    setMergeReviewFiles([]);
    setIsLoadingMergeReviewFiles(false);
  }, [repoInfo?.branch]);

  // Set resolution strategy for a file
  const setFileResolution = useCallback((filePath: string, strategy: ResolutionStrategy) => {
    setFileResolutions(prev => ({ ...prev, [filePath]: strategy }));
  }, []);

  const loadConflictResolutionData = useCallback(async (filePath: string): Promise<ConflictResolutionData | null> => {
    if (!repoPath || !filePath) {
      showMessage('error', 'Invalid file path');
      return null;
    }

    try {
      const result = await GetConflictResolutionData(repoPath, filePath);
      return mapConflictResolutionData(result);
    } catch (err) {
      const error = err as Error;
      showMessage('error', `Failed to load conflict details: ${error.message || err}`);
      return null;
    }
  }, [repoPath, showMessage]);

  const resolveConflictWithDecisions = useCallback(async (
    filePath: string,
    token: string,
    decisions: Record<string, ConflictRegionDecision>,
  ): Promise<boolean> => {
    if (!repoPath || !filePath || !token) {
      showMessage('error', 'Invalid conflict resolution data');
      return false;
    }

    setIsResolvingConflict(true);
    try {
      const result = await ResolveConflictWithDecisions(repoPath, filePath, token, toConflictDecisionPayload(decisions));

      if (!result.success) {
        showMessage('error', result.error || result.message || 'Failed to resolve conflict');
        return false;
      }

      const reconciledMerge = await reconcileLiveMergeState(
        conflictCheckResult?.targetBranch || conflictCheckResult?.parentBranch || '',
        conflictCheckResult?.sourceBranch || repoInfo?.branch || '',
        {
          squash: conflictCheckResult?.isSquashMerge ?? isSquashMerge,
          preserveConflictPreview: false,
        },
      );

      if (reconciledMerge.liveMergePhase === 'ready-to-complete') {
        showMessage('success', 'All conflict choices are saved. Add a merge message and finish.');
      } else {
        showMessage(
          'success',
          result.message || `Resolved "${filePath.split('/').pop()}". ${reconciledMerge.conflictedFiles.length} file(s) still need a choice.`,
        );
      }

      return true;
    } catch (err) {
      const error = err as Error;
      showMessage('error', `Failed to resolve: ${error.message || err}`);
      return false;
    } finally {
      setIsResolvingConflict(false);
    }
  }, [repoPath, showMessage, reconcileLiveMergeState, conflictCheckResult, repoInfo?.branch, isSquashMerge]);

  // Apply resolution for a single file
  const resolveConflict = useCallback(async (filePath: string, strategy: ResolutionStrategy): Promise<boolean> => {
    if (!repoPath || !filePath) {
      showMessage('error', 'Invalid file path');
      return false;
    }

    setIsResolvingConflict(true);
    try {
      let result;
      if (strategy === 'mine') {
        result = await ResolveConflictKeepOurs(repoPath, filePath);
      } else if (strategy === 'theirs') {
        result = await ResolveConflictKeepTheirs(repoPath, filePath);
      } else if (strategy === 'both') {
        result = await ResolveConflictKeepBoth(repoPath, filePath);
      } else {
        showMessage('error', 'Invalid resolution strategy');
        setIsResolvingConflict(false);
        return false;
      }

      if (!result.success) {
        showMessage('error', result.error || result.message || 'Failed to resolve conflict');
        setIsResolvingConflict(false);
        return false;
      }

      setFileResolutions(prev => ({ ...prev, [filePath]: strategy }));

      const reconciledMerge = await reconcileLiveMergeState(
        conflictCheckResult?.targetBranch || conflictCheckResult?.parentBranch || '',
        conflictCheckResult?.sourceBranch || repoInfo?.branch || '',
        {
          squash: conflictCheckResult?.isSquashMerge ?? isSquashMerge,
          preserveConflictPreview: false,
        },
      );

      if (reconciledMerge.liveMergePhase === 'ready-to-complete') {
        showMessage('success', 'All conflict choices are saved. Add a merge message and finish.');
      } else {
        showMessage(
          'success',
          result.message || `Resolved "${filePath.split('/').pop()}". ${reconciledMerge.conflictedFiles.length} file(s) still need a choice.`,
        );
      }

      setIsResolvingConflict(false);
      return true;
    } catch (err) {
      const error = err as Error;
      showMessage('error', `Failed to resolve: ${error.message || err}`);
      setIsResolvingConflict(false);
      return false;
    }
  }, [repoPath, showMessage, reconcileLiveMergeState, conflictCheckResult, repoInfo?.branch, isSquashMerge]);

  // Apply all pending resolutions
  const applyAllResolutions = useCallback(async (): Promise<boolean> => {
    if (!repoPath) return false;

    const pending = conflictedFiles.filter(f => fileResolutions[f.path] && fileResolutions[f.path] !== 'both');
    
    if (pending.length === 0) {
      showMessage('info', 'No resolutions to apply');
      return false;
    }

    setIsResolvingConflict(true);
    let successCount = 0;
    
    for (const file of pending) {
      const strategy = fileResolutions[file.path];
      const success = await resolveConflict(file.path, strategy);
      if (success) successCount++;
    }

    setIsResolvingConflict(false);
    
    if (successCount === pending.length) {
      showMessage('success', `Resolved ${successCount} file(s)`);
      return true;
    } else {
      showMessage('warning', `Resolved ${successCount} of ${pending.length} file(s)`);
      return false;
    }
  }, [repoPath, conflictedFiles, fileResolutions, resolveConflict, showMessage]);

  // Abort the current merge
  const abortMerge = useCallback(async (): Promise<boolean> => {
    if (!repoPath) {
      showMessage('error', 'No repository open');
      return false;
    }

    // Remember the original branch so we can switch back after abort
    const originalBranch = conflictCheckResult?.sourceBranch;

    try {
      const result = await AbortMerge(repoPath);
      
      if (!result.success) {
        showMessage('error', result.error || result.message || 'Failed to abort merge');
        return false;
      }

      // Switch back to the original branch (merge checks out target, so we need to go back)
      if (originalBranch) {
        try {
          const checkoutResult = await CheckoutBranch(repoPath, originalBranch);
          if (checkoutResult.success) {
            showMessage('success', `Merge aborted — switched back to ${originalBranch}`);
          } else {
            showMessage('success', result.message || 'Merge aborted');
            console.warn('[abortMerge] Could not switch back to original branch:', checkoutResult.error || checkoutResult.message);
          }
        } catch (checkoutErr) {
          showMessage('success', result.message || 'Merge aborted');
          console.warn('[abortMerge] Error switching back to original branch:', checkoutErr);
        }
      } else {
        showMessage('success', result.message || 'Merge aborted');
      }

      clearConflicts();
      await refreshStatus();
      await refreshBranches();
      return true;
    } catch (err) {
      const error = err as Error;
      showMessage('error', `Failed to abort merge: ${error.message || err}`);
      return false;
    }
  }, [repoPath, conflictCheckResult, showMessage, clearConflicts, refreshStatus, refreshBranches]);

  // Complete the merge with a commit message
  const completeMerge = useCallback(async (message: string): Promise<boolean> => {
    if (!repoPath) {
      showMessage('error', 'No repository open');
      return false;
    }

    const unresolvedCount = conflictedFiles.filter(f => !fileResolutions[f.path]).length;
    if (unresolvedCount > 0) {
      showMessage('error', `${unresolvedCount} file(s) still need resolution`);
      return false;
    }

    const liveTargetBranch = conflictCheckResult?.targetBranch || conflictCheckResult?.parentBranch || '';
    const liveSourceBranch = conflictCheckResult?.sourceBranch || repoInfo?.branch || '';

    try {
      const reconciledMerge = await reconcileLiveMergeState(liveTargetBranch, liveSourceBranch, {
        squash: conflictCheckResult?.isSquashMerge ?? isSquashMerge,
        preserveConflictPreview: false,
      });

      if (reconciledMerge.mergeState.hasConflicts || reconciledMerge.conflictedFiles.length > 0) {
        const liveUnresolvedCount = reconciledMerge.conflictedFiles.length || 1;
        showMessage(
          'error',
          liveUnresolvedCount === 1
            ? '1 file still needs a choice before you can finish this merge.'
            : `${liveUnresolvedCount} files still need a choice before you can finish this merge.`,
        );
        return false;
      }

      const hasIdentity = await promptForGitIdentityIfMissing(repoPath, 'merge-complete');
      if (!hasIdentity) {
        return false;
      }

      // CompleteMerge handles both regular and squash merges on the backend
      const result = await CompleteMerge(repoPath, message || '');
      
      if (!result.success) {
        showMessage('error', result.error || result.message || 'Failed to complete merge');
        return false;
      }

      showMessage('success', 'Branch is merged and available to the team');
      clearConflicts();
      clearSelection();
      await refreshAll();
      await refreshBranches();

      return true;
    } catch (err) {
      const error = err as Error;
      showMessage('error', `Failed to complete merge: ${error.message || err}`);
      return false;
    }
  }, [
    repoPath,
    conflictedFiles,
    fileResolutions,
    showMessage,
    clearConflicts,
    clearSelection,
    refreshAll,
    refreshBranches,
    conflictCheckResult,
    repoInfo?.branch,
    reconcileLiveMergeState,
    isSquashMerge,
    promptForGitIdentityIfMissing,
  ]);

  // Refresh merge state from backend
  const refreshMergeState = useCallback(async (): Promise<MergeState | null> => {
    if (!repoPath) return null;
    
    try {
      const state = await GetMergeState(repoPath);
      setMergeState(state as MergeState);
      return state as MergeState;
    } catch (err) {
      console.error('Failed to get merge state:', err);
      return null;
    }
  }, [repoPath]);

  // ===== Stuck State Recovery Actions =====

  const abortCurrentOperation = useCallback(async (): Promise<boolean> => {
    if (!repoPath) {
      showMessage('error', 'No repository open');
      return false;
    }
    try {
      const result = await AbortCurrentOperation(repoPath);
      if (!result.success) {
        showMessage('error', result.error || result.message || 'Failed to abort operation');
        return false;
      }
      showMessage('success', result.message || 'Operation aborted');
      clearConflicts();
      await refreshAll();
      return true;
    } catch (err) {
      const error = err as Error;
      showMessage('error', `Failed to abort operation: ${error.message || err}`);
      return false;
    }
  }, [repoPath, showMessage, clearConflicts, refreshAll]);

  const abortCherryPick = useCallback(async (): Promise<boolean> => {
    if (!repoPath) return false;
    try {
      const result = await AbortCherryPick(repoPath);
      if (result.success) {
        showMessage('success', result.message);
        await refreshAll();
        return true;
      }
      showMessage('error', result.error || result.message);
      return false;
    } catch (err) {
      const error = err as Error;
      showMessage('error', `Failed to abort cherry-pick: ${error.message}`);
      return false;
    }
  }, [repoPath, showMessage, refreshAll]);

  const continueCherryPick = useCallback(async (): Promise<boolean> => {
    if (!repoPath) return false;
    try {
      const result = await ContinueCherryPick(repoPath);
      if (result.success) {
        showMessage('success', result.message);
        await refreshAll();
        return true;
      }
      showMessage('error', result.error || result.message);
      return false;
    } catch (err) {
      const error = err as Error;
      showMessage('error', `Failed to continue cherry-pick: ${error.message}`);
      return false;
    }
  }, [repoPath, showMessage, refreshAll]);

  const skipCherryPickCommit = useCallback(async (): Promise<boolean> => {
    if (!repoPath) return false;
    try {
      const result = await SkipCherryPickCommit(repoPath);
      if (result.success) {
        showMessage('success', result.message);
        await refreshAll();
        return true;
      }
      showMessage('error', result.error || result.message);
      return false;
    } catch (err) {
      const error = err as Error;
      showMessage('error', `Failed to skip commit: ${error.message}`);
      return false;
    }
  }, [repoPath, showMessage, refreshAll]);

  const abortRevert = useCallback(async (): Promise<boolean> => {
    if (!repoPath) return false;
    try {
      const result = await AbortRevert(repoPath);
      if (result.success) {
        showMessage('success', result.message);
        await refreshAll();
        return true;
      }
      showMessage('error', result.error || result.message);
      return false;
    } catch (err) {
      const error = err as Error;
      showMessage('error', `Failed to abort revert: ${error.message}`);
      return false;
    }
  }, [repoPath, showMessage, refreshAll]);

  const continueRevert = useCallback(async (): Promise<boolean> => {
    if (!repoPath) return false;
    try {
      const result = await ContinueRevert(repoPath);
      if (result.success) {
        showMessage('success', result.message);
        await refreshAll();
        return true;
      }
      showMessage('error', result.error || result.message);
      return false;
    } catch (err) {
      const error = err as Error;
      showMessage('error', `Failed to continue revert: ${error.message}`);
      return false;
    }
  }, [repoPath, showMessage, refreshAll]);

  const skipRevertCommit = useCallback(async (): Promise<boolean> => {
    if (!repoPath) return false;
    try {
      const result = await SkipRevertCommit(repoPath);
      if (result.success) {
        showMessage('success', result.message);
        await refreshAll();
        return true;
      }
      showMessage('error', result.error || result.message);
      return false;
    } catch (err) {
      const error = err as Error;
      showMessage('error', `Failed to skip commit: ${error.message}`);
      return false;
    }
  }, [repoPath, showMessage, refreshAll]);

  const restoreFileAtCommit = useCallback(async (commitHash: string, filePath: string): Promise<boolean> => {
    if (!repoPath) return false;
    const session = repoRefreshSession.current;
    return await withOperationLock('Restoring file', async () => {
      try {
        const result = await RestoreFileAtCommit(repoPath, commitHash, filePath);
        if (session !== repoRefreshSession.current) return false;
        if (!result.success) {
          showMessage('error', result.error || 'The file could not be restored. Refresh the project and try again.');
          return false;
        }
        invalidateExplorerPreviewsForFile(filePath);
        showMessage('success', result.message);
        await refreshStatus();
        return true;
      } catch {
        showMessage('error', 'The file could not be restored. Refresh the project and try again.');
        return false;
      }
    }) ?? false;
  }, [repoPath, withOperationLock, showMessage, invalidateExplorerPreviewsForFile, refreshStatus]);

  const revertCommit = useCallback(async (commitHash: string): Promise<boolean> => {
    if (!repoPath) return false;
    try {
      const result = await RevertCommit(repoPath, commitHash);
      if (result.success) {
        invalidateAllExplorerPreviews();
        showMessage('success', result.message);
        await refreshAll();
        return true;
      }
      showMessage('error', result.error || result.message);
      return false;
    } catch (err) {
      const error = err as Error;
      showMessage('error', `Failed to revert commit: ${error.message}`);
      return false;
    }
  }, [repoPath, showMessage, refreshAll, invalidateAllExplorerPreviews]);

  const abortBisect = useCallback(async (): Promise<boolean> => {
    if (!repoPath) return false;
    try {
      const result = await AbortBisect(repoPath);
      if (result.success) {
        showMessage('success', result.message);
        await refreshAll();
        return true;
      }
      showMessage('error', result.error || result.message);
      return false;
    } catch (err) {
      const error = err as Error;
      showMessage('error', `Failed to abort bisect: ${error.message}`);
      return false;
    }
  }, [repoPath, showMessage, refreshAll]);

  const getBisectState = useCallback(async (): Promise<BisectState | null> => {
    if (!repoPath) return null;
    try {
      return await GetBisectState(repoPath) as BisectState;
    } catch (err) {
      console.error('Failed to get bisect state:', err);
      return null;
    }
  }, [repoPath]);

  const abortAM = useCallback(async (): Promise<boolean> => {
    if (!repoPath) return false;
    try {
      const result = await AbortAM(repoPath);
      if (result.success) {
        showMessage('success', result.message);
        await refreshAll();
        return true;
      }
      showMessage('error', result.error || result.message);
      return false;
    } catch (err) {
      const error = err as Error;
      showMessage('error', `Failed to abort patch application: ${error.message}`);
      return false;
    }
  }, [repoPath, showMessage, refreshAll]);

  const skipAMPatch = useCallback(async (): Promise<boolean> => {
    if (!repoPath) return false;
    try {
      const result = await SkipAMPatch(repoPath);
      if (result.success) {
        showMessage('success', result.message);
        await refreshAll();
        return true;
      }
      showMessage('error', result.error || result.message);
      return false;
    } catch (err) {
      const error = err as Error;
      showMessage('error', `Failed to skip patch: ${error.message}`);
      return false;
    }
  }, [repoPath, showMessage, refreshAll]);

  const createBranchFromDetached = useCallback(async (branchName: string): Promise<boolean> => {
    if (!repoPath) return false;
    if (!branchName) {
      showMessage('error', 'Branch name is required');
      return false;
    }
    try {
      const result = await CreateBranchFromDetached(repoPath, branchName);
      if (result.success) {
        showMessage('success', result.message);
        await refreshAll();
        await refreshBranches();
        return true;
      }
      showMessage('error', result.error || result.message);
      return false;
    } catch (err) {
      const error = err as Error;
      showMessage('error', `Failed to create branch: ${error.message}`);
      return false;
    }
  }, [repoPath, showMessage, refreshAll, refreshBranches]);

  const removeAllStaleLocks = useCallback(async (): Promise<boolean> => {
    if (!repoPath) return false;
    try {
      const result = await RemoveAllStaleLocks(repoPath, true);
      if (result.success) {
        showMessage('success', result.message);
        await refreshAll();
        return true;
      }
      showMessage('error', result.error || result.message);
      return false;
    } catch (err) {
      const error = err as Error;
      showMessage('error', `Failed to remove lock files: ${error.message}`);
      return false;
    }
  }, [repoPath, showMessage, refreshAll]);

  // ===== GitHub Handlers (Phase 2) =====

  // Login to GitHub
  const loginGitHub = useCallback(async (): Promise<GitHubAuthResult> => {
    try {
      const result = await AuthLogin();
      if (result.success) {
        // Refresh auth status after login
        await checkGitHubAuth();
        showMessage('success', 'Successfully connected to GitHub');
      } else {
        showMessage('error', result.error || 'GitHub login failed');
      }
      return result as GitHubAuthResult;
    } catch (err) {
      const error = err as Error;
      const result: GitHubAuthResult = {
        success: false,
        error: error.message || 'GitHub login failed',
      };
      showMessage('error', result.error!);
      return result;
    }
  }, [checkGitHubAuth, showMessage]);

  // Start GitHub login (device flow) - returns verification code
  const startGitHubLogin = useCallback(async (): Promise<GitHubDeviceFlowResult> => {
    // Every entry point shares one backend attempt and must have one dialog owner.
    if (gitHubLoginStartRef.current) {
      return { success: false, cancelled: true };
    }
    gitHubLoginStartRef.current = true;
    setIsStartingGitHubLogin(true);
    try {
      const result = await AuthLoginStart();
      return result as GitHubDeviceFlowResult;
    } catch {
      return {
        success: false,
        error: 'GitHub sign-in could not start. Try connecting again.',
      };
    } finally {
      gitHubLoginStartRef.current = false;
      setIsStartingGitHubLogin(false);
    }
  }, []);

  // Complete GitHub login (check if auth completed)
  const completeGitHubLogin = useCallback(async (): Promise<GitHubAuthResult> => {
    try {
      const result = await AuthLoginComplete();
      if (result.success) {
        await checkGitHubAuth();
        showMessage('success', 'Successfully connected to GitHub');
      }
      return result as GitHubAuthResult;
    } catch (err) {
      const error = err as Error;
      return {
        success: false,
        error: error.message || 'GitHub login not completed',
      };
    }
  }, [checkGitHubAuth, showMessage]);

  // Cancel GitHub login (abort in-progress device flow)
  const cancelGitHubLogin = useCallback(async (): Promise<GitHubAuthResult> => {
    try {
      const result = await AuthLoginCancel();
      return result as GitHubAuthResult;
    } catch (err) {
      const error = err as Error;
      return {
        success: false,
        error: error.message || 'Failed to cancel GitHub login',
      };
    }
  }, []);

  // Logout from GitHub
  const logoutGitHub = useCallback(async (): Promise<GitHubAuthResult> => {
    try {
      const result = await AuthLogout();
      if (result.success) {
        resetGitHubAuth();
        setGhRepos([]);
        await checkGitHubAuth();
        showMessage('success', 'Disconnected from GitHub');
      } else {
        showMessage('error', result.error || 'GitHub logout failed');
      }
      return result as GitHubAuthResult;
    } catch (err) {
      const error = err as Error;
      const result: GitHubAuthResult = {
        success: false,
        error: error.message || 'GitHub logout failed',
      };
      showMessage('error', result.error!);
      return result;
    }
  }, [checkGitHubAuth, resetGitHubAuth, showMessage]);

  // Load GitHub repositories
  const loadGitHubRepos = useCallback(async (
    limit = 30,
    visibility = ''
  ): Promise<GitHubRepoListResult> => {
    setIsLoadingGhRepos(true);
    try {
      const result = await RepoList(limit, visibility);
      if (result.success) {
        setGhRepos((result.repos || []) as GitHubRepo[]);
      } else {
        showMessage('error', result.error || 'Failed to load repositories');
      }
      return result as GitHubRepoListResult;
    } catch (err) {
      const error = err as Error;
      const result: GitHubRepoListResult = {
        success: false,
        repos: [],
        error: error.message || 'Failed to load repositories',
      };
      showMessage('error', result.error!);
      return result;
    } finally {
      setIsLoadingGhRepos(false);
    }
  }, [showMessage]);

  const loadChangeRequests = useCallback(async (): Promise<void> => {
    if (!repoPath) {
      clearChangeRequestState();
      return;
    }

    const loadId = changeRequestLoadIdRef.current + 1;
    changeRequestLoadIdRef.current = loadId;
    setIsLoadingChangeRequests(true);
    setChangeRequestError(null);

    const setError = (code: GitHubChangeRequestErrorCode, message?: string): void => {
      if (changeRequestLoadIdRef.current === loadId) {
        setChangeRequestError({ code, message });
      }
    };

    try {
      const installed = await IsGHInstalled();
      if (changeRequestLoadIdRef.current !== loadId) return;
      setGhInstalled(installed);
      if (!installed) {
        setError('gh_unavailable');
        return;
      }

      const viewerResult = await GetAuthenticatedUser();
      if (changeRequestLoadIdRef.current !== loadId) return;
      if (!viewerResult.success || !viewerResult.user?.login) {
        setError(viewerResult.errorCode as GitHubChangeRequestErrorCode, viewerResult.error);
        return;
      }

      const listResult = await ListChangeRequests(repoPath);
      if (changeRequestLoadIdRef.current !== loadId) return;
      if (!listResult.success) {
        setError(listResult.errorCode as GitHubChangeRequestErrorCode, listResult.error);
        return;
      }

      const orderedRequests = [...listResult.changeRequests]
        .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt));
      setChangeRequestViewerLogin(viewerResult.user.login);
      setChangeRequestRepository(listResult.repository ?? null);
      setChangeRequests(orderedRequests);
      setOmittedExternalChangeRequestCount(listResult.omittedExternalCount);
      setChangeRequestsMayHaveMore(listResult.mayHaveMore);

      // A request that was merged or closed elsewhere no longer needs its
      // downloaded refs kept on disk.
      const openRequest = selectedChangeRequestRef.current;
      if (openRequest && !orderedRequests.some((entry) => entry.number === openRequest.number)) {
        void ClearChangeRequestSnapshot(repoPath, openRequest.number);
      }
    } catch (error) {
      if (changeRequestLoadIdRef.current === loadId) {
        setChangeRequestError({
          code: 'internal_error',
          message: error instanceof Error ? error.message : 'Unable to load Change Requests.',
        });
      }
    } finally {
      if (changeRequestLoadIdRef.current === loadId) {
        setIsLoadingChangeRequests(false);
      }
    }
  }, [clearChangeRequestState, repoPath]);

  const prepareChangeRequestSnapshot = useCallback(async (
    request: GitHubChangeRequest,
    loadId: number,
  ): Promise<void> => {
    if (!repoPath) return;

    setIsPreparingChangeRequestSnapshot(true);
    setChangeRequestSnapshot(null);
    setChangeRequestSnapshotError(null);

    try {
      const result = await EnsureChangeRequestSnapshotsLocal(
        repoPath,
        request.number,
        request.baseRefName,
        request.headRefOid,
        request.isCrossRepository,
      );
      if (changeRequestDetailLoadIdRef.current !== loadId) return;
      if (!result.success || !result.snapshot) {
        setChangeRequestSnapshotError({
          code: result.errorCode as GitHubChangeRequestErrorCode,
          message: result.error,
        });
        return;
      }
      setChangeRequestSnapshot(result.snapshot as ChangeRequestSnapshot);
    } catch (error) {
      if (changeRequestDetailLoadIdRef.current === loadId) {
        setChangeRequestSnapshotError({
          code: 'internal_error',
          message: error instanceof Error ? error.message : 'Unable to download the Change Request contents.',
        });
      }
    } finally {
      if (changeRequestDetailLoadIdRef.current === loadId) {
        setIsPreparingChangeRequestSnapshot(false);
      }
    }
  }, [repoPath]);

  const selectChangeRequest = useCallback(async (number: number, retryFilePath?: string): Promise<void> => {
    if (!repoPath) return;

    const loadId = changeRequestDetailLoadIdRef.current + 1;
    const fileSelectionId = changeRequestFileSelectionIdRef.current;
    const isRetry = retryFilePath !== undefined && selectedChangeRequestRef.current?.number === number;
    changeRequestDetailLoadIdRef.current = loadId;
    setIsLoadingChangeRequestDetail(true);
    setChangeRequestDetailError(null);
    setChangeRequestFiles([]);
    setChangeRequestTotalFiles(0);
    setIsChangeRequestFilesTruncated(false);
    setSelectedChangeRequestFilePath(null);
    setChangeRequestSnapshot(null);
    setChangeRequestSnapshotError(null);
    setIsPreparingChangeRequestSnapshot(false);

    const setDetailError = (code: GitHubChangeRequestErrorCode, message?: string): void => {
      if (changeRequestDetailLoadIdRef.current === loadId) {
        setChangeRequestDetailError({ code, message });
      }
    };

    try {
      const detailResult = await GetChangeRequest(repoPath, number);
      if (changeRequestDetailLoadIdRef.current !== loadId) return;
      if (!detailResult.success || !detailResult.changeRequest) {
        setSelectedChangeRequest(null);
        setDetailError(detailResult.errorCode as GitHubChangeRequestErrorCode, detailResult.error);
        return;
      }
      setSelectedChangeRequest(detailResult.changeRequest as GitHubChangeRequest);

      const filesResult = await ListChangeRequestFiles(repoPath, number);
      if (changeRequestDetailLoadIdRef.current !== loadId) return;
      if (!filesResult.success) {
        setDetailError(filesResult.errorCode as GitHubChangeRequestErrorCode, filesResult.error);
        return;
      }
      setChangeRequestFiles(filesResult.files as GitHubChangeRequestFile[]);
      setChangeRequestTotalFiles(filesResult.totalFiles);
      setIsChangeRequestFilesTruncated(filesResult.isTruncated);
      if (isRetry && detailResult.changeRequest.number === number
        && changeRequestFileSelectionIdRef.current === fileSelectionId
        && filesResult.files.some((file) => file.path === retryFilePath)) {
        setSelectedChangeRequestFilePath(retryFilePath);
      }

      // Download the comparison refs in the background so the summary and file
      // list stay usable while the contents arrive.
      void prepareChangeRequestSnapshot(detailResult.changeRequest as GitHubChangeRequest, loadId);
    } catch (error) {
      if (changeRequestDetailLoadIdRef.current === loadId) {
        setSelectedChangeRequest(null);
        setDetailError('internal_error', error instanceof Error ? error.message : 'Unable to load Change Request details.');
      }
    } finally {
      if (changeRequestDetailLoadIdRef.current === loadId) {
        setIsLoadingChangeRequestDetail(false);
      }
    }
  }, [prepareChangeRequestSnapshot, repoPath]);

  const selectChangeRequestFile = useCallback((path: string | null): void => {
    changeRequestFileSelectionIdRef.current += 1;
    setSelectedChangeRequestFilePath(path);
  }, []);

  const returnToChangeRequestOverview = useCallback((): void => {
    changeRequestDetailLoadIdRef.current += 1;
    setSelectedChangeRequest(null);
    setChangeRequestFiles([]);
    setChangeRequestTotalFiles(0);
    setIsChangeRequestFilesTruncated(false);
    setSelectedChangeRequestFilePath(null);
    setIsLoadingChangeRequestDetail(false);
    setChangeRequestDetailError(null);
    setChangeRequestSnapshot(null);
    setIsPreparingChangeRequestSnapshot(false);
    setChangeRequestSnapshotError(null);
  }, []);

  // Determine whether Home may offer Create Change Request for
  // the current synced branch. Ineligible outcomes carry a code and
  // message so the button can be shown disabled with guidance rather than hidden.
  const checkChangeRequestCreateEligibility = useCallback(async (
    _sourceBranch: string,
  ): Promise<ChangeRequestCreateEligibility> => {
    if (!repoPath) {
      const unknown: ChangeRequestCreateEligibility = { status: 'unknown' };
      setChangeRequestCreateEligibility(unknown);
      return unknown;
    }

    try {
      const installed = await IsGHInstalled();
      setGhInstalled(installed);
      if (!installed) {
        const result: ChangeRequestCreateEligibility = {
          status: 'ineligible',
          code: 'gh_unavailable',
          message: 'Connect GitHub tools to create Change Requests.',
        };
        setChangeRequestCreateEligibility(result);
        return result;
      }

      const viewer = await GetAuthenticatedUser();
      if (!viewer.success || !viewer.user?.login) {
        const result: ChangeRequestCreateEligibility = {
          status: 'ineligible',
          code: (viewer.errorCode as GitHubChangeRequestErrorCode) || 'auth_required',
          message: 'Connect to GitHub to create Change Requests.',
        };
        setChangeRequestCreateEligibility(result);
        return result;
      }

      const repository = await GetChangeRequestRepository(repoPath);
      if (!repository.success) {
        const result: ChangeRequestCreateEligibility = {
          status: 'ineligible',
          code: repository.errorCode as GitHubChangeRequestErrorCode,
          message: repository.error || 'Change Requests need a GitHub connection.',
        };
        setChangeRequestCreateEligibility(result);
        return result;
      }

      const result: ChangeRequestCreateEligibility = {
        status: 'eligible',
        repository: (repository.repository as GitHubChangeRequestRepository) ?? null,
      };
      setChangeRequestCreateEligibility(result);
      return result;
    } catch (error) {
      const result: ChangeRequestCreateEligibility = {
        status: 'ineligible',
        code: 'internal_error',
        message: error instanceof Error ? error.message : 'Unable to check Change Request availability.',
      };
      setChangeRequestCreateEligibility(result);
      return result;
    }
  }, [repoPath]);

  // Load the origin branches a request may target and the default to preselect.
  const loadChangeRequestTargets = useCallback(async (): Promise<GitHubChangeRequestTargetsResult> => {
    return ListChangeRequestTargets(repoPath ?? '') as Promise<GitHubChangeRequestTargetsResult>;
  }, [repoPath]);

  // Deterministic duplicate lookup used before opening the create dialog.
  const findOpenChangeRequestForBranch = useCallback(async (
    sourceBranch: string,
  ): Promise<GitHubFindChangeRequestResult> => {
    return FindOpenChangeRequestForBranch(repoPath ?? '', sourceBranch) as Promise<GitHubFindChangeRequestResult>;
  }, [repoPath]);

  // Create a request, then refresh the list and select it so the Reviews view
  // can open the new (or existing duplicate) request. Navigation is left to the
  // caller so RepoContext stays free of layout concerns.
  const createChangeRequest = useCallback(async (
    options: GitHubCreateChangeRequestOptions,
  ): Promise<GitHubCreateChangeRequestResult> => {
    if (!repoPath) {
      return {
        success: false,
        isDuplicate: false,
        error: 'Open a project before creating a Change Request.',
        errorCode: 'internal_error',
      } as unknown as GitHubCreateChangeRequestResult;
    }

    setIsCreatingChangeRequest(true);
    try {
      const result = await CreateChangeRequest(repoPath, options) as GitHubCreateChangeRequestResult;
      if (result.success && result.changeRequest?.number) {
        await loadChangeRequests();
        await selectChangeRequest(result.changeRequest.number);
      }
      return result;
    } catch (error) {
      return {
        success: false,
        isDuplicate: false,
        error: error instanceof Error ? error.message : 'Unable to create the Change Request.',
        errorCode: 'internal_error',
      } as unknown as GitHubCreateChangeRequestResult;
    } finally {
      setIsCreatingChangeRequest(false);
    }
  }, [repoPath, loadChangeRequests, selectChangeRequest]);

  // Snapshot refs are disposable caches, not user data. Clear them when a
  // repository is opened as well as when it is left, so a crash or force quit
  // cannot leave stale refs behind.
  useEffect(() => {
    if (!repoPath) return;
    const path = repoPath;
    void ClearChangeRequestSnapshots(path);
    return () => {
      void ClearChangeRequestSnapshots(path);
    };
  }, [repoPath]);

  useEffect(() => {
    if (!repoPath || changeRequestAuthStateRef.current === ghAuthStatus?.loggedIn) {
      return;
    }
    changeRequestAuthStateRef.current = ghAuthStatus?.loggedIn ?? null;
    void loadChangeRequests();
  }, [ghAuthStatus?.loggedIn, loadChangeRequests, repoPath]);

  // Clone a GitHub repository
  const cloneGitHubRepo = useCallback(async (
    repo: string,
    destPath: string
  ): Promise<GitHubCloneResult> => {
    try {
      const result = await RepoClone(repo, destPath, false);
      if (result.success) {
        showMessage('success', `Repository cloned to ${result.cloneDir}`);
        // Optionally open the cloned repo
        if (result.cloneDir) {
          await openRepo(result.cloneDir);
        }
      } else {
        showMessage('error', result.error || 'Failed to clone repository');
      }
      return result as GitHubCloneResult;
    } catch (err) {
      const error = err as Error;
      const result: GitHubCloneResult = {
        success: false,
        error: error.message || 'Failed to clone repository',
      };
      showMessage('error', result.error!);
      return result;
    }
  }, [showMessage, openRepo]);

  // Publish local repo to GitHub
  const publishToGitHub = useCallback(async (
    name: string,
    description: string,
    isPrivate: boolean,
    owner?: string
  ): Promise<GitHubRepoCreateResult> => {
    if (!repoPath) {
      return {
        success: false,
        error: 'No repository open',
      };
    }

    try {
      const result = await RepoCreateFromLocal(repoPath, name, description, isPrivate, owner || '');
      if (result.success) {
        const displayName = owner ? `${owner}/${name}` : name;
        showMessage('success', `Repository published to GitHub as ${result.repo?.fullName || displayName}`);

        // Refresh status to update remote info
        await refreshStatus();
      } else {
        showMessage('error', 'Publishing did not finish. Your local snapshot is safe. Check GitHub connection, permissions, and the project remote before retrying.');
      }
      return result as GitHubRepoCreateResult;
    } catch {
      const result: GitHubRepoCreateResult = {
        success: false,
        error: 'Publishing did not finish. Your local snapshot is safe. Check GitHub connection, permissions, and the project remote before retrying.',
      };
      showMessage('error', result.error!);

      return result;
    }
  }, [repoPath, showMessage, refreshStatus]);

  // Load user's organizations for publish form
  const loadUserOrganizations = useCallback(async (): Promise<GitHubOrganizationsResult> => {
    try {
      const result = await ListUserOrganizations();
      return result as GitHubOrganizationsResult;
    } catch (err) {
      const error = err as Error;
      return {
        success: false,
        username: '',
        organizations: [],
        error: error.message || 'Failed to load organizations',
      };
    }
  }, []);

  // ===== Project Creation Orchestration (Welcome Screen) =====

  /**
   * createProject - Full project creation flow with step callbacks.
   *
   * Steps:
   *  0 – Initializing (git init, LFS presets, identity)
   *  1 – Saving Changes (initial commit)
   *  2 – Publishing (GitHub repo creation — skipped if local-only)
   *  3 – Done (opens the project)
   *
   * The `onStepChange` callback lets the UI stepper advance.
   */
  const createProject = useCallback(async (options: CreateProjectOptions): Promise<CreateProjectResult> => {
    return (await withOperationLock('Setting up project', async (): Promise<CreateProjectResult> => {
      const { path, remote, onStepChange, gitignoreTemplateId } = options;

      if (!gitInstalled || !lfsInstalled || (!remote.skip && !ghInstalled)) {
        const installed = await installRequiredPackages(!remote.skip);
        if (!installed) {
          return {
            success: false,
            error: 'Required supporting tools are unavailable. Check the tools and try again.',
          };
        }
      }

      try {
        // ── Step 0: Initialize ──────────────────────────────────────────
        onStepChange?.(0);

        const info = await DetectRepo(path);
        if (info.hasError) return { success: false, error: 'Could not open the project folder. Check its location and permissions, then try again.' };
        // Persist the selected rules before initialization makes checklist retries possible.
        if (gitignoreTemplateId) {
          const result = await ApplyGitignoreTemplate(path, gitignoreTemplateId);
          if (!result.success) return { success: false, error: 'Could not apply the selected ignore rules. Check folder permissions and retry setup.' };
        }
        if (!info.isRepo) {
          const initResult = await InitRepo(path);
          if (!initResult.success) {
            return { success: false, error: 'Could not enable version control. Check folder permissions and try again.' };
          }
        }
        const history = await GetCommitGraph(path, 1);
        if (history.hasError) return { success: false, error: 'Could not check saved history. Reopen the project and try again.' };
        const needsFirstSnapshot = !history.commits?.length;
        if (needsFirstSnapshot) {
          const lfsResult = await InitializeLFS(path);
          if (!lfsResult.success) return { success: false, error: 'Could not prepare large-file support. Check supporting tools and try again.' };
          for (const preset of await GetPresetPatterns()) {
            const tracked = await TrackPattern(path, preset.pattern);
            if (!tracked.success) return { success: false, error: 'Could not prepare large-file tracking. Check folder permissions and try again.' };
          }
          // A retry after a verified save must preserve committed project metadata.
          try {
            const configResult = await WriteRepoLocalConfig(path, {
              createdAt: new Date().toISOString(),
              createdBy: userName || userEmail || 'unknown',
              appVersion: '0.0.0-dev',
            });
            if (!configResult.success) {
              return {
                success: false,
                error: configResult.error || 'Could not prepare the project settings folder. Check the folder\'s permissions and try again.',
              };
            }
          } catch {
            return {
              success: false,
              error: 'Could not prepare the project settings folder. Check the folder\'s permissions and try again.',
            };
          }
        }

        // ── Step 1: Commit ──────────────────────────────────────────────
        onStepChange?.(1);

        if (needsFirstSnapshot) {
          const hasIdentity = await promptForGitIdentityIfMissing(path, 'initial-commit');
          if (!hasIdentity) {
            return { success: false, error: 'Add your name and email to create the first snapshot. You can resume setup from Getting started.' };
          }
          const commitResult = await CommitAll(path, 'Initial commit');
          if (!commitResult.success) {
            return { success: false, error: 'The first snapshot could not be saved. Check supporting tools and folder permissions, then retry setup from Getting started.' };
          }
          const saved = await GetCommitGraph(path, 1);
          if (saved.hasError || !saved.commits?.length) {
            return { success: false, error: 'Could not verify the first snapshot. Reopen the project and retry setup from Getting started.' };
          }
        }

        // ── Step 2: Publish (if not local-only) ─────────────────────────
        if (!remote.skip && remote.repoName && !(await GetRemotes(path)).length) {
          onStepChange?.(2);

          const pubResult = await RepoCreateFromLocal(
            path,
            remote.repoName,
            '', // description
            remote.isPrivate ?? true,
            remote.owner || '',
          );

          if (!pubResult.success) {
            // Repo exists locally — return partial success with warning
            const displayName = remote.owner
              ? `${remote.owner}/${remote.repoName}`
              : remote.repoName;
            const errorMsg = `Project created locally, but publishing "${displayName}" failed: ${pubResult.error}`;
            showMessage('warning', errorMsg, 8000);

            // Still open the project so the user isn't stuck
            onStepChange?.(3);
            await openRepo(path, true);

            return { success: false, error: errorMsg };
          }

          showMessage('success', `Repository published to GitHub as ${pubResult.repo?.fullName || remote.repoName}`);
        }

        // ── Step 3: Done ────────────────────────────────────────────────
        onStepChange?.(3);
        await openRepo(path, true);

        return { success: true };
      } catch (err) {
        const msg = 'Project setup could not finish. Check supporting tools and folder permissions, then retry from Getting started.';
        console.warn('Project setup failed:', err);
        showMessage('error', `Failed to create project: ${msg}`);
        return { success: false, error: msg };
      } finally {
        // Init may have succeeded before author confirmation or the first save failed.
        // Refresh that state so Getting started offers a retry instead of reinitializing.
        if (repoRefreshSession.current.path === path) {
          try {
            const currentInfo = await DetectRepo(path);
            if (repoRefreshSession.current.path === path) setRepoInfo(currentInfo as RepoInfo);
            await refreshAll();
          } catch { /* The checklist exposes a retry if state cannot be verified. */ }
        }
      }
    })) ?? { success: false, error: 'Wait for the current operation to finish, then retry setup.' };
  }, [withOperationLock, refreshAll, userName, userEmail, openRepo, showMessage, gitInstalled, lfsInstalled, ghInstalled, installRequiredPackages, promptForGitIdentityIfMissing]);

  const startTracking = useCallback(async (): Promise<boolean> => {
    if (!repoPath) return false;
    const result = await createProject({ path: repoPath, remote: { skip: true } });
    if (!result.success) showMessage('error', result.error || 'Could not finish project setup. Try again from Getting started.');
    return result.success;
  }, [repoPath, createProject, showMessage]);

  // ===== Effects =====

  // Track local portable toolchain progress emitted by backend.
  useEffect(() => {
    const unsubscribe = onEvent('local-bin:progress', (event: any) => {
      const payload = (event?.data?.[0] ?? event?.data ?? event) as {
        component?: string;
        phase?: string;
        message?: string;
        percent?: number;
        error?: string;
      };

      if (!payload || typeof payload !== 'object') return;

      if (payload.message) {
        setPackagesInstallMessage(payload.message);
      }

      if (typeof payload.percent === 'number' && Number.isFinite(payload.percent)) {
        setPackagesInstallPercent(Math.max(0, Math.min(100, payload.percent)));
      }

      if (payload.phase === 'error') {
        setIsInstallingPackages(false);
        if (payload.error) {
          showMessage('error', payload.error);
        }
        return;
      }

      if (payload.component === 'toolchain' && payload.phase === 'done') {
        setIsInstallingPackages(false);
        setPackagesInstallMessage(payload.message || 'Additional packages are ready');
        return;
      }

      setIsInstallingPackages(true);
    });

    return () => {
      unsubscribe();
    };
  }, [showMessage]);

  // Prevent app shutdown while package download is in progress.
  useEffect(() => {
    if (!isInstallingPackages) return;

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = 'Supporting tools are being checked. Please wait.';
      return event.returnValue;
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isInstallingPackages]);

  // Validate required CLI packages at startup and install if missing.
  useEffect(() => {
    if (isAuthLoading || toolchainInitializationStarted.current) return;
    toolchainInitializationStarted.current = true;
    const initializeToolchain = async () => {
      const status = await refreshToolchainStatus();
      const hasMissing = !status.hasGit || !status.hasGh || !status.hasLfs;

      if (hasMissing && isWindowsPlatform()) {
        await installRequiredPackages();
        await refreshToolchainStatus();
      }
    };

    initializeToolchain();
  }, [isAuthLoading, refreshToolchainStatus, installRequiredPackages, isWindowsPlatform]);

  // Load last opened repository on mount
  useEffect(() => {
    if (startupRestoreStarted.current) return;
    startupRestoreStarted.current = true;
    const session = startupRestoreSession.current;
    if (session !== projectOpenRequest.current) return;
    const loadLastRepo = async () => {
      try {
        const settings = await GetAppSettings();
        if (session !== projectOpenRequest.current) return;
        if (settings.lastRepoPath) {
          await openRepo(settings.lastRepoPath);
        } else {
          setProjectOpening({ status: 'idle', path: null, error: null });
        }
      } catch (err) {
        if (session !== projectOpenRequest.current) return;
        console.error('Failed to load last repo:', err);
        setProjectOpening({ status: 'error', path: null, error: 'Recent project settings could not be loaded. Choose a project to continue.' });
      }
    };
    void loadLastRepo();
  }, [openRepo]);

  // One-time startup auto-pull after app boot delay.
  useEffect(() => {
    const delay = Math.max(0, startupAutoPullDeadlineRef.current - Date.now());
    const timeoutId = setTimeout(() => {
      startupAutoPullDueRef.current = true;
      void runStartupAutoPull();
    }, delay);

    return () => {
      clearTimeout(timeoutId);
    };
  }, [runStartupAutoPull]);

  // If the repository opens after the startup delay elapses, trigger pending auto-pull once.
  useEffect(() => {
    void runStartupAutoPull();
  }, [runStartupAutoPull]);

  // Start polling when git repo is open
  useStatusPolling({
    enabled: Boolean(repoPath && repoInfo?.isRepo && !isCommitting),
    repositoryKey: repoPath,
    intervalMs: STATUS_POLL_INTERVAL,
    onInitialRefresh: refreshAll,
    onRefreshStatus: refreshStatus,
  });

  // Discover online metadata after the default-branch hook has reset for the
  // new project and the initial cached refresh has started.
  useEffect(() => {
    if (repoPath && repoInfo?.isRepo && projectOpening.status === 'ready') {
      void refreshProjectDefaultBranch(true, repoPath);
    }
  }, [repoPath, repoInfo?.isRepo, projectOpening.status, refreshProjectDefaultBranch]);

  // Event-based refresh for file changes
  useEffect(() => {
    if (!repoPath || !repoInfo?.isRepo) return;
    
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const normalizedRepoPath = repoPath.replace(/\\/g, '/');
    
    const handleFilesChanged = (event: {
      data?: {
        path?: string;
        eventType?: string;
        isDir?: boolean;
      };
    }) => {
      const changedPath = event.data?.path;
      const eventType = event.data?.eventType;
      const isDir = event.data?.isDir;

      if (!isDir && changedPath && (eventType === 'write' || eventType === 'rename' || eventType === 'remove')) {
        const normalizedChangedPath = changedPath.replace(/\\/g, '/');
        const repoPrefix = `${normalizedRepoPath}/`;

        if (normalizedChangedPath.startsWith(repoPrefix)) {
          const relativePath = normalizedChangedPath.slice(repoPrefix.length);

          // Ignore internal git metadata updates.
          if (relativePath && !relativePath.startsWith('.git/')) {
            invalidateExplorerPreviewsForFile(relativePath);
          }
        }
      }

      if (timeoutId) {
        clearTimeout(timeoutId);
      }
      timeoutId = setTimeout(() => {
        if (!isCommitting) refreshStatus();
      }, 300);
    };
    
    const unsubscribe = onEvent('files-changed', handleFilesChanged);
    
    return () => {
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
      if (typeof unsubscribe === 'function') {
        unsubscribe();
      }
    };
  }, [repoPath, repoInfo?.isRepo, isCommitting, refreshStatus, invalidateExplorerPreviewsForFile]);

  // Reset conflict check state when local changes are detected
  useEffect(() => {
    if (repoStatus?.hasChanges && conflictCheckResult) {
      if (conflictedFiles.length > 0) {
        return;
      }
      if (conflictCheckResult.success && !conflictCheckResult.hasConflicts) {
        return;
      }
      setConflictCheckResult(null);
      setConflictedFiles([]);
      setSelectedConflictFile(null);
      setFileResolutions({});
      setMergeState(null);
      setConflictSidesInfo(null);
    }
  }, [repoStatus?.hasChanges, conflictCheckResult, conflictedFiles.length]);

  // Listen for folder-selected event from native menu
  useEffect(() => {
    const unsubscribe = onEvent('folder-selected', async (event: { data?: string }) => {
      if (event.data) {
        await openFolder(event.data);
      }
    });
    
    return () => {
      unsubscribe();
    };
  }, [openFolder]);

  // Listen for folder-closed event from native menu
  useEffect(() => {
    const unsubscribe = onEvent('folder-closed', async () => {
      await closeRepo();
    });
    
    return () => {
      unsubscribe();
    };
  }, [closeRepo]);

  // Listen for file:reveal-in-finder event from native menu
  useEffect(() => {
    const unsubscribe = onEvent('file:reveal-in-finder', async () => {
      if (projectOpening.status !== 'ready') return;
      if (repoPath) {
        const result = await RevealInFinder(repoPath);
        if (!result.success && result.error) {
          toast.error(result.error);
        }
      } else {
        toast.error('No folder is currently open');
      }
    });
    
    return () => {
      unsubscribe();
    };
  }, [repoPath, projectOpening.status]);

  // Listen for file:open-in-terminal event from native menu
  useEffect(() => {
    const unsubscribe = onEvent('file:open-in-terminal', async () => {
      if (projectOpening.status !== 'ready') return;
      if (repoPath) {
        const result = await OpenInTerminal(repoPath);
        if (!result.success && result.error) {
          toast.error(result.error);
        }
      } else {
        toast.error('No folder is currently open');
      }
    });
    
    return () => {
      unsubscribe();
    };
  }, [repoPath, projectOpening.status]);

  // Refresh branches when repo changes
  useEffect(() => {
    if (repoPath) {
      refreshBranches();
    }
  }, [repoPath, refreshBranches]);

  // ===== Memoized Context Value =====
  const value = useMemo<RepoContextValue>(() => ({
    // State
    projectOpening,
    initialProjectData,
    projectWatcherReady,
    sharedUpdateStatus,
    repoPath,
    repoInfo,
    repoStatus,
    commits: graphCommits,
    graphCommits,
    historyStatus,
    branches,
    selectedFileIndex,
    setSelectedFileIndex,
    excludedSavePaths,
    toggleSavePath,
    
    // v2: Selection state
    selectedCommit,
    selectedCommitFile,
    currentDiff,
    
    // Loading states
    isLoading,
    isSyncing,
    isCommitting,
    isDiffLoading,
    gitInstalled,
    lfsInstalled,
    isInstallingPackages,
    packagesInstallMessage,
    packagesInstallPercent,

    // Global operation lock
    operationInProgress,
    operationLabel,
    
    // Remote state
    hasRemote,
    refreshRemotes,

    // Repository settings (protected branches, fetch options)
    repoSettings,
    refreshRepoSettings,
    ...projectDefaultState,
    
    // Progress modal state
    progressModal,
    generatePreview,
    ldsdkEnabled,
    previewNotification,
    dismissPreviewNotification,
    dismissSyncProgress,
    
    // Feedback
    showMessage,

    // Non-git folder prompt state
    nonGitFolderPromptPath,
    dismissNonGitFolderPrompt,
    gitIdentityPrompt,
    configureGitIdentity,
    submitGitIdentityPrompt,
    cancelGitIdentityPrompt,
    defaultBranchSyncPrompt,
    confirmDefaultBranchSync,
    cancelDefaultBranchSync,
    
    // Actions
    openRepo,
    openFolder,
    closeRepo,
    startTracking,
    installRequiredPackages,
    commitChanges,
    syncRepo,
    refreshStatus,
    refreshCommits,
    refreshAll,
    
    // v2: Diff actions
    loadWorkingDiff,
    selectCommit,
    loadCommitFileDiff,
    clearSelection,
    
    // v2: Branch actions
    refreshBranches,
    switchBranch,
    createBranch,
    renameBranch,
    deleteBranch,
    branchAndCommit,
    
    // v2: Recovery actions
    undoLastCommit,
    discardAllChanges,
    discardFileChanges,
    rewindToLastSnapshot,
    
    // v2: Conflict checking actions
    conflictedFiles,
    selectedConflictFile,
    setSelectedConflictFile,
    conflictCheckResult,
    mergeReviewFiles,
    isLoadingMergeReviewFiles,
    isCheckingConflicts,
    loadMergeReviewFiles,
    loadMergeReviewFileDiff,
    checkConflictsOnly,
    startMerge,
    checkBranchConflicts,
    clearConflicts,
    detectedParentBranch,
    fetchParentBranch,
    conflictSidesInfo,
    
    // v2: Merge options
    isSquashMerge,
    setIsSquashMerge,
    
    // v2: Conflict resolution actions
    fileResolutions,
    setFileResolution,
    mergeState,
    isResolvingConflict,
    loadConflictResolutionData,
    resolveConflictWithDecisions,
    resolveConflict,
    applyAllResolutions,
    abortMerge,
    completeMerge,
    refreshMergeState,

    // v2: Stuck state recovery actions
    abortCurrentOperation,
    abortCherryPick,
    continueCherryPick,
    skipCherryPickCommit,
    restoreFileAtCommit,
    revertCommit,
    abortRevert,
    continueRevert,
    skipRevertCommit,
    abortBisect,
    getBisectState,
    abortAM,
    skipAMPatch,
    createBranchFromDetached,
    removeAllStaleLocks,

    // GitHub Integration (Phase 2)
    ghInstalled,
    ghVersion,
    ghAuthStatus,
    isOffline,
    isCheckingGhAuth,
    isStartingGitHubLogin,
    ghRepos,
    isLoadingGhRepos,
    changeRequestRepository,
    changeRequestViewerLogin,
    changeRequests,
    omittedExternalChangeRequestCount,
    changeRequestsMayHaveMore,
    isLoadingChangeRequests,
    changeRequestError,
    selectedChangeRequest,
    changeRequestFiles,
    changeRequestTotalFiles,
    isChangeRequestFilesTruncated,
    selectedChangeRequestFilePath,
    isLoadingChangeRequestDetail,
    changeRequestDetailError,
    changeRequestSnapshot,
    isPreparingChangeRequestSnapshot,
    changeRequestSnapshotError,
    changeRequestCreateEligibility,
    isCreatingChangeRequest,
    checkGitHubAuth,
    loginGitHub,
    startGitHubLogin,
    completeGitHubLogin,
    cancelGitHubLogin,
    logoutGitHub,
    loadGitHubRepos,
    cloneGitHubRepo,
    publishToGitHub,
    loadUserOrganizations,
    loadChangeRequests,
    selectChangeRequest,
    selectChangeRequestFile,
    returnToChangeRequestOverview,
    clearChangeRequestState,
    checkChangeRequestCreateEligibility,
    loadChangeRequestTargets,
    findOpenChangeRequestForBranch,
    createChangeRequest,

    // Project creation (Welcome Screen)
    createProject,
  }), [
    projectOpening, initialProjectData, projectWatcherReady, sharedUpdateStatus,
    repoPath, repoInfo, repoStatus, graphCommits, historyStatus, branches, selectedFileIndex,
    excludedSavePaths, toggleSavePath,
    selectedCommit, selectedCommitFile, currentDiff,
    isLoading, isSyncing, isCommitting, isDiffLoading,
    gitInstalled, lfsInstalled, isInstallingPackages, packagesInstallMessage, packagesInstallPercent,
    operationInProgress, operationLabel,
    hasRemote, refreshRemotes,
    repoSettings, refreshRepoSettings, projectDefaultState,
    progressModal, dismissSyncProgress, generatePreview, ldsdkEnabled, previewNotification, dismissPreviewNotification,
    showMessage,
    nonGitFolderPromptPath, dismissNonGitFolderPrompt,
    gitIdentityPrompt, configureGitIdentity, submitGitIdentityPrompt, cancelGitIdentityPrompt,
    defaultBranchSyncPrompt, confirmDefaultBranchSync, cancelDefaultBranchSync,
    openRepo, openFolder, closeRepo, startTracking, installRequiredPackages, commitChanges, syncRepo, refreshStatus, refreshCommits, refreshAll,
    loadWorkingDiff, selectCommit, loadCommitFileDiff, clearSelection,
    refreshBranches, switchBranch, createBranch, renameBranch, deleteBranch, branchAndCommit,
    undoLastCommit, discardAllChanges, discardFileChanges, rewindToLastSnapshot,
    conflictedFiles, selectedConflictFile, conflictCheckResult, isCheckingConflicts, 
    mergeReviewFiles, isLoadingMergeReviewFiles,
    loadMergeReviewFiles, loadMergeReviewFileDiff,
    checkConflictsOnly, startMerge, checkBranchConflicts, clearConflicts,
    detectedParentBranch, fetchParentBranch, conflictSidesInfo,
    isSquashMerge,
    fileResolutions, setFileResolution, mergeState, isResolvingConflict,
    loadConflictResolutionData, resolveConflictWithDecisions,
    resolveConflict, applyAllResolutions, abortMerge, completeMerge, refreshMergeState,
    abortCurrentOperation,
    abortCherryPick, continueCherryPick, skipCherryPickCommit,
    restoreFileAtCommit,
    revertCommit, abortRevert, continueRevert, skipRevertCommit,
    abortBisect, getBisectState,
    abortAM, skipAMPatch,
    createBranchFromDetached,
    removeAllStaleLocks,
    // GitHub dependencies
    ghInstalled, ghVersion, ghAuthStatus, isOffline, isCheckingGhAuth, isStartingGitHubLogin, ghRepos, isLoadingGhRepos,
    changeRequestRepository, changeRequestViewerLogin, changeRequests, omittedExternalChangeRequestCount, changeRequestsMayHaveMore, isLoadingChangeRequests, changeRequestError,
    selectedChangeRequest, changeRequestFiles, changeRequestTotalFiles, isChangeRequestFilesTruncated, selectedChangeRequestFilePath, isLoadingChangeRequestDetail, changeRequestDetailError,
    changeRequestSnapshot, isPreparingChangeRequestSnapshot, changeRequestSnapshotError,
    changeRequestCreateEligibility, isCreatingChangeRequest,
    checkGitHubAuth, loginGitHub, startGitHubLogin, completeGitHubLogin, cancelGitHubLogin, logoutGitHub, loadGitHubRepos, cloneGitHubRepo, publishToGitHub, loadUserOrganizations, loadChangeRequests, selectChangeRequest, selectChangeRequestFile, returnToChangeRequestOverview, clearChangeRequestState,
    checkChangeRequestCreateEligibility, loadChangeRequestTargets, findOpenChangeRequestForBranch, createChangeRequest,
    createProject,
  ]);

  return (
    <RepoContext.Provider value={value}>
      {children}
    </RepoContext.Provider>
  );
}

/**
 * useRepo - Hook to access repository context.
 * Must be used within a RepoProvider.
 */
export function useRepo(): RepoContextValue {
  const context = useContext(RepoContext);
  if (!context) {
    // During React Fast Refresh (HMR), context identity can break when
    // createContext() re-executes in the updated module. The Provider still
    // holds the old context reference while consumers get the new one.
    // Force a full page reload instead of crashing with a white screen.
    if (import.meta.hot) {
      import.meta.hot.invalidate('RepoContext identity changed during HMR');
      return {} as RepoContextValue;
    }
    throw new Error('useRepo must be used within a RepoProvider');
  }
  return context;
}
