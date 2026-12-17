import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const useRepo = vi.hoisted(() => vi.fn());
vi.mock('../../context', () => ({ useRepo }));

import SyncConfirmModal from './SyncConfirmModal';

describe('Sync confirmation', () => {
  it.each([
    [true, 'Publish controls?', 'Publish branch', 'creates company/controls'],
    [false, 'Sync controls?', 'Continue Sync', 'gets updates from company/controls'],
  ] as const)('shows the destination before confirming first publication (%s)', (firstPublish, title, action, detail) => {
    const confirmSyncPrompt = vi.fn();
    useRepo.mockReturnValue({
      syncPrompt: { branch: 'controls', destination: 'company/controls', firstPublish },
      confirmSyncPrompt, cancelSyncPrompt: vi.fn(),
    });
    render(<SyncConfirmModal />);
    expect(screen.getByRole('heading', { name: title })).toBeVisible();
    expect(screen.getByRole('alertdialog')).toHaveTextContent(detail);
    fireEvent.click(screen.getByRole('button', { name: action }));
    expect(confirmSyncPrompt).toHaveBeenCalledOnce();
  });
});
