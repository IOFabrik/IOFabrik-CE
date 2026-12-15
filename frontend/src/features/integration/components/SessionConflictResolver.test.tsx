import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IntegrationSessionSnapshot } from '../../../../bindings/iofabrik/services/models';
import SessionConflictResolver from './SessionConflictResolver';

const api = vi.hoisted(() => ({
  GetSessionReview: vi.fn(), SaveSessionChoice: vi.fn(), CaptureFileComparison: vi.fn(),
  finishRecovery: vi.fn(), cancelSync: vi.fn(), closeReview: vi.fn(),
}));

vi.mock('../../../../bindings/iofabrik/services/integrationsessionservice', () => api);
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => api);
vi.mock('../context/IntegrationSessionContext', () => ({ useIntegrationSession: () => api }));
vi.mock('../../../context', () => ({
  useRepo: () => ({ repoPath: '/project' }),
  useLayout: () => ({ sidebarCollapsed: false, setSidebarCollapsed: vi.fn() }),
}));
vi.mock('../../../viewers/components/shared/DiffRenderer', () => ({
  DiffRenderer: ({ fileDiff, displayMode, onRawOpened }: {
    fileDiff?: { rawDiff: string }; displayMode?: string; onRawOpened?: () => void;
  }) => displayMode === 'raw' ? <button onClick={onRawOpened}>Read raw</button> : <p>{fileDiff?.rawDiff}</p>,
}));

const side = (ref: string) => ({ state: 'present', ref, fingerprint: ref });
const shared = { path: 'a.txt', conflicted: true, base: side('base'), current: side('one'), incoming: side('two') };
const review = { revision: 'stamp', selectedPath: 'a.txt', files: [shared, { ...shared, conflicted: false, path: 'clean.txt' }] };

function display(kind = 'default-sync') {
  const session = new IntegrationSessionSnapshot({ sessionId: 'abc', updateKind: kind, state: 'needs-decisions',
    sourceBranch: 'work', targetBranch: 'release', upstream: 'company/release', shareDestination: 'publish/team' });
  render(<SessionConflictResolver session={session} renderShell={(sidebar, main) => <>{sidebar}{main}</>} />);
}

