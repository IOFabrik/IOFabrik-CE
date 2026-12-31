import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitHubAuthResult } from '../../../domain/repo/context/RepoContext.types';
import GitHubDeviceFlowModal from './GitHubDeviceFlowModal';

const repo = vi.hoisted(() => ({
  completeGitHubLogin: vi.fn(),
  cancelGitHubLogin: vi.fn(),
}));

vi.mock('../../../context', () => ({ useRepo: () => repo }));
vi.mock('../../../shared/runtime/browser', () => ({
  openExternalUrl: vi.fn().mockResolvedValue(true),
}));

function renderFlow() {
  const onComplete = vi.fn();
  const onOpenChange = vi.fn();
  render(
    <GitHubDeviceFlowModal
      open
      userCode="ABCD-1234"
      verificationUrl="https://github.com/login/device"
      onComplete={onComplete}
      onOpenChange={onOpenChange}
    />,
  );
  return { onComplete, onOpenChange };
}

describe('GitHub App sign-in', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('waits for the pending poll and stops when GitHub returns an expired code', async () => {
    let finishPoll!: (result: GitHubAuthResult) => void;
    repo.completeGitHubLogin
      .mockReturnValueOnce(new Promise<GitHubAuthResult>((resolve) => { finishPoll = resolve; }))
      .mockResolvedValueOnce({ success: false, error: 'Your code expired. Try connecting again.' });
    const { onComplete } = renderFlow();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open GitHub' })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(repo.completeGitHubLogin).toHaveBeenCalledTimes(1);

    await act(async () => { finishPoll({ success: false, pending: true }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(screen.getByRole('alert')).toHaveTextContent('Your code expired. Try connecting again.');
    expect(onComplete).not.toHaveBeenCalled();

    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(repo.completeGitHubLogin).toHaveBeenCalledTimes(2);
  });

  it('discards a pending response when the user cancels sign-in', async () => {
    let finishPoll!: (result: GitHubAuthResult) => void;
    repo.completeGitHubLogin.mockReturnValueOnce(new Promise<GitHubAuthResult>((resolve) => { finishPoll = resolve; }));
    repo.cancelGitHubLogin.mockResolvedValueOnce({ success: true });
    const { onComplete, onOpenChange } = renderFlow();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open GitHub' })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
    await act(async () => { finishPoll({ success: true }); });

    expect(repo.cancelGitHubLogin).toHaveBeenCalledOnce();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('names the window and keeps its text blocks valid', () => {
    renderFlow();
    expect(screen.getByRole('alertdialog', { name: 'Connect to GitHub', description: 'Copy this code and enter it on GitHub:' })).toBeInTheDocument();
    expect(document.querySelector('p div, p p')).toBeNull();
  });
});
