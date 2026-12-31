import { act, render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  authState,
  DetectRepo,
  Status,
  CommitAll,
  GetCommitGraph,
  ShowCommit,
  DiffCommitFileRaw,
  Branches,
  GetMergeState,
  CreateChangeRequest,
  GetChangeRequest,
  ListChangeRequestFiles,
  ListChangeRequests,
  EnsureChangeRequestSnapshotsLocal,
  IsLFSInstalled,
  GetGitVersion,
  AuthStatus,
  InitializeLFS,
  GetPresetPatterns,
  TrackPattern,
  SyncWithProgress,
  EnsurePortableToolchainIfNeeded,
  GetAppSettings,
  UpdateAppSettings,
  EnsureIdentity,
  GetUserProfile,
  SetUserProfile,
  WatchDirectory,
  StopWatching,
  GetRemotes,
  StartBackgroundTasks,
  StopBackgroundTasks,
  EnsureIOFabrikDir,
  PrepareSync,
  GetProjectDefaultBranch,
  RefreshProjectDefaultBranch,
  On,
} = vi.hoisted(() => ({
  authState: { isLoading: false },
  DetectRepo: vi.fn(),
  Status: vi.fn(),
  CommitAll: vi.fn(),
  GetCommitGraph: vi.fn(),
  ShowCommit: vi.fn(),
  DiffCommitFileRaw: vi.fn(),
  Branches: vi.fn(),
  GetMergeState: vi.fn(),
  CreateChangeRequest: vi.fn(),
  GetChangeRequest: vi.fn(),
  ListChangeRequestFiles: vi.fn(),
  ListChangeRequests: vi.fn(),
  EnsureChangeRequestSnapshotsLocal: vi.fn(),
  IsLFSInstalled: vi.fn(),
  GetGitVersion: vi.fn(),
  AuthStatus: vi.fn(),
  InitializeLFS: vi.fn(),
  GetPresetPatterns: vi.fn(),
  TrackPattern: vi.fn(),
  SyncWithProgress: vi.fn(),
  EnsurePortableToolchainIfNeeded: vi.fn(),
  GetAppSettings: vi.fn(),
  UpdateAppSettings: vi.fn(),
  EnsureIdentity: vi.fn(),
  GetUserProfile: vi.fn(),
  SetUserProfile: vi.fn(),
  WatchDirectory: vi.fn(),
  StopWatching: vi.fn(),
  GetRemotes: vi.fn(),
  StartBackgroundTasks: vi.fn(),
  StopBackgroundTasks: vi.fn(),
  EnsureIOFabrikDir: vi.fn(),
  PrepareSync: vi.fn(),
  GetProjectDefaultBranch: vi.fn(),
  RefreshProjectDefaultBranch: vi.fn(),
  On: vi.fn(),
}));

vi.mock('../../auth/context/AuthContext', () => ({
  useAuth: () => ({
    ...authState,
    userName: 'Test User',
    userEmail: 'test@iofabrik.com',
  }),
}));

vi.mock('../../../../bindings/iofabrik/services/previewgenerationservice', () => ({
  GeneratePreview: vi.fn(),
  DiscardPreview: vi.fn(),
}));

vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  GetOutOfDateACDs: async () => [],
  FindRebuiltACD: async () => '',
  DetectRepo,
  Status,
  CommitAll,
  GetCommitGraph,
  ShowCommit,
  DiffWorkingRaw: vi.fn(),
  DiffCommitFileRaw,
  Branches,
  CheckoutBranch: vi.fn(),
  CreateBranchAndCheckout: vi.fn(),
  StashAndSwitchBranch: vi.fn(),
  ResetSoftHead: vi.fn(),
  ResetHardHead: vi.fn(),
  DiscardFile: vi.fn(),
  InitRepo: vi.fn(),
  GetMergeState,
  EnsureChangeRequestSnapshotsLocal,
  EnsureChangeRequestFileContent: vi.fn(),
  ReleaseChangeRequestReview: vi.fn(),
  RecoverChangeRequestReviews: vi.fn(),
  GetGitVersion,
}));

vi.mock('../../../../bindings/iofabrik/services/githubservice', () => ({
  AuthLoginStart: vi.fn(),
  AuthLoginComplete: vi.fn(),
  AuthLoginCancel: vi.fn(),
  AuthLogout: vi.fn(),
  AuthStatus,
  RepoList: vi.fn(),
  RepoClone: vi.fn(),
  RepoCreateFromLocal: vi.fn(),
  ListUserOrganizations: vi.fn(),
  CreateChangeRequest,
  GetChangeRequest,
  ListChangeRequests,
  GetAuthenticatedUser: vi.fn().mockResolvedValue({ success: true, user: { login: 'engineer' } }),
  ListChangeRequestFiles,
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
  PrepareSync,
  ShareSession: vi.fn(),
  GetProjectSession: vi.fn().mockResolvedValue({}),
}));

vi.mock('../../../../bindings/iofabrik/services/settingsservice', () => ({
  GetAppSettings,
  UpdateAppSettings,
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
  StartBackgroundTasks,
  StopBackgroundTasks,
  ApplyGitignoreTemplate: vi.fn(),
}));

vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({
  ListDirectoryWithOptions: vi.fn().mockResolvedValue({ entries: [], error: '' }),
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
import { AuthLoginCancel, AuthLoginComplete, AuthLogout } from '../../../../bindings/iofabrik/services/githubservice';
import { ListDirectoryWithOptions } from '../../../../bindings/iofabrik/services/filesystemservice';
import { IntegrationSessionProvider, useIntegrationSession } from '../../../features/integration/context/IntegrationSessionContext';
import { GetProjectSession, ShareSession } from '../../../../bindings/iofabrik/services/integrationsessionservice';
import { CheckoutBranch, DiscardFile, ResetHardHead } from '../../../../bindings/iofabrik/services/gitservice';
import { DirectoryContents, FileEntry, IntegrationSessionSnapshot, OperationResult } from '../../../../bindings/iofabrik/services/models';

function CaptureRepoApi({ onReady }: { onReady: (api: ReturnType<typeof useRepo>) => void }): null {
  const api = useRepo();
  onReady(api);
  return null;
}

function renderHarness(onReady: (api: ReturnType<typeof useRepo>) => void): ReturnType<typeof render> {
  return render(
    <RepoProvider>
      <CaptureRepoApi onReady={onReady} />
    </RepoProvider>,
  );
}

const syncPreview = {
  branch: 'main', destination: 'origin/main', revision: 'checked-revision',
  firstPublish: false, requiresConfirmation: false, error: '',
};

describe('RepoContext project operations', () => {
  const reviewRequest = {
    number: 42, state: 'OPEN', isCrossRepository: false,
    headRefName: 'work', headRefOid: 'head', baseRefName: 'main', baseRefOid: 'target',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    authState.isLoading = false;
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
    ShowCommit.mockResolvedValue({ hash: 'saved', parentHashes: ['previous'], files: [] });
    DiffCommitFileRaw.mockResolvedValue({ rawDiff: 'ordinary patch' });
    Branches.mockResolvedValue({ hasError: false, current: 'main', local: [], remote: [] });
    GetMergeState.mockResolvedValue({ inMerge: false, inRebase: false, hasConflicts: false });

    IsLFSInstalled.mockResolvedValue(true);
    GetGitVersion.mockResolvedValue('2.45.0');
    AuthStatus.mockResolvedValue(null);

    InitializeLFS.mockResolvedValue({ success: true });
    GetPresetPatterns.mockResolvedValue([]);
    TrackPattern.mockResolvedValue({ success: true });

    SyncWithProgress.mockResolvedValue({ success: true, outcome: 'synced', message: 'Synced successfully' });
    PrepareSync.mockResolvedValue(syncPreview);
    GetProjectDefaultBranch.mockResolvedValue({ effectiveBranch: 'main', identity: 'known', choices: ['main'] });
    RefreshProjectDefaultBranch.mockResolvedValue({ effectiveBranch: 'main', identity: 'known', choices: ['main'] });
    EnsurePortableToolchainIfNeeded.mockResolvedValue({ success: true });

    GetAppSettings.mockResolvedValue({ lastRepoPath: '' });
    UpdateAppSettings.mockResolvedValue(undefined);
    EnsureIdentity.mockResolvedValue({ wasAutoSet: false, name: '', email: '' });
    GetUserProfile.mockResolvedValue({ name: 'Test User', email: 'test@iofabrik.com' });
    SetUserProfile.mockResolvedValue({ success: true, message: 'saved' });

    WatchDirectory.mockResolvedValue({ success: true });
    StopWatching.mockResolvedValue({ success: true });

    GetRemotes.mockResolvedValue(['origin']);
    StartBackgroundTasks.mockResolvedValue({ success: true });
    StopBackgroundTasks.mockResolvedValue({ success: true });
    EnsureIOFabrikDir.mockResolvedValue({ success: true });
    vi.mocked(ListDirectoryWithOptions).mockResolvedValue(new DirectoryContents({ entries: [] }));
    vi.mocked(GetProjectSession).mockResolvedValue(new IntegrationSessionSnapshot());
  });

  it('ignores a creation response from a project that has since been closed', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    let finish!: (value: unknown) => void;
    CreateChangeRequest.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    renderHarness(value => { api = value; });
    await act(async () => { await api!.openRepo('/tmp/first'); });
    act(() => { void api!.createChangeRequest({ sourceBranch: 'work', targetBranch: 'main', title: 'Update', body: '' }); });
    await act(async () => { await api!.openRepo('/tmp/second'); });
    await act(async () => { finish({ success: true, changeRequest: { number: 42 } }); });
    expect(GetChangeRequest).not.toHaveBeenCalled();
    expect(api!.review.state.selectedChangeRequest).toBeNull();
  });

  it('keeps a later selection when a dismissed creation finishes', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    let finish!: (value: unknown) => void;
    CreateChangeRequest.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    GetChangeRequest.mockResolvedValueOnce({ success: true, changeRequest: reviewRequest });
    ListChangeRequestFiles.mockResolvedValueOnce({ success: true, files: [], totalFiles: 0, isTruncated: false });
    EnsureChangeRequestSnapshotsLocal.mockResolvedValueOnce({ success: false, errorCode: 'snapshot_unavailable' });
    renderHarness(value => { api = value; });
    await act(async () => { await api!.openRepo('/tmp/project'); });
    act(() => { void api!.createChangeRequest({ sourceBranch: 'work', targetBranch: 'main', title: 'Update', body: '' }); });
    await act(async () => { await api!.review.actions.open(42); });
    await act(async () => { finish({ success: true, changeRequest: { number: 43 } }); });
    expect(api!.isCreatingChangeRequest).toBe(false);
    expect(api!.review.state.selectedChangeRequest?.number).toBe(42);
    expect(GetChangeRequest).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['restores the same file when it is still listed', 'logic/Mixer.L5X', undefined, 'logic/Mixer.L5X'],
    ['leaves selection clear when only a differently spelled path is listed', 'logic/mixer.L5X', undefined, null],
    ['keeps a later manual selection', 'logic/Mixer.L5X', 'logic/Other.L5X', 'logic/Other.L5X'],
    ['keeps a later explicit clear', 'logic/Mixer.L5X', null, null],
  ] as const)('%s after a comparison retry', async (_name, listedPath, laterSelection, expected) => {
    let api: ReturnType<typeof useRepo> | null = null;
    const path = 'logic/Mixer.L5X';
    const files = (path: string) => ({
      success: true,
      files: [{ path }, { path: 'logic/Other.L5X' }],
      totalFiles: 2,
      isTruncated: false,
    });
    GetChangeRequest.mockResolvedValue({ success: true, changeRequest: reviewRequest });
    ListChangeRequestFiles.mockResolvedValueOnce(files(path));
    EnsureChangeRequestSnapshotsLocal.mockResolvedValue({ success: false, errorCode: 'snapshot_unavailable' });
    renderHarness(value => { api = value; });
    await act(async () => { await api!.openRepo('/tmp/project'); });
    await act(async () => { await api!.review.actions.open(42); });
    expect(api!.review.state.changeRequestSnapshotError?.code).toBe('snapshot_unavailable');
    expect(api!.review.state.changeRequestFiles).toEqual(files(path).files);
    act(() => { api!.review.actions.selectFile(path); });

    let finishFiles!: (result: ReturnType<typeof files>) => void;
    ListChangeRequestFiles.mockReturnValueOnce(new Promise(resolve => { finishFiles = resolve; }));
    let retrying: Promise<void> | undefined;
    act(() => { retrying = api!.review.actions.refresh(); });
    await waitFor(() => expect(ListChangeRequestFiles).toHaveBeenCalledTimes(2));
    expect(api!.review.state.selectedChangeRequestFilePath).toBeNull();
    if (laterSelection !== undefined) act(() => { api!.review.actions.selectFile(laterSelection); });
    await act(async () => {
      finishFiles(files(listedPath));
      await retrying;
    });
    expect(api!.review.state.selectedChangeRequestFilePath).toBe(expected);
  });

  it.each(['Controller.ACD', 'Controller.preview/RSLogix5000Content/Tags/Heartbeat.xml'])(
    'selects captured history for %s without a preliminary Raw request or stale diff', async path => {
      let api: ReturnType<typeof useRepo> | null = null;
      renderHarness(value => { api = value; });
      await act(async () => { await api!.openRepo('/tmp/project'); });
      await act(async () => { await api!.selectCommit('saved'); });
      await act(async () => { await api!.loadCommitFileDiff('README.txt'); });
      expect(api!.currentDiff).toEqual({ rawDiff: 'ordinary patch' });
      DiffCommitFileRaw.mockClear();
      await act(async () => { await api!.loadCommitFileDiff(path); });
      expect(api!.selectedCommitFile).toBe(path);
      expect(api!.currentDiff).toBeNull();
      expect(api!.isDiffLoading).toBe(false);
      expect(DiffCommitFileRaw).not.toHaveBeenCalled();
    },
  );

  it('keeps ordinary history files loading until their Raw query completes', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    let finish!: (value: { rawDiff: string }) => void;
    DiffCommitFileRaw.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    renderHarness(value => { api = value; });
    await act(async () => { await api!.openRepo('/tmp/project'); });
    await act(async () => { await api!.selectCommit('saved'); });
    let loading!: Promise<void>;
    act(() => { loading = api!.loadCommitFileDiff('README.txt'); });
    expect(api!.isDiffLoading).toBe(true);
    expect(DiffCommitFileRaw).toHaveBeenCalledExactlyOnceWith('/tmp/project', 'saved', 'README.txt');
    await act(async () => { finish({ rawDiff: 'ordinary patch' }); await loading; });
    expect(api!.currentDiff).toEqual({ rawDiff: 'ordinary patch' });
    expect(api!.isDiffLoading).toBe(false);
  });

  it('forgets Save exclusions when refreshed changes disappear', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    const acd = { path: 'Mixer.ACD', name: 'Mixer.ACD', status: 'modified' };
    const preview = { path: 'Mixer.preview/Logic.xml', name: 'Logic.xml', status: 'untracked' };
    const status = { branch: 'main', changedFiles: [acd, preview], hasChanges: true };
    Status.mockResolvedValue(status);
    renderHarness(value => { api = value; });
    await act(async () => { await api!.openRepo('/tmp/project'); });

    act(() => {
      api!.toggleSavePath(acd.path);
      api!.toggleSavePath(preview.path);
    });
    await act(async () => { await api!.refreshStatus(); });
    expect(api!.excludedSavePaths).toEqual(new Set([acd.path, preview.path]));

    Status.mockResolvedValue({ ...status, changedFiles: [acd] });
    await act(async () => { await api!.refreshStatus(); });
    Status.mockResolvedValue(status);
    await act(async () => { await api!.refreshStatus(); });
    expect(api!.excludedSavePaths).toEqual(new Set([acd.path]));
  });

  it('keeps a Save exclusion when an older status arrives after a newer refresh', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    const acd = { path: 'Mixer.ACD', name: 'Mixer.ACD', status: 'modified' };
    const preview = { path: 'Mixer.preview/Logic.xml', name: 'Logic.xml', status: 'untracked' };
    const olderStatus = { branch: 'main', changedFiles: [acd], hasChanges: true };
    Status.mockResolvedValue(olderStatus);
    renderHarness(value => { api = value; });
    await act(async () => { await api!.openRepo('/tmp/project'); });

    let resolveOlderStatus!: (status: typeof olderStatus) => void;
    Status.mockImplementationOnce(() => new Promise(resolve => { resolveOlderStatus = resolve; }));
    const olderRefresh = api!.refreshStatus();
    Status.mockResolvedValue({ ...olderStatus, changedFiles: [acd, preview] });
    await act(async () => { await api!.refreshStatus(); });
    act(() => { api!.toggleSavePath(preview.path); });

    await act(async () => {
      resolveOlderStatus(olderStatus);
      await olderRefresh;
    });
    await act(async () => { await api!.refreshStatus(); });
    expect(api!.excludedSavePaths).toEqual(new Set([preview.path]));
  });

  it('reveals one local view with status, files and recovery before history loads', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    let finishListing!: (value: DirectoryContents) => void;
    const listing = new Promise<DirectoryContents>((resolve) => { finishListing = resolve; });
    vi.mocked(ListDirectoryWithOptions).mockReturnValueOnce(listing as ReturnType<typeof ListDirectoryWithOptions>);
    Status.mockResolvedValueOnce({ branch: 'machine-2', hasChanges: true, changedFiles: [{ path: 'Controller.ACD', status: 'modified' }] });
    Status.mockReturnValue(new Promise(() => {}));
    GetCommitGraph.mockReturnValue(new Promise(() => {}));
    const recovery = new IntegrationSessionSnapshot({ sessionId: 'recovery', updateKind: 'default-sync', state: 'needs-decisions', active: true });
    vi.mocked(GetProjectSession).mockResolvedValueOnce(recovery);
    renderHarness((value) => { api = value; });

    let opening!: Promise<boolean>;
    act(() => { opening = api!.openRepo('/tmp/project'); });
    await waitFor(() => expect(ListDirectoryWithOptions).toHaveBeenCalledWith('/tmp/project', false));
    expect(api!.projectOpening.status).toBe('loading');
    expect(api!.repoPath).toBeNull();
    expect(api!.repoStatus).toBeNull();

    await act(async () => {
      finishListing(new DirectoryContents({ entries: [new FileEntry({ path: '/tmp/project/Controller.ACD', name: 'Controller.ACD' })] }));
      expect(await opening).toBe(true);
    });
    expect(api!.projectOpening.status).toBe('ready');
    expect(api!.repoInfo?.branch).toBe('machine-2');
    expect(api!.repoStatus?.hasChanges).toBe(true);
    expect(api!.initialProjectData?.files[0].name).toBe('Controller.ACD');
    expect(api!.initialProjectData?.session).toBe(recovery);
    expect(api!.sharedUpdateStatus).toBe('pending');
    expect(api!.historyStatus).toBe('loading');
  });

  it.each(['open', 'save'])('reports an expired review during %s without retaining its Save block', async when => {
    let api: ReturnType<typeof useRepo>;
    const notice = new IntegrationSessionSnapshot({ message: 'Save your changes, then start a new review.' });
    renderHarness(value => { api = value; });
    if (when === 'open') vi.mocked(GetProjectSession).mockResolvedValueOnce(notice);
    await act(async () => { await api.openRepo('/tmp/edited-project'); });
    expect(api!.initialProjectData?.session).toBeNull();
    if (when === 'save') vi.mocked(GetProjectSession).mockResolvedValueOnce(notice);
    await act(async () => { expect(await api.commitChanges('Save edited files')).toBe(true); });
    expect(toast.info).toHaveBeenCalledWith(notice.message, expect.anything());
    expect(CommitAll).toHaveBeenCalledOnce();
  });

  it('reads each kind of project information once on open and once after a save', async () => {
    let api: ReturnType<typeof useRepo>;
    renderHarness(value => { api = value; });
    const calls = () => ({
      status: Status.mock.calls.length, merge: GetMergeState.mock.calls.length, history: GetCommitGraph.mock.calls.length,
      branches: Branches.mock.calls.length, defaultBranch: GetProjectDefaultBranch.mock.calls.length, requests: ListChangeRequests.mock.calls.length,
    });
    await act(async () => { await api.openRepo('/tmp/project'); });
    expect(calls()).toEqual({ status: 1, merge: 1, history: 1, branches: 1, defaultBranch: 1, requests: 0 });
    await act(async () => { expect(await api.commitChanges('Save')).toBe(true); });
    expect(calls()).toEqual({ status: 2, merge: 2, history: 2, branches: 1, defaultBranch: 2, requests: 0 });
  });

  it('checks a file that changed during a save after the save ends', async () => {
    vi.useFakeTimers();
    try {
      let api: ReturnType<typeof useRepo>;
      renderHarness(value => { api = value; });
      await act(async () => { await api.openRepo('/tmp/project'); });
      let finishSave!: (result: object) => void;
      CommitAll.mockReturnValueOnce(new Promise(resolve => { finishSave = resolve; }));
      let save!: Promise<boolean>;
      await act(async () => { save = api.commitChanges('Save'); await vi.advanceTimersByTimeAsync(0); });
      expect(api!.isCommitting).toBe(true);
      Status.mockClear();

      const report = On.mock.calls.filter(([name]) => name === 'files-changed').slice(-1)[0][1];
      await act(async () => {
        report({ data: { path: '/tmp/project/Line.L5X', eventType: 'write' } });
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(Status).not.toHaveBeenCalled();
      await act(async () => { finishSave({ success: true }); await save; });
      expect(Status).toHaveBeenCalledTimes(2);
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      expect(Status).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the newest history when an older reply arrives last', async () => {
    let api: ReturnType<typeof useRepo>;
    renderHarness(value => { api = value; });
    await act(async () => { await api.openRepo('/tmp/project'); });
    let finishOlder!: (result: object) => void;
    GetCommitGraph.mockReturnValueOnce(new Promise(resolve => { finishOlder = resolve; }));
    const older = api!.refreshCommits();
    GetCommitGraph.mockResolvedValue({ hasError: false, commits: [{ hash: 'newest' }] });
    await act(async () => { await api.refreshCommits(); });
    await act(async () => { finishOlder({ hasError: false, commits: [{ hash: 'older' }] }); await older; });
    expect(api!.graphCommits.map(commit => commit.hash)).toEqual(['newest']);
  });

  it('reports unreadable local data as an error and retries the same project', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    Status.mockRejectedValueOnce(new Error('fatal: private diagnostic'));
    renderHarness((value) => { api = value; });
    await act(async () => { expect(await api!.openRepo('/tmp/project')).toBe(false); });
    expect(api!.projectOpening.status).toBe('error');
    expect(api!.projectOpening.path).toBe('/tmp/project');
    expect(api!.projectOpening.error).not.toContain('fatal');
    expect(api!.repoStatus).toBeNull();
    expect(api!.initialProjectData).toBeNull();
    await act(async () => { expect(await api!.openRepo('/tmp/project', true)).toBe(true); });
    expect(api!.projectOpening.status).toBe('ready');
  });

  it('reports watcher readiness only after observation attaches to the current project', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    let finishWatching!: (value: { success: boolean }) => void;
    WatchDirectory.mockReturnValueOnce(new Promise(resolve => { finishWatching = resolve; }));
    renderHarness(value => { api = value; });
    await act(async () => { await api!.openRepo('/tmp/project'); });
    expect(api!.projectOpening.status).toBe('ready');
    expect(api!.projectWatcherReady).toBe(false);
    await act(async () => { finishWatching({ success: true }); });
    expect(api!.projectWatcherReady).toBe(true);
    await act(async () => { await api!.closeRepo(); });
    expect(api!.projectWatcherReady).toBe(false);
  });

  it('does not mark another project watched when an old attachment finishes late', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    let finishWatching!: (value: { success: boolean }) => void;
    WatchDirectory.mockReturnValueOnce(new Promise(resolve => { finishWatching = resolve; }));
    WatchDirectory.mockResolvedValueOnce({ success: false });
    renderHarness(value => { api = value; });
    await act(async () => { await api!.openRepo('/tmp/first'); });
    await act(async () => { await api!.openRepo('/tmp/second'); });
    await act(async () => { finishWatching({ success: true }); });
    expect(api!.repoPath).toBe('/tmp/second');
    expect(api!.projectWatcherReady).toBe(false);
  });

  it.each(['needs-decisions', 'rejection'] as const)('clears progress when a closed project finishes Sync with %s', async outcome => {
    let api: ReturnType<typeof useRepo> | null = null;
    let finishSync!: (value: { success: boolean; outcome: string }) => void;
    let rejectSync!: (reason: Error) => void;
    SyncWithProgress.mockReturnValueOnce(new Promise((resolve, reject) => {
      finishSync = resolve;
      rejectSync = reject;
    }));
    renderHarness(value => { api = value; });
    await act(async () => { await api!.openRepo('/tmp/project'); });
    let syncing!: Promise<boolean>;
    act(() => { syncing = api!.syncRepo(); });
    await waitFor(() => expect(SyncWithProgress).toHaveBeenCalled());
    expect(api!.progressModal.isOpen).toBe(true);
    await act(async () => { await api!.closeRepo(); });
    expect(api!.progressModal.isOpen).toBe(false);
    expect(api!.isSyncing).toBe(false);
    await act(async () => {
      if (outcome === 'rejection') rejectSync(new Error('closed project'));
      else finishSync({ success: false, outcome });
      expect(await syncing).toBe(false);
    });
    expect(api!.progressModal.isOpen).toBe(false);
    expect(api!.isSyncing).toBe(false);
    expect(api!.repoPath).toBeNull();
  });

  it('keeps a later project when an earlier opening finishes last', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    let finishFirst!: (value: DirectoryContents) => void;
    const listing = new Promise<DirectoryContents>((resolve) => { finishFirst = resolve; });
    vi.mocked(ListDirectoryWithOptions).mockReturnValueOnce(listing as ReturnType<typeof ListDirectoryWithOptions>);
    renderHarness((value) => { api = value; });
    let first!: Promise<boolean>;
    act(() => { first = api!.openFolder('/tmp/first'); });
    await waitFor(() => expect(ListDirectoryWithOptions).toHaveBeenCalledWith('/tmp/first', false));
    await act(async () => { expect(await api!.openFolder('/tmp/second')).toBe(true); });
    await act(async () => {
      finishFirst(new DirectoryContents({ entries: [new FileEntry({ name: 'old.ACD' })] }));
      expect(await first).toBe(false);
    });
    expect(api!.projectOpening).toEqual({ status: 'ready', path: '/tmp/second', error: null });
    expect(api!.initialProjectData?.path).toBe('/tmp/second');
    expect(api!.initialProjectData?.files).toEqual([]);
  });

  it('stays closed when pending project reads finish', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    let finishListing!: (value: DirectoryContents) => void;
    const listing = new Promise<DirectoryContents>((resolve) => { finishListing = resolve; });
    vi.mocked(ListDirectoryWithOptions).mockReturnValueOnce(listing as ReturnType<typeof ListDirectoryWithOptions>);
    renderHarness((value) => { api = value; });
    let opening!: Promise<boolean>;
    act(() => { opening = api!.openRepo('/tmp/project'); });
    await waitFor(() => expect(ListDirectoryWithOptions).toHaveBeenCalled());
    await act(async () => { await api!.closeRepo(); });
    await act(async () => {
      finishListing(new DirectoryContents({ entries: [] }));
      expect(await opening).toBe(false);
    });
    expect(api!.projectOpening.status).toBe('idle');
    expect(api!.repoPath).toBeNull();
    expect(WatchDirectory).not.toHaveBeenCalled();
  });

  it('keeps opening, polling and switching projects local until the user chooses Sync', async () => {
    vi.useFakeTimers();
    try {
      let api: ReturnType<typeof useRepo> | null = null;
      renderHarness(value => { api = value; });
      for (const project of ['/tmp/first', '/tmp/second']) {
        await act(async () => { await api!.openRepo(project); });
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(api!.sharedUpdateStatus).toBe('pending');
        expect(api!.operationInProgress).toBe(false);
      }
      expect(RefreshProjectDefaultBranch).not.toHaveBeenCalled();
      expect(PrepareSync).not.toHaveBeenCalled();
      expect(SyncWithProgress).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('restores the local project while account hydration stays pending and defers toolchain checks', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    authState.isLoading = true;
    GetAppSettings.mockResolvedValue({ lastRepoPath: '/tmp/saved-project' });
    const capture = (value: ReturnType<typeof useRepo>) => { api = value; };
    const view = renderHarness(capture);
    expect(api!.projectOpening.status).toBe('restoring');
    expect(GetAppSettings).toHaveBeenCalled();
    expect(GetGitVersion).not.toHaveBeenCalled();
    await waitFor(() => expect(api!.projectOpening.status).toBe('ready'));
    expect(authState.isLoading).toBe(true);
    expect(api!.repoPath).toBe('/tmp/saved-project');
    expect(api!.repoStatus?.branch).toBe('main');
    expect(api!.initialProjectData?.files).toEqual([]);
    expect(GetGitVersion).not.toHaveBeenCalled();
    authState.isLoading = false;
    view.rerender(<RepoProvider><CaptureRepoApi onReady={capture} /></RepoProvider>);
    await waitFor(() => expect(GetGitVersion).toHaveBeenCalled());
    expect(api!.repoPath).toBe('/tmp/saved-project');
    expect(DetectRepo).toHaveBeenCalledTimes(1);
  });

  it('ignores a late saved-project lookup after an explicit project choice', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    let finishSettings!: (value: { lastRepoPath: string }) => void;
    GetAppSettings.mockReturnValueOnce(new Promise((resolve) => { finishSettings = resolve; }));
    renderHarness((value) => { api = value; });
    await act(async () => { await api!.openRepo('/tmp/chosen'); });
    await act(async () => { finishSettings({ lastRepoPath: '/tmp/old' }); });
    expect(api!.repoPath).toBe('/tmp/chosen');
    expect(DetectRepo).not.toHaveBeenCalledWith('/tmp/old');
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

  it.each(['during detection', 'after the prompt'])('preserves current project initialization when choosing an untracked folder (%s)', async timing => {
    let api: ReturnType<typeof useRepo> | null = null;
    let finishSettings!: (value: object) => void;
    let finishHistory!: (value: object) => void;
    UpdateAppSettings.mockReturnValueOnce(new Promise(resolve => { finishSettings = resolve; }));
    GetCommitGraph.mockReturnValueOnce(new Promise(resolve => { finishHistory = resolve; }));
    renderHarness(value => { api = value; });
    await act(async () => { await api!.openRepo('/tmp/current'); });
    expect(api!.historyStatus).toBe('loading');
    expect(WatchDirectory).not.toHaveBeenCalled();

    let finishDetection!: (value: object) => void;
    DetectRepo.mockReturnValueOnce(new Promise(resolve => { finishDetection = resolve; }));
    let opening!: Promise<boolean>;
    act(() => { opening = api!.openFolder('/tmp/untracked'); });
    const finishInitialization = async () => {
      await act(async () => {
        finishSettings({ success: true, message: '' });
        finishHistory({ hasError: false, commits: [{ hash: 'current-history', message: 'Saved work' }] });
      });
    };
    if (timing === 'during detection') await finishInitialization();
    await act(async () => {
      finishDetection({ path: '/tmp/untracked', isRepo: false, hasError: false });
      expect(await opening).toBe(false);
    });
    if (timing === 'after the prompt') await finishInitialization();
    act(() => api!.dismissNonGitFolderPrompt());
    expect(api!.repoPath).toBe('/tmp/current');
    expect(api!.projectOpening.status).toBe('ready');
    expect(api!.historyStatus).toBe('ready');
    expect(api!.graphCommits[0]?.hash).toBe('current-history');
    expect(api!.projectWatcherReady).toBe(true);
    expect(WatchDirectory).toHaveBeenCalledExactlyOnceWith('/tmp/current');
    expect(StartBackgroundTasks).toHaveBeenCalledExactlyOnceWith('/tmp/current');
    expect(StopWatching).not.toHaveBeenCalled();
  });

  it('can return to the current project while another folder is still being detected', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    renderHarness(value => { api = value; });
    await act(async () => { await api!.openRepo('/tmp/current'); });
    let finishDetection!: (value: object) => void;
    DetectRepo.mockReturnValueOnce(new Promise(resolve => { finishDetection = resolve; }));
    let abandoned!: Promise<boolean>;
    act(() => { abandoned = api!.openFolder('/tmp/other'); });
    await act(async () => { expect(await api!.openFolder('/tmp/current')).toBe(true); });
    await act(async () => {
      finishDetection({ path: '/tmp/other', isRepo: true, hasError: false });
      expect(await abandoned).toBe(false);
    });
    expect(api!.repoPath).toBe('/tmp/current');
    expect(api!.projectOpening.status).toBe('ready');
  });

  it('can reopen the current project after another folder fails detection', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    renderHarness(value => { api = value; });
    await act(async () => { await api!.openRepo('/tmp/current'); });
    DetectRepo.mockRejectedValueOnce(new Error('unavailable folder'));
    await act(async () => { expect(await api!.openFolder('/tmp/other')).toBe(false); });
    expect(api!.projectOpening.status).toBe('error');
    await act(async () => { expect(await api!.openFolder('/tmp/current')).toBe(true); });
    expect(api!.projectOpening).toEqual({ status: 'ready', path: '/tmp/current', error: null });
  });

  it('cancels pending Sync classification when a new folder choice begins', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    renderHarness(value => { api = value; });
    await act(async () => { await api!.openRepo('/tmp/current'); });
    let finishClassification!: (value: typeof syncPreview) => void;
    PrepareSync.mockReturnValueOnce(new Promise(resolve => { finishClassification = resolve; }));
    let syncing!: Promise<boolean>;
    act(() => { syncing = api!.syncRepo(); });
    DetectRepo.mockResolvedValueOnce({ path: '/tmp/untracked', isRepo: false, hasError: false });
    await act(async () => { await api!.openFolder('/tmp/untracked'); });
    await act(async () => {
      finishClassification(syncPreview);
      expect(await syncing).toBe(false);
    });
    expect(SyncWithProgress).not.toHaveBeenCalled();
  });

  it.each([
    ['a discarded file', { relativePath: 'Panel.png' }, () => { vi.mocked(DiscardFile).mockResolvedValueOnce({ success: true, message: '', error: '' }); }, (api: ReturnType<typeof useRepo>) => api.discardFileChanges('Panel.png')],
    ['a rewind', {}, () => { vi.mocked(ResetHardHead).mockResolvedValueOnce({ success: true, message: '', error: '' }); }, (api: ReturnType<typeof useRepo>) => api.rewindToLastSnapshot()],
    ['a Sync with shared changes', {}, () => { SyncWithProgress.mockResolvedValueOnce({ success: true, outcome: 'synced', updated: true }); }, (api: ReturnType<typeof useRepo>) => api.syncRepo()],
    ['a Sync that only shared saves', null, () => { SyncWithProgress.mockResolvedValueOnce({ success: true, outcome: 'synced', updated: false }); }, (api: ReturnType<typeof useRepo>) => api.syncRepo()],
  ])('closes only the previews that are out of date after %s', async (_name, detail, prepare, run) => {
    let api: ReturnType<typeof useRepo> | null = null;
    const invalidated = vi.fn();
    window.addEventListener('iofabrik:explorer-previews-invalidated', invalidated);
    renderHarness(value => { api = value; });
    try {
      await act(async () => { await api!.openRepo('/tmp/project'); });
      prepare();
      await act(async () => { expect(await run(api!)).toBe(true); });
      expect(invalidated.mock.calls.map(([event]) => (event as CustomEvent).detail))
        .toEqual(detail ? [{ repoPath: '/tmp/project', ...detail }] : []);
    } finally {
      window.removeEventListener('iofabrik:explorer-previews-invalidated', invalidated);
    }
  });

  it('invalidates loaded previews on branch changes without sending project teardown', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    const invalidated = vi.fn();
    const closed = vi.fn();
    window.addEventListener('iofabrik:explorer-previews-invalidated', invalidated);
    window.addEventListener('iofabrik:explorer-close-all-previews', closed);
    vi.mocked(CheckoutBranch).mockResolvedValue({ success: true, message: '', error: '' });
    renderHarness(value => { api = value; });
    try {
      await act(async () => { expect(await api!.openFolder('/tmp/project')).toBe(true); });
      await act(async () => { expect(await api!.switchBranch('next')).toBe(true); });
      expect(closed).not.toHaveBeenCalled();
      expect(invalidated).toHaveBeenCalledTimes(1);
      expect((invalidated.mock.calls[0][0] as CustomEvent).detail).toEqual({ repoPath: '/tmp/project' });
    } finally {
      window.removeEventListener('iofabrik:explorer-previews-invalidated', invalidated);
      window.removeEventListener('iofabrik:explorer-close-all-previews', closed);
    }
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

  it('keeps local remote configuration failures distinct from an unconnected project', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    renderHarness((value) => {
      api = value;
    });

    await waitFor(() => expect(api).not.toBeNull());
    GetRemotes.mockRejectedValueOnce(new Error('remotes unavailable'));

    await act(async () => {
      await api!.openRepo('/tmp/repo-remote-error');
    });

    expect(api!.projectOpening.status).toBe('error');
    expect(api!.repoPath).toBeNull();
    expect(WatchDirectory).not.toHaveBeenCalled();
  });

  it('shows one saved result after an initial push failure and clears it after retry', async () => {
    let api: ReturnType<typeof useRepo>;
    let review: ReturnType<typeof useIntegrationSession>;
    function Toolbar() {
      api = useRepo();
      review = useIntegrationSession();
      return null;
    }
    render(<RepoProvider><IntegrationSessionProvider><Toolbar /></IntegrationSessionProvider></RepoProvider>);
    await act(async () => { await api.openRepo('/tmp/failed-first-share'); });
    const saved = new IntegrationSessionSnapshot({ sessionId: 'save1', state: 'updated', active: true, canShare: true, blocksSave: true,
      updateKind: 'default-sync', error: 'Could not share the saved work.' });
    SyncWithProgress.mockImplementationOnce(async () => {
      vi.mocked(GetProjectSession).mockResolvedValue(saved);
      return { success: false, outcome: 'failed', error: saved.error };
    });
    await act(async () => { await review.sync(); });
    expect(review!.reviewOpen).toBe(true);
    expect(review!.session?.sessionId).toBe('save1');
    expect(api!.progressModal.isOpen).toBe(false);

    vi.mocked(GetProjectSession).mockResolvedValue(new IntegrationSessionSnapshot());
    vi.mocked(ShareSession).mockResolvedValueOnce(new OperationResult({ success: true }));
    await act(async () => { await review.continueSync(); });
    expect(ShareSession).toHaveBeenCalledWith('save1');
    expect(SyncWithProgress).toHaveBeenCalledTimes(1);
    expect(review!.reviewOpen).toBe(false);
    expect(api!.progressModal.isOpen).toBe(false);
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
    expect(api!.sharedUpdateStatus).toBe('ready');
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

  it('clears the last shared update check when switching branches', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    renderHarness(value => { api = value; });
    await act(async () => { await api!.openRepo('/tmp/status'); });
    await act(async () => { expect(await api!.syncRepo()).toBe(true); });
    expect(api!.sharedUpdateStatus).toBe('ready');
    Status.mockResolvedValue({ branch: 'controls', changedFiles: [] });
    await act(async () => { await api!.refreshStatus(); });
    expect(api!.sharedUpdateStatus).toBe('pending');
    expect(SyncWithProgress).toHaveBeenCalledTimes(1);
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
    expect(api!.sharedUpdateStatus).toBe('checking');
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
    expect(api!.sharedUpdateStatus).toBe('error');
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
    PrepareSync.mockResolvedValueOnce({ ...syncPreview, requiresConfirmation: true });

    let syncPromise: Promise<boolean> | null = null;
    await act(async () => {
      syncPromise = api!.syncRepo();
      await Promise.resolve();
    });

    expect(api!.syncPrompt).toEqual({ branch: 'main', destination: 'origin/main', firstPublish: false });
    expect(SyncWithProgress).not.toHaveBeenCalled();

    await act(async () => {
      api!.confirmSyncPrompt();
      await syncPromise;
    });
    expect(SyncWithProgress).toHaveBeenCalledExactlyOnceWith(
      '/tmp/default-sync', expect.any(String), 'checked-revision', true,
    );
  });

  it.each(['confirm', 'cancel'] as const)('requires explicit first publication approval (%s)', async (choice) => {
    let api: ReturnType<typeof useRepo> | null = null;
    renderHarness(value => { api = value; });
    await act(async () => { await api!.openRepo('/tmp/first-publish'); });
    PrepareSync.mockResolvedValueOnce({ ...syncPreview, firstPublish: true, requiresConfirmation: true });
    let syncing!: Promise<boolean>;
    await act(async () => { syncing = api!.syncRepo(); });
    expect(api!.syncPrompt).toEqual({ branch: 'main', destination: 'origin/main', firstPublish: true });
    expect(SyncWithProgress).not.toHaveBeenCalled();
    await act(async () => {
      if (choice === 'confirm') api!.confirmSyncPrompt();
      else api!.cancelSyncPrompt();
      expect(await syncing).toBe(choice === 'confirm');
    });
    if (choice === 'confirm') {
      expect(SyncWithProgress).toHaveBeenCalledExactlyOnceWith(
        '/tmp/first-publish', expect.any(String), 'checked-revision', true,
      );
    } else {
      expect(SyncWithProgress).not.toHaveBeenCalled();
    }
  });

  it.each(['changed branch', 'unavailable', 'unsupported'] as const)('stops Sync when preparation fails (%s)', async (reason) => {
    let api: ReturnType<typeof useRepo> | null = null;
    renderHarness(value => { api = value; });
    await act(async () => { await api!.openRepo('/tmp/not-ready'); });
    if (reason === 'unavailable') PrepareSync.mockRejectedValueOnce(new Error('private diagnostic'));
    else if (reason === 'unsupported') PrepareSync.mockResolvedValueOnce({ error: 'Check the connection.' });
    else PrepareSync.mockResolvedValueOnce({ ...syncPreview, branch: 'other' });
    await act(async () => { expect(await api!.syncRepo()).toBe(false); });
    expect(api!.syncPrompt).toBeNull();
    expect(SyncWithProgress).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      reason === 'unsupported' ? 'Check the connection.' : 'Could not verify this branch. Refresh the project and try Sync again.',
      expect.any(Object),
    );
  });

  it.each(['confirm', 'cancel', 'switch'] as const)(
    'handles unknown-default Sync: %s', async (choice) => {
      let api: ReturnType<typeof useRepo> | null = null;
      GetProjectDefaultBranch.mockResolvedValue({ effectiveBranch: '', identity: 'unknown', choices: [] });
      RefreshProjectDefaultBranch.mockResolvedValue({ effectiveBranch: '', identity: 'unknown', choices: [] });
      renderHarness((value) => { api = value; });
      await waitFor(() => expect(api).not.toBeNull());
      await act(async () => { await api!.openRepo('/tmp/unknown-sync'); });
      PrepareSync.mockResolvedValueOnce({ ...syncPreview, requiresConfirmation: true });
      let syncPromise: Promise<boolean> | null = null;
      await act(async () => { syncPromise = api!.syncRepo(); });
      expect(api!.syncPrompt).not.toBeNull();
      expect(api!.projectDefaultBranchPrompt).toBeNull();
      expect(SyncWithProgress).not.toHaveBeenCalled();
      let result: boolean | null = null;
      await act(async () => {
        if (choice === 'switch') await api!.openRepo('/tmp/other-project');
        else if (choice === 'cancel') api!.cancelSyncPrompt();
        else api!.confirmSyncPrompt();
      });
      await act(async () => { result = await syncPromise; });
      const proceeds = choice === 'confirm';
      expect(result).toBe(proceeds);
      expect(SyncWithProgress).toHaveBeenCalledTimes(proceeds ? 1 : 0);
      expect(api!.syncPrompt).toBeNull();
    },
  );

  it('ignores a Sync classification completed after switching projects', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    renderHarness((value) => { api = value; });
    await waitFor(() => expect(api).not.toBeNull());
    await act(async () => { await api!.openRepo('/tmp/first-sync'); });
    let resolveClassification!: (value: typeof syncPreview) => void;
    PrepareSync.mockReturnValueOnce(new Promise<typeof syncPreview>((resolve) => { resolveClassification = resolve; }));
    let syncPromise: Promise<boolean> | null = null;
    await act(async () => { syncPromise = api!.syncRepo(); });
    await act(async () => { await api!.openRepo('/tmp/second-sync'); });
    await act(async () => { resolveClassification({ ...syncPreview, requiresConfirmation: true }); expect(await syncPromise).toBe(false); });
    expect(api!.syncPrompt).toBeNull();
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
    PrepareSync.mockResolvedValueOnce({ ...syncPreview, requiresConfirmation: true });
    SyncWithProgress.mockResolvedValueOnce({
      success: false,
      outcome: 'needs-decisions',
      message: 'Files need decisions',
    });

    let syncPromise: Promise<boolean> | null = null;
    await act(async () => {
      syncPromise = api!.syncRepo();
    });
    await act(async () => {
      api!.confirmSyncPrompt();
      await syncPromise;
    });

    expect(api!.progressModal.isOpen).toBe(false);
    expect(api!.isSyncing).toBe(false);
    expect(api!.sharedUpdateStatus).toBe('ready');
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });


  it('explains failed GitHub calls without technical details and keeps the account', async () => {
    AuthStatus.mockResolvedValue({ loggedIn: true, username: 'engineer' });
    let api: ReturnType<typeof useRepo> | null = null;
    renderHarness((value) => { api = value; });
    await waitFor(() => expect(api!.ghAuthStatus?.loggedIn).toBe(true));
    const bridge = new Error('Cannot read properties of undefined (reading GitHubService)');
    vi.mocked(AuthLoginComplete).mockRejectedValueOnce(bridge);
    vi.mocked(AuthLoginCancel).mockRejectedValueOnce(bridge);
    vi.mocked(AuthLogout).mockRejectedValueOnce(bridge);
    await act(async () => {
      expect((await api!.completeGitHubLogin()).error).toBe('Could not check your GitHub sign-in. Close this window and try connecting again.');
      expect((await api!.cancelGitHubLogin()).error).toBe('Could not cancel the GitHub sign-in.');
      expect((await api!.logoutGitHub()).error).toBe('Could not disconnect GitHub. Try again.');
    });
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(api!.ghAuthStatus?.username).toBe('engineer');
  });
});
