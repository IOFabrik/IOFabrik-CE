import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { sessionStore } = vi.hoisted(() => ({
  sessionStore: { open: vi.fn(), locked: false, revert: false, appOperation: false, current: null as { state: string } | null },
}));

vi.mock('../../context', () => ({
  useRepo: () => ({
    repoPath: '/project',
    mergeState: {
      hasLockFile: sessionStore.locked, lockFiles: sessionStore.locked ? ['index.lock'] : [],
      inMerge: !sessionStore.revert, inRevert: sessionStore.revert,
      stuckType: sessionStore.locked ? 'locked' : sessionStore.revert ? 'revert' : 'merge',
      appOperation: sessionStore.appOperation,
    },
    isResolvingConflict: false,
    abortCurrentOperation: vi.fn(),
    removeAllStaleLocks: vi.fn(),
  }),
  useLayout: () => ({
    setActiveView: vi.fn(),
    setSidebarCollapsed: vi.fn(),
    setLocalRecoveryProject: sessionStore.open,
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
    sessionStore.locked = false;
    sessionStore.revert = false;
    sessionStore.appOperation = false;
  });

  it('directs an unowned merge back to its original tool without offering abort', () => {
    render(<RecoveryBanner />);
    expect(screen.getByRole('status')).toHaveTextContent('Finish or cancel it in the tool where it started.');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('retains the recovery entry for a local merge started in the app', () => {
    sessionStore.appOperation = true;
    render(<RecoveryBanner />);
    expect(screen.getByRole('button', { name: 'Resolve' })).toBeEnabled();
  });

  it('retains the recovery controls for a snapshot restore started in IOFabrik', () => {
    sessionStore.revert = true;
    sessionStore.appOperation = true;
    render(<RecoveryBanner />);
    expect(screen.queryByRole('button', { name: 'Abort' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Resolve' }));
    expect(sessionStore.open).toHaveBeenCalledExactlyOnceWith('/project');
  });

  it('explains a locked review without offering to remove an active lock', () => {
    sessionStore.current = { state: 'needs-decisions' };
    sessionStore.locked = true;
    render(<RecoveryBanner />);
    expect(screen.getByRole('status')).toHaveTextContent('This project is locked.');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it.each([true, false])('explains how to locate an unverified lock during local recovery (restore %s)', revert => {
    sessionStore.revert = revert;
    sessionStore.appOperation = true;
    sessionStore.locked = true;
    const { rerender } = render(<RecoveryBanner />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('If the project stays locked'));
    expect(screen.getByText('git rev-parse --git-path index.lock')).toBeVisible();
    expect(screen.getByText(/only after confirming it is unused/)).toBeVisible();
    sessionStore.locked = false;
    rerender(<RecoveryBanner key="unlocked" />);
    expect(screen.getByRole('button', { name: 'Resolve' })).toBeEnabled();
  });

  it('suppresses generic recovery when the persisted session owns the merge', () => {
    sessionStore.current = { state: 'needs-decisions' };
    render(<RecoveryBanner />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
