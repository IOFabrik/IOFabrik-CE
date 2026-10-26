import { act, render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

const {
  DetectRepo,
  Status,
  CommitAll,
  GetCommitGraph,
  ListMergeReviewFiles,
  DiffMergeReviewFileRaw,
  Branches,
  GetMergeState,
  GetConflictedFiles,
  IsGHInstalled,
  IsLFSInstalled,
  GetGHVersion,
  GetGitVersion,
  AuthStatus,
  InitializeLFS,
  GetPresetPatterns,
  TrackPattern,
  SyncWithProgress,
  Pull,
  EnsurePortableToolchainIfNeeded,
  GetAppSettings,
  SaveAppSettings,
  EnsureIdentity,
  GetUserProfile,
  SetUserProfile,
  WatchDirectory,
  StopWatching,
  GetRemotes,
  GetSettings,
  StartBackgroundTasks,
  StopBackgroundTasks,
  EnsureIOFabrikDir,
  RequiresSyncConfirmation,
  GetProjectDefaultBranch,
  RefreshProjectDefaultBranch,
  On,
} = vi.hoisted(() => ({
  DetectRepo: vi.fn(),
  Status: vi.fn(),
  CommitAll: vi.fn(),
  GetCommitGraph: vi.fn(),
  ListMergeReviewFiles: vi.fn(),
  DiffMergeReviewFileRaw: vi.fn(),
  Branches: vi.fn(),
  GetMergeState: vi.fn(),
  GetConflictedFiles: vi.fn(),
  IsGHInstalled: vi.fn(),
  IsLFSInstalled: vi.fn(),
  GetGHVersion: vi.fn(),
  GetGitVersion: vi.fn(),
  AuthStatus: vi.fn(),
  InitializeLFS: vi.fn(),
  GetPresetPatterns: vi.fn(),
  TrackPattern: vi.fn(),
  SyncWithProgress: vi.fn(),
  Pull: vi.fn(),
  EnsurePortableToolchainIfNeeded: vi.fn(),
  GetAppSettings: vi.fn(),
  SaveAppSettings: vi.fn(),
  EnsureIdentity: vi.fn(),
  GetUserProfile: vi.fn(),
  SetUserProfile: vi.fn(),
  WatchDirectory: vi.fn(),
  StopWatching: vi.fn(),
  GetRemotes: vi.fn(),
  GetSettings: vi.fn(),
  StartBackgroundTasks: vi.fn(),
  StopBackgroundTasks: vi.fn(),
  EnsureIOFabrikDir: vi.fn(),
  RequiresSyncConfirmation: vi.fn(),
  GetProjectDefaultBranch: vi.fn(),
  RefreshProjectDefaultBranch: vi.fn(),
  On: vi.fn(),
}));

vi.mock('../../auth/context/AuthContext', () => ({
  useAuth: () => ({
    userName: 'Test User',
    userEmail: 'test@iofabrik.com',
  }),
}));

vi.mock('../../../../bindings/iofabrik/services/previewgenerationservice', () => ({
  GeneratePreview: vi.fn(),
  DiscardPreview: vi.fn(),
}));

vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  DetectRepo,
  Status,
  CommitAll,
  GetCommitGraph,
  ShowCommit: vi.fn(),
  DiffWorkingRaw: vi.fn(),
  DiffCommitFileRaw: vi.fn(),
  ListMergeReviewFiles,
  DiffMergeReviewFileRaw,
  Branches,
  CheckoutBranch: vi.fn(),
  CreateBranchAndCheckout: vi.fn(),
  StashAndSwitchBranch: vi.fn(),
  ResetSoftHead: vi.fn(),
  ResetHardHead: vi.fn(),
  DiscardAll: vi.fn(),
  DiscardFile: vi.fn(),
  InitRepo: vi.fn(),
  CheckBranchConflicts: vi.fn(),
  GetParentBranch: vi.fn(),
  GetMergeState,
  GetConflictedFiles,
  StartMergeWithOptions: vi.fn(),
  EnsureChangeRequestSnapshotsLocal: vi.fn(),
  EnsureChangeRequestFileContent: vi.fn(),
  ClearChangeRequestSnapshot: vi.fn(),
  ClearChangeRequestSnapshots: vi.fn(),
  ResolveConflictKeepOurs: vi.fn(),
  ResolveConflictKeepTheirs: vi.fn(),
  ResolveConflictKeepBoth: vi.fn(),
  AbortMerge: vi.fn(),
  CompleteMerge: vi.fn(),
  GetConflictSidesInfo: vi.fn(),
  AbortCurrentOperation: vi.fn(),
  AbortCherryPick: vi.fn(),
  ContinueCherryPick: vi.fn(),
  SkipCherryPickCommit: vi.fn(),
  AbortRevert: vi.fn(),
  ContinueRevert: vi.fn(),
  SkipRevertCommit: vi.fn(),
  RevertCommit: vi.fn(),
  AbortBisect: vi.fn(),
  GetBisectState: vi.fn(),
  AbortAM: vi.fn(),
  SkipAMPatch: vi.fn(),
  CreateBranchFromDetached: vi.fn(),
  RemoveAllStaleLocks: vi.fn(),
  GetGitVersion,
  Pull,
}));

