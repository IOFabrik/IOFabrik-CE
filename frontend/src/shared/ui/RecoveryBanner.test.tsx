import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { sessionStore } = vi.hoisted(() => ({
  sessionStore: { locked: false, revert: false, current: null as { state: string } | null },
}));

vi.mock('../../context', () => ({
  useRepo: () => ({
    repoPath: '/project',
    mergeState: {
      hasLockFile: sessionStore.locked, lockFiles: sessionStore.locked ? ['index.lock'] : [],
      inMerge: !sessionStore.revert, inRevert: sessionStore.revert,
      stuckType: sessionStore.locked ? 'locked' : sessionStore.revert ? 'revert' : 'merge',
    },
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
  });

  it('directs an unowned merge back to its original tool without offering abort', () => {
    render(<RecoveryBanner />);
    expect(screen.getByRole('status')).toHaveTextContent('Finish or cancel it in the tool where it started.');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('explains a locked review without offering to remove an active lock', () => {
    sessionStore.current = { state: 'needs-decisions' };
    sessionStore.locked = true;
    render(<RecoveryBanner />);
    expect(screen.getByRole('status')).toHaveTextContent('This project is locked.');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('leaves interrupted external restores in the tool where they started', () => {
    sessionStore.revert = true;
    render(<RecoveryBanner />);
    expect(screen.getByRole('status')).toHaveTextContent('Finish or cancel it in the tool where it started.');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('suppresses generic recovery when the persisted session owns the merge', () => {
    sessionStore.current = { state: 'needs-decisions' };
    render(<RecoveryBanner />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
