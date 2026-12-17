import { createContext, useContext } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { useRepoMock } = vi.hoisted(() => ({ useRepoMock: vi.fn() }));
vi.mock('../../../context', () => ({ useRepo: () => useContext(testContext)!, useLayout: vi.fn() }));
import { BranchManagementPanel } from './RepoSettingsPage';

function repo(effectiveBranch = 'Release/2026') {
  return {
    branches: { local: [
      { name: 'Release/2026', isCurrent: false, lastUpdatedUnix: 1 },
      { name: 'release/2026', isCurrent: false, lastUpdatedUnix: 1 },
      { name: 'main', isCurrent: false, lastUpdatedUnix: 1 },
      { name: 'current', isCurrent: true, lastUpdatedUnix: 1 },
      { name: 'shared', isCurrent: false, lastUpdatedUnix: 1, upstream: 'company/shared' },
    ] },
    projectDefaultBranch: { identity: effectiveBranch ? 'known' : 'unknown', effectiveBranch, hasLocalRef: false },
    refreshBranches: vi.fn(), renameBranch: vi.fn(), deleteBranch: vi.fn(),
  };
}
const testContext = createContext<ReturnType<typeof repo> | null>(null);
function Harness() { return <testContext.Provider value={useRepoMock()}><BranchManagementPanel repoPath="/project" /></testContext.Provider>; }
function row(name: string) { return within(screen.getByText(name, { selector: 'span' }).closest('tr')!); }

beforeEach(() => vi.clearAllMocks());

describe('Branch management safeguards', () => {
  it('protects the exact effective default, and permits ordinary conventional names', () => {
    useRepoMock.mockReturnValue(repo());
    render(<Harness />);
    expect(row('Release/2026').getByText('Protected')).toBeInTheDocument();
    expect(row('Release/2026').queryByText('Inactive')).not.toBeInTheDocument();
    expect(row('Release/2026').getByRole('button', { name: 'Rename' })).toBeDisabled();
    expect(row('Release/2026').getByRole('button', { name: 'Delete' })).toBeDisabled();
    for (const branch of ['main', 'release/2026']) {
      expect(row(branch).getByRole('button', { name: 'Rename' })).toBeEnabled();
      expect(row(branch).getByRole('button', { name: 'Delete' })).toBeEnabled();
      expect(row(branch).getByText('Inactive')).toBeInTheDocument();
    }
    expect(row('current').getByRole('button', { name: 'Delete' })).toBeDisabled();
    fireEvent.click(row('main').getByRole('button', { name: 'Rename' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('blocks tracked branches on any remote and closes a rename if tracking changes', () => {
    useRepoMock.mockReturnValue(repo());
    const view = render(<Harness />);
    for (const action of ['Rename', 'Delete']) {
      expect(row('shared').getByRole('button', { name: action })).toBeDisabled();
    }
    fireEvent.click(row('main').getByRole('button', { name: 'Rename' }));
    expect(screen.getByText(/Rename this branch in your local project/)).toBeInTheDocument();
    const refreshed = repo();
    refreshed.branches.local = refreshed.branches.local.map(branch =>
      branch.name === 'main' ? { ...branch, upstream: 'company/main' } : branch
    );
    useRepoMock.mockReturnValue(refreshed);
    view.rerender(<Harness />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(row('main').getByRole('button', { name: 'Rename' })).toBeDisabled();
    expect(refreshed.renameBranch).not.toHaveBeenCalled();
  });

  it('updates protection and disables all management when identity is lost', () => {
    useRepoMock.mockReturnValue(repo());
    const view = render(<Harness />);
    useRepoMock.mockReturnValue(repo('main'));
    view.rerender(<Harness />);
    expect(row('main').getByRole('button', { name: 'Rename' })).toBeDisabled();
    expect(row('Release/2026').getByRole('button', { name: 'Rename' })).toBeEnabled();
    const unknown = repo('');
    useRepoMock.mockReturnValue(unknown);
    view.rerender(<Harness />);
    for (const button of screen.getAllByRole('button', { name: /^(Rename|Delete)$/ })) {
      expect(button).toBeDisabled();
      fireEvent.click(button);
    }
    expect(screen.queryByText('Inactive')).not.toBeInTheDocument();
    expect(screen.getByText(/Establish the default branch in Repository Settings/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(unknown.renameBranch).not.toHaveBeenCalled();
    expect(unknown.deleteBranch).not.toHaveBeenCalled();
  });
});
