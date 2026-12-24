import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IntegrationSessionSnapshot, OperationResult, SessionReview, SessionReviewFile } from '../../../../bindings/iofabrik/services/models';
import { IntegrationSessionProvider, useIntegrationSession } from './IntegrationSessionContext';
import type { InitialProjectData } from '../../../domain/repo/context/RepoContext.types';

const { repo, bindings, events, notify } = vi.hoisted(() => ({
  repo: {
    repoPath: '/repo',
    initialProjectData: undefined as InitialProjectData | undefined,
    refreshAll: vi.fn(),
    syncRepo: vi.fn(),
    dismissSyncProgress: vi.fn(),
  },
  bindings: {
    GetProjectSession: vi.fn(), ShareSession: vi.fn(), FinishSession: vi.fn(),
    CancelSession: vi.fn(), StartRestore: vi.fn(), SaveSessionChoice: vi.fn(),
  },
  events: new Map<string, () => void>(),
  notify: { error: vi.fn(), info: vi.fn() },
}));

vi.mock('../../../context', () => ({ useRepo: () => repo }));
vi.mock('sonner', () => ({ toast: notify }));
vi.mock('../../../../bindings/iofabrik/services/integrationsessionservice', () => bindings);
vi.mock('../../../shared/runtime/events', () => ({
  onEvent: (name: string, handler: () => void) => {
    events.set(name, handler);
    return () => events.delete(name);
  },
}));

function draft(id = 'abc', path = 'logic.txt') {
  return new IntegrationSessionSnapshot({
    sessionId: id, updateKind: 'default-sync', state: 'needs-decisions', canChoose: true, cancelAction: 'draft',
    blocksSave: true, outstanding: 1,
    review: new SessionReview({ revision: 'stamp', selectedPath: path, files: [new SessionReviewFile({ path, conflicted: true })] }),
  });
}
const saved = new IntegrationSessionSnapshot({
  sessionId: 'abc', updateKind: 'default-sync', state: 'updated', canShare: true, cancelAction: 'saved',
  destinationOid: 'shared-tip', shareDestination: 'company/release', blocksSave: true,
});
const empty = new IntegrationSessionSnapshot();
const restart = 'Your files changed. Save your changes, then start a new review. Previous choices were cleared.';
const restored = new IntegrationSessionSnapshot({
  ...draft(), updateKind: 'restore', restoreOid: 'selected', state: 'ready', canFinish: true, outstanding: 0,
});

let review: ReturnType<typeof useIntegrationSession>;
function Probe() {
  review = useIntegrationSession();
  return <div>{review.session?.review?.selectedPath}</div>;
}

const tree = () => <IntegrationSessionProvider><Probe /></IntegrationSessionProvider>;
async function mount() {
  const view = render(tree());
  await act(async () => {});
  return view;
}

