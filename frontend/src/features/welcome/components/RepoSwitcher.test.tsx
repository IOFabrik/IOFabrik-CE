import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RepoSwitcher from './RepoSwitcher';

const mocks = vi.hoisted(() => ({
  repo: {
    repoPath: '/tmp/project',
    projectOpening: { status: 'loading', path: '/tmp/loading-project', error: null },
    openFolder: vi.fn(),
    operationInProgress: false,
    isLoading: true,
  },
  setActiveView: vi.fn(),
  recent: vi.fn(),
}));

vi.mock('../../../context', () => ({
  useRepo: () => mocks.repo,
  useLayout: () => ({ setActiveView: mocks.setActiveView }),
}));
vi.mock('../../../shared/utils/recentFolders', () => ({ loadMergedRecentFolders: mocks.recent }));

describe('RepoSwitcher while opening a project', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.repo.projectOpening = { status: 'loading', path: '/tmp/loading-project', error: null };
    mocks.repo.operationInProgress = false;
    mocks.repo.isLoading = true;
    mocks.repo.openFolder.mockImplementation(() => new Promise<boolean>(() => {}));
    mocks.recent.mockResolvedValue(['/tmp/project', '/tmp/second', '/tmp/third']);
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('shows the opening project and allows another choice before it finishes', async () => {
    const { rerender } = render(<RepoSwitcher onSwitchProjects={vi.fn()} />);
    const trigger = screen.getByRole('button', { name: 'Switch project' });
    expect(trigger).toBeEnabled();
    expect(trigger).toHaveTextContent('loading-project');
    fireEvent.click(trigger);

    fireEvent.click(await screen.findByRole('button', { name: 'second' }));
    expect(mocks.repo.openFolder).toHaveBeenCalledWith('/tmp/second');
    mocks.repo.projectOpening.path = '/tmp/second';
    rerender(<RepoSwitcher onSwitchProjects={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'project' }));
    expect(mocks.repo.openFolder).toHaveBeenLastCalledWith('/tmp/project');
    expect(mocks.repo.openFolder).toHaveBeenCalledTimes(2);
  });

  it('keeps choosing available while disabling actions for the unfinished project', async () => {
    const onSwitchProjects = vi.fn();
    render(<RepoSwitcher onSwitchProjects={onSwitchProjects} />);
    fireEvent.click(screen.getByRole('button', { name: 'Switch project' }));

    expect(await screen.findByRole('button', { name: /Open in Explorer|Open in Finder/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Open in Browser' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Project Settings' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Open another project' }));
    expect(onSwitchProjects).toHaveBeenCalledOnce();
  });

  it('continues to block choosing during a project mutation', () => {
    mocks.repo.operationInProgress = true;
    render(<RepoSwitcher onSwitchProjects={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Switch project' })).toBeDisabled();
  });
});