vi.mock('../../../../bindings/iofabrik/services/githubservice', () => ({
  IsGHInstalled,
  GetGHVersion,
  AuthLogin: vi.fn(),
  AuthLoginStart: vi.fn(),
  AuthLoginComplete: vi.fn(),
  AuthLoginCancel: vi.fn(),
  AuthLogout: vi.fn(),
  AuthStatus,
  RepoList: vi.fn(),
  RepoClone: vi.fn(),
  RepoCreateFromLocal: vi.fn(),
  ListUserOrganizations: vi.fn(),
}));

vi.mock('../../../../bindings/iofabrik/services/lfsservice', () => ({
  InitializeLFS,
  IsLFSInstalled,
  GetPresetPatterns,
  TrackPattern,
}));

vi.mock('../../../../bindings/iofabrik/services/localbinservice', () => ({
  EnsurePortableToolchainIfNeeded,
}));

vi.mock('../../../../bindings/iofabrik/services/progressservice', () => ({
  SyncWithProgress,
}));

vi.mock('../../../../bindings/iofabrik/services/integrationsessionservice', () => ({
  RequiresSyncConfirmation,
}));

vi.mock('../../../../bindings/iofabrik/services/settingsservice', () => ({
  GetAppSettings,
  SaveAppSettings,
  EnsureIdentity,
  GetUserProfile,
  SetUserProfile,
}));

vi.mock('../../../../bindings/iofabrik/services/filewatcherservice', () => ({
  WatchDirectory,
  StopWatching,
}));

vi.mock('../../../../bindings/iofabrik/services/repositorysettingsservice', () => ({
  GetProjectDefaultBranch,
  RefreshProjectDefaultBranch,
  SetProjectDefaultBranch: vi.fn(),
  ClearProjectDefaultFallback: vi.fn(),
  GetRemotes,
  WriteRepoLocalConfig: vi.fn(),
  EnsureIOFabrikDir,
  GetSettings,
  StartBackgroundTasks,
  StopBackgroundTasks,
  ApplyGitignoreTemplate: vi.fn(),
}));

vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({
  RevealInFinder: vi.fn(),
  OpenInTerminal: vi.fn(),
}));

vi.mock('../../../shared/utils/recentFolders', () => ({
  addRecentFolder: vi.fn(),
}));

vi.mock('../../../viewers/registry/viewer-cache', () => ({
  clearViewerCache: vi.fn(),
}));

vi.mock('../../../viewers/components/file/l5x', () => ({
  clearAllTabStates: vi.fn(),
}));

vi.mock('@wailsio/runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@wailsio/runtime')>();
  return {
    ...actual,
    Events: {
      On,
    },
  };
});

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

import { RepoProvider, useRepo } from './RepoContext';
import { toast } from 'sonner';

function CaptureRepoApi({ onReady }: { onReady: (api: ReturnType<typeof useRepo>) => void }): null {
  const api = useRepo();
  onReady(api);
  return null;
}

function renderHarness(onReady: (api: ReturnType<typeof useRepo>) => void): void {
  const Wrapper = ({ children }: { children: ReactNode }) => <RepoProvider>{children}</RepoProvider>;
  render(
    <Wrapper>
      <CaptureRepoApi onReady={onReady} />
    </Wrapper>,
  );
}

