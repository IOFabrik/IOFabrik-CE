import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createContext, useContext } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CloneProjectPage from './CloneProjectPage';

const mockUseRepo = vi.fn();
const mockRepoListAccessible = vi.fn();
const TestAccountContext = createContext('');

vi.mock('../../../context', () => ({
  useRepo: () => {
    useContext(TestAccountContext);
    return mockUseRepo();
  },
}));

vi.mock('../../auth/components/GitHubDeviceFlowModal', () => ({
  default: () => null,
}));

vi.mock('../../auth/hooks/useGitHubDeviceFlow', () => ({
  useGitHubDeviceFlow: () => ({
    deviceFlow: {
      isOpen: false,
      userCode: '',
      verificationUrl: '',
    },
    startDeviceFlow: vi.fn(),
    closeDeviceFlow: vi.fn(),
    handleDeviceFlowOpenChange: vi.fn(),
  }),
}));

vi.mock('../../../../bindings/iofabrik/services/filedialogservice', () => ({
  OpenFolderDialog: vi.fn(),
}));

vi.mock('../../../../bindings/iofabrik/services/githubservice', () => ({
  RepoListAccessible: () => mockRepoListAccessible(),
  RepoClone: vi.fn(),
}));

const repository = (fullName: string) => ({ fullName, private: true, description: '' });

const signedIn = (username: string) => ({
  openRepo: vi.fn(),
  ghAuthStatus: { loggedIn: true, username },
  isCheckingGhAuth: false,
});

describe('CloneProjectPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mockUseRepo.mockReturnValue(signedIn('me'));
    mockRepoListAccessible.mockResolvedValue({
      success: true,
      repos: [repository('me/personal-repo'), repository('acme/plc-templates'), repository('teammate/shared-repo')],
    });
  });

  it('shows personal, organization, and collaborator repositories after signing in', async () => {
    render(<CloneProjectPage />);

    expect(await screen.findByText('me/personal-repo')).toBeInTheDocument();
    expect(screen.getByText('acme/plc-templates')).toBeInTheDocument();
    expect(screen.getByText('teammate/shared-repo')).toBeInTheDocument();
    expect(mockRepoListAccessible).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'All' })).toBeInTheDocument();
  });

  it('refreshes available repositories after an installation grant changes', async () => {
    render(<CloneProjectPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'acme/plc-templates' }));
    mockRepoListAccessible.mockResolvedValueOnce({ success: true, repos: [repository('new-team/fresh-repo')] });

    fireEvent.click(screen.getByRole('button', { name: 'Refresh repositories' }));

    expect(await screen.findByText('new-team/fresh-repo')).toBeInTheDocument();
    expect(screen.queryByText('acme/plc-templates')).not.toBeInTheDocument();
  });

  it('can find a repository beyond the first 100 results', async () => {
    mockRepoListAccessible.mockResolvedValueOnce({
      success: true,
      repos: [
        ...Array.from({ length: 100 }, (_, index) => repository(`me/project-${index}`)),
        repository('outside-org/plant-project'),
      ],
    });
    render(<CloneProjectPage />);

    const search = screen.getByPlaceholderText('Search repositories…');
    await waitFor(() => expect(search).toBeEnabled());
    fireEvent.change(search, { target: { value: 'plant-project' } });

    expect(await screen.findByText('outside-org/plant-project')).toBeInTheDocument();
  });

  it('ignores a repository response that arrives after changing accounts', async () => {
    let finishPreviousLoad: (result: unknown) => void = () => {};
    mockRepoListAccessible.mockImplementationOnce(() => new Promise(resolve => { finishPreviousLoad = resolve; }));
    const { rerender } = render(<TestAccountContext.Provider value="me"><CloneProjectPage /></TestAccountContext.Provider>);

    mockUseRepo.mockReturnValue(signedIn('other'));
    mockRepoListAccessible.mockResolvedValueOnce({ success: true, repos: [repository('other/private-repo')] });
    rerender(<TestAccountContext.Provider value="other"><CloneProjectPage /></TestAccountContext.Provider>);

    expect(await screen.findByText('other/private-repo')).toBeInTheDocument();
    await act(async () => finishPreviousLoad({ success: true, repos: [repository('me/private-repo')] }));
    expect(screen.queryByText('me/private-repo')).not.toBeInTheDocument();
    expect(screen.getByText('other/private-repo')).toBeInTheDocument();
  });
});
