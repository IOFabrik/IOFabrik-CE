import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import LocalRecovery from './LocalRecovery';

const api = vi.hoisted(() => ({
  GetLocalRecovery: vi.fn(), ResolveRecoveryFile: vi.fn(), FinishLocalRecovery: vi.fn(), CancelLocalRecovery: vi.fn(),
  CaptureFileComparison: vi.fn(), refreshAll: vi.fn(), clearConflicts: vi.fn(), onClose: vi.fn(), sidebarCollapsed: false, setSidebarCollapsed: vi.fn(),
}));
vi.mock('../../../../bindings/iofabrik/services/gitservice', () => api);
vi.mock('../../../context', () => ({ useRepo: () => api, useLayout: () => api }));
vi.mock('../../../viewers/components/shared/DiffRenderer', () => ({
  DiffRenderer: ({ fileDiff }: { fileDiff?: { rawDiff: string } }) => <p>{fileDiff?.rawDiff}</p>,
}));

const side = (ref: string) => ({ state: 'present', ref, fingerprint: ref, mode: '100644' });
const file = { path: 'a.txt', conflicted: true, base: side('base'), current: side('local'), incoming: side('other') };
const review = { revision: 'v1', token: 'operation', currentBranch: 'release', incomingBranch: 'patch', files: [file] };
const ended = { ended: true, files: [], error: 'The operation has ended.' };

function display() {
  return render(<LocalRecovery repoPath="/linked" onClose={api.onClose} renderShell={(sidebar, main) => <>{sidebar}{main}</>} />);
}

