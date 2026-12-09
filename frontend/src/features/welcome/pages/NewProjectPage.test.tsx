import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CheckRepoNameExists } from '../../../../bindings/iofabrik/services/githubservice';
import NewProjectPage from './NewProjectPage';

const repo = {
  ghAuthStatus: { loggedIn: true, username: 'operator' },
  createProject: vi.fn().mockResolvedValue({ success: true }),
  loadUserOrganizations: vi.fn().mockResolvedValue({
    success: true,
    username: 'operator',
    organizations: [],
  }),
};

vi.mock('../../../context', () => ({ useRepo: () => repo }));
vi.mock('../../auth/components/GitHubDeviceFlowModal', () => ({ default: () => null }));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => ({
  DetectRepo: vi.fn().mockResolvedValue({ isRepo: false }),
  GetRemoteURL: vi.fn(),
}));
vi.mock('../../../../bindings/iofabrik/services/filesystemservice', () => ({
  ListDirectory: vi.fn().mockResolvedValue({ entries: [] }),
}));
vi.mock('../../../../bindings/iofabrik/services/githubservice', () => ({
  CheckRepoNameExists: vi.fn(),
}));
vi.mock('../../../../bindings/iofabrik/services/repositorysettingsservice', () => ({
  GetGitignoreTemplates: vi.fn().mockResolvedValue([]),
}));

describe('NewProjectPage repository name', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('describes an invisible repository without claiming the name is available', async () => {
    vi.useFakeTimers();
    vi.mocked(CheckRepoNameExists).mockResolvedValue({ exists: false });
    render(<NewProjectPage />);

    fireEvent.change(screen.getByPlaceholderText('my-project'), { target: { value: 'sample' } });
    await act(() => vi.advanceTimersByTimeAsync(400));

    expect(CheckRepoNameExists).toHaveBeenLastCalledWith('operator', 'sample');
    expect(screen.getByText('No accessible repository found. GitHub checks the name when you create the project.'))
      .toBeInTheDocument();
  });

  it('ignores a previous name check that resolves after the current check', async () => {
    vi.useFakeTimers();
    let resolvePrevious!: (result: { exists: boolean }) => void;
    vi.mocked(CheckRepoNameExists)
      .mockImplementationOnce(() => new Promise((resolve) => { resolvePrevious = resolve; }) as ReturnType<typeof CheckRepoNameExists>)
      .mockResolvedValueOnce({ exists: true });
    render(<NewProjectPage />);

    const nameInput = screen.getByPlaceholderText('my-project');
    fireEvent.change(nameInput, { target: { value: 'previous' } });
    await act(() => vi.advanceTimersByTimeAsync(400));

    fireEvent.change(nameInput, { target: { value: 'current' } });
    await act(() => vi.advanceTimersByTimeAsync(400));
    await act(async () => { resolvePrevious({ exists: false }); });

    expect(CheckRepoNameExists).toHaveBeenLastCalledWith('operator', 'current');
    expect(screen.getByText('Repository already exists')).toBeInTheDocument();
    expect(screen.queryByText(/No accessible repository found/)).toBeNull();
  });

  it('publishes to the displayed personal account', async () => {
    vi.useFakeTimers();
    vi.mocked(CheckRepoNameExists).mockResolvedValue({ exists: false });
    render(<NewProjectPage prefillPath="/projects/sample" />);

    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(screen.getByRole('button', { name: 'operator (personal)' })).toBeInTheDocument();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create Project' })); });
    expect(repo.createProject).toHaveBeenCalledWith(expect.objectContaining({
      remote: { skip: false, owner: 'operator', repoName: 'sample', isPrivate: true },
    }));
  });
});
