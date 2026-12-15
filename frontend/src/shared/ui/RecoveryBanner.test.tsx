import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { sessionStore } = vi.hoisted(() => ({
  sessionStore: { appMerge: false, current: null as { state: string } | null },
}));

vi.mock('../../context', () => ({
  useRepo: () => ({
    mergeState: { inMerge: true, stuckType: 'merge', appMerge: sessionStore.appMerge },
    isResolvingConflict: false,
    abortCurrentOperation: vi.fn(),
    removeAllStaleLocks: vi.fn(),
  }),
  useLayout: () => ({
    setActiveView: vi.fn(),
    setSidebarCollapsed: vi.fn(),
    openExplorerMergeModal: vi.fn(),
  }),
}));

vi.mock('../../features/integration', () => ({
  useIntegrationSession: () => ({ session: sessionStore.current }),
}));

vi.mock('../../widgets/layout/BranchModal', () => ({ default: () => null }));

import RecoveryBanner from './RecoveryBanner';

describe('RecoveryBanner integration-session ownership', () => {
  beforeEach(() => {
    sessionStore.current = null;
    sessionStore.appMerge = false;
  });

  it('directs an unowned merge back to its original tool without offering abort', () => {
    render(<RecoveryBanner />);
    expect(screen.getByRole('status')).toHaveTextContent('Finish or cancel it in the tool where it started.');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('retains the editor entry for a local merge started in the app', () => {
    sessionStore.appMerge = true;
    render(<RecoveryBanner />);
    expect(screen.getByRole('button', { name: 'Resolve' })).toBeEnabled();
  });

  it('suppresses generic recovery when the persisted session owns the merge', () => {
    sessionStore.current = { state: 'needs-decisions' };
    render(<RecoveryBanner />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
