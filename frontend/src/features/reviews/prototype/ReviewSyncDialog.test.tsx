import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ReviewSyncDialog, type ReviewSyncStage } from './ReviewSyncDialog';
import type { ReviewSubject } from './review-state';

const subject: ReviewSubject = {
  id: 'sync-mixer',
  kind: 'sync',
  title: 'Review mixer updates',
  description: 'Choose which versions to keep.',
  currentBranch: 'mixer-controls',
  incomingBranch: 'origin/mixer-controls',
  actionLabel: 'Sync',
  readOnly: false,
};

function setup() {
  const handlers = { onStageChange: vi.fn(), onCancel: vi.fn(), onComplete: vi.fn(), onClose: vi.fn() };
  const dialog = (stage: ReviewSyncStage, blockedReason?: string) => (
    <ReviewSyncDialog subject={subject} hasFile fileName="mixer.ini" waiting={false} stage={stage}
      blockedReason={blockedReason} {...handlers}>
      <p>Captured file comparison</p>
    </ReviewSyncDialog>
  );

  return { ...handlers, dialog };
}

describe('Sync fixture dialog', () => {
  it('keeps the result saved locally while sharing fails and can be retried', () => {
    const { dialog, onStageChange, onComplete, onClose, onCancel } = setup();
    const view = render(dialog('review', 'Choose one version.'));
    expect(screen.getByRole('button', { name: 'Sync' })).toBeDisabled();

    view.rerender(dialog('review'));
    fireEvent.click(screen.getByRole('button', { name: 'Sync' }));
    expect(onStageChange).toHaveBeenLastCalledWith('ready');

    view.rerender(dialog('ready'));
    expect(screen.getByRole('status')).toHaveTextContent('mixer.ini is resolved. Your result is ready to share.');
    expect(screen.queryByText('Captured file comparison')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Sync' }));
    expect(onStageChange).toHaveBeenLastCalledWith('share-error');

    view.rerender(dialog('share-error'));
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t share changes on GitHub');
    expect(screen.getByRole('status')).toHaveTextContent('Saved locally');
    fireEvent.click(screen.getByRole('button', { name: 'Sync' }));
    expect(onComplete).toHaveBeenCalledOnce();
  });

  it('asks before removing the file choices and can return to the same review', async () => {
    const { dialog, onCancel, onClose } = setup();
    render(dialog('review'));

    const review = screen.getByRole('dialog', { name: 'Sync mixer-controls' });
    fireEvent.click(within(review).getByRole('button', { name: 'Cancel Sync' }));
    const confirmation = screen.getByRole('alertdialog', { name: 'Cancel Sync?' });
    expect(confirmation).toHaveAccessibleDescription(/File choices made during this Sync will be removed/);
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Keep reviewing' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(within(review).getByText('Captured file comparison')).toBeVisible();
    expect(onCancel).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(within(review).getByRole('button', { name: 'Cancel Sync' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel Sync' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
  });
});