describe('IntegrationSessionProvider', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    events.clear();
    repo.repoPath = '/repo';
    repo.initialProjectData = undefined;
    bindings.GetProjectSession.mockResolvedValue(draft());
  });

  it('uses the opening snapshot immediately, then reads once after subscribing', async () => {
    repo.initialProjectData = { path: '/repo', files: [], session: draft('abc', 'opening.ACD') };
    bindings.GetProjectSession.mockImplementation(async () => {
      expect(events.has('integrationSession:changed')).toBe(true);
      return draft();
    });
    const view = render(tree());
    expect(screen.getByText('opening.ACD')).toBeInTheDocument();
    expect(review.isSaveBlocked).toBe(true);
    await screen.findByText('logic.txt');
    view.rerender(tree());
    expect(bindings.GetProjectSession).toHaveBeenCalledExactlyOnceWith('/repo');
    expect(screen.getByText('logic.txt')).toBeInTheDocument();
  });

  it('follows a save and close in another window without a local event', async () => {
    await mount();
    bindings.GetProjectSession.mockResolvedValue(saved);
    await act(async () => { fireEvent.focus(window); });
    expect(review.session).toBe(saved);
    expect(screen.queryByText('logic.txt')).not.toBeInTheDocument();
    bindings.GetProjectSession.mockResolvedValue(empty);
    await act(async () => { fireEvent.focus(window); });
    expect(review.session).toBeNull();
    expect(review.isSaveBlocked).toBe(false);
    expect(notify.info).not.toHaveBeenCalled();
  });

  it('keeps the restart notice when an event overtakes the read that closed a draft', async () => {
    await mount();
    act(() => review.openReview());
    let finish!: (value: IntegrationSessionSnapshot) => void;
    bindings.GetProjectSession.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValue(empty);
    act(() => { void review.refresh(); });
    await act(async () => { events.get('integrationSession:changed')?.(); });
    await act(async () => { finish(new IntegrationSessionSnapshot({ message: restart })); });
    expect(notify.info).toHaveBeenCalledWith(restart, expect.anything());
    expect(review.session).toBeNull();
    expect(review.reviewOpen).toBe(false);
    expect(review.isSaveBlocked).toBe(false);
    expect(review.readError).toBe('');
  });

  it.each(['finish', 'choose'])('shows why %s closed a stale draft after the review UI is gone', async action => {
    bindings.GetProjectSession.mockResolvedValueOnce(action === 'finish' ? restored : draft()).mockResolvedValue(empty);
    const binding = action === 'finish' ? bindings.FinishSession : bindings.SaveSessionChoice;
    binding.mockResolvedValueOnce({ success: false, error: restart });
    await mount();
    act(() => review.openReview());
    await act(async () => {
      if (action === 'finish') await review.finishReview([]);
      else await review.saveChoice('stamp', 'logic.txt', 'current', '');
    });
    expect(notify.info).toHaveBeenCalledWith(restart, expect.anything());
    expect(review.session).toBeNull();
    expect(review.isSaveBlocked).toBe(false);
    expect(review.reviewOpen).toBe(false);
  });

  it('does not report a closed review when another window changed the choices', async () => {
    bindings.SaveSessionChoice.mockResolvedValueOnce({ success: false, error: 'Check the latest choice.' });
    await mount();
    await act(async () => { await review.saveChoice('stamp', 'logic.txt', 'current', ''); });
    expect(notify.info).not.toHaveBeenCalled();
    expect(review.isSaveBlocked).toBe(true);
    expect(review.session?.sessionId).toBe('abc');
  });

  it('discards a stale read when an event requests a newer snapshot', async () => {
    let finish!: (value: IntegrationSessionSnapshot) => void;
    bindings.GetProjectSession.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValue(saved);
    await mount();
    await act(async () => { events.get('integrationSession:changed')?.(); });
    await act(async () => { finish(draft()); });
    expect(review.session).toBe(saved);
    expect(bindings.GetProjectSession).toHaveBeenCalledTimes(2);
  });

  it('drops old reads and session actions after changing projects', async () => {
    let finishRead!: (value: IntegrationSessionSnapshot) => void;
    let finishWrite!: (value: OperationResult) => void;
    bindings.GetProjectSession.mockResolvedValueOnce(saved)
      .mockReturnValueOnce(new Promise(resolve => { finishRead = resolve; })).mockResolvedValue(restored);
    bindings.ShareSession.mockReturnValueOnce(new Promise(resolve => { finishWrite = resolve; }));
    const view = await mount();
    act(() => { void review.refresh(); void review.continueSync(); });
    repo.repoPath = '/other';
    await act(async () => { view.rerender(tree()); });
    await act(async () => { finishRead(empty); finishWrite(new OperationResult({ success: true })); });
    expect(review.session).toBe(restored);
    expect(repo.refreshAll).not.toHaveBeenCalled();
    expect(review.isBusy).toBe(false);
    expect(bindings.GetProjectSession).toHaveBeenLastCalledWith('/other');
  });

  it.each(['save', 'share', 'cancel'])('rechecks after a dropped %s reply without repeating the action', async action => {
    const initial = action === 'share' ? saved : restored;
    bindings.GetProjectSession.mockResolvedValueOnce(initial).mockResolvedValue(empty);
    const binding = action === 'save' ? bindings.FinishSession : action === 'share' ? bindings.ShareSession : bindings.CancelSession;
    binding.mockRejectedValueOnce(new Error('reply lost'));
    await mount();
    await act(async () => {
      if (action === 'save') await review.finishReview([]);
      else if (action === 'share') await review.continueSync();
      else await review.cancelReview('draft');
    });
    expect(binding).toHaveBeenCalledOnce();
    expect(repo.refreshAll).toHaveBeenCalledOnce();
    expect(review.session).toBeNull();
    expect(review.isSaveBlocked).toBe(false);
  });

  it.each(['refused', 'lost'])('keeps another window’s Restore closed after a %s reply', async response => {
    bindings.GetProjectSession.mockResolvedValueOnce(empty).mockResolvedValue(restored);
    bindings.StartRestore.mockImplementation(async () => {
      if (response === 'lost') throw new Error('reply lost');
      return { success: false, error: 'Another review is active.' };
    });
    await mount();
    await act(async () => { expect(await review.startRestore('different')).toBe(false); });
    expect(review.reviewOpen).toBe(false);
    expect(review.session).toBe(restored);
    expect(notify.error).toHaveBeenCalledOnce();
    expect(bindings.StartRestore).toHaveBeenCalledOnce();
  });

  it.each([true, false])('opens an isolated restore after preparation, including a lost reply (%s)', async dropped => {
    bindings.GetProjectSession.mockResolvedValueOnce(empty).mockResolvedValue(restored);
    bindings.StartRestore.mockImplementation(async () => {
      if (dropped) throw new Error('reply lost');
      return { success: true };
    });
    await mount();
    await act(async () => { expect(await review.startRestore('selected')).toBe(true); });
    expect(bindings.StartRestore).toHaveBeenCalledExactlyOnceWith('/repo', 'selected');
    expect(review.reviewOpen).toBe(true);
    expect(review.isSaveBlocked).toBe(true);
    expect(bindings.FinishSession).not.toHaveBeenCalled();
    await act(async () => { await review.continueSync(); await review.sync(); });
    expect(bindings.ShareSession).not.toHaveBeenCalled();
    expect(repo.syncRepo).not.toHaveBeenCalled();
  });

  it('reports an already undone save without opening a review', async () => {
    bindings.GetProjectSession.mockResolvedValue(empty);
    bindings.StartRestore.mockResolvedValue({ success: true, message: 'Already restored' });
    await mount();
    await act(async () => { expect(await review.startRestore('selected')).toBe(true); });
    expect(review.reviewOpen).toBe(false);
    expect(notify.info).toHaveBeenCalledWith('Already restored');
  });

  it('blocks stale writes when the owner cannot be read and resumes after refresh', async () => {
    bindings.GetProjectSession.mockResolvedValueOnce(saved).mockResolvedValueOnce({ error: 'Open the original working copy.', blocksSave: true });
    await mount();
    await act(async () => { await review.refresh(); });
    expect(review.readError).toContain('original working copy');
    expect(review.isSaveBlocked).toBe(true);
    await act(async () => { await review.continueSync(); });
    expect(bindings.ShareSession).not.toHaveBeenCalled();
    await act(async () => { await review.refresh(); });
    expect(review.readError).toBe('');
    expect(review.session?.review?.selectedPath).toBe('logic.txt');
  });

  it.each(['', 'Line.ACD'])('closes without an ACD only when one could not be saved (%s)', async unsavedAcds => {
    bindings.GetProjectSession.mockResolvedValue(new IntegrationSessionSnapshot({ ...saved, unsavedAcds }));
    await mount();
    await act(async () => { await review.cancelReview('without-acd'); });
    if (unsavedAcds) expect(bindings.CancelSession).toHaveBeenCalledExactlyOnceWith('abc', 'without-acd');
    else expect(bindings.CancelSession).not.toHaveBeenCalled();
  });

  it('requires confirmation to reconnect a first publication', async () => {
    bindings.GetProjectSession.mockResolvedValue(new IntegrationSessionSnapshot({ ...saved, destinationOid: '' }));
    await mount();
    await act(async () => { await review.sync(); });
    expect(review.reviewOpen).toBe(true);
    expect(bindings.ShareSession).not.toHaveBeenCalled();
    expect(repo.syncRepo).not.toHaveBeenCalled();
  });

  it('uses the action flags even when a session appears ready', async () => {
    bindings.GetProjectSession.mockResolvedValue(new IntegrationSessionSnapshot({
      ...restored, canFinish: false, canChoose: false, cancelAction: 'ended',
    }));
    await mount();
    await act(async () => {
      await review.finishReview([]);
      await review.saveChoice('stamp', 'logic.txt', 'current', '');
      await review.cancelReview('draft');
    });
    expect(bindings.FinishSession).not.toHaveBeenCalled();
    expect(bindings.SaveSessionChoice).not.toHaveBeenCalled();
    expect(bindings.CancelSession).not.toHaveBeenCalled();
  });
});