describe('Local recovery', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    api.sidebarCollapsed = false;
    api.GetLocalRecovery.mockResolvedValue(review);
    api.CaptureFileComparison.mockImplementation((_repo, request) => ({
      cancelOn: () => Promise.resolve({
        oldRevision: { state: 'present', path: request.oldPath, content: request.oldRef },
        newRevision: { state: 'present', path: request.path, content: request.newRef },
        fileDiff: { rawDiff: request.oldRef + ' to ' + request.newRef },
      }),
    }));
  });

  it('rechecks a lost choice reply, locks the staged file and finishes only on request', async () => {
    api.ResolveRecoveryFile.mockImplementationOnce(async () => {
      api.GetLocalRecovery.mockResolvedValue({ ...review, revision: 'v2', files: [{ ...file, choice: 'incoming' }] });
      throw new Error('reply lost');
    });
    display();
    expect(await screen.findByText('base to local')).toBeInTheDocument();
    expect(screen.getByText('base to other')).toBeInTheDocument();
    expect(api.CaptureFileComparison.mock.calls.map(([repo, request]) => [repo, request])).toEqual([
      ['/linked', expect.objectContaining({ kind: 'local-merge', oldRef: 'base', newRef: 'local' })],
      ['/linked', expect.objectContaining({ kind: 'local-merge', oldRef: 'base', newRef: 'other' })],
    ]);
    const finish = screen.getByRole('button', { name: 'Finish merge' });
    expect(finish).toBeDisabled();
    fireEvent.click(screen.getAllByRole('checkbox')[1]);
    await waitFor(() => expect(finish).toBeEnabled());
    expect(api.ResolveRecoveryFile).toHaveBeenCalledExactlyOnceWith('/linked', 'operation', 'v1', 'a.txt', 'incoming');
    expect(screen.getByRole('button', { name: 'a.txt Staged' })).toBeInTheDocument();
    const boxes = await screen.findAllByRole('checkbox');
    expect(boxes[1]).toBeChecked();
    boxes.forEach(box => expect(box).toBeDisabled());
    expect(api.FinishLocalRecovery).not.toHaveBeenCalled();
    api.FinishLocalRecovery.mockImplementationOnce(async () => {
      api.GetLocalRecovery.mockResolvedValue(ended);
      throw new Error('reply lost');
    });
    fireEvent.click(finish);
    fireEvent.click(finish);
    await waitFor(() => expect(api.onClose).toHaveBeenCalledOnce());
    expect(api.FinishLocalRecovery).toHaveBeenCalledExactlyOnceWith('/linked', 'operation', 'v2');
    expect(api.refreshAll).toHaveBeenCalledOnce();
    expect(api.clearConflicts).toHaveBeenCalledOnce();
    expect(api.GetLocalRecovery).toHaveBeenCalledTimes(3);
  });

  it('resumes a restore after all choices have been staged, even when there were no conflicts', async () => {
    api.sidebarCollapsed = true;
    api.GetLocalRecovery.mockResolvedValueOnce({ ...review, restore: true, files: [] }).mockResolvedValue(ended);
    api.FinishLocalRecovery.mockResolvedValueOnce({ success: true });
    display();
    fireEvent.click(await screen.findByRole('button', { name: 'Show review sidebar' }));
    expect(api.setSidebarCollapsed).toHaveBeenCalledWith(false);
    const finish = await screen.findByRole('button', { name: 'Finish restore' });
    expect(api.FinishLocalRecovery).not.toHaveBeenCalled();
    expect(screen.getByText(/No conflicts remain/)).toBeInTheDocument();
    fireEvent.click(finish);
    await waitFor(() => expect(api.onClose).toHaveBeenCalledOnce());
    expect(api.FinishLocalRecovery).toHaveBeenCalledExactlyOnceWith('/linked', 'operation', 'v1');
    expect(api.refreshAll).toHaveBeenCalledOnce();
    expect(api.clearConflicts).toHaveBeenCalledOnce();
  });

  it.each(['merge', 'restore'])('confirms cancellation of a %s on the original branch', async operation => {
    api.GetLocalRecovery.mockResolvedValueOnce({ ...review, restore: operation === 'restore' }).mockResolvedValue(ended);
    api.CancelLocalRecovery.mockResolvedValueOnce({ success: true });
    display();
    const cancel = await screen.findByRole('button', { name: 'Cancel ' + operation });
    fireEvent.click(cancel);
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent('Return release to its state before this ' + operation);
    expect(dialog).toHaveTextContent('discards the choices');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep reviewing' }));
    expect(api.CancelLocalRecovery).not.toHaveBeenCalled();
    fireEvent.click(cancel);
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel ' + operation }));
    await waitFor(() => expect(api.onClose).toHaveBeenCalledOnce());
    expect(api.CancelLocalRecovery).toHaveBeenCalledExactlyOnceWith('/linked', 'operation', 'v1');
    expect(api.FinishLocalRecovery).not.toHaveBeenCalled();
    expect(api.refreshAll).toHaveBeenCalledOnce();
    expect(api.clearConflicts).toHaveBeenCalledOnce();
  });

  it('dismisses stale confirmation and ignores a late read when the index changes', async () => {
    display();
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel merge' }));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    let reply!: (result: typeof review) => void;
    api.GetLocalRecovery.mockReturnValueOnce(new Promise(resolve => { reply = resolve; }))
      .mockResolvedValueOnce({ ...review, revision: 'v2', files: [{ ...file, choice: 'staged' }] });
    fireEvent.focus(window);
    fireEvent.focus(window);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await act(async () => reply(review));
    expect(screen.getByRole('button', { name: 'a.txt Staged' })).toBeInTheDocument();
    (await screen.findAllByRole('checkbox')).forEach(box => expect(box).toBeDisabled());
    expect(screen.getByRole('button', { name: 'Finish merge' })).toBeEnabled();
    expect(api.CancelLocalRecovery).not.toHaveBeenCalled();
  });

  it('offers only a fresh check when the outcome of an interrupted choice is unknown', async () => {
    display();
    const boxes = await screen.findAllByRole('checkbox');
    api.ResolveRecoveryFile.mockRejectedValueOnce(new Error('reply lost'));
    api.GetLocalRecovery.mockRejectedValueOnce(new Error('read failed'));
    fireEvent.click(boxes[0]);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not check the project');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Finish merge' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh review' }));
    expect((await screen.findAllByRole('checkbox'))[0]).toBeEnabled();
    expect(api.ResolveRecoveryFile).toHaveBeenCalledOnce();
    expect(api.FinishLocalRecovery).not.toHaveBeenCalled();
  });

  it('keeps another project open when an earlier finish reply arrives late', async () => {
    api.GetLocalRecovery.mockResolvedValueOnce({ ...review, files: [] });
    let reply!: (result: { success: boolean }) => void;
    api.FinishLocalRecovery.mockReturnValueOnce(new Promise(resolve => { reply = resolve; }));
    const { unmount } = display();
    const finish = await screen.findByRole('button', { name: 'Finish merge' });
    fireEvent.click(finish);
    fireEvent.focus(window);
    expect(finish).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel merge' })).toBeDisabled();
    unmount();
    await act(async () => reply({ success: true }));
    expect(api.GetLocalRecovery).toHaveBeenCalledOnce();
    expect(api.refreshAll).not.toHaveBeenCalled();
    expect(api.onClose).not.toHaveBeenCalled();
  });
});
