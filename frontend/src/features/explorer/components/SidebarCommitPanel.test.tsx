import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { layoutStore, integrationStore, repoStore } = vi.hoisted(() => ({
  repoStore: {
    projectDefaultBranch: { identity: 'known', effectiveBranch: 'main' } as { identity: string; effectiveBranch: string } | null,
    refreshProjectDefaultBranch: vi.fn(),
    operationLabel: null as string | null,
  },
  layoutStore: {
    openExplorerTab: vi.fn(),
    openExplorerMergeModal: vi.fn(),
  },
  integrationStore: {
    current: {
      enabled: true,
      isBusy: false,
      isSaveBlocked: false,
      startUpdate: vi.fn(),
      refresh: vi.fn(),
    },
  },
}));

vi.mock('../../../context', () => ({
  useLayout: () => layoutStore,
  useRepo: () => ({ ghAuthStatus: null, ...repoStore }),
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
import type { FileStatus } from '../../../context';

function renderPanel({
  currentBranch = 'feature/valve',
  onCommit = vi.fn().mockResolvedValue(true),
  onBranchAndCommit = vi.fn().mockResolvedValue(true),
  repoPath = '/repo',
  isFirstSave = false,
  isCommitting = false,
  changedFiles = [{ path: 'logic/valve.L5X', name: 'valve.L5X', status: 'modified' }],
}: {
  currentBranch?: string;
  onCommit?: (message: string, force?: boolean, paths?: string[]) => Promise<boolean>;
  onBranchAndCommit?: (branch: string, message: string, paths?: string[]) => Promise<boolean>;
  repoPath?: string;
  isFirstSave?: boolean;
  isCommitting?: boolean;
  changedFiles?: FileStatus[];
} = {}) {
  const panel = () => (
    <SidebarCommitPanel
      changedFiles={changedFiles}
      onCommit={onCommit}
      onBranchAndCommit={onBranchAndCommit}
      onRewind={vi.fn().mockResolvedValue(true)}
      onDiscardFile={vi.fn().mockResolvedValue(true)}
      currentBranch={currentBranch}
      repoPath={repoPath}
      isFirstSave={isFirstSave}
      isCommitting={isCommitting}
      isRewinding={false}
    />
  );
  const view = render(panel());
  return { onCommit, onBranchAndCommit, unmount: view.unmount, rerender: (next?: { currentBranch?: string; repoPath?: string; isCommitting?: boolean }) => {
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

describe('SidebarCommitPanel conflict check option', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    repoStore.projectDefaultBranch = { identity: 'known', effectiveBranch: 'main' };
    repoStore.refreshProjectDefaultBranch.mockImplementation(async () => repoStore.projectDefaultBranch);
    integrationStore.current = {
      enabled: true,
      isBusy: false,
      isSaveBlocked: false,
      startUpdate: vi.fn().mockResolvedValue({ state: 'updated' }),
      refresh: vi.fn().mockResolvedValue(undefined),
    };
  });

  it('saves normally when the option is unchecked', async () => {
    const { onCommit } = renderPanel();

    await enterMessageAndSave();

    expect(onCommit).toHaveBeenCalledWith('Update valve timing', false, ['logic/valve.L5X']);
    expect(integrationStore.current.startUpdate).not.toHaveBeenCalled();
    expect(integrationStore.current.refresh).toHaveBeenCalledTimes(1);
  });

  it('starts one update after a checked successful save and opens conflict review', async () => {
    integrationStore.current.startUpdate.mockResolvedValue({ state: 'needs-decisions' });
    const { onCommit } = renderPanel();
    const checkbox = screen.getByRole('checkbox', { name: 'Check for conflicts' });
    fireEvent.click(checkbox);

    await enterMessageAndSave();

    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(integrationStore.current.startUpdate).toHaveBeenCalledTimes(1);
    expect(layoutStore.openExplorerMergeModal).toHaveBeenCalledTimes(1);
    expect(checkbox).not.toBeChecked();
  });

  it('does not start an update after a failed save and resets the option', async () => {
    const onCommit = vi.fn().mockResolvedValue(false);
    renderPanel({ onCommit });
    const checkbox = screen.getByRole('checkbox', { name: 'Check for conflicts' });
    fireEvent.click(checkbox);

    await enterMessageAndSave();

    expect(integrationStore.current.startUpdate).not.toHaveBeenCalled();
    expect(checkbox).not.toBeChecked();
  });

  it('hides the option on a main branch', () => {
    renderPanel({ currentBranch: 'main' });

    expect(screen.queryByRole('checkbox', { name: 'Check for conflicts' })).not.toBeInTheDocument();
  });

  it('disables save controls while an update needs attention', () => {
    integrationStore.current = {
      ...integrationStore.current,
      isSaveBlocked: true,
    };
    renderPanel();

    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Check for conflicts' })).toBeDisabled();
  });

  it('disables save controls before the first update event arrives', () => {
    integrationStore.current = {
      ...integrationStore.current,
      isBusy: true,
    };
    renderPanel();

    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Check for conflicts' })).toBeDisabled();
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
    expect(screen.getByRole('checkbox', { name: 'Check for conflicts' })).toBeInTheDocument();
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

  it('starts the requested conflict check after Save removes the commit panel', async () => {
    let finishSave!: (success: boolean) => void;
    const onCommit = vi.fn(() => new Promise<boolean>(resolve => { finishSave = resolve; }));
    integrationStore.current.startUpdate.mockResolvedValue({ state: 'needs-decisions' });
    const panel = renderPanel({ onCommit });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Check for conflicts' }));
    await enterMessageAndSave();
    expect(onCommit).toHaveBeenCalledTimes(1);

    // Status becomes clean before the remaining Save refreshes finish.
    panel.unmount();
    await act(async () => { finishSave(true); });
    expect(integrationStore.current.startUpdate).toHaveBeenCalledTimes(1);
    expect(layoutStore.openExplorerMergeModal).toHaveBeenCalledTimes(1);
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
    repoStore.refreshProjectDefaultBranch.mockImplementation(async () => repoStore.projectDefaultBranch);
    repoStore.projectDefaultBranch = { identity: 'known', effectiveBranch: 'main' };
    integrationStore.current.isBusy = false;
    integrationStore.current.isSaveBlocked = false;
  });
  const files: FileStatus[] = [
    { path: 'one.txt', name: 'one.txt', status: 'modified' },
    { path: 'two.txt', name: 'two.txt', status: 'added' },
  ];
  it('shows the current generation stage while Save is running', () => {
    repoStore.operationLabel = 'Exporting the copied project with Logix Designer…';
    renderPanel({ isCommitting: true });
    expect(screen.getByRole('status')).toHaveTextContent(repoStore.operationLabel);
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
    repoStore.operationLabel = null;
  });
  it('uncovers generation progress after the Save location has been chosen', async () => {
    const { rerender } = renderPanel({ currentBranch: 'main', repoPath: '/generation-progress' });
    await enterMessageAndSave();
    expect(screen.getByRole('heading', { name: 'Save on the default branch?' })).toBeInTheDocument();
    repoStore.operationLabel = 'Exporting the copied project with Logix Designer…';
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
  it('selects every changed project member through one checkbox', async () => {
    const group: FileStatus[] = [
      { path: 'Controller.ACD', name: 'Controller.ACD', status: 'modified', saveGroup: 'Controller.ACD' },
      { path: 'Controller.preview/manifest.json', name: 'manifest.json', status: 'modified', saveGroup: 'Controller.ACD' },
      { path: 'Controller.preview/RSLogix5000Content/old.xml', name: 'old.xml', status: 'deleted', saveGroup: 'Controller.ACD' },
    ];
    const { onCommit } = renderPanel({ changedFiles: [...group, files[0]] });
    expect(screen.getAllByRole('checkbox', { name: /Include .* in Save/ })).toHaveLength(2);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Include Controller.ACD project in Save' }));
    await enterMessageAndSave();
    expect(onCommit).toHaveBeenLastCalledWith('Update valve timing', false, ['one.txt']);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Include Controller.ACD project in Save' }));
    await enterMessageAndSave();
    expect(onCommit).toHaveBeenLastCalledWith('Update valve timing', false, [...group.map(file => file.path), 'one.txt']);
  });

 });