describe('Session file review', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.GetSessionReview.mockResolvedValue(review);
    api.SaveSessionChoice.mockResolvedValue({ success: true });
    api.CaptureFileComparison.mockImplementation((_repo, request) => ({
      cancelOn: () => Promise.resolve({ fileDiff: { rawDiff: request.oldRef + ' to ' + request.newRef } }),
    }));
    api.finishRecovery.mockResolvedValue({ success: true, message: 'Saved' });
    api.cancelSync.mockResolvedValue({ success: true, message: 'Restored' });
  });

  it('uses the same base twice and persists reversible choices before an explicit local save', async () => {
    display();
    expect(await screen.findByText('base to one')).toBeInTheDocument();
    expect(screen.getByText('base to two')).toBeInTheDocument();
    expect(screen.getByText('Changes from company/release')).toBeInTheDocument();
    const save = screen.getByRole('button', { name: 'Sync' });
    expect(save).toBeDisabled();
    fireEvent.click(screen.getAllByRole('checkbox')[1]);
    await waitFor(() => expect(save).toBeEnabled());
    expect(api.SaveSessionChoice).toHaveBeenCalledWith('abc', 'stamp', 'a.txt', 'incoming', '');
    expect(api.finishRecovery).not.toHaveBeenCalled();
    fireEvent.click((await screen.findAllByRole('checkbox'))[1]);
    await waitFor(() => expect(api.SaveSessionChoice).toHaveBeenLastCalledWith('abc', 'stamp', 'a.txt', '', 'incoming'));
    await waitFor(() => expect(save).toBeDisabled());
    fireEvent.click((await screen.findAllByRole('checkbox'))[0]);
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    expect(api.finishRecovery).toHaveBeenCalledExactlyOnceWith('current');
  });

  it('restores a choice and selected clean file, and confirms cancellation', async () => {
    api.GetSessionReview.mockResolvedValue({ ...review, selectedPath: 'clean.txt', files: [{ ...shared, choice: 'current' }, review.files[1]] });
    display('merge-recovery');
    await screen.findByText('base to two');
    expect(screen.getByText(/Showing incoming changes from company\/release/)).toHaveTextContent(
      'Finish merge keeps the version already prepared for this file.',
    );
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Finish merge' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel merge' }));
    expect(api.cancelSync).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel merge' }));
    expect(api.cancelSync).toHaveBeenCalledWith('restore');
    expect(api.finishRecovery).not.toHaveBeenCalled();
  });

  it('identifies differing executable permissions even for identical content', async () => {
    api.GetSessionReview.mockResolvedValue({ ...review, files: [{ ...shared,
      current: { ...shared.current, mode: '100644' }, incoming: { ...shared.current, mode: '100755' },
    }] });
    display();
    expect(await screen.findByText('Changes from work · Regular file')).toBeInTheDocument();
    expect(screen.getByText('Changes from company/release · Executable file')).toBeInTheDocument();
  });

  it('requires a separate Raw review when refresh switches PLC files', async () => {
    const files = ['A.L5X', 'B.L5X'].map(path => ({ ...shared, path }));
    api.GetSessionReview.mockResolvedValue({ ...review, selectedPath: 'A.L5X', files });
    display();
    fireEvent.click(await screen.findByRole('button', { name: 'Raw' }));
    screen.getAllByRole('button', { name: 'Read raw' }).forEach(button => fireEvent.click(button));
    await waitFor(() => expect(screen.getAllByRole('checkbox')[0]).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Pretty' }));
    api.GetSessionReview.mockResolvedValue({ ...review, selectedPath: 'B.L5X', files });
    fireEvent.focus(window);
    await screen.findByRole('button', { name: /B.L5X/, current: true });
    const boxes = await screen.findAllByRole('checkbox');
    boxes.forEach(box => expect(box).toBeDisabled());
  });

  it('captures each side of a rename at its original path', async () => {
    const renamed = { ...shared, path: 'new.txt', base: { ...shared.base, path: 'old.txt' },
      current: { ...shared.current, path: 'new.txt' }, incoming: { ...shared.incoming, path: 'old.txt' } };
    api.GetSessionReview.mockResolvedValue({ ...review, selectedPath: 'new.txt', files: [renamed] });
    display();
    expect(await screen.findByText('old.txt → new.txt')).toBeInTheDocument();
    expect(screen.getByText('Modified old.txt')).toBeInTheDocument();
    expect(api.CaptureFileComparison.mock.calls.map(call => call[1])).toEqual([
      expect.objectContaining({ oldPath: 'old.txt', path: 'new.txt', status: 'renamed' }),
      expect.objectContaining({ oldPath: 'old.txt', path: 'old.txt', status: 'modified' }),
    ]);
  });

  it('allows discarding a stale isolated Sync without restoring project files', async () => {
    api.GetSessionReview.mockResolvedValue({ ...review, draft: true, error: 'Shared changes moved' });
    display();
    await screen.findByText('base to one');
    expect(screen.getByRole('button', { name: 'Sync' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Sync' }));
    const dialog = within(screen.getByRole('alertdialog'));
    api.GetSessionReview.mockResolvedValue({ ...review, draft: false });
    fireEvent.focus(window);
    await waitFor(() => expect(screen.queryByText('Shared changes moved')).not.toBeInTheDocument());
    expect(dialog.getByText(/Your project files and saved work will stay as they are/)).toBeInTheDocument();
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel Sync' }));
    expect(api.cancelSync).toHaveBeenCalledWith('draft');
    expect(api.finishRecovery).not.toHaveBeenCalled();
  });

  it('shows evidence but prevents writes after an external edit', async () => {
    api.GetSessionReview.mockResolvedValue({ ...review, error: 'Project changed' });
    display();
    await screen.findByText('base to one');
    expect(screen.getByRole('alert')).toHaveTextContent('Project changed');
    expect(screen.getAllByRole('checkbox').every(box => box.hasAttribute('disabled'))).toBe(true);
    expect(screen.getByRole('button', { name: 'Cancel Sync' })).toBeDisabled();
    fireEvent.click(screen.getByText('clean.txt'));
    await screen.findByText('base to two');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(api.SaveSessionChoice).not.toHaveBeenCalled();
  });
  it('offers only a metadata close when the original working copy was removed', async () => {
    api.GetSessionReview.mockResolvedValue({ files: [], ended: true, error: 'The original working copy was removed.' });
    display();
    expect(await screen.findByRole('alert')).toHaveTextContent('The original working copy was removed.');
    expect(screen.queryByRole('button', { name: 'Sync' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close ended review' }));
    expect(api.cancelSync).toHaveBeenCalledWith('ended');
    expect(api.CaptureFileComparison).not.toHaveBeenCalled();
  });

  it('can dismiss an ended merge without offering another abort or save', async () => {
    api.GetSessionReview.mockResolvedValue({ ...review, error: 'Project changed', ended: true });
    display();
    fireEvent.click(await screen.findByRole('button', { name: 'Close ended review' }));
    expect(api.cancelSync).toHaveBeenCalledWith('ended');
    expect(api.finishRecovery).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Cancel Sync' })).not.toBeInTheDocument();
  });
  it('keeps verified choices available for a binary L5X without a raw comparison', async () => {
    api.GetSessionReview.mockResolvedValue({ ...review, selectedPath: 'Pump.L5X', files: [{ ...shared, path: 'Pump.L5X' }] });
    api.CaptureFileComparison.mockImplementation(() => ({
      cancelOn: () => Promise.resolve({ fileDiff: { binary: true, hasError: false } }),
    }));
    display();
    const boxes = await screen.findAllByRole('checkbox');
    await waitFor(() => expect(boxes.every(box => !box.hasAttribute('disabled'))).toBe(true));
    expect(boxes).toHaveLength(2);
  });
});
