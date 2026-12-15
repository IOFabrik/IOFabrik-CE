import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { setActiveView, loadChangeRequestTargets, createChangeRequest, toastSuccess, toastError } = vi.hoisted(() => ({
  setActiveView: vi.fn(),
  loadChangeRequestTargets: vi.fn(),
  createChangeRequest: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

const repoState = {
  loadChangeRequestTargets,
  createChangeRequest,
  selectChangeRequest: vi.fn(),
  isCreatingChangeRequest: false,
};

vi.mock('../../../context', () => ({
  useRepo: () => ({ ...repoState, review: { actions: { open: repoState.selectChangeRequest } } }),
  useLayout: () => ({ setActiveView }),
}));

vi.mock('sonner', () => ({
  toast: { success: (...args: unknown[]) => toastSuccess(...args), error: (...args: unknown[]) => toastError(...args) },
}));

import CreateChangeRequestDialog from './CreateChangeRequestDialog';

describe('CreateChangeRequestDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    repoState.isCreatingChangeRequest = false;
    loadChangeRequestTargets.mockResolvedValue({
      success: true,
      branches: [
        { name: 'main', isDefault: true },
        { name: 'feature/x', isDefault: false },
      ],
      defaultBranch: 'main',
    });
    createChangeRequest.mockResolvedValue({ success: true, isDuplicate: false, changeRequest: { number: 5 } });
  });

  it('loads target branches when opened and fixes the source branch', async () => {
    render(
      <CreateChangeRequestDialog open onOpenChange={vi.fn()} sourceBranch="feature/x" />,
    );

    await waitFor(() => expect(loadChangeRequestTargets).toHaveBeenCalledOnce());
    // The source branch is fixed and rendered as a disabled input.
    expect(screen.getByDisplayValue('feature/x')).toBeDisabled();
  });

  it('requires a title before the request can be created', async () => {
    render(
      <CreateChangeRequestDialog open onOpenChange={vi.fn()} sourceBranch="feature/x" />,
    );

    await waitFor(() => expect(loadChangeRequestTargets).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: /Create Request/i })).toBeDisabled();

    fireEvent.change(screen.getByPlaceholderText('Summarize the changes'), { target: { value: 'Update mixer' } });
    expect(screen.getByRole('button', { name: /Create Request/i })).toBeEnabled();
  });

  it('does not navigate when creation finishes after leaving the dialog', async () => {
    let finish!: (value: unknown) => void;
    createChangeRequest.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const view = render(<CreateChangeRequestDialog open onOpenChange={vi.fn()} sourceBranch="feature/x" />);
    fireEvent.change(screen.getByPlaceholderText('Summarize the changes'), { target: { value: 'Update mixer' } });
    const submit = screen.getByRole('button', { name: /Create Request/i });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    view.unmount();
    await act(async () => { finish({ success: true, changeRequest: { number: 43 } }); });
    expect(repoState.selectChangeRequest).not.toHaveBeenCalled();
    expect(setActiveView).not.toHaveBeenCalled();
  });

  it('creates the request and navigates to Reviews on success', async () => {
    const onOpenChange = vi.fn();
    repoState.selectChangeRequest.mockReturnValueOnce(new Promise(() => {}));
    render(
      <CreateChangeRequestDialog open onOpenChange={onOpenChange} sourceBranch="feature/x" />,
    );

    await waitFor(() => expect(loadChangeRequestTargets).toHaveBeenCalled());
    fireEvent.change(screen.getByPlaceholderText('Summarize the changes'), { target: { value: 'Update mixer' } });
    fireEvent.click(screen.getByRole('button', { name: /Create Request/i }));

    await waitFor(() => expect(createChangeRequest).toHaveBeenCalledWith({
      sourceBranch: 'feature/x',
      targetBranch: 'main',
      title: 'Update mixer',
      body: '',
    }));
    expect(repoState.selectChangeRequest).toHaveBeenCalledWith({ number: 5 });
    expect(setActiveView).toHaveBeenCalledWith('reviews');
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(toastSuccess).toHaveBeenCalled();
  });

  it.each(['', 'local-only', 'feature/x'])('requires an explicit target when the suggestion is %s', async (defaultBranch) => {
    loadChangeRequestTargets.mockResolvedValue({ success: true, defaultBranch, branches: [{ name: 'main' }, { name: 'other' }, { name: 'feature/x' }] });
    render(<CreateChangeRequestDialog open onOpenChange={vi.fn()} sourceBranch="feature/x" />);
    await screen.findByRole('button', { name: 'Select a branch' });
    fireEvent.change(screen.getByPlaceholderText('Summarize the changes'), { target: { value: 'Review' } });
    expect(screen.getByRole('button', { name: /Create Request/ })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Select a branch' }));
    fireEvent.click(screen.getByRole('button', { name: 'other' }));
    fireEvent.click(screen.getByRole('button', { name: /Create Request/ }));
    await waitFor(() => expect(createChangeRequest).toHaveBeenCalledWith(expect.objectContaining({ targetBranch: 'other' })));
  });

  it('suggests a custom default, permits a default source, and preserves an explicit choice across refresh', async () => {
    loadChangeRequestTargets.mockResolvedValue({ success: true, defaultBranch: 'Release/2026', branches: [{ name: 'main' }, { name: 'Release/2026', isDefault: true }, { name: 'release/2026' }] });
    const view = render(<CreateChangeRequestDialog open onOpenChange={vi.fn()} sourceBranch="main" />);
    await screen.findByRole('button', { name: 'Release/2026 (default)' });
    fireEvent.change(screen.getByPlaceholderText('Summarize the changes'), { target: { value: 'Keep this title' } });
    fireEvent.click(screen.getByRole('button', { name: 'Release/2026 (default)' }));
    fireEvent.click(screen.getByRole('button', { name: 'release/2026' }));
    loadChangeRequestTargets.mockResolvedValue({ success: true, defaultBranch: 'main', branches: [{ name: 'main', isDefault: true }, { name: 'Release/2026' }, { name: 'release/2026' }] });
    view.rerender(<CreateChangeRequestDialog open onOpenChange={vi.fn()} sourceBranch="main" />);
    expect(loadChangeRequestTargets).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh branches' }));
    await waitFor(() => expect(loadChangeRequestTargets).toHaveBeenCalledTimes(2));
    expect(screen.getByDisplayValue('Keep this title')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'release/2026' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Create Request/ }));
    await waitFor(() => expect(createChangeRequest).toHaveBeenCalledWith(expect.objectContaining({ sourceBranch: 'main', targetBranch: 'release/2026' })));
  });

  it('requires recovery when a reviewed target disappears, without substituting the new default', async () => {
    render(<CreateChangeRequestDialog open onOpenChange={vi.fn()} sourceBranch="feature/x" />);
    await screen.findByRole('button', { name: 'main (default)' });
    fireEvent.change(screen.getByPlaceholderText('Summarize the changes'), { target: { value: 'Review' } });
    createChangeRequest.mockResolvedValue({ success: false, errorCode: 'target_unavailable', error: 'Refresh branches and choose a destination.' });
    fireEvent.click(screen.getByRole('button', { name: /Create Request/ }));
    await screen.findByRole('alert');
    expect(screen.getByRole('button', { name: /Create Request/ })).toBeDisabled();
    loadChangeRequestTargets.mockResolvedValue({ success: true, defaultBranch: 'other', branches: [{ name: 'other', isDefault: true }] });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh branches' }));
    await screen.findByRole('button', { name: 'Select a branch' });
    expect(screen.getByRole('button', { name: /Create Request/ })).toBeDisabled();
    expect(screen.getByDisplayValue('Review')).toBeInTheDocument();
  });

  it('ignores a target response from a previous source', async () => {
    let finish!: (value: unknown) => void;
    loadChangeRequestTargets.mockReturnValueOnce(new Promise(done => { finish = done; }));
    const view = render(<CreateChangeRequestDialog open onOpenChange={vi.fn()} sourceBranch="old" />);
    loadChangeRequestTargets.mockResolvedValue({ success: true, defaultBranch: '', branches: [{ name: 'other' }] });
    view.rerender(<CreateChangeRequestDialog open onOpenChange={vi.fn()} sourceBranch="new" />);
    await screen.findByRole('button', { name: 'Select a branch' });
    await act(async () => { finish({ success: true, defaultBranch: 'stale', branches: [{ name: 'stale' }] }); });
    expect(screen.getByDisplayValue('new')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Select a branch' })).toBeInTheDocument();
  });

  it('surfaces an error and stays open when creation fails', async () => {
    createChangeRequest.mockResolvedValue({ success: false, isDuplicate: false, error: 'Branch not synced', errorCode: 'branch_not_synced' });
    const onOpenChange = vi.fn();
    render(
      <CreateChangeRequestDialog open onOpenChange={onOpenChange} sourceBranch="feature/x" />,
    );

    await waitFor(() => expect(loadChangeRequestTargets).toHaveBeenCalled());
    fireEvent.change(screen.getByPlaceholderText('Summarize the changes'), { target: { value: 'Update mixer' } });
    fireEvent.click(screen.getByRole('button', { name: /Create Request/i }));

    await waitFor(() => expect(toastError).toHaveBeenCalledWith('Branch not synced'));
    expect(setActiveView).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});
