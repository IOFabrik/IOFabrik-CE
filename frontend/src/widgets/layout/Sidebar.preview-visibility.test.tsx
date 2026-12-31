import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LayoutProvider, RepoProvider, type FileStatus } from '../../context';
import ActivityBar from './ActivityBar';
import Sidebar from './Sidebar';

const { commitFiles, settings, changePreviewPreference } = vi.hoisted(() => ({
  commitFiles: vi.fn().mockResolvedValue({ success: true }),
  settings: { lastRepoPath: '/repo', onboardingStatus: 'paused', showChangeRequestPreviewFiles: true },
  changePreviewPreference: vi.fn(),
}));

const acd = 'plant/Mixer.ACD';
const uncheckedPreview = 'plant/Mixer.preview/Controller/Logic.xml';
const checkedPreview = 'plant/Mixer.preview/manifest.json';
const changedFiles: FileStatus[] = [acd, uncheckedPreview, checkedPreview].map((path) => ({
  path,
  name: path.slice(path.lastIndexOf('/') + 1),
  status: 'modified',
}));
const branch = 'feature/mixer';
const status = { branch, hasChanges: true, hasUpstream: true, changedFiles };

vi.mock('../../domain/auth/context/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: false, isLoading: true }),
}));
vi.mock('../../shared/runtime/events', () => ({ onEvent: () => () => {} }));
vi.mock('../../features/explorer/components/ExplorerTimelineSection', () => ({ default: () => null }));
vi.mock('../../features/integration', () => ({
  useIntegrationSession: () => ({ session: null, entries: [], isBusy: false, isSaveBlocked: false, refresh: async () => {} }),
}));
vi.mock('../../viewers/components/file/l5x', () => ({ clearAllTabStates: () => {} }));

vi.mock('../../../bindings/iofabrik/services/gitservice', () => ({
  GetOutOfDateACDs: async () => [],
  FindRebuiltACD: async () => '',
  DetectRepo: async () => ({ isRepo: true, branch }),
  Status: async () => status,
  GetMergeState: async () => ({ hasConflicts: false }),
  GetCommitGraph: async () => ({ commits: [] }),
  Branches: async () => ({ current: branch, local: [], remote: [] }),
  RecoverChangeRequestReviews: async () => {},
  CommitFiles: commitFiles,
}));
vi.mock('../../../bindings/iofabrik/services/settingsservice', () => ({
  GetAppSettings: async () => ({ ...settings }),
  UpdateAppSettings: async (change: Partial<typeof settings>) => ('showChangeRequestPreviewFiles' in change
    ? changePreviewPreference(change.showChangeRequestPreviewFiles) : Object.assign(settings, change)),
  GetUserProfile: async () => ({ name: 'Engineer', email: 'engineer@example.com' }),
  GetFeatures: async () => ({ ldsdk: { enabled: false } }),
}));
vi.mock('../../../bindings/iofabrik/services/repositorysettingsservice', () => ({
  GetRemotes: async () => [],
  StartBackgroundTasks: async () => {},
  GetProjectDefaultBranch: async () => ({ identity: 'known', effectiveBranch: 'main' }),
  RefreshProjectDefaultBranch: async () => ({ identity: 'known', effectiveBranch: 'main' }),
}));
vi.mock('../../../bindings/iofabrik/services/lfsservice', () => ({ GetTrackedPatterns: async () => [] }));
vi.mock('../../../bindings/iofabrik/services/filesystemservice', () => ({ ListDirectoryWithOptions: async () => ({ entries: [] }) }));
vi.mock('../../../bindings/iofabrik/services/integrationsessionservice', () => ({ GetProjectSession: async () => ({}) }));
vi.mock('../../../bindings/iofabrik/services/filewatcherservice', () => ({ WatchDirectory: async () => ({ success: true }) }));
vi.mock('../../../bindings/iofabrik/services/appupdateservice', () => ({ GetCurrentVersion: async () => '0.1.0' }));
vi.mock('../../../bindings/iofabrik/services/githubservice', () => ({ AuthStatus: async () => ({ loggedIn: false }) }));

function previewGroup(): HTMLElement {
  return screen.getByRole('button', { name: `ACD preview changes (2) for ${acd}` });
}

function includeInSave(path: string): HTMLElement {
  return screen.getByRole('checkbox', { name: `Include ${path} in Save` });
}

async function setPreviewVisibility(show: boolean): Promise<void> {
  const gear = screen.getByRole('button', { name: 'App settings' });
  fireEvent.keyDown(gear, { key: 'ArrowDown' });
  const preference = await screen.findByRole('menuitemcheckbox', { name: 'Show ACD preview changes' });
  await act(async () => { fireEvent.click(preference); });
  expect(preference).toHaveAttribute('aria-checked', String(show));
  expect(changePreviewPreference).toHaveBeenLastCalledWith(show);
  fireEvent.keyDown(preference, { key: 'Escape' });
  await waitFor(() => expect(gear).toHaveFocus());
}

afterEach(() => vi.unstubAllGlobals());

it('preserves the Save message, selections and expanded group when toggling preview changes', async () => {
  vi.stubGlobal('matchMedia', () => ({ addEventListener: () => {}, removeEventListener: () => {}, matches: false }));
  changePreviewPreference.mockImplementation(async (show: boolean) => { settings.showChangeRequestPreviewFiles = show; });
  await act(async () => {
    render(
      <RepoProvider>
        <LayoutProvider>
          <ActivityBar />
          <Sidebar />
        </LayoutProvider>
      </RepoProvider>,
    );
  });

  expect(previewGroup()).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('checkbox', { name: `Include ${uncheckedPreview} in Save` })).not.toBeInTheDocument();
  fireEvent.click(previewGroup());
  expect(includeInSave(uncheckedPreview)).toBeChecked();
  fireEvent.click(includeInSave(uncheckedPreview));
  fireEvent.change(screen.getByRole('textbox', { name: 'Describe changes' }), { target: { value: 'Adjust mixer timing' } });

  await setPreviewVisibility(false);
  expect(screen.getByText('2 ACD preview files hidden.')).toBeVisible();
  expect(includeInSave(acd)).toBeChecked();
  expect(screen.queryByRole('checkbox', { name: `Include ${checkedPreview} in Save` })).not.toBeInTheDocument();

  await setPreviewVisibility(true);
  expect(previewGroup()).toHaveAttribute('aria-expanded', 'true');
  expect(includeInSave(uncheckedPreview)).not.toBeChecked();
  expect(includeInSave(checkedPreview)).toBeChecked();
  expect(screen.getByRole('button', { name: `View changes: ${uncheckedPreview}` })).toBeEnabled();
  expect(screen.getByRole('button', { name: `Discard changes: ${uncheckedPreview}` })).toBeEnabled();

  await setPreviewVisibility(false);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save Changes' })); });
  expect(commitFiles).toHaveBeenCalledExactlyOnceWith('/repo', 'Adjust mixer timing', [acd, checkedPreview]);
});
