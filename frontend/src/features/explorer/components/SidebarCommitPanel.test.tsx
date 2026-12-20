import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { layoutStore, integrationStore, repoStore } = vi.hoisted(() => ({
  repoStore: {
    gitIdentityRevision: 0,
    projectDefaultBranch: { identity: 'known', effectiveBranch: 'main' } as { identity: string; effectiveBranch: string } | null,
    refreshProjectDefaultBranch: vi.fn(),
    operationLabel: null as string | null,
  },
  layoutStore: {
    openExplorerTab: vi.fn(),
    showChangeRequestPreviewFiles: false,
  },
  integrationStore: {
    current: {
      enabled: true,
      isBusy: false,
      isSaveBlocked: false,
      refresh: vi.fn(),
    },
  },
}));

vi.mock('../../../context', () => ({
  useLayout: () => layoutStore,
  useRepo: () => {
    const [excludedSavePaths, setExcludedSavePaths] = useState(() => new Set<string>());
    function toggleSavePath(path: string) {
      setExcludedSavePaths((current) => {
        const next = new Set(current);
        if (!next.delete(path)) next.add(path);
        return next;
      });
    }
    return { ghAuthStatus: null, ...repoStore, excludedSavePaths, toggleSavePath };
  },
}));

vi.mock('../../integration', () => ({
  useIntegrationSession: () => integrationStore.current,
}));

