import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import GitHubDialog from './GitHubDialog';
import type { GitHubAuthStatus, GitHubDeviceFlowResult } from '../../../domain/repo/context/RepoContext.types';

const repo = vi.hoisted(() => ({
  ghAuthStatus: null as GitHubAuthStatus | null,
  isCheckingGhAuth: false,
  checkGitHubAuth: vi.fn(),
  logoutGitHub: vi.fn(),
  startGitHubLogin: vi.fn(),
}));

vi.mock('../../../context', () => ({ useRepo: () => repo }));
vi.mock('../../auth/components/GitHubDeviceFlowModal', () => ({
  default: ({ open }: { open: boolean }) => open ? <div role="dialog">GitHub verification</div> : null,
}));

describe('GitHubDialog', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    repo.ghAuthStatus = { loggedIn: false };
  });
  afterEach(() => vi.useRealTimers());

  it('stays visibly pending and blocks a second click after 12 seconds', async () => {
    let resolve!: (result: GitHubDeviceFlowResult) => void;
    repo.startGitHubLogin.mockReturnValue(new Promise<GitHubDeviceFlowResult>((done) => { resolve = done; }));
    const close = vi.fn();
    render(<GitHubDialog onClose={close} />);
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(screen.getByRole('button', { name: 'Connecting...' })).toBeDisabled();
    await act(async () => { await vi.advanceTimersByTimeAsync(12000); });
    fireEvent.click(screen.getByRole('button', { name: 'Connecting...' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(close).not.toHaveBeenCalled();
    expect(repo.startGitHubLogin).toHaveBeenCalledTimes(1);
    await act(async () => { resolve({ success: true, userCode: 'ABCD-1234' }); });
    expect(screen.getByRole('dialog')).toHaveTextContent('GitHub verification');
    expect(screen.queryByRole('button', { name: 'Connect' })).not.toBeInTheDocument();
  });

  it('shows recovery after startup failure and makes Connect available again', async () => {
    repo.startGitHubLogin.mockResolvedValue({ success: false, error: 'Check your internet connection and try connecting again.' });
    render(<GitHubDialog onClose={vi.fn()} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Connect' })); });
    expect(screen.getByText('Check your internet connection and try connecting again.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connect' })).toBeEnabled();
  });

  it('rechecks an unknown account before offering to connect', () => {
    repo.ghAuthStatus = null;
    render(<GitHubDialog onClose={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Connect' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(repo.checkGitHubAuth).toHaveBeenCalledOnce();
  });

  it('keeps focus on Disconnect when GitHub status refreshes', async () => {
    repo.ghAuthStatus = { loggedIn: true, username: 'alex' };
    const view = render(<GitHubDialog onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect…' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(32); });
    const disconnect = screen.getByRole('button', { name: 'Disconnect' });
    disconnect.focus();
    view.rerender(<GitHubDialog onClose={vi.fn()} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(32); });
    expect(disconnect).toHaveFocus();
  });

  it('drops stale prompts and errors when the account changes outside the dialog', async () => {
    const alex = { loggedIn: true, username: 'alex' };
    repo.ghAuthStatus = alex;
    const dialog = <GitHubDialog onClose={vi.fn()} />;
    const view = render(dialog);
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect…' }));
    repo.ghAuthStatus = { loggedIn: false };
    view.rerender(<GitHubDialog onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Connect' })).toBeVisible();
    repo.ghAuthStatus = alex;
    view.rerender(dialog);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(repo.logoutGitHub).not.toHaveBeenCalled();

    repo.logoutGitHub.mockResolvedValueOnce({ success: false });
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect…' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Disconnect' })); });
    expect(screen.getByRole('alert')).toHaveTextContent('Could not disconnect');
    repo.ghAuthStatus = { loggedIn: true, username: 'blake' };
    view.rerender(<GitHubDialog onClose={vi.fn()} />);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('dialog')).toHaveTextContent('Connected as blake');
  });

  it('requires confirmation to disconnect and blocks dismissal while signing out', async () => {
    repo.ghAuthStatus = { loggedIn: true, username: 'alex' };
    let finish!: (value: object) => void;
    repo.logoutGitHub.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const close = vi.fn();
    render(<GitHubDialog onClose={close} />);
    expect(screen.getByText('Connected as alex on this computer.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(repo.logoutGitHub).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Disconnecting…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(repo.logoutGitHub).toHaveBeenCalledOnce();
    await act(async () => { finish({ success: false }); });
    expect(screen.getByRole('alert')).toHaveTextContent('Could not disconnect GitHub');
    expect(screen.getByRole('button', { name: 'Disconnect…' })).toBeEnabled();
    expect(close).not.toHaveBeenCalled();
  });
});
