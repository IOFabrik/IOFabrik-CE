import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createContext, useContext } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CloneProjectPage from './CloneProjectPage';

const mockUseRepo = vi.fn();
const mockRepoListAccessible = vi.fn();
const mockOpenExternalUrl = vi.fn();
const installUrl = 'https://github.com/apps/iofabrik-desktop/installations/new';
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

vi.mock('../../../shared/runtime/browser', () => ({
  openExternalUrl: (url: string) => mockOpenExternalUrl(url),
}));

vi.mock('../../../../bindings/iofabrik/services/githubservice', () => ({
  RepoListAccessible: () => mockRepoListAccessible(),
  RepoClone: vi.fn(),
}));

const repository = (fullName: string) => ({ fullName, private: true, description: '' });

const signedIn = (username: string, repositoryAccessUrl?: string) => ({
  openRepo: vi.fn(),
  ghAuthStatus: { loggedIn: true, username, repositoryAccessUrl },
  isCheckingGhAuth: false,
});

describe('CloneProjectPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mockUseRepo.mockReturnValue(signedIn('me'));
    mockOpenExternalUrl.mockResolvedValue(true);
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

  it('opens repository access setup and reloads once when the user returns', async () => {
    mockUseRepo.mockReturnValue(signedIn('me', installUrl));
    mockRepoListAccessible.mockResolvedValueOnce({ success: true, repos: [] });
    render(<CloneProjectPage />);

    const setup = await screen.findByRole('button', { name: 'Set up repository access' });
    fireEvent.focus(window);
    expect(mockRepoListAccessible).toHaveBeenCalledOnce();
    fireEvent.click(setup);
    expect(mockOpenExternalUrl).toHaveBeenCalledWith(installUrl);

    mockRepoListAccessible.mockResolvedValueOnce({ success: true, repos: [repository('me/newly-shared')] });
    fireEvent.focus(window);
    fireEvent(document, new Event('visibilitychange'));

    expect(await screen.findByText('me/newly-shared')).toBeInTheDocument();
    expect(mockRepoListAccessible).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('button', { name: 'Set up repository access' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Manage repository access' })).toBeEnabled();
  });

  it('guides users to account and organization access when there is no setup link', async () => {
    mockRepoListAccessible.mockResolvedValueOnce({ success: true, repos: [] });
    render(<CloneProjectPage />);

    expect(await screen.findByText(/check your GitHub account and refresh/i)).toHaveTextContent(
      "For organization repositories, ask an owner to check IOFabrik Desktop's access.",
    );
    expect(screen.queryByRole('button', { name: 'Set up repository access' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh repositories' })).toBeEnabled();
  });

  it('keeps refresh available when opening GitHub fails', async () => {
    mockUseRepo.mockReturnValue(signedIn('me', installUrl));
    mockOpenExternalUrl.mockResolvedValueOnce(false);
    mockRepoListAccessible.mockResolvedValueOnce({ success: true, repos: [] });
    render(<CloneProjectPage />);

    fireEvent.click(await screen.findByRole('button', { name: 'Set up repository access' }));
    expect(await screen.findByText('Could not open GitHub. Try again.')).toBeInTheDocument();
    fireEvent.focus(window);
    expect(mockRepoListAccessible).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Refresh repositories' })).toBeEnabled();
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
