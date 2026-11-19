import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { repoStore } = vi.hoisted(() => ({
  repoStore: {
    current: null as Record<string, unknown> | null,
    listeners: new Set<() => void>(),
  },
}));

const { layoutStore } = vi.hoisted(() => ({
  layoutStore: {
    current: null as Record<string, unknown> | null,
    listeners: new Set<() => void>(),
  },
}));

vi.mock('../../../context', () => ({
  useRepo: () => {
    const { useSyncExternalStore } = require('react') as typeof import('react');

    return useSyncExternalStore(
      (listener) => {
        repoStore.listeners.add(listener);
        return () => repoStore.listeners.delete(listener);
      },
      () => repoStore.current,
      () => repoStore.current,
    );
  },
  useLayout: () => {
    const { useSyncExternalStore } = require('react') as typeof import('react');
    return useSyncExternalStore(
      listener => {
        layoutStore.listeners.add(listener);
        return () => layoutStore.listeners.delete(listener);
      },
      () => layoutStore.current,
      () => layoutStore.current,
    );
  },
}));

vi.mock('../../../../bindings/iofabrik/services/filedialogservice', () => ({
  OpenFolderDialog: vi.fn(),
}));

vi.mock('../../welcome/pages', () => ({
  RecentProjectsPage: () => <div>Recent projects</div>,
  NewProjectPage: () => <div>New project</div>,
  CloneProjectPage: () => <div>Clone project</div>,
  OpenFolderPage: () => <div>Open folder</div>,
}));

vi.mock('../components/SimpleFileBrowser', () => ({
  default: () => <div data-testid="file-browser">File browser</div>,
}));

vi.mock('../components/ExplorerTabsBar', () => ({
  default: () => <div data-testid="explorer-tabs">Tabs</div>,
}));

vi.mock('../components/ExplorerCommitTabContent', () => ({
  default: () => <div>Commit tab</div>,
}));

vi.mock('../components/ProjectSetupBanner', () => ({
  default: ({ onConnectGitHub }: { onConnectGitHub?: () => Promise<void> }) => (
    <button type="button" onClick={() => void onConnectGitHub?.()}>
      Connect GitHub
    </button>
  ),
}));

vi.mock('../../../viewers/components/shared/ViewerRenderer', () => ({
  ViewerRenderer: ({ filePath }: { filePath: string }) => <div>{filePath}</div>,
  getViewerForFile: vi.fn(),
  getViewerById: vi.fn(),
}));

vi.mock('../../../viewers/components/shared/DiffRenderer', () => ({
  DiffRenderer: ({ reviewTabId, isActive }: { reviewTabId?: string; isActive?: boolean }) =>
    <div data-testid={`review-${reviewTabId}`} data-active={isActive}>Diff</div>,
}));

vi.mock('../../../viewers/registry/diff-request-adapters', () => ({
  buildCommitDiffRequest: vi.fn(),
  buildWorkingTreeDiffRequest: vi.fn(),
}));

vi.mock('../../auth/components/GitHubDeviceFlowModal', () => ({
  default: ({ open, userCode, verificationUrl }: { open: boolean; userCode: string; verificationUrl: string }) => (
    open ? <div>{`Device flow modal ${userCode} ${verificationUrl}`}</div> : null
  ),
}));

import ExplorerPage from './ExplorerPage';
import { getViewerById } from '../../../viewers/components/shared/ViewerRenderer';

function createRepoValue(overrides: Record<string, unknown> = {}) {
  return {
    repoPath: '/tmp/repo',
    repoInfo: { isRepo: true, path: '/tmp/repo' },
    repoStatus: {
      changedFiles: [],
      branch: 'main',
    },
    openFolder: vi.fn(),
    startTracking: vi.fn(),
    installRequiredPackages: vi.fn(),
    publishToGitHub: vi.fn(),
    startGitHubLogin: vi.fn(),
    loadUserOrganizations: vi.fn(),
    refreshRemotes: vi.fn(),
    hasRemote: false,
    isLoading: false,
    gitInstalled: true,
    lfsInstalled: true,
    isInstallingPackages: false,
    ghInstalled: true,
    ghAuthStatus: null,
    ...overrides,
  };
}

