import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IntegrationSessionSnapshot } from '../../../../bindings/iofabrik/services/models';
import SessionConflictResolver from './SessionConflictResolver';

const api = vi.hoisted(() => ({
  GetSessionReview: vi.fn(), SaveSessionChoice: vi.fn(), CaptureFileComparison: vi.fn(), ReadChangeRequestMedia: vi.fn(),
  saveSyncReview: vi.fn(), cancelSync: vi.fn(), closeReview: vi.fn(), refresh: vi.fn(),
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
vi.mock('../../../viewers/components/text/CodeMirrorTextViewer', () => ({
  default: ({ content }: { content: string }) => <pre>{content}</pre>,
}));

const side = (ref: string) => ({ state: 'present', ref, fingerprint: ref, mode: '100644' });
const shared = { path: 'a.txt', conflicted: true, base: side('base'), current: side('one'), incoming: side('two') };
const clean = { ...shared, conflicted: false, path: 'clean.txt', merged: side('tree') };
const review = { revision: 'stamp', selectedPath: 'a.txt', files: [shared, clean] };

function display() {
  const session = new IntegrationSessionSnapshot({ sessionId: 'abc', updateKind: 'default-sync', state: 'needs-decisions',
    sourceBranch: 'release', targetBranch: 'release', upstream: 'company/release', shareDestination: 'company/release' });
  render(<SessionConflictResolver session={session} renderShell={(sidebar, main) => <>{sidebar}{main}</>} />);
}

describe('Session file review', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.GetSessionReview.mockResolvedValue(review);
    api.SaveSessionChoice.mockResolvedValue({ success: true });
    api.CaptureFileComparison.mockImplementation((_repo, request) => ({
      cancelOn: () => Promise.resolve({
        oldRevision: { state: 'present', path: request.oldPath, content: request.oldRef },
        newRevision: { state: 'present', path: request.path, content: request.newRef === 'tree' ? 'Local and shared edits' : request.newRef },
        fileDiff: { rawDiff: request.oldRef + ' to ' + request.newRef },
      }),
    }));
    api.saveSyncReview.mockResolvedValue({ success: true, message: 'Saved' });
    api.cancelSync.mockResolvedValue({ success: true, message: 'Restored' });
  });

  it('uses the same base twice and persists reversible choices before an explicit local save', async () => {
    display();
    expect(await screen.findByText('base to one')).toBeInTheDocument();
    expect(screen.getByText('base to two')).toBeInTheDocument();
    expect(screen.getByText('Changes from company/release')).toBeInTheDocument();
    expect(api.CaptureFileComparison.mock.calls.map(call => call[1])).toEqual([
      expect.objectContaining({ kind: 'local-merge', oldRef: 'base', newRef: 'one' }),
      expect.objectContaining({ kind: 'local-merge', oldRef: 'base', newRef: 'two' }),
    ]);
    expect(screen.queryByRole('button', { name: 'Merged Preview' })).not.toBeInTheDocument();
    const save = screen.getByRole('button', { name: 'Sync' });
    expect(save).toBeDisabled();
    fireEvent.click(screen.getAllByRole('checkbox')[1]);
    await waitFor(() => expect(save).toBeEnabled());
    expect(api.SaveSessionChoice).toHaveBeenCalledWith('abc', 'stamp', 'a.txt', 'incoming', '');
    expect(api.saveSyncReview).not.toHaveBeenCalled();
    fireEvent.click((await screen.findAllByRole('checkbox'))[1]);
    await waitFor(() => expect(api.SaveSessionChoice).toHaveBeenLastCalledWith('abc', 'stamp', 'a.txt', '', 'incoming'));
    await waitFor(() => expect(save).toBeDisabled());
    fireEvent.click((await screen.findAllByRole('checkbox'))[0]);
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    expect(api.saveSyncReview).toHaveBeenCalledExactlyOnceWith('current');
  });

  it('rechecks a lost choice reply and restores the saved decision without replaying it', async () => {
    api.SaveSessionChoice.mockImplementationOnce(async () => {
      api.GetSessionReview.mockResolvedValue({ ...review, files: [{ ...shared, choice: 'incoming' }, clean] });
      throw new Error('reply lost');
    });
    display();
    fireEvent.click((await screen.findAllByRole('checkbox'))[1]);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sync' })).toBeEnabled());
    expect((await screen.findAllByRole('checkbox'))[1]).toBeChecked();
    expect(api.GetSessionReview).toHaveBeenCalledTimes(2);
    expect(api.SaveSessionChoice).toHaveBeenCalledOnce();
    expect(api.saveSyncReview).not.toHaveBeenCalled();
  });

  it('blocks saving until an unconfirmed choice can be checked', async () => {
    display();
    await screen.findByText('base to one');
    api.SaveSessionChoice.mockRejectedValueOnce(new Error('reply lost'));
    api.GetSessionReview.mockRejectedValueOnce(new Error('read failed'));
    fireEvent.click(screen.getAllByRole('checkbox')[1]);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not confirm your choice');
    expect(screen.getByRole('button', { name: 'Sync' })).toBeDisabled();
    (await screen.findAllByRole('checkbox')).forEach(box => expect(box).toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: 'Refresh review' }));
    expect(api.refresh).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect((await screen.findAllByRole('checkbox'))[1]).toBeEnabled();
    expect(api.SaveSessionChoice).toHaveBeenCalledOnce();
  });

  it('restores the selected clean file, previews the prepared result and confirms cancellation', async () => {
    api.GetSessionReview.mockResolvedValue({ ...review, selectedPath: 'clean.txt', files: [{ ...shared, choice: 'current' }, review.files[1]] });
    display();
    await screen.findByText('one to tree');
    expect(api.CaptureFileComparison).toHaveBeenCalledExactlyOnceWith('/project',
      expect.objectContaining({ kind: 'local-merge', oldRef: 'one', newRef: 'tree', path: 'clean.txt' }));
    fireEvent.click(screen.getByRole('button', { name: 'Merged Preview' }));
    expect(await screen.findByText('Local and shared edits')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sync' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Sync' }));
    expect(api.cancelSync).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel Sync' }));
    expect(api.cancelSync).toHaveBeenCalledWith('restore');
    expect(api.saveSyncReview).not.toHaveBeenCalled();
  });

  it('only offers confirmed restoration after an interrupted fast-forward', async () => {
    api.GetSessionReview.mockResolvedValue({ files: [], restoreOnly: true });
    display();
    expect(await screen.findByText(/Sync stopped while updating files/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sync' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Sync' }));
    expect(api.cancelSync).not.toHaveBeenCalled();
    const dialog = within(screen.getByRole('alertdialog'));
    expect(dialog.getByText(/Restore release to its state/)).toBeInTheDocument();
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel Sync' }));
    expect(api.cancelSync).toHaveBeenCalledWith('restore');
    expect(api.saveSyncReview).not.toHaveBeenCalled();
  });

  it('identifies differing executable permissions even for identical content', async () => {
    api.GetSessionReview.mockResolvedValue({ ...review, files: [{ ...shared,
      current: { ...shared.current, mode: '100644' }, incoming: { ...shared.current, mode: '100755' },
    }] });
    display();
    const current = await screen.findByRole('region', { name: 'Changes from release' });
    const incoming = screen.getByRole('region', { name: 'Changes from company/release' });
    expect(within(current).getByText('Regular file')).toBeInTheDocument();
    expect(within(incoming).getByText('Executable file')).toBeInTheDocument();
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

  it('uses the captured media versions for an image and disables an unavailable side', async () => {
    const file = { ...shared, path: 'panel.png', incoming: { ...shared.incoming, state: 'unavailable' } };
    api.GetSessionReview.mockResolvedValue({ ...review, selectedPath: file.path, files: [file] });
    api.ReadChangeRequestMedia.mockResolvedValue({ success: true, mimeType: 'image/png', data: 'YQ==', size: 1 });
    display();
    const [current, incoming] = await screen.findAllByRole('checkbox');
    expect(api.ReadChangeRequestMedia.mock.calls).toEqual([
      ['/project', 'base', 'panel.png'], ['/project', 'one', 'panel.png'],
    ]);
    expect(api.CaptureFileComparison).not.toHaveBeenCalled();
    expect(current).toBeEnabled();
    expect(incoming).toBeDisabled();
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
    expect(api.cancelSync).toHaveBeenCalledWith('draft', '');
    expect(api.saveSyncReview).not.toHaveBeenCalled();
  });

  it('keeps the choices shown when the cancellation dialog opened across a refresh', async () => {
    api.GetSessionReview.mockResolvedValue({ ...review, draft: true, files: [{ ...shared, choice: 'current' }] });
    display();
    await screen.findByText('base to one');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Sync' }));
    api.GetSessionReview.mockResolvedValue({ ...review, draft: true, files: [{ ...shared, choice: 'incoming' }] });
    api.cancelSync.mockResolvedValue({ success: false, error: 'The file choices changed.' });
    fireEvent.focus(window);
    await waitFor(() => expect(screen.getAllByRole('checkbox', { hidden: true })[1]).toBeChecked());
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel Sync' }));
    expect(api.cancelSync).toHaveBeenCalledWith('draft', 'current');
    expect(await screen.findByText('The file choices changed.')).toBeInTheDocument();
    expect(screen.getAllByRole('checkbox')[1]).toBeChecked();
  });

  it('shows evidence but prevents writes after an external edit', async () => {
    api.GetSessionReview.mockResolvedValue({ ...review, error: 'Project changed' });
    display();
    await screen.findByText('base to one');
    expect(screen.getByRole('alert')).toHaveTextContent('Project changed');
    expect(screen.getAllByRole('checkbox').every(box => box.hasAttribute('disabled'))).toBe(true);
    expect(screen.getByRole('button', { name: 'Cancel Sync' })).toBeDisabled();
    fireEvent.click(screen.getByText('clean.txt'));
    await screen.findByText('one to tree');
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
    expect(api.saveSyncReview).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Cancel Sync' })).not.toBeInTheDocument();
  });
  it('keeps verified choices available for a binary L5X without a raw comparison', async () => {
    api.GetSessionReview.mockResolvedValue({ ...review, selectedPath: 'Pump.L5X', files: [{ ...shared, path: 'Pump.L5X' }] });
    api.CaptureFileComparison.mockImplementation(() => ({
      cancelOn: () => Promise.resolve({
        oldRevision: { state: 'present', binary: { success: false } },
        newRevision: { state: 'present', binary: { success: false } },
        fileDiff: { binary: true, hasError: false },
      }),
    }));
    display();
    const boxes = await screen.findAllByRole('checkbox');
    await waitFor(() => expect(boxes.every(box => !box.hasAttribute('disabled'))).toBe(true));
    expect(boxes).toHaveLength(2);
  });
});
