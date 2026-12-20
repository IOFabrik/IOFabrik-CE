import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createContext, useContext } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  repo: {} as Record<string, unknown>,
  layout: {} as Record<string, unknown>,
  GetUserProfile: vi.fn(),
  GetCommitGraph: vi.fn(),
  OpenFolderDialog: vi.fn(),
  startDeviceFlow: vi.fn(),
}));
const RepoSnapshot = createContext<Record<string, unknown> | null>(null);
vi.mock('../../../context', () => ({ useRepo: () => useContext(RepoSnapshot) ?? mocks.repo, useLayout: () => mocks.layout }));
vi.mock('../../../../bindings/iofabrik/services/settingsservice', () => ({ GetUserProfile: mocks.GetUserProfile }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({ GetCommitGraph: mocks.GetCommitGraph }));
vi.mock('../../../../bindings/iofabrik/services/filedialogservice', () => ({ OpenFolderDialog: mocks.OpenFolderDialog }));
vi.mock('../../auth/hooks/useGitHubDeviceFlow', () => ({ useGitHubDeviceFlow: () => ({ deviceFlow: { isOpen: false }, startDeviceFlow: mocks.startDeviceFlow }) }));
vi.mock('../../auth/components/GitHubDeviceFlowModal', () => ({ default: () => null }));
vi.mock('../components/PublishToCloudModal', () => ({ default: () => null }));
vi.mock('./NewProjectPage', () => ({ default: ({ localOnly, prefillPath }: { localOnly: boolean; prefillPath: string }) => <p>Setup {prefillPath}: {localOnly ? 'local first snapshot' : 'cloud'}</p> }));

import GettingStartedPage from './GettingStartedPage';
import WorkflowTip from '../components/WorkflowTip';

describe('Getting started', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.repo = {
      repoPath: '/projects/plant', repoInfo: { isRepo: true }, commits: [{ hash: 'snapshot' }],
      repoStatus: { hasChanges: false, ahead: 0, branch: 'main' }, projectDefaultBranch: { effectiveBranch: 'main' },
      gitInstalled: true, lfsInstalled: true, ghAuthStatus: null,
      hasRemote: false, installRequiredPackages: vi.fn().mockResolvedValue(true), openRepo: vi.fn().mockResolvedValue(true),
      createProject: vi.fn().mockResolvedValue({ success: true }),
    };
    mocks.layout = { setActiveView: vi.fn(), updateOnboarding: vi.fn().mockResolvedValue(undefined), activeView: 'explorer', onboardingStatus: 'active', onboardingTipsSeen: [], explorerTabs: [] };
    mocks.GetUserProfile.mockResolvedValue({ name: 'Engineer', email: 'engineer@example.com' });
    mocks.GetCommitGraph.mockResolvedValue({ hasError: false, commits: [{ hash: 'snapshot' }] });
  });

  it('recognizes local completion without an account or GitHub and does not make another snapshot', async () => {
    render(<GettingStartedPage />);
    await screen.findByText('Local setup is complete. GitHub steps can wait.');
    expect(mocks.repo.createProject).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Set up later' }));
    expect(document.activeElement).toHaveAttribute('id', 'onboarding-snapshot');
    expect(screen.getByRole('button', { name: 'Set up GitHub' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Continue to project' }));
    expect(mocks.layout.updateOnboarding).toHaveBeenCalledWith('active');
    expect(mocks.layout.setActiveView).toHaveBeenCalledWith('explorer');
  });

  it('rechecks author details when the identity is updated in App settings', async () => {
    mocks.GetUserProfile.mockResolvedValueOnce({ name: '', email: '' });
    const checklist = (gitIdentityRevision: number) => (
      <RepoSnapshot.Provider value={{ ...mocks.repo, gitIdentityRevision }}><GettingStartedPage /></RepoSnapshot.Provider>
    );
    const page = render(checklist(0));
    await screen.findByRole('button', { name: 'Set author details' });
    page.rerender(checklist(1));
    expect(await screen.findByText('Local setup is complete. GitHub steps can wait.')).toBeVisible();
  });

  it('does not mistake a history lookup failure for completion or an empty repository', async () => {
    mocks.GetCommitGraph.mockResolvedValueOnce({ hasError: true, commits: [] });
    render(<GettingStartedPage />);
    await screen.findByRole('alert');
    expect(screen.queryByText('Local setup is complete. GitHub steps can wait.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry first snapshot' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry check' }));
    await screen.findByText('Local setup is complete. GitHub steps can wait.');
  });

  it('derives setup independently for another project', async () => {
    const page = render(<GettingStartedPage />);
    await screen.findByText('Local setup is complete. GitHub steps can wait.');
    mocks.repo = { ...mocks.repo, repoPath: '/projects/new', commits: [] };
    mocks.GetCommitGraph.mockResolvedValue({ hasError: false, commits: [] });
    mocks.GetUserProfile.mockResolvedValue({ name: '', email: '' });
    page.rerender(<GettingStartedPage key="new-project" />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Retry first snapshot' })).toBeEnabled());
    expect(screen.queryByText('Local setup is complete. GitHub steps can wait.')).not.toBeInTheDocument();
  });

  it('uses the existing project screen for an automatic local first snapshot', async () => {
    mocks.repo = { ...mocks.repo, repoInfo: { isRepo: false }, commits: [] };
    render(<GettingStartedPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Set up project' }));
    expect(screen.getByText('Setup /projects/plant: local first snapshot')).toBeInTheDocument();
    expect(screen.queryByText('Review your changes')).not.toBeInTheDocument();
  });

  it('checks local tools without requiring GitHub support', async () => {
    render(<GettingStartedPage />);
    await screen.findByText('Local setup is complete. GitHub steps can wait.');
    fireEvent.click(screen.getByRole('button', { name: 'Check supporting tools' }));
    await waitFor(() => expect(mocks.repo.installRequiredPackages).toHaveBeenCalledWith());
  });

  it('starts GitHub sign-in without installing local tools', () => {
    mocks.repo = { ...mocks.repo, repoPath: null, repoInfo: null, gitInstalled: false, lfsInstalled: false };
    render(<GettingStartedPage />);
    fireEvent.click(screen.getByRole('button', { name: 'Connect GitHub' }));
    expect(mocks.startDeviceFlow).toHaveBeenCalledOnce();
    expect(mocks.repo.installRequiredPackages).not.toHaveBeenCalled();
  });

  it('allows pausing and leaving the checklist', async () => {
    render(<GettingStartedPage />);
    await screen.findByText('Local setup is complete. GitHub steps can wait.');
    fireEvent.click(screen.getByRole('button', { name: 'Skip for now' }));
    expect(mocks.layout.updateOnboarding).toHaveBeenCalledWith('paused');
    expect(mocks.layout.setActiveView).toHaveBeenCalledWith('explorer');
  });

  it('teaches review only after an initial snapshot and remembers acknowledged tips', async () => {
    mocks.repo = { ...mocks.repo, commits: [], repoStatus: { hasChanges: true } };
    const view = render(<WorkflowTip />);
    expect(screen.queryByLabelText('Workflow guidance')).not.toBeInTheDocument();
    mocks.repo = { ...mocks.repo, commits: [{ hash: 'saved' }] };
    view.rerender(<WorkflowTip key="saved" />);
    expect(screen.getByText('Review your changes')).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Got it' })); });
    expect(mocks.layout.updateOnboarding).toHaveBeenCalledWith('active', 'review');
    mocks.layout = { ...mocks.layout, onboardingTipsSeen: ['review'] };
    view.rerender(<WorkflowTip key="acknowledged" />);
    expect(screen.queryByLabelText('Workflow guidance')).not.toBeInTheDocument();
    mocks.layout = { ...mocks.layout, activeExplorerTab: 'diff', explorerTabs: [{ id: 'diff', type: 'diff' }] };
    view.rerender(<WorkflowTip key="reviewing" />);
    expect(screen.getByText('Save a local snapshot')).toBeInTheDocument();
  });

  it('leaves no guidance space before history arrives or after the tip is acknowledged', () => {
    mocks.repo = { ...mocks.repo, commits: [] };
    const { container, rerender } = render(<WorkflowTip />);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByLabelText('Workflow guidance')).not.toBeInTheDocument();

    mocks.repo = { ...mocks.repo, commits: [{ hash: 'saved' }] };
    rerender(<WorkflowTip data-revision="history-loaded" />);
    expect(screen.getByLabelText('Workflow guidance')).toBeInTheDocument();

    mocks.layout = { ...mocks.layout, onboardingTipsSeen: ['edit'] };
    rerender(<WorkflowTip data-revision="tip-seen" />);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByLabelText('Workflow guidance')).not.toBeInTheDocument();
  });
});
