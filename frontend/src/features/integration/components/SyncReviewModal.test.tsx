import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SyncReviewModal from './SyncReviewModal';

const state = vi.hoisted(() => ({
  session: { sessionId: 'abc', canShare: true, cancelAction: 'saved', state: 'updated', updateKind: 'default-sync', sourceBranch: 'release',
    shareDestination: 'publish/stable', destinationOid: 'abc', error: '', unsavedAcds: '' },
  isBusy: false, closeReview: vi.fn(), continueSync: vi.fn(), cancelReview: vi.fn(),
}));

vi.mock('../context/IntegrationSessionContext', () => ({ useIntegrationSession: () => state }));

describe('Saved Sync result', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.session.state = 'updated';
    state.session.cancelAction = 'saved';
    state.session.canShare = true;
    state.session.destinationOid = 'abc';
    state.session.shareDestination = 'publish/stable';
    state.session.unsavedAcds = '';
    state.continueSync.mockResolvedValue({ success: true, message: 'Shared' });
    state.cancelReview.mockResolvedValue({ success: true, message: 'Kept locally' });
  });

  it('requires a new Sync when the save lacks a verified destination', async () => {
    state.session.shareDestination = '';
    state.session.canShare = false;
    render(<SyncReviewModal />);
    expect(screen.queryByRole('button', { name: 'Sync' })).not.toBeInTheDocument();
    expect(screen.getByText(/start a new Sync/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Keep local' }));
    await waitFor(() => expect(state.cancelReview).toHaveBeenCalledWith('saved'));
    expect(state.continueSync).not.toHaveBeenCalled();
  });

  it('asks before connecting a first publication whose reply went missing', async () => {
    state.session.destinationOid = '';
    render(<SyncReviewModal />);
    expect(screen.getByText(/same save/i)).toHaveTextContent('publish/stable');
    expect(state.continueSync).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Check and connect' }));
    await waitFor(() => expect(state.continueSync).toHaveBeenCalledOnce());
  });

  it('retains the saved result when the dialog closes', () => {
    render(<SyncReviewModal />);
    expect(screen.getByText(/publish\/stable/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(state.closeReview).toHaveBeenCalledOnce();
    expect(state.continueSync).not.toHaveBeenCalled();
    expect(state.cancelReview).not.toHaveBeenCalled();
  });

  it('retries sharing without another save or pull', async () => {
    state.continueSync.mockResolvedValueOnce({ success: false, error: 'Offline. Try again.' });
    render(<SyncReviewModal />);
    fireEvent.click(screen.getByRole('button', { name: 'Sync' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Offline');
    fireEvent.click(screen.getByRole('button', { name: 'Sync' }));
    await waitFor(() => expect(state.continueSync).toHaveBeenCalledTimes(2));
    expect(state.cancelReview).not.toHaveBeenCalled();
  });

  it('ends a saved session only on Keep local', () => {
    render(<SyncReviewModal />);
    fireEvent.click(screen.getByRole('button', { name: 'Keep local' }));
    expect(state.cancelReview).toHaveBeenCalledWith('saved');
    expect(state.continueSync).not.toHaveBeenCalled();
  });

  it('closes without an ACD that cannot be saved only after a confirmation', async () => {
    const { rerender } = render(<SyncReviewModal />);
    expect(screen.queryByRole('button', { name: /without/ })).not.toBeInTheDocument();
    state.session.unsavedAcds = 'Line.ACD';
    rerender(<SyncReviewModal />);
    fireEvent.click(screen.getByRole('button', { name: 'Close without the new ACD…' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('will not contain the new ACD of Line.ACD');
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
    expect(screen.getByRole('button', { name: 'Keep local' })).toBeEnabled();
    expect(state.cancelReview).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Close without the new ACD…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close without ACD' }));
    await waitFor(() => expect(state.cancelReview).toHaveBeenCalledExactlyOnceWith('without-acd'));
  });

  it('never offers sharing during review', () => {
    state.session.state = 'needs-decisions';
    state.session.cancelAction = 'draft';
    render(<SyncReviewModal />);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});