vi.mock('../../../../bindings/iofabrik/services/lfsservice', () => ({
  GetTrackedPatterns: vi.fn().mockResolvedValue([]),
  TrackPattern: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock('../../../../bindings/iofabrik/services/settingsservice', () => ({
  GetUserProfile: vi.fn().mockResolvedValue({ name: 'Engineer' }),
}));

vi.mock('../../../widgets/layout', () => ({ RewindConfirmModal: () => null }));

import SidebarCommitPanel from './SidebarCommitPanel';
import { GetUserProfile } from '../../../../bindings/iofabrik/services/settingsservice';
import type { FileStatus } from '../../../context';

function renderPanel({
  onOpenMerge,
  currentBranch = 'feature/valve',
  onCommit = vi.fn().mockResolvedValue(true),
  onBranchAndCommit = vi.fn().mockResolvedValue(true),
  repoPath = '/repo',
  isFirstSave = false,
  isCommitting = false,
  changedFiles = [{ path: 'logic/valve.L5X', name: 'valve.L5X', status: 'modified' }],
}: {
  onOpenMerge?: () => void;
  currentBranch?: string;
  onCommit?: (message: string, force?: boolean, paths?: string[]) => Promise<boolean>;
  onBranchAndCommit?: (branch: string, message: string, paths?: string[]) => Promise<boolean>;
  repoPath?: string;
  isFirstSave?: boolean;
  isCommitting?: boolean;
  changedFiles?: FileStatus[];
} = {}) {
  const onDiscardFile = vi.fn().mockResolvedValue(true);
  const panel = () => (
    <SidebarCommitPanel
      onOpenMerge={onOpenMerge}
      changedFiles={changedFiles}
      onCommit={onCommit}
      onBranchAndCommit={onBranchAndCommit}
      onRewind={vi.fn().mockResolvedValue(true)}
      onDiscardFile={onDiscardFile}
      currentBranch={currentBranch}
      repoPath={repoPath}
      isFirstSave={isFirstSave}
      isCommitting={isCommitting}
      isRewinding={false}
    />
  );
  const view = render(panel());
  return { onCommit, onBranchAndCommit, onDiscardFile, unmount: view.unmount, rerender: (next?: { currentBranch?: string; repoPath?: string; isCommitting?: boolean }) => {
    if (next?.currentBranch !== undefined) currentBranch = next.currentBranch;
    if (next?.repoPath !== undefined) repoPath = next.repoPath;
    if (next?.isCommitting !== undefined) isCommitting = next.isCommitting;
    view.rerender(panel());
  } };
}

async function enterMessageAndSave(): Promise<void> {
  fireEvent.change(screen.getByPlaceholderText('Describe changes...'), {
    target: { value: 'Update valve timing' },
  });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save Changes' })); });
}

describe('SidebarCommitPanel save workflow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    repoStore.projectDefaultBranch = { identity: 'known', effectiveBranch: 'main' };
    repoStore.refreshProjectDefaultBranch.mockImplementation(async () => repoStore.projectDefaultBranch);
    integrationStore.current = {
      enabled: true,
      isBusy: false,
      isSaveBlocked: false,
      refresh: vi.fn().mockResolvedValue(undefined),
    };
  });

  it.each([
    { status: 'modified', action: 'Discard changes', warning: 'discard unsaved changes to' },
    { status: 'untracked', action: 'Delete file', warning: 'permanently delete' },
  ] as const)('requires confirmation for a $status file', async ({ status, action, warning }) => {
    const path = 'line/Controller.ACD';
    const { onDiscardFile } = renderPanel({ changedFiles: [{ path, name: 'Controller.ACD', status }] });
    const discard = screen.getByRole('button', { name: `Discard changes: ${path}` });
    fireEvent.click(discard);
    const dialog = screen.getByRole('alertdialog', { name: `${action}?` });
    expect(dialog).toHaveAccessibleDescription(`This will ${warning} ${path}. This cannot be undone.`);
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    await waitFor(() => expect(cancel).toHaveFocus());
    fireEvent.click(cancel);
    expect(screen.queryByRole('alertdialog')).toBeNull();

    fireEvent.click(discard);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onDiscardFile).not.toHaveBeenCalled();

    fireEvent.click(discard);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: action })); });
    expect(onDiscardFile).toHaveBeenCalledExactlyOnceWith(path);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it.each(['added', 'renamed'] as const)('warns about possible deletion for a file marked %s', async (status) => {
    const path = 'line/Controller  1.ACD';
    renderPanel({ changedFiles: [{ path, name: 'Controller  1.ACD', status }] });
    fireEvent.click(screen.getByRole('button', { name: /Discard changes:/ }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveAccessibleDescription(/If Git doesn’t track this file, IOFabrik will permanently delete it/);
    expect(dialog.textContent).toContain(path);
  });

  it('blocks repeat requests while discarding and restores focus after a failure', async () => {
    const { onDiscardFile } = renderPanel();
    let finish!: (success: boolean) => void;
    onDiscardFile.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const trigger = screen.getByRole('button', { name: 'Discard changes: logic/valve.L5X' });
    trigger.focus();
    fireEvent.click(trigger);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus());
    const confirm = screen.getByRole('button', { name: 'Discard changes' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(confirm).toBeDisabled();
    expect(screen.getByRole('alertdialog')).toHaveFocus();
    expect(onDiscardFile).toHaveBeenCalledTimes(1);
    await act(async () => { finish(false); });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it.each([{ repoPath: '/another-project' }, { currentBranch: 'other' }])('dismisses the discard prompt on switching to %o', async (next) => {
    const { onDiscardFile, rerender } = renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes: logic/valve.L5X' }));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    await act(async () => { rerender(next); });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onDiscardFile).not.toHaveBeenCalled();
  });

  it('restores a description after Merge only on the same project and branch, until saved', async () => {
    const onOpenMerge = vi.fn();
    const home = renderPanel({ onOpenMerge });
    const description = () => screen.getByLabelText('Describe changes');
    fireEvent.change(description(), { target: { value: 'Adjust feed timing' } });
    fireEvent.click(screen.getByRole('button', { name: 'Merge into another branch' }));
    expect(onOpenMerge).toHaveBeenCalledOnce();
    home.unmount();
    const other = renderPanel({ repoPath: '/other' });
    expect(description()).toHaveValue('');
    other.rerender({ repoPath: '/repo', currentBranch: 'other-branch' });
    expect(description()).toHaveValue('');
    other.rerender({ currentBranch: 'feature/valve' });
    expect(description()).toHaveValue('Adjust feed timing');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save Changes' })); });
    expect(other.onCommit).toHaveBeenCalledWith('Adjust feed timing', false, ['logic/valve.L5X']);
    other.unmount();
    await act(async () => { renderPanel(); });
    expect(description()).toHaveValue('');
  });

  it('saves without triggering an Update or opening a review', async () => {
    const { onCommit } = renderPanel();

    await enterMessageAndSave();

    expect(onCommit).toHaveBeenCalledWith('Update valve timing', false, ['logic/valve.L5X']);
    expect(screen.queryByRole('checkbox', { name: 'Check for conflicts' })).not.toBeInTheDocument();
    expect(integrationStore.current.refresh).toHaveBeenCalledTimes(1);
  });

  it('has no conflict-check option on the main branch', async () => {
    await act(async () => { renderPanel({ currentBranch: 'main' }); });

    expect(screen.queryByRole('checkbox', { name: 'Check for conflicts' })).not.toBeInTheDocument();
  });

  it('disables save controls while Sync needs attention', async () => {
    integrationStore.current = {
      ...integrationStore.current,
      isSaveBlocked: true,
    };
    await act(async () => { renderPanel(); });

    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
  });

  it('disables save controls while a Sync review action is running', async () => {
    integrationStore.current = {
      ...integrationStore.current,
      isBusy: true,
    };
    await act(async () => { renderPanel(); });

    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
  });

  it('offers default Save choices with the exact custom branch name', async () => {
    repoStore.projectDefaultBranch = { identity: 'known', effectiveBranch: 'Release/2026' };
    repoStore.refreshProjectDefaultBranch.mockImplementation(async () => repoStore.projectDefaultBranch);
    const { onCommit, onBranchAndCommit } = renderPanel({ currentBranch: 'Release/2026' });
    await enterMessageAndSave();
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Save on the default branch?');
    expect(screen.getByRole('radio', { name: /Save on Release\/2026/ })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Check for conflicts' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: /Save on Release\/2026/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(onCommit).toHaveBeenCalledExactlyOnceWith('Update valve timing', false, ['logic/valve.L5X']));
    expect(onBranchAndCommit).not.toHaveBeenCalled();
  });

  it('saves the initialized branch first without entering a branch creation loop', async () => {
    const { onCommit, onBranchAndCommit } = renderPanel({ currentBranch: 'main', isFirstSave: true });
    await enterMessageAndSave();
    expect(onCommit).toHaveBeenCalledExactlyOnceWith('Update valve timing', false, ['logic/valve.L5X']);
    expect(onBranchAndCommit).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it.each(['main', 'master', 'release/2026'])('treats nondefault %s as ordinary work, preserving case', async (currentBranch) => {
    repoStore.projectDefaultBranch = { identity: 'known', effectiveBranch: 'Release/2026' };
    repoStore.refreshProjectDefaultBranch.mockImplementation(async () => repoStore.projectDefaultBranch);
    const { onCommit } = renderPanel({ currentBranch });
    expect(screen.queryByRole('checkbox', { name: 'Check for conflicts' })).not.toBeInTheDocument();
    await enterMessageAndSave();
    expect(onCommit).toHaveBeenCalledExactlyOnceWith('Update valve timing', false, ['logic/valve.L5X']);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('keeps the message and performs no Save when unknown-default choices are cancelled', async () => {
    repoStore.projectDefaultBranch = { identity: 'unknown', effectiveBranch: '' };
    const { onCommit, onBranchAndCommit } = renderPanel();
    await enterMessageAndSave();
    expect(screen.getByRole('radio', { name: /Save here/ })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Save on a new work branch/ })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /Remember/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCommit).not.toHaveBeenCalled();
    expect(onBranchAndCommit).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText('Describe changes...')).toHaveValue('Update valve timing');
  });

  it('preserves an unknown-default choice through tracking cancellation and saves once after retry', async () => {
    repoStore.projectDefaultBranch = { identity: 'unknown', effectiveBranch: '' };
    const { onCommit } = renderPanel({ changedFiles: [{ path: 'Controller.ACD', name: 'Controller.ACD', status: 'untracked' }] });
    await enterMessageAndSave();
    fireEvent.click(screen.getByRole('radio', { name: /Save here/ }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm' })); });
    expect(screen.getByRole('button', { name: 'Remember & Save' })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onCommit).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText('Describe changes...')).toHaveValue('Update valve timing');
    expect(screen.getByRole('radio', { name: /Save here/ })).toBeChecked();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm' })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remember & Save' })); });
    expect(onCommit).toHaveBeenCalledExactlyOnceWith('Update valve timing', false, ['Controller.ACD', '.gitattributes']);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('performs one unknown-default Save and asks again on the next Save', async () => {
    repoStore.projectDefaultBranch = { identity: 'unknown', effectiveBranch: '' };
    let finish!: (value: boolean) => void;
    const onCommit = vi.fn().mockImplementationOnce(() => new Promise<boolean>(resolve => { finish = resolve; })).mockResolvedValue(true);
    renderPanel({ onCommit });
    await enterMessageAndSave();
    fireEvent.click(screen.getByRole('radio', { name: /Save here/ }));
    const confirm = screen.getByRole('button', { name: 'Confirm' });
    await act(async () => { fireEvent.click(confirm); fireEvent.click(confirm); });
    expect(onCommit).toHaveBeenCalledTimes(1);
    await act(async () => { finish(true); });
    await enterMessageAndSave();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(onCommit).toHaveBeenCalledTimes(1);
  });
  it('remembers the choice when Save removes the panel before completing', async () => {
    let finishSave!: (success: boolean) => void;
    const onCommit = vi.fn(() => new Promise<boolean>(resolve => { finishSave = resolve; }));
    const panel = renderPanel({ currentBranch: 'main', repoPath: '/remember-unmounted', onCommit });
    await enterMessageAndSave();
    fireEvent.click(screen.getByRole('radio', { name: /Save on main/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Remember my choice for this session' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm' })); });
    expect(onCommit).toHaveBeenCalledTimes(1);
    panel.unmount();
    await act(async () => { finishSave(true); });

    const next = renderPanel({ currentBranch: 'main', repoPath: '/remember-unmounted' });
    await enterMessageAndSave();
    expect(next.onCommit).toHaveBeenCalledExactlyOnceWith('Update valve timing', false, ['logic/valve.L5X']);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('remembers a successful choice only for the same project and effective default', async () => {
    const first = renderPanel({ currentBranch: 'main', repoPath: '/remember-first' });
    await enterMessageAndSave();
    fireEvent.click(screen.getByRole('radio', { name: /Save on main/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Remember my choice for this session' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm' })); });
    expect(first.onCommit).toHaveBeenCalledTimes(1);
    first.unmount();

    const same = renderPanel({ currentBranch: 'main', repoPath: '/remember-first' });
    await enterMessageAndSave();
    expect(same.onCommit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    same.unmount();

    const other = renderPanel({ currentBranch: 'main', repoPath: '/remember-second' });
    await enterMessageAndSave();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(other.onCommit).not.toHaveBeenCalled();
    other.unmount();

    repoStore.projectDefaultBranch = { identity: 'known', effectiveBranch: 'release/2026' };
    repoStore.refreshProjectDefaultBranch.mockImplementation(async () => repoStore.projectDefaultBranch);
    const changed = renderPanel({ currentBranch: 'release/2026', repoPath: '/remember-first' });
    await enterMessageAndSave();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(changed.onCommit).not.toHaveBeenCalled();
  });

  it('retains the remembered choice while a reopened project loads its default', async () => {
    const first = renderPanel({ currentBranch: 'main', repoPath: '/remember-loading' });
    await enterMessageAndSave();
    fireEvent.click(screen.getByRole('radio', { name: /Save on main/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Remember my choice for this session' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm' })); });
    first.unmount();

    // The status response can populate Explorer before default discovery ends.
    repoStore.projectDefaultBranch = null;
    const reopened = renderPanel({ currentBranch: 'main', repoPath: '/remember-loading' });
    repoStore.projectDefaultBranch = { identity: 'known', effectiveBranch: 'main' };
    reopened.rerender();
    await enterMessageAndSave();
    expect(reopened.onCommit).toHaveBeenCalledExactlyOnceWith('Update valve timing', false, ['logic/valve.L5X']);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
  it('uses the refreshed project author for Branch and save without losing the message', async () => {
    const { rerender, onBranchAndCommit } = renderPanel({ currentBranch: 'main', repoPath: '/plant' });
    const message = screen.getByPlaceholderText('Describe changes...');
    fireEvent.change(message, { target: { value: 'Adjust timer' } });
    vi.mocked(GetUserProfile).mockResolvedValueOnce({ name: 'Local', email: 'local@example.org' });
    repoStore.gitIdentityRevision++;
    await act(async () => rerender());
    expect(GetUserProfile).toHaveBeenLastCalledWith('/plant');
    expect(message).toHaveValue('Adjust timer');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save Changes' })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm' })); });
    expect(onBranchAndCommit).toHaveBeenCalledWith(expect.stringMatching(/^@local-/), 'Adjust timer', ['logic/valve.L5X']);
  });

  it.each([false, true])('can save on a new work branch with unknown default, first Save: %s', async (isFirstSave) => {
    repoStore.projectDefaultBranch = { identity: 'unknown', effectiveBranch: '' };
    const { onCommit, onBranchAndCommit } = renderPanel({ currentBranch: 'Imported', isFirstSave });
    await enterMessageAndSave();
    fireEvent.click(screen.getByRole('radio', { name: /Save on a new work branch/ }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm' })); });
    expect(onBranchAndCommit).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^@engineer-/), 'Update valve timing', ['logic/valve.L5X']);
    expect(onCommit).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await enterMessageAndSave();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });

  it('does not reuse a known-default remembered choice after the default is cleared', async () => {
    const { onCommit, rerender } = renderPanel({ currentBranch: 'main', repoPath: '/remember-then-clear' });
    await enterMessageAndSave();
    fireEvent.click(screen.getByRole('radio', { name: /^Save on main/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Remember my choice for this session' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm' })); });
    repoStore.projectDefaultBranch = { identity: 'unknown', effectiveBranch: '' };
    rerender();
    await enterMessageAndSave();
    expect(screen.getByRole('heading', { name: 'Where do you want to save?' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /Remember/ })).not.toBeInTheDocument();
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it('keeps an unknown-default choice explicit if GitHub identity arrives before confirmation', async () => {
    repoStore.projectDefaultBranch = { identity: 'unknown', effectiveBranch: '' };
    const { onCommit, rerender } = renderPanel({ currentBranch: 'Release', repoPath: '/takeover' });
    await enterMessageAndSave();
    fireEvent.click(screen.getByRole('radio', { name: /Save here/ }));
    repoStore.projectDefaultBranch = { identity: 'known', effectiveBranch: 'Release' };
    rerender();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm' })); });
    expect(onCommit).toHaveBeenCalledTimes(1);
    await enterMessageAndSave();
    expect(screen.getByRole('heading', { name: 'Save on the default branch?' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Remember/ })).not.toBeChecked();
  });

  it('preserves the message and choice when unknown-default Save fails', async () => {
    repoStore.projectDefaultBranch = { identity: 'unknown', effectiveBranch: '' };
    const onCommit = vi.fn().mockResolvedValue(false);
    renderPanel({ onCommit });
    await enterMessageAndSave();
    fireEvent.click(screen.getByRole('radio', { name: /Save here/ }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm' })); });
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Describe changes...')).toHaveValue('Update valve timing');
    expect(screen.getByRole('radio', { name: /Save here/ })).toBeChecked();
  });

  it('does not let a delayed classification save on a newly selected branch', async () => {
    let finish!: (value: { identity: string; effectiveBranch: string }) => void;
    repoStore.refreshProjectDefaultBranch.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const { onCommit, onBranchAndCommit, rerender } = renderPanel();
    await enterMessageAndSave();
    rerender({ currentBranch: 'other-work' });
    await act(async () => { finish({ identity: 'known', effectiveBranch: 'main' }); });
    expect(onCommit).not.toHaveBeenCalled();
    expect(onBranchAndCommit).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('offers choices when default lookup fails instead of blocking Save', async () => {
    repoStore.projectDefaultBranch = null;
    repoStore.refreshProjectDefaultBranch.mockResolvedValue(null);
    const { onCommit } = renderPanel();
    await enterMessageAndSave();
    fireEvent.click(screen.getByRole('radio', { name: /Save here/ }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm' })); });
    expect(onCommit).toHaveBeenCalledExactlyOnceWith('Update valve timing', false, ['logic/valve.L5X']);
  });

});

 describe('file selection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    layoutStore.showChangeRequestPreviewFiles = false;
    repoStore.refreshProjectDefaultBranch.mockImplementation(async () => repoStore.projectDefaultBranch);
    repoStore.projectDefaultBranch = { identity: 'known', effectiveBranch: 'main' };
    integrationStore.current.isBusy = false;
    integrationStore.current.isSaveBlocked = false;
  });
  const files: FileStatus[] = [
    { path: 'one.txt', name: 'one.txt', status: 'modified' },
    { path: 'two.txt', name: 'two.txt', status: 'added' },
  ];
  it('shows the current operation while Save is running', async () => {
    repoStore.operationLabel = 'Saving changes…';
    await act(async () => { renderPanel({ isCommitting: true }); });
    expect(screen.getByRole('status')).toHaveTextContent(repoStore.operationLabel);
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
    repoStore.operationLabel = null;
  });
  it('uncovers save progress after the Save location has been chosen', async () => {
    const { rerender } = renderPanel({ currentBranch: 'main', repoPath: '/generation-progress' });
    await enterMessageAndSave();
    expect(screen.getByRole('heading', { name: 'Save on the default branch?' })).toBeInTheDocument();
    repoStore.operationLabel = 'Saving changes…';
    rerender({ isCommitting: true });
    expect(screen.queryByRole('heading', { name: 'Save on the default branch?' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(repoStore.operationLabel);
    repoStore.operationLabel = null;
  });
  it('selects all by default, saves only selected files, and disables an empty save', async () => {
    const { onCommit } = renderPanel({ changedFiles: files });
    const one = screen.getByRole('checkbox', { name: 'Include one.txt in Save' });
    const two = screen.getByRole('checkbox', { name: 'Include two.txt in Save' });
    expect(one).toBeChecked();
    expect(two).toBeChecked();
    fireEvent.click(two);
    await enterMessageAndSave();
    expect(onCommit).toHaveBeenCalledWith('Update valve timing', false, ['one.txt']);
    fireEvent.change(screen.getByPlaceholderText('Describe changes...'), { target: { value: 'Next save' } });
    fireEvent.click(one);
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
  });
  it('passes the same selection to Branch and save', async () => {
    const { onBranchAndCommit, onCommit } = renderPanel({ currentBranch: 'main', repoPath: '/selection-branch', changedFiles: files });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Include two.txt in Save' }));
    await enterMessageAndSave();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(onBranchAndCommit).toHaveBeenCalledWith(expect.any(String), 'Update valve timing', ['one.txt']));
    expect(onCommit).not.toHaveBeenCalled();
  });
  it.each(['save-here', 'branch-and-save'])('preserves the selection for unknown-default %s', async (choice) => {
    repoStore.projectDefaultBranch = { identity: 'unknown', effectiveBranch: '' };
    const { onCommit, onBranchAndCommit } = renderPanel({ changedFiles: files });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Include two.txt in Save' }));
    await enterMessageAndSave();
    fireEvent.click(screen.getByRole('radio', { name: choice === 'save-here' ? /Save here/ : /Save on a new work branch/ }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm' })); });
    if (choice === 'save-here') {
      expect(onCommit).toHaveBeenCalledExactlyOnceWith('Update valve timing', false, ['one.txt']);
      expect(onBranchAndCommit).not.toHaveBeenCalled();
    } else {
      expect(onBranchAndCommit).toHaveBeenCalledExactlyOnceWith(expect.any(String), 'Update valve timing', ['one.txt']);
      expect(onCommit).not.toHaveBeenCalled();
    }
  });
  it.each([
    'Controller.ACD',
    'Controller.preview/manifest.json',
    'Controller.preview/RSLogix5000Content/old.xml',
  ])('saves %s independently and preserves unrelated selections', async (selectedPath) => {
    layoutStore.showChangeRequestPreviewFiles = true;
    const projectFiles: FileStatus[] = [
      { path: 'Controller.ACD', name: 'Controller.ACD', status: 'modified' },
      { path: 'Controller.preview/manifest.json', name: 'manifest.json', status: 'modified' },
      { path: 'Controller.preview/RSLogix5000Content/old.xml', name: 'old.xml', status: 'deleted' },
    ];
    const { onCommit } = renderPanel({ changedFiles: [...projectFiles, files[0], files[1]] });
    fireEvent.click(screen.getByRole('button', { name: 'ACD preview changes (2) for Controller.ACD' }));
    expect(screen.getAllByRole('checkbox', { name: /Include .* in Save/ })).toHaveLength(5);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Include two.txt in Save' }));
    for (const file of projectFiles) {
      if (file.path !== selectedPath) {
        fireEvent.click(screen.getByRole('checkbox', { name: `Include ${file.path} in Save` }));
      }
    }
    await enterMessageAndSave();
    expect(onCommit).toHaveBeenLastCalledWith('Update valve timing', false, [selectedPath, 'one.txt']);
    fireEvent.click(screen.getByRole('checkbox', { name: `Include ${selectedPath} in Save` }));
    await enterMessageAndSave();
    expect(onCommit).toHaveBeenLastCalledWith('Update valve timing', false, ['one.txt']);
  });

 });
