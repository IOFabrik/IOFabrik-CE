import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { GitHubDeviceFlowResult } from './RepoContext.types';

const {
  GeneratePreview,
  DetectRepo,
  Status,
  CommitAll,
  CommitFiles,
  RestoreFileAtCommit,
  GetCommitGraph,
  Branches,
  GetMergeState,
  GetAuthenticatedUser,
  GetGitVersion,
  AuthStatus,
  AuthLoginStart,
  AuthLoginCancel,
  IsLFSInstalled,
  GetPresetPatterns,
  GetRemotes,
  InitializeLFS,
  TrackPattern,
  InitRepo,
  GetAppSettings,
  SaveAppSettings,
  EnsureIdentity,
  GetUserProfile,
  SetUserProfile,
  StartBackgroundTasks,
  StopBackgroundTasks,
  WriteRepoLocalConfig,
  ApplyGitignoreTemplate,
  RepoCreateFromLocal,
  EnsureIOFabrikDir,
  WatchDirectory,
  StopWatching,
  toastMocks,
} = vi.hoisted(() => ({
  GeneratePreview: vi.fn(),
  DetectRepo: vi.fn(),
  Status: vi.fn(),
  CommitAll: vi.fn(),
  CommitFiles: vi.fn(),
  RestoreFileAtCommit: vi.fn(),
  GetCommitGraph: vi.fn(),
  Branches: vi.fn(),
  GetMergeState: vi.fn(),
  GetAuthenticatedUser: vi.fn(),
  GetGitVersion: vi.fn(),
  AuthStatus: vi.fn(),
  AuthLoginStart: vi.fn(),
  AuthLoginCancel: vi.fn(),
  IsLFSInstalled: vi.fn(),
  GetPresetPatterns: vi.fn(),
  GetRemotes: vi.fn(),
  InitializeLFS: vi.fn(),
  TrackPattern: vi.fn(),
  InitRepo: vi.fn(),
  GetAppSettings: vi.fn(),
  SaveAppSettings: vi.fn(),
  EnsureIdentity: vi.fn(),
  GetUserProfile: vi.fn(),
  SetUserProfile: vi.fn(),
  StartBackgroundTasks: vi.fn(),
  StopBackgroundTasks: vi.fn(),
  WriteRepoLocalConfig: vi.fn(),
  ApplyGitignoreTemplate: vi.fn(),
  RepoCreateFromLocal: vi.fn(),
  EnsureIOFabrikDir: vi.fn(),
  WatchDirectory: vi.fn(),
  StopWatching: vi.fn(),
  toastMocks: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock('../../../../bindings/iofabrik/services/repositorysettingsservice', () => ({
  GetProjectDefaultBranch: vi.fn().mockResolvedValue({ effectiveBranch: 'main', identity: 'known', choices: ['main'] }),
  RefreshProjectDefaultBranch: vi.fn().mockResolvedValue({ effectiveBranch: 'main', identity: 'known', choices: ['main'] }),
  SetProjectDefaultBranch: vi.fn(),
  ClearProjectDefaultFallback: vi.fn(),
}));

vi.mock('../services/repo-queries', () => ({
  DetectRepo,
  Status,
  GetCommitGraph,
  ShowCommit: vi.fn(),
  DiffWorkingRaw: vi.fn(),
  DiffCommitFileRaw: vi.fn(),
  Branches,
  GetMergeState,
  GetAuthenticatedUser,
  GetGitVersion,
  AuthStatus,
  RepoList: vi.fn(),
  ListUserOrganizations: vi.fn(),
  IsLFSInstalled,
  GetPresetPatterns,
  GetRemotes,
}));

vi.mock('../services/repo-commands', () => ({
  GeneratePreview,
  DiscardPreview: vi.fn(),
  CommitAll,
  CommitFiles,
  RestoreFileAtCommit,
  CheckoutBranch: vi.fn(),
  CreateBranchAndCheckout: vi.fn(),
  StashAndSwitchBranch: vi.fn(),
  RenameBranch: vi.fn(),
  DeleteBranch: vi.fn(),
  ResetSoftHead: vi.fn(),
  ResetHardHead: vi.fn(),
  DiscardAll: vi.fn(),
  DiscardFile: vi.fn(),
  InitRepo,
  EnsureChangeRequestSnapshotsLocal: vi.fn(),
  EnsureChangeRequestFileContent: vi.fn(),
  ReleaseChangeRequestReview: vi.fn(),
  RecoverChangeRequestReviews: vi.fn(),
  AuthLoginStart,
  AuthLoginComplete: vi.fn(),
  AuthLoginCancel,
  AuthLogout: vi.fn(),
  RepoClone: vi.fn(),
  RepoCreateFromLocal,
  InitializeLFS,
  TrackPattern,
  EnsurePortableToolchainIfNeeded: vi.fn(),
  SyncWithProgress: vi.fn(),
  GetAppSettings,
  SaveAppSettings,
  EnsureIdentity,
  GetUserProfile,
  SetUserProfile,
  WriteRepoLocalConfig,
  EnsureIOFabrikDir,
  StartBackgroundTasks,
  StopBackgroundTasks,
  ApplyGitignoreTemplate,
  RevealInFinder: vi.fn(),
  OpenInTerminal: vi.fn(),
}));

vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({
  ListDirectoryWithOptions: vi.fn().mockResolvedValue({ entries: [], error: '' }),
}));

vi.mock('../../../../bindings/iofabrik/services/integrationsessionservice', () => ({
  PrepareSync: vi.fn(),
  GetProjectSession: vi.fn().mockResolvedValue({}),
}));

vi.mock('../polling/useStatusPolling', () => ({
  useStatusPolling: vi.fn(),
}));

vi.mock('../../auth/context/AuthContext', () => ({
  useAuth: () => ({
    userName: null,
    userEmail: null,
  }),
}));

vi.mock('../../../../bindings/iofabrik/services/filewatcherservice', () => ({
  WatchDirectory,
  StopWatching,
}));

vi.mock('../../../shared/runtime/events', () => ({
  onEvent: vi.fn(() => () => {}),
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

vi.mock('sonner', () => ({
  toast: toastMocks,
}));

import { RepoProvider, useRepo } from './RepoContext';
import { LayoutProvider } from '../../../context/LayoutContext';
import AppSettingsMenu from '../../../features/settings/components/AppSettingsMenu';
import GitHubStatusBanner from '../../../widgets/layout/GitHubStatusBanner';
import { GetProjectDefaultBranch, RefreshProjectDefaultBranch, SetProjectDefaultBranch } from '../../../../bindings/iofabrik/services/repositorysettingsservice';
import { AuthLoginComplete, AuthLogout, CheckoutBranch, DeleteBranch, DiscardAll, DiscardPreview, RenameBranch, StashAndSwitchBranch } from '../services/repo-commands';
import { ProjectDefaultBranchIdentity, ProjectDefaultBranchResult } from '../../../../bindings/iofabrik/services/models';

vi.mock('../../../../bindings/iofabrik/services/appupdateservice', () => ({
  GetCurrentVersion: vi.fn().mockResolvedValue('v1'),
}));

const defaultResult = (branch = 'main') => new ProjectDefaultBranchResult({
  effectiveBranch: branch,
  identity: branch ? ProjectDefaultBranchIdentity.ProjectDefaultKnown : ProjectDefaultBranchIdentity.ProjectDefaultUnknown,
  choices: ['main', 'trunk', 'release/2026'], originRepository: '', lookupStatus: 'cached', lookupMessage: '',
});

function CaptureRepoApi({ onReady }: { onReady: (api: ReturnType<typeof useRepo>) => void }): null {
  const api = useRepo();
  onReady(api);
  return null;
}

function renderHarness(onReady: (api: ReturnType<typeof useRepo>) => void, children?: ReactNode): void {
  const Wrapper = ({ children }: { children: ReactNode }) => <RepoProvider>{children}</RepoProvider>;
  render(
    <Wrapper>
      <CaptureRepoApi onReady={onReady} />
      {children}
    </Wrapper>,
  );
}

describe('RepoContext identity and GitHub authentication', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(GetProjectDefaultBranch).mockReset().mockResolvedValue(defaultResult());
    vi.mocked(RefreshProjectDefaultBranch).mockReset().mockResolvedValue(defaultResult());
    vi.mocked(SetProjectDefaultBranch).mockResolvedValue({ success: true, message: '', error: '' });
    vi.mocked(StashAndSwitchBranch).mockResolvedValue({ success: true, message: '', error: '' });
    vi.mocked(DiscardPreview).mockResolvedValue({ success: true, message: '', error: '' });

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
    CommitFiles.mockResolvedValue({ success: true, message: 'ok' });
    RestoreFileAtCommit.mockResolvedValue({ success: true, message: 'File restored' });
    GetCommitGraph.mockResolvedValue({ hasError: false, commits: [] });
    Branches.mockResolvedValue({ hasError: false, current: 'main', local: [], remote: [] });
    GetMergeState.mockResolvedValue({ inMerge: false, inRebase: false, hasConflicts: false });
    GetGitVersion.mockResolvedValue('2.45.0');
    AuthStatus.mockResolvedValue(null);
    GetAuthenticatedUser.mockReset().mockResolvedValue({ success: false });
    AuthLoginStart.mockReset();
    AuthLoginCancel.mockReset().mockResolvedValue({ success: true });
    IsLFSInstalled.mockResolvedValue(true);
    GetPresetPatterns.mockResolvedValue([]);
    GetRemotes.mockResolvedValue(['origin']);
    InitializeLFS.mockResolvedValue({ success: true });
    TrackPattern.mockResolvedValue({ success: true });
    InitRepo.mockResolvedValue({ success: true });
    GetAppSettings.mockResolvedValue({ lastRepoPath: '' });
    SaveAppSettings.mockResolvedValue({ success: true });
    EnsureIdentity.mockResolvedValue({ wasAutoSet: false, name: '', email: '' });
    GetUserProfile.mockResolvedValue({ name: '', email: '' });
    SetUserProfile.mockResolvedValue({ success: true, message: 'saved' });
    StartBackgroundTasks.mockResolvedValue({ success: true });
    StopBackgroundTasks.mockResolvedValue({ success: true });
    EnsureIOFabrikDir.mockResolvedValue({ success: true });
    WriteRepoLocalConfig.mockResolvedValue({ success: true });
    ApplyGitignoreTemplate.mockReset().mockResolvedValue({ success: true });
    WatchDirectory.mockResolvedValue({ success: true });
    StopWatching.mockResolvedValue({ success: true });
  });

  it('shows GitHub setup guidance when creation may have succeeded without connecting', async () => {
    const error = 'Check whether the empty repository already exists before retrying.';
    RepoCreateFromLocal.mockResolvedValueOnce({ success: false, error });
    let api: ReturnType<typeof useRepo> | null = null;
    renderHarness(value => { api = value; });
    await act(async () => { await api!.openRepo('/tmp/repo'); });
    await act(async () => { expect(await api!.publishToGitHub('project', '', true)).toEqual({ success: false, error }); });
    expect(toastMocks.error).toHaveBeenCalledWith(error, expect.any(Object));
    expect(toastMocks.success).not.toHaveBeenCalled();
  });

  it('keeps Save, switch, file restore, deletion, and GitHub setup available while a preview runs', async () => {
    let finish!: (value: { success: boolean; error?: string }) => void;
    GeneratePreview.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    GetUserProfile.mockResolvedValue({ name: 'Engineer', email: 'engineer@example.com' });
    for (const command of [CheckoutBranch, RenameBranch, DeleteBranch, DiscardAll]) {
      vi.mocked(command).mockResolvedValue({ success: true, message: 'ok', error: '' });
    }
    RepoCreateFromLocal.mockResolvedValue({ success: true });
    let api: ReturnType<typeof useRepo> | null = null;
    renderHarness(value => { api = value; });
    await waitFor(() => expect(api?.gitInstalled).toBe(true));
    await act(async () => { await api!.openRepo('/tmp/repo'); });
    let generation!: Promise<boolean>;
    act(() => { generation = api!.generatePreview('/tmp/repo/Controller.ACD'); });
    expect(api!.operationInProgress).toBe(false);
    expect(api!.operationLabel).toBeNull();
    expect(api!.progressModal.isOpen).toBe(false);
    await act(async () => {
      expect(await api!.commitChanges('Save during preview', false, ['Controller.ACD'])).toBe(true);
      expect(await api!.switchBranch('work')).toBe(true);
      expect(await api!.renameBranch('other', 'renamed')).toBe(true);
      expect(await api!.deleteBranch('renamed')).toBe(true);
      expect(await api!.restoreFileAtCommit('snapshot', 'Controller.ACD')).toBe(true);
      expect(await api!.discardAllChanges()).toBe(true);
      expect(await api!.publishToGitHub('project', '', true)).toMatchObject({ success: true });
      expect(toastMocks.success).toHaveBeenCalledWith(
        'Connected to project. Choose Sync to share your saved work.', expect.any(Object),
      );
      expect(await api!.generatePreview('/tmp/repo/Other.ACD')).toBe(false);
    });
    expect(CommitFiles).toHaveBeenCalledExactlyOnceWith('/tmp/repo', 'Save during preview', ['Controller.ACD']);
    expect(CheckoutBranch).toHaveBeenCalledExactlyOnceWith('/tmp/repo', 'work');
    expect(DeleteBranch).toHaveBeenCalledExactlyOnceWith('/tmp/repo', 'renamed', true);
    expect(RestoreFileAtCommit).toHaveBeenCalledExactlyOnceWith('/tmp/repo', 'snapshot', 'Controller.ACD');
    expect(GeneratePreview).toHaveBeenCalledTimes(1);
    expect(api!.previewNotification?.status).toBe('running');
    await act(async () => {
      finish({ success: false, error: 'The project changed. Generate the preview again when ready.' });
      expect(await generation).toBe(false);
    });
    expect(api!.operationInProgress).toBe(false);
    expect(api!.previewNotification?.status).toBe('error');
  });

  it('shows the retained remote and recovery instructions after a partial publish', async () => {
    const error = "Check the app's repository access, then use Sync to share your work.";
    GetRemotes.mockResolvedValue([]);
    RepoCreateFromLocal.mockResolvedValueOnce({ success: false, repo: { fullName: 'team/project' }, error });
    let api!: ReturnType<typeof useRepo>;
    renderHarness(value => { api = value; });
    await act(async () => { await api.openRepo('/tmp/repo'); });
    expect(api.hasRemote).toBe(false);

    GetRemotes.mockResolvedValue([{ name: 'origin', url: 'https://github.com/team/project.git' }]);
    Status.mockClear();
    await act(async () => {
      expect(await api.publishToGitHub('project', '', true, 'team')).toMatchObject({ success: false, error });
    });

    expect(Status).toHaveBeenCalledWith('/tmp/repo');
    expect(api.hasRemote).toBe(true);
    expect(toastMocks.error).toHaveBeenCalledWith(error, expect.anything());
  });

  it('keeps the next project disconnected when an earlier GitHub setup finishes', async () => {
    let finish!: (value: { success: boolean }) => void;
    RepoCreateFromLocal.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    GetRemotes.mockResolvedValue([]);
    DetectRepo.mockImplementation(async path => ({ path, isRepo: true, branch: 'main', hasError: false }));
    let api!: ReturnType<typeof useRepo>;
    renderHarness(value => { api = value; });
    await act(async () => { await api.openRepo('/tmp/repo'); });
    const setup = api.publishToGitHub('project', '', true);
    await act(async () => { await api.openRepo('/tmp/other'); });
    GetRemotes.mockImplementation(async path => path === '/tmp/repo' ? ['origin'] : []);
    await act(async () => {
      finish({ success: true });
      await setup;
    });
    expect(api.repoPath).toBe('/tmp/other');
    expect(api.hasRemote).toBe(false);
  });

  it.each(['close', 'open', 'open-folder', 'close-after-bridge-error'])('changes project context without waiting for generation with %s', async action => {
    let finish!: (value: { success: boolean; error: string }) => void;
    GeneratePreview.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    let api!: ReturnType<typeof useRepo>;
    renderHarness(value => { api = value; });
    await waitFor(() => expect(api.gitInstalled).toBe(true));
    await act(async () => { await api.openRepo('/tmp/repo'); });
    let generation!: Promise<boolean>;
    act(() => { generation = api.generatePreview('/tmp/repo/Controller.ACD'); });
    if (action === 'close-after-bridge-error') vi.mocked(DiscardPreview).mockRejectedValueOnce(new Error('bridge unavailable'));
    DetectRepo.mockImplementation(async path => ({ path, isRepo: true, branch: 'work', hasError: false }));
    await act(async () => {
      if (action.startsWith('close')) await api.closeRepo();
      else if (action === 'open') expect(await api.openRepo('/tmp/other')).toBe(true);
      else expect(await api.openFolder('/tmp/other')).toBe(true);
    });
    const expectedPath = action.startsWith('close') ? null : '/tmp/other';
    expect(api.repoPath).toBe(expectedPath);
    expect(DiscardPreview).toHaveBeenCalledExactlyOnceWith('/tmp/repo');
    expect(vi.mocked(DiscardPreview).mock.invocationCallOrder[0]).toBeLessThan(StopBackgroundTasks.mock.invocationCallOrder[0]);
    Status.mockClear();
    await act(async () => {
      finish({ success: false, error: 'The project changed. Generate the preview again when ready.' });
      expect(await generation).toBe(false);
    });
    expect(Status).not.toHaveBeenCalled();
    expect(api.repoPath).toBe(expectedPath);
    expect(api.previewNotification?.status).toBe('error');
  });

  it.each([true, false])('does not prepare project settings just by opening a folder (isRepo=%s)', async (isRepo) => {
    DetectRepo.mockResolvedValue({ path: '/tmp/folder', isRepo, branch: 'main', hasError: false });
    let api: ReturnType<typeof useRepo> | null = null;
    renderHarness((value) => { api = value; });
    await waitFor(() => expect(api).not.toBeNull());

    await act(async () => {
      expect(await api!.openRepo('/tmp/folder')).toBe(true);
    });

    expect(EnsureIOFabrikDir).not.toHaveBeenCalled();
  });

  it.each(['result', 'rejection'])('stops project setup when the settings folder cannot be prepared (%s)', async (failure) => {
    const error = 'Could not prepare the project settings folder. Check the folder\'s permissions and try again.';
    DetectRepo.mockResolvedValue({ path: '/tmp/folder', isRepo: false, hasError: false });
    if (failure === 'result') {
      WriteRepoLocalConfig.mockResolvedValue({ success: false, error });
    } else {
      WriteRepoLocalConfig.mockRejectedValue(new Error('Attribute update failed'));
    }
    let api: ReturnType<typeof useRepo> | null = null;
    renderHarness((value) => { api = value; });
    await waitFor(() => expect(api?.gitInstalled && api?.lfsInstalled).toBe(true));
    await act(async () => { await api!.openRepo('/tmp/folder'); });

    await act(async () => { expect(await api!.startTracking()).toBe(false); });

    expect(WriteRepoLocalConfig).toHaveBeenCalledWith('/tmp/folder', expect.any(Object));
    expect(CommitAll).not.toHaveBeenCalled();
    expect(toastMocks.error).toHaveBeenCalledWith(error, expect.any(Object));
    expect(toastMocks.success).not.toHaveBeenCalled();
    expect(api!.isLoading).toBe(false);
  });

  it.each(['result', 'rejection'])('stops project creation before saving or publishing when settings fail (%s)', async (failure) => {
    const error = 'Could not prepare the project settings folder. Check the folder\'s permissions and try again.';
    DetectRepo.mockResolvedValue({ path: '/tmp/new-project', isRepo: false, hasError: false });
    if (failure === 'result') {
      WriteRepoLocalConfig.mockResolvedValue({ success: false, error });
    } else {
      WriteRepoLocalConfig.mockRejectedValue(new Error('Attribute update failed'));
    }
    let api: ReturnType<typeof useRepo> | null = null;
    renderHarness((value) => { api = value; });
    await waitFor(() => expect(api?.gitInstalled && api?.lfsInstalled).toBe(true));
    const onStepChange = vi.fn();

    await act(async () => {
      expect(await api!.createProject({
        path: '/tmp/new-project',
        remote: { skip: false, repoName: 'new-project' },
        onStepChange,
      })).toEqual({ success: false, error });
    });

    expect(WriteRepoLocalConfig).toHaveBeenCalledWith('/tmp/new-project', expect.any(Object));
    expect(CommitAll).not.toHaveBeenCalled();
    expect(RepoCreateFromLocal).not.toHaveBeenCalled();
    expect(onStepChange.mock.calls).toEqual([[0]]);
  });

  it.each(['save', 'branch-save'])('allows unknown-default %s without a Settings chooser', async (action) => {
    GetUserProfile.mockResolvedValue({ name: 'Engineer', email: 'engineer@example.com' });
    vi.mocked(GetProjectDefaultBranch).mockResolvedValue(defaultResult(''));
    let api!: ReturnType<typeof useRepo>;
    renderHarness(value => { api = value; });
    await act(async () => { await api.openRepo('/tmp/repo'); });
    await act(async () => { expect(await (action === 'save' ? api.commitChanges('Pending message') : api.branchAndCommit('work', 'Pending message'))).toBe(true); });
    expect(api.projectDefaultBranchPrompt).toBeNull();
    expect(CommitAll).toHaveBeenCalledExactlyOnceWith('/tmp/repo', 'Pending message');
    expect(SetProjectDefaultBranch).not.toHaveBeenCalled();
  });

  it('allows one Save while rejecting overlapping requests without waiting for Settings', async () => {
    GetUserProfile.mockResolvedValue({ name: 'Engineer', email: 'engineer@example.com' });
    vi.mocked(GetProjectDefaultBranch).mockResolvedValue(defaultResult(''));
    let api!: ReturnType<typeof useRepo>;
    renderHarness(value => { api = value; });
    await act(async () => { await api.openRepo('/tmp/repo'); });
    let finish!: (value: { success: boolean }) => void;
    CommitAll.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    let saving!: Promise<boolean>;
    act(() => { saving = api.commitChanges('Pending message'); });
    await waitFor(() => expect(CommitAll).toHaveBeenCalled());
    await act(async () => { expect(await api.commitChanges('Duplicate')).toBe(false); });
    await act(async () => { finish({ success: true }); expect(await saving).toBe(true); });
    expect(CommitAll).toHaveBeenCalledExactlyOnceWith('/tmp/repo', 'Pending message');
    expect(api.projectDefaultBranchPrompt).toBeNull();
  });

  it('cancels Save when the project changes during the author lookup', async () => {
    let api!: ReturnType<typeof useRepo>;
    renderHarness(value => { api = value; });
    await act(async () => { await api.openRepo('/tmp/first'); });
    let finish!: (value: { name: string; email: string }) => void;
    GetUserProfile.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    let saving!: Promise<boolean>;
    act(() => { saving = api.commitChanges('First project only'); });
    await act(async () => { await api.openRepo('/tmp/second'); finish({ name: 'Engineer', email: 'engineer@example.com' }); });
    expect(await saving).toBe(false);
    expect(api.projectDefaultBranchPrompt).toBeNull();
    expect(CommitAll).not.toHaveBeenCalled();
  });

  it('allows the first snapshot on a new work branch without default identity', async () => {
    GetUserProfile.mockResolvedValue({ name: 'Engineer', email: 'engineer@example.com' });
    vi.mocked(GetProjectDefaultBranch).mockResolvedValue(defaultResult(''));
    Status.mockResolvedValue({ branch: 'main', hasUpstream: false, totalLocalCommits: 0, changedFiles: [] });
    let api!: ReturnType<typeof useRepo>;
    renderHarness(value => { api = value; });
    await act(async () => { await api.openRepo('/tmp/repo'); });
    await act(async () => { expect(await api.branchAndCommit('work', 'First snapshot')).toBe(true); });
    expect(StashAndSwitchBranch).toHaveBeenCalledWith('/tmp/repo', 'work', true);
    expect(CommitAll).toHaveBeenCalledExactlyOnceWith('/tmp/repo', 'First snapshot');
    expect(api.projectDefaultBranchPrompt).toBeNull();
  });

  it.each(['', 'HEAD'])('reports a Save failure on a detached branch %j', async (branch) => {
    GetUserProfile.mockResolvedValue({ name: 'Engineer', email: 'engineer@example.com' });
    DetectRepo.mockResolvedValue({ path: '/tmp/repo', isRepo: true, branch, hasError: false });
    CommitAll.mockResolvedValue({ success: false, message: '', error: 'Switch to a branch, then save again.' });
    let api!: ReturnType<typeof useRepo>;
    renderHarness(value => { api = value; });
    await act(async () => { await api.openRepo('/tmp/repo'); });
    await act(async () => { expect(await api.commitChanges('Keep work')).toBe(false); });
    expect(CommitAll).toHaveBeenCalledExactlyOnceWith('/tmp/repo', 'Keep work');
    expect(toastMocks.error).toHaveBeenCalledWith('Switch to a branch, then save again.', expect.any(Object));
    expect(api.isCommitting).toBe(false);
  });

  it('rejects branch-and-save on detached HEAD before switching or staging', async () => {
    GetUserProfile.mockResolvedValue({ name: 'Engineer', email: 'engineer@example.com' });
    DetectRepo.mockResolvedValue({ path: '/tmp/repo', isRepo: true, branch: '', hasError: false });
    let api!: ReturnType<typeof useRepo>;
    renderHarness(value => { api = value; });
    await act(async () => { await api.openRepo('/tmp/repo'); });
    await act(async () => { expect(await api.branchAndCommit('work', 'Keep work')).toBe(false); });
    expect(StashAndSwitchBranch).not.toHaveBeenCalled();
    expect(CommitAll).not.toHaveBeenCalled();
  });

  it.each(['save', 'branch-save'])('rejects a stale %s callback retained after a project switch', async (action) => {
    GetUserProfile.mockResolvedValue({ name: 'Engineer', email: 'engineer@example.com' });
    let api!: ReturnType<typeof useRepo>;
    renderHarness(value => { api = value; });
    await act(async () => { await api.openRepo('/tmp/first'); });
    const oldSave = action === 'save' ? () => oldCommit('Old work') : () => oldBranchSave('work', 'Old work');
    const oldCommit = api.commitChanges;
    const oldBranchSave = api.branchAndCommit;
    await act(async () => { await api.openRepo('/tmp/second'); });
    await act(async () => { expect(await oldSave()).toBe(false); });
    expect(CommitAll).not.toHaveBeenCalled();
    expect(StashAndSwitchBranch).not.toHaveBeenCalled();
  });

  it.each(['save', 'branch-save'])('suppresses %s completion after switching projects during refresh', async (action) => {
    GetUserProfile.mockResolvedValue({ name: 'Engineer', email: 'engineer@example.com' });
    let api!: ReturnType<typeof useRepo>;
    renderHarness(value => { api = value; });
    await act(async () => { await api.openRepo('/tmp/first'); });
    let finishRefresh!: (result: { hasError: boolean; commits: never[] }) => void;
    GetCommitGraph.mockImplementationOnce(() => new Promise(resolve => { finishRefresh = resolve; }));
    let saving!: Promise<boolean>;
    act(() => { saving = action === 'save' ? api.commitChanges('Saved work') : api.branchAndCommit('work', 'Saved work'); });
    await waitFor(() => expect(finishRefresh).toBeDefined());
    await act(async () => { await api.openRepo('/tmp/second'); });
    await act(async () => { finishRefresh({ hasError: false, commits: [] }); });
    expect(await saving).toBe(false);
  });

  it.each([
    ['save', 'main'], ['branch-save', 'main'], ['save', ''], ['branch-save', ''],
  ])('passes selected paths to %s with default "%s" without saving everything', async (action, defaultBranch) => {
    GetUserProfile.mockResolvedValue({ name: 'Engineer', email: 'engineer@example.com' });
    vi.mocked(GetProjectDefaultBranch).mockResolvedValue(defaultResult(defaultBranch));
    Status.mockResolvedValue({ branch: 'main', hasUpstream: true, totalLocalCommits: 1, changedFiles: [] });
    let api!: ReturnType<typeof useRepo>;
    renderHarness(value => { api = value; });
    await act(async () => { await api.openRepo('/tmp/repo'); });
    await act(async () => {
      const saved = action === 'save'
        ? await api.commitChanges('Selected work', false, ['one.txt'])
        : await api.branchAndCommit('work', 'Selected work', ['one.txt']);
      expect(saved).toBe(true);
    });
    expect(CommitFiles).toHaveBeenCalledExactlyOnceWith('/tmp/repo', 'Selected work', ['one.txt']);
    expect(CommitAll).not.toHaveBeenCalled();
    expect(api.projectDefaultBranchPrompt).toBeNull();
  });

  it.each(['save', 'branch-save'])('keeps %s busy until the complete project is saved', async (action) => {
    GetUserProfile.mockResolvedValue({ name: 'Engineer', email: 'engineer@example.com' });
    let finish!: (result: { success: boolean }) => void;
    CommitFiles.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    let api!: ReturnType<typeof useRepo>;
    renderHarness(value => { api = value; });
    await act(async () => { await api.openRepo('/tmp/repo'); });
    let saving!: Promise<boolean>;
    act(() => {
      saving = action === 'save'
        ? api.commitChanges('Paired project', false, ['Controller.ACD'])
        : api.branchAndCommit('work', 'Paired project', ['Controller.ACD']);
    });
    await waitFor(() => expect(finish).toBeDefined());
    expect(api.isCommitting).toBe(true);
    await act(async () => { finish({ success: true }); expect(await saving).toBe(true); });
    expect(api.isCommitting).toBe(false);
  });

  it('restores a file and refreshes pending changes without saving', async () => {
    let api!: ReturnType<typeof useRepo>;
    renderHarness(value => { api = value; });
    await act(async () => { await api.openRepo('/tmp/repo'); });
    Status.mockClear();
    await act(async () => { expect(await api.restoreFileAtCommit('abc123', 'one.txt')).toBe(true); });
    expect(RestoreFileAtCommit).toHaveBeenCalledWith('/tmp/repo', 'abc123', 'one.txt');
    expect(Status).toHaveBeenCalled();
    expect(CommitAll).not.toHaveBeenCalled();
    expect(CommitFiles).not.toHaveBeenCalled();
  });

  it('prompts before saving changes when git identity is missing', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    renderHarness((value) => {
      api = value;
    });

    await waitFor(() => expect(api).not.toBeNull());

    await act(async () => {
      await api!.openRepo('/tmp/repo');
    });

    const commitPromise = api!.commitChanges('Save tank logic');

    await waitFor(() => {
      expect(api!.gitIdentityPrompt?.isOpen).toBe(true);
    });

    expect(CommitAll).not.toHaveBeenCalled();
    expect(api!.gitIdentityPrompt?.reason).toBe('save');

    await act(async () => {
      api!.cancelGitIdentityPrompt();
    });

    await expect(commitPromise).resolves.toBe(false);
  });

  it('continues saving after the user supplies a repo-local identity', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    renderHarness((value) => {
      api = value;
    });

    await waitFor(() => expect(api).not.toBeNull());

    await act(async () => {
      await api!.openRepo('/tmp/repo');
    });

    const commitPromise = api!.commitChanges('Save tank logic');

    await waitFor(() => {
      expect(api!.gitIdentityPrompt?.isOpen).toBe(true);
    });

    await act(async () => {
      await api!.submitGitIdentityPrompt('Guest User', 'guest@example.com', false);
    });

    await expect(commitPromise).resolves.toBe(true);
    expect(SetUserProfile).toHaveBeenCalledWith(
      '/tmp/repo',
      { name: 'Guest User', email: 'guest@example.com' },
      false,
    );
    expect(CommitAll).toHaveBeenCalledWith('/tmp/repo', 'Save tank logic');
  });

  it('skips the initial setup commit when the user cancels the identity prompt', async () => {
    let api: ReturnType<typeof useRepo> | null = null;
    renderHarness((value) => {
      api = value;
    });

    await waitFor(() => expect(api).not.toBeNull());

    DetectRepo.mockResolvedValueOnce({ path: '/tmp/new-project', isRepo: false, branch: '', hasError: false });
    await act(async () => {
      await api!.openRepo('/tmp/new-project');
    });

    let startTrackingPromise!: Promise<boolean>;
    act(() => {
      startTrackingPromise = api!.startTracking();
    });

    await waitFor(() => {
      expect(api!.gitIdentityPrompt?.isOpen).toBe(true);
      expect(api!.gitIdentityPrompt?.reason).toBe('initial-commit');
    });

    await act(async () => {
      api!.cancelGitIdentityPrompt();
    });

    await expect(startTrackingPromise).resolves.toBe(false);
    expect(CommitAll).not.toHaveBeenCalled();
    expect(toastMocks.info).toHaveBeenCalledWith(
      'The first saved revision was skipped until a name and email are added.',
      expect.any(Object),
    );
  });

  it.each([
    ['Plant Engineer', 'Plant Engineer'],
    ['', 'engineer'],
  ])('suggests GitHub author details (%s) but waits for confirmation', async (name, expected) => {
    AuthStatus.mockResolvedValue({ loggedIn: true, username: 'engineer' });
    GetAuthenticatedUser.mockResolvedValue({ success: true, user: { id: '123', login: 'engineer', name } });
    let api!: ReturnType<typeof useRepo>;
    renderHarness(value => { api = value; });
    await waitFor(() => expect(api.ghAuthStatus?.loggedIn).toBe(true));
    await act(async () => { await api.openRepo('/tmp/repo'); });
    let pending!: Promise<boolean>;
    act(() => { pending = api.configureGitIdentity(); });
    await waitFor(() => expect(api.gitIdentityPrompt).toMatchObject({ name: expected, email: '123+engineer@users.noreply.github.com' }));
    expect(SetUserProfile).not.toHaveBeenCalled();
    expect(EnsureIdentity).not.toHaveBeenCalled();
    await act(async () => { await api.submitGitIdentityPrompt(expected, '123+engineer@users.noreply.github.com', false); });
    expect(await pending).toBe(true);
    expect(SetUserProfile).toHaveBeenCalledWith('/tmp/repo', { name: expected, email: '123+engineer@users.noreply.github.com' }, false);
  });

  it('preserves an existing identity when GitHub is connected', async () => {
    AuthStatus.mockResolvedValue({ loggedIn: true, username: 'different-account' });
    GetUserProfile.mockResolvedValue({ name: 'Plant Engineer', email: 'plant@example.com' });
    let api!: ReturnType<typeof useRepo>;
    renderHarness(value => { api = value; });
    await waitFor(() => expect(api.ghAuthStatus?.loggedIn).toBe(true));
    await act(async () => { await api.openRepo('/tmp/repo'); });
    GetAuthenticatedUser.mockClear();
    await act(async () => { expect(await api.configureGitIdentity()).toBe(true); });
    expect(api.gitIdentityPrompt).toBeNull();
    expect(GetAuthenticatedUser).not.toHaveBeenCalled();
    expect(SetUserProfile).not.toHaveBeenCalled();
  });

  it('keeps manual entry available when GitHub profile lookup fails', async () => {
    AuthStatus.mockResolvedValue({ loggedIn: true });
    GetAuthenticatedUser.mockRejectedValue(new Error('offline'));
    GetUserProfile.mockResolvedValue({ name: 'Configured name', email: '' });
    let api!: ReturnType<typeof useRepo>;
    renderHarness(value => { api = value; });
    await waitFor(() => expect(api.ghAuthStatus?.loggedIn).toBe(true));
    await act(async () => { await api.openRepo('/tmp/repo'); });
    let pending!: Promise<boolean>;
    act(() => { pending = api.configureGitIdentity(); });
    await waitFor(() => expect(api.gitIdentityPrompt).toMatchObject({ name: 'Configured name', email: '' }));
    await act(async () => { api.cancelGitIdentityPrompt(); });
    expect(await pending).toBe(false);
    expect(SetUserProfile).not.toHaveBeenCalled();
  });

  it.each(['save-failure', 'unverified-save', 'history-failure'])('does not report setup complete after %s', async (failure) => {
    GetUserProfile.mockResolvedValue({ name: 'Engineer', email: 'engineer@example.com' });
    if (failure === 'save-failure') CommitAll.mockResolvedValue({ success: false });
    if (failure === 'history-failure') GetCommitGraph.mockResolvedValue({ hasError: true, commits: [] });
    let api!: ReturnType<typeof useRepo>;
    renderHarness(value => { api = value; });
    await waitFor(() => expect(api.gitInstalled && api.lfsInstalled).toBe(true));
    await act(async () => {
      const result = await api.createProject({ path: '/tmp/repo', remote: { skip: true } });
      expect(result.success).toBe(false);
    });
    expect(RepoCreateFromLocal).not.toHaveBeenCalled();
  });

  it('retries a failed first save with an unknown default and then reuses verified history without another commit', async () => {
    GetUserProfile.mockResolvedValue({ name: 'Engineer', email: 'engineer@example.com' });
    vi.mocked(GetProjectDefaultBranch).mockResolvedValue(defaultResult(''));
    vi.mocked(RefreshProjectDefaultBranch).mockResolvedValue(defaultResult(''));
    CommitAll.mockResolvedValueOnce({ success: false }).mockImplementation(async () => {
      GetCommitGraph.mockResolvedValue({ hasError: false, commits: [{ hash: 'saved' }] });
      return { success: true };
    });
    let api!: ReturnType<typeof useRepo>;
    renderHarness(value => { api = value; });
    await waitFor(() => expect(api.gitInstalled && api.lfsInstalled).toBe(true));
    for (const success of [false, true, true]) {
      await act(async () => { expect((await api.createProject({ path: '/tmp/repo', remote: { skip: true } })).success).toBe(success); });
    }
    expect(CommitAll).toHaveBeenCalledTimes(2);
    expect(InitRepo).not.toHaveBeenCalled();
    expect(RepoCreateFromLocal).not.toHaveBeenCalled();
    expect(api.repoInfo?.isRepo).toBe(true);
    expect(api.projectDefaultBranchPrompt).toBeNull();
    expect(SetProjectDefaultBranch).not.toHaveBeenCalled();
  });

  it('keeps the folder uninitialized when selected ignore rules cannot be applied', async () => {
    DetectRepo.mockResolvedValue({ isRepo: false, hasError: false });
    ApplyGitignoreTemplate.mockResolvedValue({ success: false });
    let api!: ReturnType<typeof useRepo>;
    renderHarness(value => { api = value; });
    await waitFor(() => expect(api.gitInstalled && api.lfsInstalled).toBe(true));
    await act(async () => {
      expect((await api.createProject({ path: '/tmp/project', gitignoreTemplateId: 'rockwell', remote: { skip: true } })).success).toBe(false);
    });
    expect(InitRepo).not.toHaveBeenCalled();
    expect(CommitAll).not.toHaveBeenCalled();
  });

  it('persists chosen ignore rules before a failed initialization or LFS step can require a checklist retry', async () => {
    const events: string[] = [];
    DetectRepo.mockResolvedValue({ isRepo: false, hasError: false });
    ApplyGitignoreTemplate.mockImplementation(async () => { events.push('ignore'); return { success: true }; });
    InitRepo.mockImplementationOnce(async () => { events.push('init'); return { success: true }; });
    InitializeLFS.mockImplementationOnce(async () => { events.push('lfs'); return { success: false }; });
    let api!: ReturnType<typeof useRepo>;
    renderHarness(value => { api = value; });
    await waitFor(() => expect(api.gitInstalled && api.lfsInstalled).toBe(true));
    await act(async () => {
      expect((await api.createProject({ path: '/tmp/project', gitignoreTemplateId: 'rockwell', remote: { skip: true } })).success).toBe(false);
    });
    expect(events).toEqual(['ignore', 'init', 'lfs']);
    expect(CommitAll).not.toHaveBeenCalled();
  });

  it('preserves saved metadata when verification fails after the first commit and setup is retried', async () => {
    GetUserProfile.mockResolvedValue({ name: 'Engineer', email: 'engineer@example.com' });
    CommitAll.mockImplementationOnce(async () => {
      GetCommitGraph.mockResolvedValueOnce({ hasError: true, commits: [] })
        .mockResolvedValue({ hasError: false, commits: [{ hash: 'saved' }] });
      return { success: true };
    });
    let api!: ReturnType<typeof useRepo>;
    renderHarness(value => { api = value; });
    await waitFor(() => expect(api.gitInstalled && api.lfsInstalled).toBe(true));
    await act(async () => { expect((await api.createProject({ path: '/tmp/project', remote: { skip: true } })).success).toBe(false); });
    await act(async () => { expect((await api.createProject({ path: '/tmp/project', remote: { skip: true } })).success).toBe(true); });
    expect(CommitAll).toHaveBeenCalledTimes(1);
    expect(WriteRepoLocalConfig).toHaveBeenCalledTimes(1);
  });

  it('guards simultaneous login callers and permits retry after a failed start', async () => {
    let rejectStart!: (reason: Error) => void;
    AuthLoginStart.mockReturnValueOnce(new Promise((_resolve, reject) => { rejectStart = reject; }));
    let api: ReturnType<typeof useRepo> | null = null;
    renderHarness((value) => { api = value; });
    await waitFor(() => expect(api).not.toBeNull());

    let first!: Promise<GitHubDeviceFlowResult>;
    let competing!: typeof first;
    act(() => {
      first = api!.startGitHubLogin();
      competing = api!.startGitHubLogin();
    });
    await expect(competing).resolves.toEqual({ success: false, cancelled: true });
    expect(AuthLoginStart).toHaveBeenCalledTimes(1);
    expect(api!.isStartingGitHubLogin).toBe(true);

    await act(async () => {
      rejectStart(new Error('test bridge failure'));
      await first;
    });
    expect(api!.isStartingGitHubLogin).toBe(false);
    AuthLoginStart.mockResolvedValueOnce({ success: true, userCode: 'RETRY-1234' });
    await act(async () => {
      await expect(api!.startGitHubLogin()).resolves.toMatchObject({ success: true, userCode: 'RETRY-1234' });
    });
    expect(AuthLoginStart).toHaveBeenCalledTimes(2);
  });

  it('refreshes project identity after successful and potentially partial global writes', async () => {
    let api!: ReturnType<typeof useRepo>;
    renderHarness(value => { api = value; });
    const profile = { name: 'Engineer', email: 'engineer@example.org' };
    SetUserProfile.mockResolvedValueOnce({ success: false });
    await act(async () => { await api.saveGitIdentity('', profile); });
    expect(api.gitIdentityRevision).toBe(1);
    SetUserProfile.mockRejectedValueOnce(new Error('bridge failure'));
    await act(async () => { await expect(api.saveGitIdentity('', profile)).rejects.toThrow('bridge failure'); });
    expect(api.gitIdentityRevision).toBe(2);
    await act(async () => { await api.saveGitIdentity('', profile); });
    expect(SetUserProfile).toHaveBeenLastCalledWith('', profile, true);
    expect(api.gitIdentityRevision).toBe(3);
  });

  it('hides bridge details when GitHub verification fails', async () => {
    vi.mocked(AuthLoginComplete).mockRejectedValueOnce(new Error('private data'));
    let api!: ReturnType<typeof useRepo>;
    renderHarness(value => { api = value; });
    await act(async () => { await expect(api.completeGitHubLogin()).resolves.toEqual({ success: false }); });
  });

  it('keeps the connected account after a failed disconnect and refreshes it after retry', async () => {
    AuthStatus.mockResolvedValue({ loggedIn: true, username: 'alex' });
    vi.mocked(AuthLogout).mockRejectedValueOnce(new Error('private data')).mockResolvedValueOnce({ success: true });
    let api!: ReturnType<typeof useRepo>;
    renderHarness((value) => { api = value; });
    await waitFor(() => expect(api.ghAuthStatus?.loggedIn).toBe(true));
    await expect(api.logoutGitHub()).resolves.toEqual({ success: false });
    expect(api.ghAuthStatus?.username).toBe('alex');
    expect(toastMocks.error).not.toHaveBeenCalled();
    AuthStatus.mockResolvedValue({ loggedIn: false });
    await act(async () => { await api.logoutGitHub(); });
    expect(api.ghAuthStatus?.loggedIn).toBe(false);
  });

  it.each(['settings', 'banner'])('keeps one authentication dialog when %s starts first', async (first) => {
    AuthStatus.mockResolvedValue({ loggedIn: false, errorCode: 'auth_required' });
    let resolveStart!: (value: object) => void;
    AuthLoginStart.mockReturnValue(new Promise((resolve) => { resolveStart = resolve; }));
    let api: ReturnType<typeof useRepo> | null = null;
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    onTestFinished(() => { vi.unstubAllGlobals(); });
    renderHarness((value) => { api = value; }, (
      <LayoutProvider readPersistedSettings={false}><AppSettingsMenu /><GitHubStatusBanner /></LayoutProvider>
    ));
    await waitFor(() => expect(api?.ghAuthStatus?.loggedIn).toBe(false));

    const banner = screen.getByRole('button', { name: 'Authenticate with GitHub' });
    if (first === 'banner') fireEvent.click(banner);
    fireEvent.click(screen.getByRole('button', { name: 'App settings' }));
    const github = await screen.findByRole('menuitem', { name: /GitHub…/ });
    fireEvent.click(github);
    if (first === 'banner') {
      expect(github).toHaveAttribute('aria-disabled', 'true');
      expect(screen.queryByRole('dialog')).toBeNull();
    } else {
      fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
      expect(banner).toBeDisabled();
      fireEvent.click(banner);
    }
    await act(async () => {
      resolveStart({ success: true, userCode: 'ABCD-1234', verificationUrl: 'https://github.com/login/device' });
    });
    expect(screen.getAllByRole('alertdialog', { hidden: true })).toHaveLength(1);
    expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();
    expect(AuthLoginStart).toHaveBeenCalledTimes(1);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
    expect(AuthLoginCancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog', { hidden: true })).not.toBeInTheDocument();

    AuthLoginStart.mockResolvedValue({ success: true, userCode: 'NEXT-5678' });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Authenticate with GitHub' })); });
    expect(screen.getAllByRole('alertdialog', { hidden: true })).toHaveLength(1);
    expect(screen.getByText('NEXT-5678')).toBeInTheDocument();
  });
});
