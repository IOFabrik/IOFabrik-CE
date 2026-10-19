import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../welcome/components/PublishToCloudModal', () => ({ default: () => null }));

import ExplorerStatusPanel from './ExplorerStatusPanel';

const baseProps = {
  status: 'featureBranch' as const,
  branchName: 'feature/valve',
};

describe('ExplorerStatusPanel Sync review', () => {
  it('opens recovery for a staged merge without offering Sync', () => {
    const onOpenCombineChanges = vi.fn();
    render(<ExplorerStatusPanel {...baseProps} onOpenCombineChanges={onOpenCombineChanges}
      review={{ state: 'ready', updateKind: 'merge-recovery', message: 'Finish the interrupted merge.', conflictCount: 0 }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Review merge' }));
    expect(onOpenCombineChanges).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'Continue Sync' })).not.toBeInTheDocument();
  });
  it('allows Merge before publishing saved work when the default is unknown', () => {
    const onOpenCombineChanges = vi.fn();
    const onSync = vi.fn();
    render(<ExplorerStatusPanel status="push" branchName="work" hasRemote hasUpstream={false} onOpenCombineChanges={onOpenCombineChanges} onSync={onSync} />);
    fireEvent.click(screen.getByRole('button', { name: 'Merge into another branch' }));
    expect(onOpenCombineChanges).toHaveBeenCalledTimes(1);
    expect(onSync).not.toHaveBeenCalled();
  });
  it('offers explicit Merge while the default is unknown', () => {
    const onOpenCombineChanges = vi.fn();
    render(<ExplorerStatusPanel status="synced" branchName="work" onOpenCombineChanges={onOpenCombineChanges} />);
    fireEvent.click(screen.getByRole('button', { name: 'Merge into another branch' }));
    expect(onOpenCombineChanges).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['release/2026', 'release/2026', true],
    ['main', 'release/2026', true],
    ['master', 'trunk', true],
    ['Trunk', 'trunk', true],
    ['', 'trunk', false],
    ['work', undefined, true],
  ] as const)('classifies %s against the selected default %s', (branchName, _effectiveDefaultBranch, visible) => {
    render(<ExplorerStatusPanel status="push" hasRemote={false} branchName={branchName} />);
    const action = screen.queryByRole('button', { name: 'I am ready to merge' });
    if (visible) expect(action).toBeInTheDocument();
    else expect(action).not.toBeInTheDocument();
  });

  it('disables publishing a local project during a preview operation', () => {
    render(<ExplorerStatusPanel status="push" hasRemote={false} operationInProgress />);
    expect(screen.getByRole('button', { name: 'Publish to Cloud' })).toBeDisabled();
  });

  it('offers an explicit Merge without an active Sync session', () => {
    render(<ExplorerStatusPanel {...baseProps} />);

    expect(screen.getByRole('button', { name: 'I am ready to merge' })).toBeEnabled();
  });

  it('offers sharing only after the Sync conflicts are resolved', () => {
    const onOpenCombineChanges = vi.fn();
    render(
      <ExplorerStatusPanel
        {...baseProps}
        review={{
          state: 'updated',
          message: 'Your work is up to date with the shared project.',
          conflictCount: 0,
        }}
        onOpenCombineChanges={onOpenCombineChanges}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Continue Sync' }));
    expect(onOpenCombineChanges).toHaveBeenCalledTimes(1);
  });

  it('opens Conflict Review while files need decisions', () => {
    const onOpenCombineChanges = vi.fn();
    render(
      <ExplorerStatusPanel
        {...baseProps}
        review={{
          state: 'needs-decisions',
          message: 'Some files need a decision.',
          conflictCount: 2,
        }}
        onOpenCombineChanges={onOpenCombineChanges}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Open Conflict Review' }));
    expect(onOpenCombineChanges).toHaveBeenCalledTimes(1);
  });

  it('shows an inline recovery message and opens a blocked Sync review', () => {
    const onOpenCombineChanges = vi.fn();
    render(
      <ExplorerStatusPanel
        {...baseProps}
        review={{
          state: 'blocked',
          message: 'Shared updates could not be added.',
          error: 'This project has unsaved files. Save or discard them, then try again.',
          conflictCount: 0,
        }}
        onOpenCombineChanges={onOpenCombineChanges}
      />,
    );

    expect(screen.getByText(/has unsaved files/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Review Sync' }));
    expect(onOpenCombineChanges).toHaveBeenCalledTimes(1);
  });

  it('reopens recovery for a failed interrupted Sync', () => {
    const onOpenCombineChanges = vi.fn();
    render(
      <ExplorerStatusPanel
        {...baseProps}
        review={{
          state: 'failed',
          message: 'Sync could not finish safely.',
          error: 'Sync could not finish. Review the project, then cancel or try again.',
          conflictCount: 0,
        }}
        onOpenCombineChanges={onOpenCombineChanges}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Review Sync' }));
    expect(onOpenCombineChanges).toHaveBeenCalledTimes(1);
  });

  it('disables actions while shared updates are being checked', () => {
    render(
      <ExplorerStatusPanel
        {...baseProps}
        review={{
          state: 'fetching',
          message: 'IOFabrik is checking for shared updates.',
          conflictCount: 0,
        }}
      />,
    );

    expect(screen.getByRole('button', { name: 'Working...' })).toBeDisabled();
  });
});
