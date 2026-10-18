import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { layoutStore, integrationStore, repoStore } = vi.hoisted(() => ({
  repoStore: {
    projectDefaultBranch: { availability: 'ready', effectiveBranch: 'main' } as { availability: string; effectiveBranch: string } | null,
    ensureProjectDefaultBranch: vi.fn(),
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

vi.mock('./LFSAutoTrackModal', () => ({ default: () => null }));
vi.mock('../../../widgets/layout', () => ({ RewindConfirmModal: () => null }));

import SidebarCommitPanel from './SidebarCommitPanel';
import type { FileStatus } from '../../../context';

function renderPanel({
  currentBranch = 'feature/valve',
  onCommit = vi.fn().mockResolvedValue(true),
  onBranchAndCommit = vi.fn().mockResolvedValue(true),
  repoPath = '/repo',
  isFirstSave = false,
  changedFiles = [{ path: 'logic/valve.L5X', name: 'valve.L5X', status: 'modified' }],
}: {
  currentBranch?: string;
  onCommit?: (message: string, force?: boolean) => Promise<boolean>;
  onBranchAndCommit?: (branch: string, message: string) => Promise<boolean>;
  repoPath?: string;
  isFirstSave?: boolean;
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
      isCommitting={false}
      isRewinding={false}
    />
  );
  const view = render(panel());
  return { onCommit, onBranchAndCommit, unmount: view.unmount, rerender: () => view.rerender(panel()) };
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
    repoStore.projectDefaultBranch = { availability: 'ready', effectiveBranch: 'main' };
    repoStore.ensureProjectDefaultBranch.mockResolvedValue('main');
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
    repoStore.projectDefaultBranch = { availability: 'ready', effectiveBranch: 'Release/2026' };
    repoStore.ensureProjectDefaultBranch.mockResolvedValue('Release/2026');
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
    repoStore.projectDefaultBranch = { availability: 'ready', effectiveBranch: 'Release/2026' };
    repoStore.ensureProjectDefaultBranch.mockResolvedValue('Release/2026');
    const { onCommit } = renderPanel({ currentBranch });
    expect(screen.getByRole('checkbox', { name: 'Check for conflicts' })).toBeInTheDocument();
    await enterMessageAndSave();
    expect(onCommit).toHaveBeenCalledExactlyOnceWith('Update valve timing', false, ['logic/valve.L5X']);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('keeps the message and performs no Save when default selection is cancelled', async () => {
    repoStore.projectDefaultBranch = { availability: 'needs-selection', effectiveBranch: '' };
    repoStore.ensureProjectDefaultBranch.mockResolvedValue(null);
    const { onCommit, onBranchAndCommit } = renderPanel();
    await enterMessageAndSave();
    expect(onCommit).not.toHaveBeenCalled();
    expect(onBranchAndCommit).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText('Describe changes...')).toHaveValue('Update valve timing');
  });

  it('resumes only one Save after a pending selection and repeated clicks', async () => {
    let select!: (branch: string) => void;
    repoStore.ensureProjectDefaultBranch.mockReturnValue(new Promise<string>(resolve => { select = resolve; }));
    const { onCommit } = renderPanel();
    fireEvent.change(screen.getByPlaceholderText('Describe changes...'), { target: { value: 'Pending message' } });
    const save = screen.getByRole('button', { name: 'Save Changes' });
    fireEvent.click(save);
    fireEvent.click(save);
    expect(onCommit).not.toHaveBeenCalled();
    await act(async () => { select('trunk'); });
    await waitFor(() => expect(onCommit).toHaveBeenCalledExactlyOnceWith('Pending message', false, ['logic/valve.L5X']));
    expect(repoStore.ensureProjectDefaultBranch).toHaveBeenCalledTimes(2);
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

    repoStore.projectDefaultBranch = { availability: 'ready', effectiveBranch: 'release/2026' };
    repoStore.ensureProjectDefaultBranch.mockResolvedValue('release/2026');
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
    repoStore.projectDefaultBranch = { availability: 'ready', effectiveBranch: 'main' };
    reopened.rerender();
    await enterMessageAndSave();
    expect(reopened.onCommit).toHaveBeenCalledExactlyOnceWith('Update valve timing', false, ['logic/valve.L5X']);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});

 describe('file selection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    repoStore.ensureProjectDefaultBranch.mockResolvedValue('main');
    repoStore.projectDefaultBranch = { availability: 'ready', effectiveBranch: 'main' };
    integrationStore.current.isBusy = false;
    integrationStore.current.isSaveBlocked = false;
  });
  const files: FileStatus[] = [
    { path: 'one.txt', name: 'one.txt', status: 'modified' },
    { path: 'two.txt', name: 'two.txt', status: 'added' },
  ];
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
 });
