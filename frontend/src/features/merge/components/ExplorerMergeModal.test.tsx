import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sessionStore = vi.hoisted(() => ({ current: null as { sessionId: string; state: string } | null }));

vi.mock('../../integration', () => ({
  useIntegrationSession: () => ({ session: sessionStore.current }),
}));

vi.mock('../../integration/components/SyncReviewModal', () => ({
  default: () => <div>Sync review</div>,
}));

import ExplorerMergeModal from './ExplorerMergeModal';

describe('ExplorerMergeModal', () => {
  beforeEach(() => {
    sessionStore.current = null;
  });

  it('closes a finished Sync without starting a local merge', () => {
    sessionStore.current = { sessionId: 'sync-review', state: 'needs-decisions' };
    const onOpenChange = vi.fn();
    const view = render(<ExplorerMergeModal open onOpenChange={onOpenChange} />);
    expect(screen.getByText('Sync review')).toBeInTheDocument();

    sessionStore.current = null;
    view.rerender(<ExplorerMergeModal open onOpenChange={(open) => onOpenChange(open)} />);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByText('No active review')).not.toBeInTheDocument();
  });

  it('offers no merge actions for an operation outside the current session', () => {
    render(<ExplorerMergeModal open onOpenChange={vi.fn()} />);
    expect(screen.getByText('No active review')).toBeInTheDocument();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });
});
