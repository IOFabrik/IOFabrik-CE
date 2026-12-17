import { useEffect } from 'react';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitHubChangeRequest } from '../context/RepoContext.types';
import { useChangeRequestReview } from './useChangeRequestReview';

const { detail, list, capture, prepare, release } = vi.hoisted(() => ({
  release: vi.fn(), detail: vi.fn(), list: vi.fn(), capture: vi.fn(), prepare: vi.fn(),
}));
vi.mock('../services/repo-queries', () => ({ GetChangeRequest: detail, ListChangeRequestFiles: list }));
vi.mock('../services/repo-commands', () => ({
  EnsureChangeRequestSnapshotsLocal: capture,
  PrepareChangeRequestMerge: prepare,
  RecoverChangeRequestReviews: vi.fn(),
  ReleaseChangeRequestReview: release,
}));

const request = {
  number: 42, url: 'https://github.com/example/project/pull/42', state: 'OPEN',
  headRefName: 'mixer', baseRefName: 'release', headRefOid: 'head', baseRefOid: 'target',
} as GitHubChangeRequest;
const snapshot = { handle: 'first', number: 42, headOid: 'head', baseTipOid: 'target', baseOid: 'base' };
const files = { success: true, files: [{ path: 'logic.txt' }, { path: 'other.txt' }], totalFiles: 50, isTruncated: true };

function mount() {
  return renderHook(() => {
    const review = useChangeRequestReview('/repo', [request]);
    useEffect(review.actions.watch, [review.actions.watch]);
    return review;
  }).result;
}

