import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  repo: {
    repoPath: '/project', mergeState: { appOperation: false },
    progressModal: { isOpen: false, operationId: null, logs: '' }, dismissSyncProgress: vi.fn(),
    projectOpening: { status: 'ready', path: '/project' as string | null, error: null as string | null },
    openRepo: vi.fn(), closeRepo: vi.fn(),
  },
  layout: {
    localRecoveryProject: null as string | null, setLocalRecoveryProject: vi.fn(),
    activeView: 'explorer', setActiveView: vi.fn(), setSidebarCollapsed: vi.fn(),
    sidebarCollapsed: false, sidebarWidth: 320, timelineHeight: 160, layoutReady: true,
  },
}));

vi.mock('../../features/integration/components/LocalRecovery', () => ({
  default: ({ repoPath }: { repoPath: string }) => <p>Resume in {repoPath}</p>,
}));
vi.mock('../../context', () => ({
  useRepo: () => mocks.repo,
  useLayout: () => mocks.layout,
}));
vi.mock('../../shared/ui', () => ({ Toaster: () => null, ProgressModal: () => null }));
vi.mock('../../shared/ui/RecoveryBanner', () => ({ default: () => null }));
vi.mock('./TopBar', () => ({ default: () => <header data-testid="unified-top-bar" /> }));
vi.mock('./ActivityBar', () => ({ default: () => null }));
vi.mock('./Sidebar', () => ({ default: () => <aside data-testid="sidebar" /> }));
vi.mock('./GitHubStatusBanner', () => ({ default: () => <footer data-testid="github-status-banner" /> }));
vi.mock('./MainArea', () => ({ default: () => <main data-testid="main-area" /> }));
vi.mock('./NonGitFolderPromptModal', () => ({ default: () => null }));
vi.mock('./AdditionalPackagesModal', () => ({ default: () => null }));
vi.mock('./GitIdentityPromptModal', () => ({ default: () => null }));
vi.mock('./ProjectDefaultBranchModal', () => ({ default: () => null }));
vi.mock('./SyncConfirmModal', () => ({ default: () => null }));
vi.mock('./PreviewGenerationNotification', () => ({ default: () => null }));

import AppLayout from './AppLayout';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.repo.mergeState.appOperation = false;
  mocks.layout.localRecoveryProject = null;
  mocks.repo.projectOpening = { status: 'ready', path: '/project', error: null };
  mocks.layout.activeView = 'explorer';
  mocks.layout.layoutReady = true;
});

describe('Windows app shell', () => {
  it('opens recovery only for the project that owns the operation', async () => {
    mocks.layout.localRecoveryProject = '/project';
    mocks.repo.mergeState.appOperation = true;
    const { rerender } = render(<AppLayout />);
    expect(await screen.findByText('Resume in /project')).toBeInTheDocument();
    mocks.layout.localRecoveryProject = '/other';
    rerender(<AppLayout data-revision="switched" />);
    expect(screen.queryByText('Resume in /project')).not.toBeInTheDocument();
    expect(mocks.layout.setLocalRecoveryProject).toHaveBeenCalledWith(null);
  });

  it('keeps the sidebar and main area in one workspace beneath the top bar', () => {
    render(<AppLayout />);
    const bar = screen.getByTestId('unified-top-bar');
    expect(screen.queryByTestId('separate-title-bar')).not.toBeInTheDocument();
    const workspace = screen.getByTestId('workspace-container');
    expect(screen.getByTestId('sidebar').parentElement).toBe(workspace);
    expect(screen.getByTestId('main-area').parentElement?.parentElement).toBe(workspace);
    expect(
      bar.compareDocumentPosition(screen.getByTestId('sidebar')) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });
  it('keeps the GitHub status banner at the bottom, outside the scrolling workspace', () => {
    render(<AppLayout />);
    const workspace = screen.getByTestId('workspace-container');
    const banner = screen.getByTestId('github-status-banner');
    expect(banner.parentElement).toBe(workspace.parentElement?.parentElement);
    expect(banner.parentElement?.lastElementChild).toBe(banner);
  });

  it.each(['restoring', 'loading'])('keeps the shell and replaces project content while %s', status => {
    mocks.repo.projectOpening.status = status;
    const { rerender } = render(<AppLayout />);
    const bar = screen.getByTestId('unified-top-bar');
    expect(screen.getByRole('status', { name: 'Opening project' })).toBeInTheDocument();
    expect(screen.queryByTestId('sidebar')).not.toBeInTheDocument();
    expect(screen.queryByTestId('main-area')).not.toBeInTheDocument();
    mocks.repo.projectOpening.status = 'ready';
    rerender(<AppLayout data-revision="ready" />);
    expect(screen.getByTestId('unified-top-bar')).toBe(bar);
    expect(screen.getByTestId('main-area')).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Opening project' })).not.toBeInTheDocument();
  });

  it('waits for saved layout preferences before revealing the project', () => {
    mocks.layout.layoutReady = false;
    const { rerender } = render(<AppLayout />);
    expect(screen.queryByTestId('main-area')).not.toBeInTheDocument();
    mocks.layout.layoutReady = true;
    rerender(<AppLayout data-revision="layout-ready" />);
    expect(screen.getByTestId('main-area')).toBeInTheDocument();
  });

  it('keeps settings accessible during opening', () => {
    mocks.repo.projectOpening.status = 'loading';
    mocks.layout.activeView = 'settings';
    render(<AppLayout />);
    expect(screen.getByTestId('main-area')).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Opening project' })).not.toBeInTheDocument();
  });

  it('replaces failed loading with retry and project selection', () => {
    mocks.repo.projectOpening = { status: 'error', path: '/project', error: 'Check the folder and try again.' };
    render(<AppLayout />);
    expect(screen.getByRole('alert')).toHaveTextContent('Check the folder and try again.');
    expect(screen.queryByRole('status', { name: 'Opening project' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(mocks.repo.openRepo).toHaveBeenCalledWith('/project', true);
    fireEvent.click(screen.getByRole('button', { name: 'Choose another project' }));
    expect(mocks.repo.closeRepo).toHaveBeenCalled();
    expect(mocks.layout.setActiveView).toHaveBeenCalledWith('explorer');
  });

  it('offers project selection when recent-project settings cannot be restored', () => {
    mocks.repo.projectOpening = { status: 'error', path: null, error: 'Choose a project to continue.' };
    render(<AppLayout />);
    expect(screen.getByRole('button', { name: 'Choose another project' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('explains slow opening without imposing a minimum display time', () => {
    vi.useFakeTimers();
    try {
      mocks.repo.projectOpening.status = 'loading';
      const { unmount } = render(<AppLayout />);
      expect(screen.queryByText(/taking a little longer/)).not.toBeInTheDocument();
      act(() => { vi.advanceTimersByTime(5000); });
      expect(screen.getByText(/taking a little longer/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Choose another project' }));
      expect(mocks.repo.closeRepo).toHaveBeenCalled();
      unmount();
    } finally { vi.useRealTimers(); }
  });

});