function createLayoutValue(overrides: Record<string, unknown> = {}) {
  return {
    activeExplorerTab: 'file-browser',
    explorerTabs: [{ id: 'file-browser', type: 'file-browser', title: 'File Browser', isPinned: true }],
    selectedWelcomeCategory: 'recent-projects',
    newProjectPrefillPath: '',
    setNewProjectPrefillPath: vi.fn(),
    ...overrides,
  };
}

describe('ExplorerPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    repoStore.listeners.clear();
    layoutStore.listeners.clear();
    repoStore.current = null;
    layoutStore.current = null;
  });

  it('keeps comparison mounts while forwarding exact tab ownership and activation', () => {
    repoStore.current = createRepoValue();
    const explorerTabs = [
      { id: 'file-browser', type: 'file-browser', title: 'File Browser', isPinned: true },
      { id: 'first', type: 'diff', title: 'Controller.L5X', diffContext: { type: 'working', relativePath: 'Controller.L5X' } },
      { id: 'second', type: 'diff', title: 'Plant.ACD', diffContext: { type: 'working', relativePath: 'Plant.ACD' } },
    ];
    layoutStore.current = createLayoutValue({ explorerTabs, activeExplorerTab: 'first' });
    render(<ExplorerPage />);
    const first = screen.getByTestId('review-first');
    const second = screen.getByTestId('review-second');
    expect(first).toHaveAttribute('data-active', 'true');
    expect(second).toHaveAttribute('data-active', 'false');
    act(() => {
      layoutStore.current = createLayoutValue({ explorerTabs, activeExplorerTab: 'second' });
      layoutStore.listeners.forEach(listener => listener());
    });
    expect(screen.getByTestId('review-first')).toBe(first);
    expect(screen.getByTestId('review-second')).toBe(second);
    expect(first).toHaveAttribute('data-active', 'false');
    expect(second).toHaveAttribute('data-active', 'true');
  });

  it('unmounts the ACD preview when another Explorer tab is active', () => {
    repoStore.current = createRepoValue();
    const explorerTabs = [
      { id: 'file-browser', type: 'file-browser', title: 'File Browser', isPinned: true },
      { id: 'acd', type: 'file', title: 'Controller.ACD', filePath: '/tmp/repo/Controller.ACD', viewerId: 'acd-preview' },
      { id: 'text', type: 'file', title: 'README.md', filePath: '/tmp/repo/README.md', viewerId: 'text' },
    ];
    vi.mocked(getViewerById).mockImplementation(id => ({
      id, name: id, canHandle: () => true, component: () => null, unmountWhenInactive: id === 'acd-preview',
    }));
    layoutStore.current = createLayoutValue({ explorerTabs, activeExplorerTab: 'acd' });
    render(<ExplorerPage />);
    expect(screen.getByText('/tmp/repo/Controller.ACD')).toBeVisible();
    expect(screen.getByText('/tmp/repo/README.md')).toBeInTheDocument();

    const activate = (tab: string) => act(() => {
      layoutStore.current = createLayoutValue({ explorerTabs, activeExplorerTab: tab });
      layoutStore.listeners.forEach(listener => listener());
    });
    activate('text');
    expect(screen.queryByText('/tmp/repo/Controller.ACD')).not.toBeInTheDocument();
    expect(screen.getByText('/tmp/repo/README.md')).toBeVisible();

    activate('acd');
    expect(screen.getByText('/tmp/repo/Controller.ACD')).toBeVisible();
  });

  it('opens the GitHub device flow modal from the publish banner when auth starts', async () => {
    const startGitHubLogin = vi.fn().mockResolvedValue({
      success: true,
      userCode: 'ABCD-EFGH',
      verificationUrl: 'https://github.com/login/device',
    });

    repoStore.current = createRepoValue({ startGitHubLogin });
    layoutStore.current = createLayoutValue();

    render(<ExplorerPage />);

    fireEvent.click(screen.getByRole('button', { name: 'Connect GitHub' }));

    await waitFor(() => {
      expect(startGitHubLogin).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Device flow modal ABCD-EFGH https://github.com/login/device')).toBeInTheDocument();
    });
  });
});
