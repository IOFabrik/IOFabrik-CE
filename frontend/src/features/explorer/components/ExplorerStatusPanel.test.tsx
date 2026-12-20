import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../welcome/components/PublishToCloudModal', () => ({ default: () => null }));

import ExplorerStatusPanel from './ExplorerStatusPanel';

const baseProps = {
  status: 'ready' as const,
  branchName: 'feature/valve',
};

describe('ExplorerStatusPanel Sync review', () => {
  it.each([
    ['pending', 'Choose Sync to check for shared updates.'],
    ['checking', 'Checking for shared updates…'],
    ['ready', 'Shared updates checked.'],
    ['error', 'Shared updates could not be checked. Try Sync again.'],
    ['offline', "You're offline. Shared updates are unavailable."],
  ] as const)('separates saved local work from shared updates that are %s', (sharedUpdateStatus, message) => {
    render(<ExplorerStatusPanel {...baseProps} sharedUpdateStatus={sharedUpdateStatus} />);

    expect(screen.getByText('All changes saved locally')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(message);
    expect(screen.queryByText(/Branch synced|All caught up|is up to date/)).not.toBeInTheDocument();
  });

  it('reopens the restore without offering Sync or Merge', () => {
    const resume = vi.fn();
    render(<ExplorerStatusPanel {...baseProps} review={{ state: 'ready', message: 'Save your restore.', updateKind: 'restore' }}
      onOpenCombineChanges={resume} />);
    fireEvent.click(screen.getByRole('button', { name: 'Resume restore' }));
    expect(resume).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: /Sync|Merge/ })).not.toBeInTheDocument();
  });

  it('describes a local-only project without implying an online check', () => {
    render(<ExplorerStatusPanel status="synced" hasRemote={false} sharedUpdateStatus="pending" />);

    expect(screen.getByText('No local changes')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('This project is stored locally.');
  });

  it('uses the same Sync action for a branch with and without tracking', () => {
    const onSync = vi.fn();
    const view = render(<ExplorerStatusPanel status="push" hasRemote hasUpstream onSync={onSync} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sync' }));
    view.rerender(<ExplorerStatusPanel status="push" hasRemote hasUpstream={false} onSync={onSync} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sync' }));
    expect(onSync).toHaveBeenCalledTimes(2);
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

  it('disables publishing a local project during a repository operation', () => {
    render(<ExplorerStatusPanel status="push" hasRemote={false} operationInProgress />);
    expect(screen.getByRole('button', { name: 'Set up GitHub' })).toBeDisabled();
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
          canShare: true,
          message: 'Your work is up to date with the shared project.',
        }}
        onOpenCombineChanges={onOpenCombineChanges}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Review saved result' }));
    expect(onOpenCombineChanges).toHaveBeenCalledTimes(1);
  });

  it('offers to resume a Sync waiting for a local save', () => {
    const onOpenCombineChanges = vi.fn();
    render(<ExplorerStatusPanel {...baseProps}
      review={{ state: 'ready', canFinish: true, message: 'Your review is ready.' }}
      onOpenCombineChanges={onOpenCombineChanges} />);
    expect(screen.getByText('Ready to save locally')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Resume Sync' }));
    expect(onOpenCombineChanges).toHaveBeenCalledTimes(1);
  });

  it('explains why a fully chosen review cannot be saved after a fetch', () => {
    render(<ExplorerStatusPanel {...baseProps}
      review={{ state: 'ready', canFinish: false, message: 'Your review is ready.', error: 'Cancel this Sync and start a new one.' }} />);
    expect(screen.getByText('Sync needs attention')).toBeInTheDocument();
    expect(screen.getByText('Cancel this Sync and start a new one.')).toBeInTheDocument();
    expect(screen.queryByText('Ready to save locally')).not.toBeInTheDocument();
    expect(screen.queryByText('Your review is ready.')).not.toBeInTheDocument();
  });

  it('keeps the saved result available without advertising an invalid destination', () => {
    render(<ExplorerStatusPanel {...baseProps}
      review={{ state: 'updated', canShare: false, message: '', error: 'Choose Keep local, then start a new Sync.' }} />);
    expect(screen.getByText('Saved locally')).toBeInTheDocument();
    expect(screen.queryByText('Ready to finish Sync')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Review saved result' })).toBeEnabled();
  });

  it('opens Conflict Review while files need decisions', () => {
    const onOpenCombineChanges = vi.fn();
    render(
      <ExplorerStatusPanel
        {...baseProps}
        review={{
          state: 'needs-decisions',
          message: 'Some files need a decision.',
        }}
        onOpenCombineChanges={onOpenCombineChanges}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Resume Sync' }));
    expect(onOpenCombineChanges).toHaveBeenCalledTimes(1);
  });

  it('allows inspection of an interrupted save', () => {
    const onOpenCombineChanges = vi.fn();
    render(
      <ExplorerStatusPanel
        {...baseProps}
        review={{
          state: 'applying',
          message: 'Shared updates could not be added.',
          error: 'This project has unsaved files. Save or discard them, then try again.',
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
        }}
        onOpenCombineChanges={onOpenCombineChanges}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Review Sync' }));
    expect(onOpenCombineChanges).toHaveBeenCalledTimes(1);
  });

  it('disables actions while a Sync review operation is running', () => {
    render(
      <ExplorerStatusPanel {...baseProps} isSyncReviewBusy
        review={{ state: 'ready', canFinish: true, message: 'Ready to save.' }} />,
    );
    expect(screen.getByRole('button', { name: 'Resume Sync' })).toBeDisabled();
  });
});