describe('RepoContext project operations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    On.mockImplementation(() => vi.fn());

    DetectRepo.mockResolvedValue({ path: '/tmp/repo', isRepo: true, branch: 'main', hasError: false });
    Status.mockResolvedValue({
      branch: 'main',
      ahead: 0,
      behind: 0,
      changedFiles: [],
      hasChanges: false,
      hasUpstream: true,
      totalLocalCommits: 0,
      hasError: false,
    });
    CommitAll.mockResolvedValue({ success: true, message: 'ok' });
    GetCommitGraph.mockResolvedValue({ hasError: false, commits: [] });
    ListMergeReviewFiles.mockResolvedValue([]);
    DiffMergeReviewFileRaw.mockResolvedValue(null);
    Branches.mockResolvedValue({ hasError: false, current: 'main', local: [], remote: [] });
    GetMergeState.mockResolvedValue({ inMerge: false, inRebase: false, hasConflicts: false });
    GetConflictedFiles.mockResolvedValue([]);

    IsGHInstalled.mockResolvedValue(false);
    IsLFSInstalled.mockResolvedValue(true);
    GetGHVersion.mockResolvedValue('');
    GetGitVersion.mockResolvedValue('2.45.0');
    AuthStatus.mockResolvedValue(null);

    InitializeLFS.mockResolvedValue({ success: true });
    GetPresetPatterns.mockResolvedValue([]);
    TrackPattern.mockResolvedValue({ success: true });

    SyncWithProgress.mockResolvedValue({ success: true, outcome: 'synced', message: 'Synced successfully' });
    RequiresSyncConfirmation.mockResolvedValue(false);
    GetProjectDefaultBranch.mockResolvedValue({ effectiveBranch: 'main', identity: 'known', choices: ['main'] });
    RefreshProjectDefaultBranch.mockResolvedValue({ effectiveBranch: 'main', identity: 'known', choices: ['main'] });
    Pull.mockResolvedValue({ success: true, message: 'Already up to date' });
    EnsurePortableToolchainIfNeeded.mockResolvedValue({ success: true });

    GetAppSettings.mockResolvedValue({ lastRepoPath: '' });
    SaveAppSettings.mockResolvedValue({ success: true });
    EnsureIdentity.mockResolvedValue({ wasAutoSet: false, name: '', email: '' });
    GetUserProfile.mockResolvedValue({ name: 'Test User', email: 'test@iofabrik.com' });
    SetUserProfile.mockResolvedValue({ success: true, message: 'saved' });

    WatchDirectory.mockResolvedValue({ success: true });
    StopWatching.mockResolvedValue({ success: true });

    GetRemotes.mockResolvedValue(['origin']);
    GetSettings.mockResolvedValue({ fetchSettings: { pruneStaleBranches: true, fetchTags: true } });
    StartBackgroundTasks.mockResolvedValue({ success: true });
    StopBackgroundTasks.mockResolvedValue({ success: true });
    EnsureIOFabrikDir.mockResolvedValue({ success: true });
  });

  it('detects the remote when opening a project', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    renderHarness((value) => {
      api = value;
    });

    await waitFor(() => expect(api).not.toBeNull());

    await act(async () => {
      await api!.openRepo('/tmp/repo-with-remote');
    });

    expect(api!.hasRemote).toBe(true);
    expect(WatchDirectory).toHaveBeenCalledWith('/tmp/repo-with-remote');
  });

  it('cleans up the previous project and immediately loads the newly opened project', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    const closedPreviews = vi.fn();
    window.addEventListener('iofabrik:explorer-close-all-previews', closedPreviews);
    DetectRepo.mockImplementation(async (path: string) => ({
      path,
      isRepo: true,
      branch: path,
      hasError: false,
    }));
    Status.mockImplementation(async (path: string) => ({
      hasError: false,
      branch: path,
      hasChanges: true,
      changedFiles: [{ path: `${path.slice(5)}.txt`, status: 'modified' }],
    }));
    GetCommitGraph.mockImplementation(async (path: string) => ({
      hasError: false,
      commits: [{ hash: path, message: path, author: 'Engineer', date: '2026-10-02' }],
    }));
    renderHarness((value) => {
      api = value;
    });
    try {
      await act(async () => {
        await api!.openFolder('/tmp/project-a');
      });
      await waitFor(() => expect(api?.repoStatus?.branch).toBe('/tmp/project-a'));
      await act(async () => {
        await api!.openFolder('/tmp/project-b');
      });
      await waitFor(() => expect(api?.repoStatus?.branch).toBe('/tmp/project-b'));
      expect(api!.graphCommits[0].hash).toBe('/tmp/project-b');
      expect(StopBackgroundTasks).toHaveBeenCalledWith('/tmp/project-a');
      expect(StopWatching).toHaveBeenCalledTimes(1);
      expect(closedPreviews).toHaveBeenCalledTimes(1);
      expect(StopBackgroundTasks.mock.invocationCallOrder[0]).toBeLessThan(
        StartBackgroundTasks.mock.invocationCallOrder[1]
      );
    } finally {
      window.removeEventListener('iofabrik:explorer-close-all-previews', closedPreviews);
    }
  });

  it('ignores previous-project status and history responses that finish after switching', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    renderHarness((value) => {
      api = value;
    });
    await act(async () => {
      await api!.openFolder('/tmp/project-a');
    });
    let resolveStatus!: (value: unknown) => void;
    let resolveHistory!: (value: unknown) => void;
    Status.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStatus = resolve;
        })
    );
    GetCommitGraph.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveHistory = resolve;
        })
    );
    const oldRefresh = api!.refreshAll();
    await act(async () => {
      await api!.openFolder('/tmp/project-b');
    });
    await act(async () => {
      resolveStatus({
        branch: 'old-branch',
        hasError: false,
        changedFiles: [{ path: 'old.txt', status: 'modified' }],
      });
      resolveHistory({
        hasError: false,
        commits: [{ hash: 'old-history', message: 'Old project', date: '2026-10-02' }],
      });
      await oldRefresh;
    });
    expect(api!.repoStatus?.branch).toBe('main');
    expect(api!.repoStatus?.changedFiles).toEqual([]);
    expect(api!.graphCommits).toEqual([]);
  });

  it('ignores old-project refresh callbacks started after the new project opens', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    Status.mockImplementation(async (path: string) => ({
      hasError: false,
      branch: path,
      hasChanges: false,
      changedFiles: [],
    }));
    renderHarness((value) => {
      api = value;
    });
    await act(async () => {
      await api!.openFolder('/tmp/project-a');
    });
    const refreshPreviousProject = api!.refreshAll;
    await act(async () => {
      await api!.openFolder('/tmp/project-b');
    });
    await waitFor(() => expect(api?.repoStatus?.branch).toBe('/tmp/project-b'));
    await act(async () => {
      await refreshPreviousProject();
    });
    expect(api!.repoStatus?.branch).toBe('/tmp/project-b');
  });

  it('opens a project when remote detection fails', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    renderHarness((value) => {
      api = value;
    });

    await waitFor(() => expect(api).not.toBeNull());
    GetRemotes.mockRejectedValueOnce(new Error('remotes unavailable'));

    await act(async () => {
      await api!.openRepo('/tmp/repo-remote-error');
    });

    expect(api!.repoPath).toBe('/tmp/repo-remote-error');
    expect(api!.hasRemote).toBe(false);
    expect(WatchDirectory).toHaveBeenCalledWith('/tmp/repo-remote-error');
  });

  it('settles Sync and refreshes independently of retained logs and dismissal', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    renderHarness((value) => {
      api = value;
    });

    await waitFor(() => expect(api).not.toBeNull());

    await act(async () => {
      await api!.openRepo('/tmp/repo-sync');
    });

    await act(async () => {
      await api!.syncRepo();
    });

    expect(api!.progressModal.isOpen).toBe(true);
    expect(api!.progressModal.result).toEqual({ success: true });
    expect(api!.isSyncing).toBe(false);
    expect(api!.operationInProgress).toBe(false);
    expect(toast.success).toHaveBeenCalledWith('Synced successfully', expect.any(Object));
    expect(Status).toHaveBeenCalledWith('/tmp/repo-sync');
    const refreshCount = Status.mock.calls.length;
    await act(async () => api!.dismissSyncProgress());
    expect(api!.progressModal.isOpen).toBe(false);
    expect(Status).toHaveBeenCalledTimes(refreshCount);
    expect(toast.success).toHaveBeenCalledTimes(1);
  });

  it('captures logs before calling Sync and uses the final snapshot for undelivered output', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    renderHarness((value) => { api = value; });
    await act(async () => api!.openRepo('/tmp/repo-sync'));
    let finish: (value: object) => void = () => {};
    let receive: (event: { data: { operationId: string; output: string } }) => void = () => {};
    let operationId = '';
    SyncWithProgress.mockImplementationOnce((_path, id) => {
      operationId = id;
      receive = On.mock.calls.find(([name]) => name === 'git-progress')![1];
      receive({ data: { operationId: 'old-sync', output: 'wrong operation' } });
      receive({ data: { operationId: id, output: 'Beginning\n10%\r20%\r' } });
      return new Promise((resolve) => { finish = resolve; });
    });
    let pending!: Promise<boolean>;
    await act(async () => { pending = api!.syncRepo(); });
    expect(api!.progressModal.logs).toBe('Beginning\n20%');
    expect(api!.isSyncing).toBe(true);
    await act(async () => api!.dismissSyncProgress());
    expect(api!.progressModal.isOpen).toBe(true);

    await act(async () => {
      finish({ success: true, output: 'Beginning\n100%\nlast partial' });
      await pending;
    });
    expect(api!.progressModal.logs).toBe('Beginning\n100%\nlast partial');
    await act(async () => receive({ data: { operationId, output: 'late completed output' } }));
    expect(api!.progressModal.logs).toBe('Beginning\n100%\nlast partial');
    const subscription = On.mock.calls.findIndex(([name]) => name === 'git-progress');
    expect(On.mock.results[subscription].value).toHaveBeenCalledTimes(1);

    await act(async () => {
      await api!.syncRepo();
      receive({ data: { operationId, output: 'late old output' } });
    });
    expect(api!.progressModal.logs).not.toContain('late old output');
    expect(api!.progressModal.logs).not.toContain('Beginning');
  });

  it.each(['result', 'exception', 'subscription'])('retains failed Sync diagnostics without raw error toasts (%s)', async (failure) => {
    let api: ReturnType<typeof useRepo> | null = null;
    renderHarness((value) => { api = value; });
    await act(async () => api!.openRepo('/tmp/repo-sync'));
    const rawError = 'fatal: could not authenticate private remote';
    if (failure === 'result') {
      SyncWithProgress.mockResolvedValueOnce({ success: false, outcome: 'failed', error: rawError, output: rawError });
    } else if (failure === 'exception') {
      SyncWithProgress.mockRejectedValueOnce(new Error(rawError));
    } else {
      On.mockImplementationOnce(() => { throw new Error(rawError); });
    }
    const refreshCount = Status.mock.calls.length;
    await act(async () => { expect(await api!.syncRepo()).toBe(false); });
    expect(api!.progressModal).toMatchObject({ isOpen: true, result: { success: false }, logs: rawError });
    expect(api!.isSyncing).toBe(false);
    expect(api!.operationInProgress).toBe(false);
    expect(Status.mock.calls.length).toBeGreaterThan(refreshCount);
    expect(toast.error).toHaveBeenCalledWith('Sync could not finish. View logs for details.', expect.any(Object));
    expect(JSON.stringify(vi.mocked(toast.error).mock.calls)).not.toContain(rawError);
    await act(async () => api!.closeRepo());
    expect(api!.progressModal).toMatchObject({ isOpen: false, logs: '' });
  });

  it('requires confirmation before syncing the actual default branch', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    renderHarness((value) => {
      api = value;
    });
    await waitFor(() => expect(api).not.toBeNull());

    await act(async () => {
      await api!.openRepo('/tmp/default-sync');
    });
    RequiresSyncConfirmation.mockResolvedValueOnce(true);

    let syncPromise: Promise<boolean> | null = null;
    await act(async () => {
      syncPromise = api!.syncRepo();
      await Promise.resolve();
    });

    expect(api!.defaultBranchSyncPrompt).toEqual({ isOpen: true, branch: 'main' });
    expect(SyncWithProgress).not.toHaveBeenCalled();

    await act(async () => {
      api!.confirmDefaultBranchSync();
      await syncPromise;
    });
    expect(SyncWithProgress).toHaveBeenCalledTimes(1);
  });

  it.each(['confirm', 'cancel', 'switch', 'lookup-failure'] as const)(
    'handles unknown-default Sync: %s', async (choice) => {
      let api: ReturnType<typeof useRepo> | null = null;
      GetProjectDefaultBranch.mockResolvedValue({ effectiveBranch: '', identity: 'unknown', choices: [] });
      RefreshProjectDefaultBranch.mockResolvedValue({ effectiveBranch: '', identity: 'unknown', choices: [] });
      renderHarness((value) => { api = value; });
      await waitFor(() => expect(api).not.toBeNull());
      await act(async () => { await api!.openRepo('/tmp/unknown-sync'); });
      if (choice === 'lookup-failure') {
        RequiresSyncConfirmation.mockRejectedValueOnce(new Error('unavailable'));
      } else {
        RequiresSyncConfirmation.mockResolvedValueOnce(true);
      }
      let syncPromise: Promise<boolean> | null = null;
      await act(async () => { syncPromise = api!.syncRepo(); });
      expect(api!.defaultBranchSyncPrompt?.isOpen).toBe(true);
      expect(api!.projectDefaultBranchPrompt).toBeNull();
      expect(SyncWithProgress).not.toHaveBeenCalled();
      let result: boolean | null = null;
      await act(async () => {
        if (choice === 'switch') await api!.openRepo('/tmp/other-project');
        else if (choice === 'cancel') api!.cancelDefaultBranchSync();
        else api!.confirmDefaultBranchSync();
      });
      await act(async () => { result = await syncPromise; });
      const proceeds = choice === 'confirm' || choice === 'lookup-failure';
      expect(result).toBe(proceeds);
      expect(SyncWithProgress).toHaveBeenCalledTimes(proceeds ? 1 : 0);
      expect(api!.defaultBranchSyncPrompt).toBeNull();
    },
  );

  it('ignores a Sync classification completed after switching projects', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    renderHarness((value) => { api = value; });
    await waitFor(() => expect(api).not.toBeNull());
    await act(async () => { await api!.openRepo('/tmp/first-sync'); });
    let resolveClassification!: (value: boolean) => void;
    RequiresSyncConfirmation.mockReturnValueOnce(new Promise<boolean>((resolve) => { resolveClassification = resolve; }));
    let syncPromise: Promise<boolean> | null = null;
    await act(async () => { syncPromise = api!.syncRepo(); });
    await act(async () => { await api!.openRepo('/tmp/second-sync'); });
    await act(async () => { resolveClassification(true); expect(await syncPromise).toBe(false); });
    expect(api!.defaultBranchSyncPrompt).toBeNull();
    expect(SyncWithProgress).not.toHaveBeenCalled();
  });

  it('closes Sync progress without completion messages when decisions are needed', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    renderHarness((value) => {
      api = value;
    });
    await waitFor(() => expect(api).not.toBeNull());

    await act(async () => {
      await api!.openRepo('/tmp/default-conflict');
    });
    RequiresSyncConfirmation.mockResolvedValueOnce(true);
    SyncWithProgress.mockResolvedValueOnce({
      success: false,
      outcome: 'needs-decisions',
      message: 'Files need decisions',
    });

    let syncPromise: Promise<boolean> | null = null;
    await act(async () => {
      syncPromise = api!.syncRepo();
      await Promise.resolve();
      api!.confirmDefaultBranchSync();
      await syncPromise;
    });

    expect(api!.progressModal.isOpen).toBe(false);
    expect(api!.isSyncing).toBe(false);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('preserves merge review target and source refs from the backend payload', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    renderHarness((value) => {
      api = value;
    });

    await waitFor(() => expect(api).not.toBeNull());

    await act(async () => {
      await api!.openRepo('/tmp/repo-merge-review');
    });

    DiffMergeReviewFileRaw.mockResolvedValueOnce({
      path: 'Programs/Mixer.L5X',
      oldPath: 'Programs/Mixer.L5X',
      status: 'modified',
      binary: false,
      rawDiff: '@@ -1 +1 @@',
      hasError: false,
      targetRef: 'origin/main',
      sourceRef: 'feature/plc-update',
    });

    let diffResult = null;
    await act(async () => {
      diffResult = await api!.loadMergeReviewFileDiff('Programs/Mixer.L5X', 'main', 'feature/plc-update');
    });

    expect(DiffMergeReviewFileRaw).toHaveBeenCalledWith(
      '/tmp/repo-merge-review',
      'main',
      'feature/plc-update',
      'Programs/Mixer.L5X',
    );
    expect(diffResult).toEqual(expect.objectContaining({
      targetRef: 'origin/main',
      sourceRef: 'feature/plc-update',
    }));
  });

});
