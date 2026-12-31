import { createContext, useContext } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { useRepoMock } = vi.hoisted(() => ({ useRepoMock: vi.fn() }));
vi.mock('../../../context', () => ({ useRepo: () => useContext(testContext)! }));
import HistoryTimeline from './HistoryTimeline';

const commits = [
  { hash: 'custom', shortHash: 'custom', message: 'Custom tip', author: 'Engineer', relativeDate: '1 hour ago', refs: ['refs/heads/Release/2026'], parents: [] },
  { hash: 'decoy', shortHash: 'decoy', message: 'Main tip', author: 'Engineer', relativeDate: '2 hours ago', refs: ['refs/heads/main'], parents: [] },
];
const selectCommit = vi.fn();
const refreshCommits = vi.fn();
function repo(branch = 'Release/2026', path = '/project') {
  return { repoPath: path, graphCommits: commits, selectedCommit: null, selectCommit,
    historyStatus: 'ready' as 'loading' | 'ready' | 'error', refreshCommits,
    projectDefaultBranch: { identity: branch ? 'known' : 'unknown', effectiveBranch: branch, hasLocalRef: false },
  };
}

const testContext = createContext<ReturnType<typeof repo> | null>(null);
function Harness({ showNoRepoState = false }: { showNoRepoState?: boolean }) { return <testContext.Provider value={useRepoMock()}><HistoryTimeline showNoRepoState={showNoRepoState} /></testContext.Provider>; }

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
});

describe('History identity and selection', () => {
  it('keeps pending history distinct from confirmed empty history and offers retry after failure', () => {
    useRepoMock.mockReturnValue({ ...repo(), graphCommits: [], historyStatus: 'loading' });
    const view = render(<Harness />);
    expect(screen.getByRole('status', { name: 'Loading Timeline' })).toBeInTheDocument();
    expect(screen.queryByText('No commit history')).not.toBeInTheDocument();
    useRepoMock.mockReturnValue({ ...repo(), graphCommits: [], historyStatus: 'error' });
    view.rerender(<Harness />);
    expect(screen.getByText('Timeline could not be loaded.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry Timeline' }));
    expect(refreshCommits).toHaveBeenCalledOnce();
    useRepoMock.mockReturnValue({ ...repo(), graphCommits: [], historyStatus: 'ready' });
    view.rerender(<Harness />);
    expect(screen.getByText('No commit history')).toBeInTheDocument();
  });
  it('does not wait for the history of a folder without version control', () => {
    useRepoMock.mockReturnValue({ ...repo(), repoInfo: { isRepo: false }, graphCommits: [], historyStatus: 'loading' });
    render(<Harness />);
    expect(screen.getByText('No commit history')).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Loading Timeline' })).not.toBeInTheDocument();
  });
  it('updates emphasis across authoritative/fallback changes, clearing, and projects without disturbing selection', () => {
    useRepoMock.mockReturnValue(repo());
    const view = render(<Harness />);
    expect(screen.getByRole('button', { name: 'Custom tip, default branch Release/2026' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Custom tip, default branch Release/2026' }));
    expect(selectCommit).toHaveBeenCalledWith('custom');
    useRepoMock.mockReturnValue(repo('main'));
    view.rerender(<Harness />);
    expect(screen.getByRole('button', { name: 'Main tip, default branch main' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Custom tip' })).toBeInTheDocument();
    useRepoMock.mockReturnValue(repo('', '/other'));
    view.rerender(<Harness />);
    expect(screen.queryByRole('button', { name: /default branch/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Main tip' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(view.container.querySelectorAll('.nodes circle')).toHaveLength(2);
  });

  it('keeps absent defaults neutral and supports graph/list switching and empty history', () => {
    useRepoMock.mockReturnValue(repo('Unfetched/Default'));
    const view = render(<Harness />);
    expect(screen.queryByRole('button', { name: /default branch/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Compact list view' }));
    expect(screen.getByRole('button', { name: /Custom tip/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Git graph view' }));
    useRepoMock.mockReturnValue({ ...repo(), graphCommits: [] });
    view.rerender(<Harness />);
    expect(screen.getByText('No commit history')).toBeInTheDocument();
    useRepoMock.mockReturnValue(repo('', ''));
    view.rerender(<Harness showNoRepoState />);
    expect(screen.getByText('No repository open')).toBeInTheDocument();
  });
});
