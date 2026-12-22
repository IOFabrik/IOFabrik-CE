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
  cancelGitHubLogin: vi.fn(),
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
    render(<GitHubDialog onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(screen.getByRole('button', { name: 'Connecting...' })).toBeDisabled();
    await act(async () => { await vi.advanceTimersByTimeAsync(12000); });
    fireEvent.click(screen.getByRole('button', { name: 'Connecting...' }));
    expect(repo.startGitHubLogin).toHaveBeenCalledTimes(1);
    await act(async () => { resolve({ success: true, userCode: 'ABCD-1234' }); });
    expect(screen.getByRole('dialog')).toHaveTextContent('GitHub verification');
    expect(screen.queryByRole('button', { name: 'Connect' })).not.toBeInTheDocument();
  });

  it.each(['Close', 'Escape'])('cancels a pending sign-in when dismissed with %s', async (method) => {
    let resolve!: (result: GitHubDeviceFlowResult) => void;
    repo.startGitHubLogin.mockReturnValue(new Promise<GitHubDeviceFlowResult>((done) => { resolve = done; }));
    const close = vi.fn(() => view.unmount());
    const view = render(<GitHubDialog onClose={close} />);
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    if (method === 'Close') fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    else fireEvent.keyDown(document, { key: 'Escape' });
    expect(repo.cancelGitHubLogin).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    await act(async () => { resolve({ success: true, userCode: 'LATE-1234' }); });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes without cancelling when no sign-in is pending', () => {
    const close = vi.fn();
    render(<GitHubDialog onClose={close} />);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(close).toHaveBeenCalledOnce();
    expect(repo.cancelGitHubLogin).not.toHaveBeenCalled();
  });

  it('shows recovery after startup failure and makes Connect available again', async () => {
    repo.startGitHubLogin.mockResolvedValue({ success: false, error: 'Check your internet connection and try connecting again.' });
    render(<GitHubDialog onClose={vi.fn()} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Connect' })); });
    expect(screen.getByText('Check your internet connection and try connecting again.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connect' })).toBeEnabled();
  });

  it('offers a recheck and a new sign-in when the account cannot be checked', async () => {
    repo.ghAuthStatus = null;
    repo.startGitHubLogin.mockResolvedValue({ success: true, userCode: 'ABCD-1234' });
    render(<GitHubDialog onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(repo.checkGitHubAuth).toHaveBeenCalledOnce();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Connect' })); });
    expect(screen.getByRole('dialog')).toHaveTextContent('GitHub verification');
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

  it('drops stale disconnect prompts when the account changes outside the dialog', async () => {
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
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Disconnect…' })).toBeEnabled();
    expect(close).not.toHaveBeenCalled();
  });
});