describe('Change Request review', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    release.mockResolvedValue({ success: true });
    detail.mockResolvedValue({ success: true, changeRequest: request });
    capture.mockResolvedValue({ success: true, snapshot });
    prepare.mockResolvedValue({ files: [], conflictCount: 0 });
    list.mockResolvedValue(files);
  });

  it.each(['headRefOid', 'baseRefOid', 'baseRefName'])('marks a changed %s stale without replacing captured content', async key => {
    const hook = mount();
    await act(() => hook.current.actions.open(42));
    act(() => hook.current.actions.selectFile('logic.txt'));
    detail.mockResolvedValueOnce({ success: true, changeRequest: { ...request, [key]: 'moved' } });
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(hook.current.state).toMatchObject({
      changeRequestStale: true, changeRequestSnapshot: snapshot, selectedChangeRequest: request,
      selectedChangeRequestFilePath: 'logic.txt', isChangeRequestFilesTruncated: true,
    });

    list.mockResolvedValueOnce({ success: false, errorCode: 'permission_denied' });
    await act(() => hook.current.actions.open(42, 'logic.txt'));
    expect(hook.current.state).toMatchObject({
      changeRequestStale: true, changeRequestRefreshFailed: true, changeRequestFiles: files.files,
      selectedChangeRequestFilePath: 'logic.txt', changeRequestSnapshot: snapshot,
    });
    detail.mockResolvedValue({ success: true, changeRequest: { ...request, baseRefOid: 'next' } });
    capture.mockResolvedValue({ success: true, snapshot: { ...snapshot, baseTipOid: 'next' } });
    await act(() => hook.current.actions.open(42, 'logic.txt'));
    expect(hook.current.state).toMatchObject({
      changeRequestStale: false, changeRequestRefreshFailed: false, selectedChangeRequestFilePath: 'logic.txt',
      changeRequestSnapshot: { baseTipOid: 'next' },
    });
  });

  it.each(['focus', 'refresh'])('reports known target movement with a missing source tip on %s', async event => {
    const hook = mount();
    await act(() => hook.current.actions.open(42));
    detail.mockResolvedValueOnce({ success: true, changeRequest: { ...request, headRefOid: '', baseRefOid: 'new' } });
    list.mockRejectedValueOnce(new Error('offline'));
    await act(() => event === 'focus' ? hook.current.actions.check() : hook.current.actions.open(42));
    expect(hook.current.state).toMatchObject({ changeRequestStale: true, changeRequestSnapshot: snapshot });
  });

  it('retries the first capture once when the target moves and rejects inconsistent file lists', async () => {
    const hook = mount();
    capture.mockResolvedValue({ success: true, snapshot: { ...snapshot, baseTipOid: 'moved' } });
    await act(() => hook.current.actions.open(42));
    expect(capture).toHaveBeenCalledTimes(2);
    expect(list).toHaveBeenCalledTimes(2);
    expect(hook.current.state).toMatchObject({
      changeRequestStale: true, selectedChangeRequest: request, changeRequestFiles: [], changeRequestSnapshot: null,
    });
  });

  it('rejects a retarget during pagination and uses a coherent retry', async () => {
    const hook = mount();
    detail.mockResolvedValueOnce({ success: true, changeRequest: request })
      .mockResolvedValueOnce({ success: true, changeRequest: { ...request, baseRefName: 'other' } });
    list.mockResolvedValueOnce({ ...files, files: [{ path: 'obsolete.txt' }] });
    await act(() => hook.current.actions.open(42));
    expect(hook.current.state.changeRequestFiles).toEqual(files.files);
    expect(hook.current.state.changeRequestSnapshot).toEqual(snapshot);
    expect(capture).toHaveBeenCalledTimes(2);
  });

  it('keeps the known GitHub handoff when opening the detail fails', async () => {
    const hook = mount();
    detail.mockResolvedValueOnce({ success: false, errorCode: 'permission_denied' });
    await act(() => hook.current.actions.open(42));
    expect(hook.current.state.selectedChangeRequest?.url).toBe(request.url);
    expect(hook.current.state.changeRequestDetailError?.code).toBe('permission_denied');
  });

  it('keeps the handoff for a new request before the list refreshes', async () => {
    const hook = renderHook(() => useChangeRequestReview('/repo', [])).result;
    detail.mockRejectedValueOnce(new Error('offline'));
    await act(() => hook.current.actions.open(request));
    expect(hook.current.state.selectedChangeRequest?.url).toBe(request.url);
  });

  it('retains the old evidence when refresh detects movement and the file list fails', async () => {
    const hook = mount();
    await act(() => hook.current.actions.open(42));
    detail.mockResolvedValueOnce({ success: true, changeRequest: { ...request, headRefOid: 'moved' } });
    list.mockRejectedValueOnce(new Error('offline'));
    await act(() => hook.current.actions.open(42));
    expect(hook.current.state).toMatchObject({
      changeRequestStale: true, changeRequestRefreshFailed: true, changeRequestSnapshot: snapshot,
      selectedChangeRequest: request, changeRequestFiles: files.files,
    });
  });

  it('keeps a closed request on its captured tips when the reviewer refreshes', async () => {
    const hook = mount();
    await act(() => hook.current.actions.open(42));
    detail.mockResolvedValueOnce({ success: true, changeRequest: { ...request, state: 'MERGED', baseRefOid: 'new' } });
    await act(() => hook.current.actions.open(42));
    expect(hook.current.state).toMatchObject({
      selectedChangeRequest: { state: 'MERGED', baseRefOid: 'target' }, isRefreshingChangeRequest: false,
      changeRequestSnapshot: snapshot,
    });
    expect(capture).toHaveBeenCalledTimes(1);
  });

  it('keeps the previous review when GitHub merges during refresh confirmation', async () => {
    const hook = mount();
    await act(() => hook.current.actions.open(42));
    detail.mockResolvedValueOnce({ success: true, changeRequest: request })
      .mockResolvedValueOnce({ success: true, changeRequest: { ...request, state: 'MERGED', baseRefOid: 'merged' } });
    await act(() => hook.current.actions.open(42));
    expect(hook.current.state).toMatchObject({
      selectedChangeRequest: { state: 'MERGED', baseRefOid: 'target' }, changeRequestSnapshot: snapshot,
      isRefreshingChangeRequest: false, changeRequestRefreshFailed: false,
    });
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it.each(['CLOSED', 'MERGED'])('keeps the review on a failed check and then reports %s', async state => {
    const hook = mount();
    await act(() => hook.current.actions.open(42));
    detail.mockRejectedValueOnce(new Error('offline'));
    await act(() => hook.current.actions.check());
    expect(hook.current.state).toMatchObject({ changeRequestCheckFailed: true, changeRequestStale: false });
    detail.mockResolvedValueOnce({ success: true, changeRequest: { ...request, state } });
    await act(() => hook.current.actions.check());
    expect(hook.current.state).toMatchObject({
      changeRequestCheckFailed: false, selectedChangeRequest: { state }, changeRequestSnapshot: snapshot,
    });
  });

  it('ignores a late response after leaving the request', async () => {
    const hook = mount();
    let finish!: (value: unknown) => void;
    list.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    let opening!: Promise<void>;
    await act(async () => { opening = hook.current.actions.open(42); });
    act(() => hook.current.actions.close());
    await act(async () => { finish(files); await opening; });
    expect(hook.current.state.selectedChangeRequest).toBeNull();
    expect(capture).not.toHaveBeenCalled();
  });

  it.each(['fetch', 'confirmation'])('settles the viewer if the snapshot %s rejects', async step => {
    const hook = mount();
    if (step === 'fetch') capture.mockRejectedValueOnce(new Error('offline'));
    else detail.mockResolvedValueOnce({ success: true, changeRequest: request }).mockRejectedValueOnce(new Error('offline'));
    await act(() => hook.current.actions.open(42));
    expect(hook.current.state).toMatchObject({
      changeRequestFiles: files.files, isPreparingChangeRequestSnapshot: false,
      changeRequestSnapshotError: { code: 'snapshot_unavailable' },
    });
  });

  it('keeps refresh from moving snapshot refs while the first merge is being pinned', async () => {
    const hook = mount();
    let finish!: (value: unknown) => void;
    prepare.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    let opening!: Promise<void>;
    await act(async () => { opening = hook.current.actions.open(42); });
    expect(hook.current.state.changeRequestSnapshot).toBe(snapshot);
    await act(() => hook.current.actions.open(42));
    expect(capture).toHaveBeenCalledTimes(1);
    const merge = { files: [{ path: 'logic.txt' }], conflictCount: 1 };
    await act(async () => { finish(merge); await opening; });
    expect(hook.current.state.changeRequestMerge).toEqual(merge);
    detail.mockResolvedValueOnce({ success: true, changeRequest: request }).mockRejectedValueOnce(new Error('offline'));
    await act(() => hook.current.actions.open(42));
    expect(capture).toHaveBeenCalledTimes(2);
    expect(hook.current.state).toMatchObject({ changeRequestMerge: merge, changeRequestRefreshFailed: true });
  });

  it('checks again once when focus returns during a pending status check', async () => {
    const hook = mount();
    await act(() => hook.current.actions.open(42));
    let finish!: (value: unknown) => void;
    detail.mockClear().mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce({ success: true, changeRequest: { ...request, baseRefOid: 'moved' } });
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(detail).toHaveBeenCalledOnce();
    act(() => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('focus'));
    });
    expect(detail).toHaveBeenCalledOnce();
    await act(async () => { finish({ success: true, changeRequest: request }); });
    expect(detail).toHaveBeenCalledTimes(2);
    expect(hook.current.state).toMatchObject({ changeRequestStale: true, changeRequestSnapshot: snapshot });
  });

  it('drops queued focus checks when leaving the review', async () => {
    const hook = mount();
    await act(() => hook.current.actions.open(42));
    let finish!: (value: unknown) => void;
    detail.mockClear().mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    act(() => {
      window.dispatchEvent(new Event('focus'));
      hook.current.actions.close();
    });
    await act(async () => { finish({ success: true, changeRequest: request }); });
    expect(detail).toHaveBeenCalledOnce();
    expect(hook.current.state.changeRequestSnapshot).toBeNull();
  });

  it('coalesces focus events during refresh and checks the replacement snapshot', async () => {
    const hook = mount();
    await act(() => hook.current.actions.open(42));
    let finish!: (value: unknown) => void;
    prepare.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    let refresh!: Promise<void>;
    await act(async () => { refresh = hook.current.actions.open(42); });
    expect(hook.current.state.isRefreshingChangeRequest).toBe(true);
    detail.mockResolvedValueOnce({ success: true, changeRequest: { ...request, headRefOid: 'moved' } });
    act(() => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('focus'));
    });
    expect(detail).toHaveBeenCalledTimes(4);
    await act(async () => { finish({ files: [], conflictCount: 0 }); await refresh; });
    expect(detail).toHaveBeenCalledTimes(5);
    expect(hook.current.state.changeRequestStale).toBe(true);
  });

  it('retains the selected view while hidden and checks once on return', async () => {
    const hook = renderHook(() => useChangeRequestReview('/repo', [request])).result;
    await act(() => hook.current.actions.open(42));
    const view = { mode: 'raw', routine: 'Main', merged: true } as const;
    act(() => {
      hook.current.actions.selectFile('logic.txt');
      hook.current.actions.present(view);
    });
    let hide!: () => void;
    await act(async () => { hide = hook.current.actions.watch(); });
    hide();
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(detail).toHaveBeenCalledTimes(3);
    await act(async () => {
      hide = hook.current.actions.watch();
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('focus'));
    });
    expect(detail).toHaveBeenCalledTimes(4);
    expect(hook.current.state).toMatchObject({ view, selectedChangeRequestFilePath: 'logic.txt' });
    expect(capture).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();
    hide();
  });

  it('releases a late capture after switching without preparing or replacing the new review', async () => {
    const hook = mount();
    let finish!: (value: unknown) => void;
    capture.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    let opening!: Promise<void>;
    await act(async () => {
      opening = hook.current.actions.open(42);
      await hook.current.actions.open(42);
    });
    expect(capture).toHaveBeenCalledTimes(1);
    const next = { ...request, number: 43 };
    detail.mockResolvedValue({ success: true, changeRequest: next });
    capture.mockResolvedValue({ success: true, snapshot: { ...snapshot, number: 43, handle: 'new' } });
    await act(() => hook.current.actions.open(next));
    await act(async () => { finish({ success: true, snapshot }); await opening; });
    expect(hook.current.state.changeRequestSnapshot?.handle).toBe('new');
    expect(release).toHaveBeenCalledExactlyOnceWith('/repo', 'first');
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it('keeps the active review and discards a candidate when merge preparation fails', async () => {
    const hook = mount();
    await act(() => hook.current.actions.open(42));
    const read = hook.current.actions.read;
    capture.mockResolvedValueOnce({ success: true, snapshot: { ...snapshot, handle: 'second' } });
    prepare.mockRejectedValueOnce(new Error('interrupted'));
    await act(() => hook.current.actions.refresh());
    expect(hook.current.state).toMatchObject({ changeRequestSnapshot: snapshot, changeRequestRefreshFailed: true });
    expect(hook.current.actions.read).toBe(read);
    expect(release).toHaveBeenCalledExactlyOnceWith('/repo', 'second');
  });

  it.each(['open', 'refresh'])('ignores a late %s merge after another review has its own result', async step => {
    const hook = mount();
    if (step === 'refresh') await act(() => hook.current.actions.open(42));
    const pending = { ...snapshot, handle: 'pending' };
    capture.mockResolvedValueOnce({ success: true, snapshot: pending });
    let finish!: (value: unknown) => void;
    prepare.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    let opening!: Promise<void>;
    await act(async () => { opening = hook.current.actions.open(42); });
    expect(prepare).toHaveBeenLastCalledWith('/repo', pending, files.files);

    const next = { ...request, number: 43, baseRefOid: 'other-target' };
    const replacement = { ...snapshot, handle: 'new', number: 43, baseTipOid: next.baseRefOid };
    const merge = { files: [{ path: 'logic.txt', merged: { ref: 'new-tree' } }], conflictCount: 0 };
    detail.mockResolvedValue({ success: true, changeRequest: next });
    capture.mockResolvedValueOnce({ success: true, snapshot: replacement });
    prepare.mockResolvedValueOnce(merge);
    await act(() => hook.current.actions.open(next));
    const read = hook.current.actions.read;
    await act(async () => {
      finish({ files: [{ path: 'logic.txt', conflict: {} }], conflictCount: 1 });
      await opening;
    });
    expect(hook.current.state).toMatchObject({
      selectedChangeRequest: next, changeRequestSnapshot: replacement, changeRequestMerge: merge,
    });
    expect(hook.current.actions.read).toBe(read);
    expect(release).toHaveBeenCalledWith('/repo', 'pending');
    expect(release).not.toHaveBeenCalledWith('/repo', 'new');
  });

  it('holds old refs through an in-flight read while the newest selection wins refresh', async () => {
    const hook = mount();
    await act(() => hook.current.actions.open(42));
    act(() => hook.current.actions.selectFile('logic.txt'));
    let finish!: () => void;
    const pending = hook.current.actions.read!('diff:logic.txt', new AbortController().signal,
      () => new Promise<void>(resolve => { finish = resolve; }));
    capture.mockResolvedValueOnce({ success: true, snapshot: { ...snapshot, handle: 'second' } });
    await act(async () => {
      const refreshing = hook.current.actions.refresh();
      hook.current.actions.selectFile('other.txt');
      await refreshing;
    });
    expect(hook.current.state.selectedChangeRequestFilePath).toBe('other.txt');
    expect(hook.current.state.changeRequestSnapshot?.handle).toBe('second');
    expect(release).not.toHaveBeenCalled();
    finish();
    await pending;
    expect(release).toHaveBeenCalledExactlyOnceWith('/repo', 'first');
    act(() => hook.current.actions.close());
    expect(release).toHaveBeenLastCalledWith('/repo', 'second');
  });

  it.each(['detail', 'confirmation'])('does not infer movement from partial %s metadata', async step => {
    const hook = mount();
    await act(() => hook.current.actions.open(42));
    if (step === 'confirmation') detail.mockResolvedValueOnce({ success: true, changeRequest: request });
    detail.mockResolvedValueOnce({ success: true, changeRequest: { ...request, headRefOid: '' } });
    capture.mockResolvedValueOnce({ success: true, snapshot: { ...snapshot, handle: 'unused' } });
    await act(() => hook.current.actions.refresh());
    expect(hook.current.state).toMatchObject({
      freshness: 'unknown', changeRequestStale: false, changeRequestSnapshot: snapshot, changeRequestRefreshFailed: true,
    });
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it('restores a file selected during the automatic consistency retry', async () => {
    const hook = mount();
    let finish!: (value: unknown) => void;
    capture.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    let opening!: Promise<void>;
    await act(async () => { opening = hook.current.actions.open(42); });
    act(() => hook.current.actions.selectFile('other.txt'));
    await act(async () => { finish({ success: false, errorCode: 'snapshot_stale' }); await opening; });
    expect(capture).toHaveBeenCalledTimes(2);
    expect(hook.current.state.selectedChangeRequestFilePath).toBe('other.txt');
  });

  it('supersedes a pending status check when returning to Reviews', async () => {
    const hook = renderHook(() => useChangeRequestReview('/repo', [request])).result;
    await act(() => hook.current.actions.open(42));
    let finish!: (value: unknown) => void;
    detail.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce({ success: true, changeRequest: { ...request, headRefOid: 'moved' } });
    const hide = hook.current.actions.watch();
    hide();
    let stop!: () => void;
    await act(async () => { stop = hook.current.actions.watch(); });
    await act(async () => { finish({ success: true, changeRequest: request }); });
    expect(hook.current.state.changeRequestStale).toBe(true);
    stop();
  });

  it('ignores a focus check for the previous capture during a request switch', async () => {
    const hook = mount();
    await act(() => hook.current.actions.open(42));
    const next = { ...request, number: 43 };
    const replacement = { ...snapshot, handle: 'new', number: 43 };
    let finish!: (value: unknown) => void;
    const late = new Promise(resolve => { finish = resolve; });
    detail.mockImplementation((_repo, number) => number === 42 ? late : Promise.resolve({ success: true, changeRequest: next }));
    capture.mockResolvedValueOnce({ success: true, snapshot: replacement });
    await act(async () => {
      const opening = hook.current.actions.open(next);
      window.dispatchEvent(new Event('focus'));
      await opening;
    });
    await act(async () => { finish({ success: true, changeRequest: { ...request, state: 'CLOSED' } }); });
    expect(hook.current.state).toMatchObject({ selectedChangeRequest: next, changeRequestSnapshot: replacement });
    expect(hook.current.capabilities.canRefresh).toBe(true);
  });

  it('keeps the original review when focus or refresh finds the same number in another repository', async () => {
    const hook = mount();
    await act(() => hook.current.actions.open(42));
    const other = { ...request, url: 'https://github.com/example/other/pull/42' };
    detail.mockResolvedValueOnce({ success: true, changeRequest: { ...other, state: 'MERGED' } });
    await act(() => hook.current.actions.check());
    expect(hook.current.state).toMatchObject({ changeRequestCheckFailed: true, selectedChangeRequest: request });
    expect(hook.current.capabilities.canRefresh).toBe(true);

    detail.mockResolvedValue({ success: true, changeRequest: other });
    await act(() => hook.current.actions.refresh());
    expect(hook.current.state).toMatchObject({
      changeRequestRefreshFailed: true, selectedChangeRequest: request, changeRequestSnapshot: snapshot,
    });
    expect(list).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();
  });

  it('discards the candidate when confirmation switches repositories with identical tips', async () => {
    const hook = mount();
    detail.mockResolvedValueOnce({ success: true, changeRequest: request })
      .mockResolvedValueOnce({ success: true, changeRequest: { ...request, url: 'https://github.com/example/other/pull/42' } });
    await act(() => hook.current.actions.open(request));
    expect(hook.current.state).toMatchObject({
      selectedChangeRequest: request, changeRequestSnapshot: null, changeRequestFiles: [],
    });
    expect(prepare).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledWith('/repo', 'first');
  });

  it('keeps the known GitHub link across partial detail and confirmation responses', async () => {
    const hook = mount();
    detail.mockResolvedValue({ success: true, changeRequest: { ...request, url: '' } });
    await act(() => hook.current.actions.open(42));
    expect(hook.current.state.selectedChangeRequest?.url).toBe(request.url);
    capture.mockResolvedValueOnce({ success: true, snapshot: { ...snapshot, handle: 'new' } });
    await act(() => hook.current.actions.refresh());
    expect(hook.current.state.selectedChangeRequest?.url).toBe(request.url);
    expect(hook.current.state.changeRequestSnapshot?.handle).toBe('new');
  });

  it('clears the single-view routine if merge preparation opens a paired conflict', async () => {
    const hook = mount();
    let finish!: (value: unknown) => void;
    prepare.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    let opening!: Promise<void>;
    await act(async () => { opening = hook.current.actions.open(42); });
    act(() => {
      hook.current.actions.selectFile('logic.txt');
      hook.current.actions.present({ routine: 'single', routineTitle: 'Fan', mode: 'raw' });
    });
    await act(async () => {
      finish({ files: [{ path: 'logic.txt', conflict: { path: 'logic.txt', base: { ref: 'base', state: 'present' } } }], conflictCount: 1 });
      await opening;
    });
    expect(hook.current.state.view).toEqual({ mode: 'raw', merged: false });
  });
});
