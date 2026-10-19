import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { sessionStore, toastStore } = vi.hoisted(() => ({
  sessionStore: {
    current: {
      session: null as Record<string, unknown> | null,
      entries: [] as { path: string }[],
      isBusy: false,
      continueSync: vi.fn(),
      finishRecovery: vi.fn(),
      cancelSync: vi.fn(),
    },
  },
  toastStore: {
    success: vi.fn(),
  },
}));

vi.mock('../context/IntegrationSessionContext', () => ({
  useIntegrationSession: () => sessionStore.current,
}));

vi.mock('./SessionConflictResolver', () => ({
  default: () => <div>Embedded session conflict resolver</div>,
}));

vi.mock('sonner', () => ({ toast: toastStore }));

import SyncReviewModal from './SyncReviewModal';

function syncSession(overrides: Record<string, unknown> = {}) {
  return {
    sessionId: 'abc',
    state: 'updated',
    message: 'Your work is saved on this computer. Choose Continue Sync to share the result.',
    sourceBranch: 'main',
    targetBranch: 'main',
    error: '',
    ...overrides,
  };
}

describe('SyncReviewModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStore.current = {
      session: syncSession(),
      entries: [],
      isBusy: false,
      continueSync: vi.fn().mockResolvedValue({ success: true, message: 'Shared' }),
      finishRecovery: vi.fn().mockResolvedValue({ success: true, message: 'Saved locally' }),
      cancelSync: vi.fn().mockResolvedValue({ success: true, message: 'Restored' }),
    };
  });

  it('does not start a Sync when opened without an active session', () => {
    sessionStore.current = { ...sessionStore.current, session: null };

    render(<SyncReviewModal open onOpenChange={vi.fn()} />);

    expect(screen.getByText('Sync status')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Continue Sync' })).not.toBeInTheDocument();
  });

  it('keeps recovered conflicts in the session resolver with merge cancellation', () => {
    sessionStore.current.session = syncSession({ updateKind: 'merge-recovery', state: 'needs-decisions' });
    render(<SyncReviewModal open onOpenChange={vi.fn()} />);
    expect(screen.getByText('Embedded session conflict resolver')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel merge' }));
    expect(screen.getByText('Cancel this merge?')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Continue Sync' })).not.toBeInTheDocument();
  });

  it('finishes a recovered staged merge without sharing', async () => {
    sessionStore.current.session = syncSession({ updateKind: 'merge-recovery', state: 'ready' });
    const onOpenChange = vi.fn();
    render(<SyncReviewModal open onOpenChange={onOpenChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Finish merge' }));
    await waitFor(() => expect(sessionStore.current.finishRecovery).toHaveBeenCalledOnce());
    expect(sessionStore.current.continueSync).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('asks before sharing a resolved Sync result', async () => {
    const onOpenChange = vi.fn();
    render(<SyncReviewModal open onOpenChange={onOpenChange} />);

    expect(screen.getByText('Continue Sync?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Continue Sync' }));

    await waitFor(() => expect(sessionStore.current.continueSync).toHaveBeenCalledTimes(1));
    expect(toastStore.success).toHaveBeenCalledWith('Shared');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('keeps a failed share open and shows the inline recovery message', async () => {
    const onOpenChange = vi.fn();
    sessionStore.current = {
      ...sessionStore.current,
      continueSync: vi.fn().mockResolvedValue({
        success: false,
        error: 'Your saved work is still saved on this computer. Check your connection, then try again.',
      }),
    };

    render(<SyncReviewModal open onOpenChange={onOpenChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Continue Sync' }));

    await waitFor(() => expect(sessionStore.current.continueSync).toHaveBeenCalledTimes(1));
    expect(screen.getByText(/still saved on this computer/)).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it('closes a completed review only after confirming that saved work is kept', async () => {
    const onOpenChange = vi.fn();
    render(<SyncReviewModal open onOpenChange={onOpenChange} />);

    fireEvent.click(screen.getByRole('button', { name: 'Close review' }));
    expect(screen.getByText('Close this Sync review?')).toBeInTheDocument();
    expect(screen.getByText(/saved work will stay on this computer/)).toBeInTheDocument();
    expect(screen.queryByText(/restore the project to exactly how it was/)).not.toBeInTheDocument();
    expect(sessionStore.current.cancelSync).not.toHaveBeenCalled();

    const closeButtons = screen.getAllByRole('button', { name: 'Close review' });
    fireEvent.click(closeButtons[closeButtons.length - 1]);
    await waitFor(() => expect(sessionStore.current.cancelSync).toHaveBeenCalledOnce());
    expect(sessionStore.current.continueSync).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('embeds Conflict Review and does not offer sharing while files need decisions', () => {
    sessionStore.current = {
      ...sessionStore.current,
      session: syncSession({ state: 'needs-decisions' }),
      entries: [{ path: 'logic/alpha.L5X' }, { path: 'logic/beta.L5X' }],
    };

    render(<SyncReviewModal open onOpenChange={vi.fn()} />);

    expect(screen.getByText('Conflict Review')).toBeInTheDocument();
    expect(screen.getByText('Embedded session conflict resolver')).toBeInTheDocument();
    expect(screen.getByText('2 files need a decision')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Continue Sync' })).not.toBeInTheDocument();
  });

  it('confirms restoration before cancelling an interrupted Sync', async () => {
    sessionStore.current = {
      ...sessionStore.current,
      session: syncSession({ state: 'needs-decisions' }),
      entries: [{ path: 'logic/alpha.L5X' }],
    };
    render(<SyncReviewModal open onOpenChange={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel Sync' }));

    expect(await screen.findByText('Cancel this Sync?')).toBeInTheDocument();
    expect(screen.getByText(/restore the project to exactly how it was/)).toBeInTheDocument();
    expect(sessionStore.current.cancelSync).not.toHaveBeenCalled();
  });

  it('offers cancellation when automatic completion fails', () => {
    sessionStore.current = {
      ...sessionStore.current,
      session: syncSession({
        state: 'failed',
        error: 'The Sync could not finish. Check your project requirements, then try again.',
      }),
    };

    render(<SyncReviewModal open onOpenChange={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Cancel Sync' })).toBeEnabled();
  });

  it('keeps the modal open and shows recovery guidance when cancellation fails', async () => {
    const onOpenChange = vi.fn();
    sessionStore.current = {
      ...sessionStore.current,
      session: syncSession({ state: 'failed' }),
      cancelSync: vi.fn().mockResolvedValue({
        success: false,
        error: "The Sync wasn't cancelled. Close and reopen the project, then try again.",
      }),
    };
    render(<SyncReviewModal open onOpenChange={onOpenChange} />);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel Sync' }));
    const cancelButtons = await screen.findAllByRole('button', { name: 'Cancel Sync' });
    fireEvent.click(cancelButtons[cancelButtons.length - 1]);

    expect(await screen.findByText(/wasn't cancelled/)).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it('closes Conflict Review after the last decision completes the Sync', async () => {
    const onOpenChange = vi.fn();
    sessionStore.current = {
      ...sessionStore.current,
      session: syncSession({ state: 'needs-decisions' }),
      entries: [{ path: 'logic/alpha.L5X' }],
    };
    const { rerender } = render(
      <SyncReviewModal open onOpenChange={(value) => onOpenChange(value)} />,
    );

    sessionStore.current = { ...sessionStore.current, session: syncSession() };
    rerender(<SyncReviewModal open onOpenChange={(value) => onOpenChange(value)} />);

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });
});
