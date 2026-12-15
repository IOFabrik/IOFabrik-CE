import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitHubChangeRequest } from '../context/RepoContext.types';
import { useChangeRequestReview } from './useChangeRequestReview';

const { detail, list, capture, prepare } = vi.hoisted(() => ({
  detail: vi.fn(), list: vi.fn(), capture: vi.fn(), prepare: vi.fn(),
}));
vi.mock('../services/repo-queries', () => ({ GetChangeRequest: detail, ListChangeRequestFiles: list }));
vi.mock('../services/repo-commands', () => ({
  EnsureChangeRequestSnapshotsLocal: capture,
  PrepareChangeRequestMerge: prepare,
}));

const request = {
  number: 42, url: 'https://github.com/example/project/pull/42', state: 'OPEN',
  headRefName: 'mixer', baseRefName: 'release', headRefOid: 'head', baseRefOid: 'target',
} as GitHubChangeRequest;
const snapshot = { number: 42, headOid: 'head', baseTipOid: 'target', baseOid: 'base' };
const files = { success: true, files: [{ path: 'logic.txt' }, { path: 'other.txt' }], totalFiles: 50, isTruncated: true };

function mount() {
  return renderHook(() => useChangeRequestReview('/repo', [request])).result;
}

describe('Change Request review', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    detail.mockResolvedValue({ success: true, changeRequest: request });
    capture.mockResolvedValue({ success: true, snapshot });
    prepare.mockResolvedValue({ files: [], conflictCount: 0 });
    list.mockResolvedValue(files);
  });

  it.each(['headRefOid', 'baseRefOid', 'baseRefName'])('marks a changed %s stale without replacing captured content', async key => {
    const hook = mount();
    await act(() => hook.current.selectChangeRequest(42));
    act(() => hook.current.selectChangeRequestFile('logic.txt'));
    detail.mockResolvedValueOnce({ success: true, changeRequest: { ...request, [key]: 'moved' } });
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(hook.current.review).toMatchObject({
      changeRequestStale: true, changeRequestSnapshot: snapshot, selectedChangeRequest: request,
      selectedChangeRequestFilePath: 'logic.txt', isChangeRequestFilesTruncated: true,
    });

    list.mockResolvedValueOnce({ success: false, errorCode: 'permission_denied' });
    await act(() => hook.current.selectChangeRequest(42, 'logic.txt'));
    expect(hook.current.review).toMatchObject({
      changeRequestStale: true, changeRequestRefreshFailed: true, changeRequestFiles: files.files,
      selectedChangeRequestFilePath: 'logic.txt', changeRequestSnapshot: snapshot,
    });
    detail.mockResolvedValue({ success: true, changeRequest: { ...request, baseRefOid: 'next' } });
    capture.mockResolvedValue({ success: true, snapshot: { ...snapshot, baseTipOid: 'next' } });
    await act(() => hook.current.selectChangeRequest(42, 'logic.txt'));
    expect(hook.current.review).toMatchObject({
      changeRequestStale: false, changeRequestRefreshFailed: false, selectedChangeRequestFilePath: 'logic.txt',
      changeRequestSnapshot: { baseTipOid: 'next' },
    });
  });

  it.each(['focus', 'refresh'])('reports known target movement with a missing source tip on %s', async event => {
    const hook = mount();
    await act(() => hook.current.selectChangeRequest(42));
    detail.mockResolvedValueOnce({ success: true, changeRequest: { ...request, headRefOid: '', baseRefOid: 'new' } });
    list.mockRejectedValueOnce(new Error('offline'));
    await act(() => event === 'focus' ? hook.current.checkChangeRequestUpdates() : hook.current.selectChangeRequest(42));
    expect(hook.current.review).toMatchObject({ changeRequestStale: true, changeRequestSnapshot: snapshot });
  });

  it('retries the first capture once when the target moves and rejects inconsistent file lists', async () => {
    const hook = mount();
    capture.mockResolvedValue({ success: true, snapshot: { ...snapshot, baseTipOid: 'moved' } });
    await act(() => hook.current.selectChangeRequest(42));
    expect(capture).toHaveBeenCalledTimes(2);
    expect(list).toHaveBeenCalledTimes(2);
    expect(hook.current.review).toMatchObject({
      changeRequestStale: true, selectedChangeRequest: request, changeRequestFiles: [], changeRequestSnapshot: null,
    });
  });

  it('rejects a retarget during pagination and uses a coherent retry', async () => {
    const hook = mount();
    detail.mockResolvedValueOnce({ success: true, changeRequest: request })
      .mockResolvedValueOnce({ success: true, changeRequest: { ...request, baseRefName: 'other' } });
    list.mockResolvedValueOnce({ ...files, files: [{ path: 'obsolete.txt' }] });
    await act(() => hook.current.selectChangeRequest(42));
    expect(hook.current.review.changeRequestFiles).toEqual(files.files);
    expect(hook.current.review.changeRequestSnapshot).toEqual(snapshot);
    expect(capture).toHaveBeenCalledTimes(2);
  });

  it('keeps the known GitHub handoff when opening the detail fails', async () => {
    const hook = mount();
    detail.mockResolvedValueOnce({ success: false, errorCode: 'permission_denied' });
    await act(() => hook.current.selectChangeRequest(42));
    expect(hook.current.review.selectedChangeRequest?.url).toBe(request.url);
    expect(hook.current.review.changeRequestDetailError?.code).toBe('permission_denied');
  });

  it('keeps the handoff for a new request before the list refreshes', async () => {
    const hook = renderHook(() => useChangeRequestReview('/repo', [])).result;
    detail.mockRejectedValueOnce(new Error('offline'));
    await act(() => hook.current.selectChangeRequest(request));
    expect(hook.current.review.selectedChangeRequest?.url).toBe(request.url);
  });

  it('retains the old evidence when refresh detects movement and the file list fails', async () => {
    const hook = mount();
    await act(() => hook.current.selectChangeRequest(42));
    detail.mockResolvedValueOnce({ success: true, changeRequest: { ...request, headRefOid: 'moved' } });
    list.mockRejectedValueOnce(new Error('offline'));
    await act(() => hook.current.selectChangeRequest(42));
    expect(hook.current.review).toMatchObject({
      changeRequestStale: true, changeRequestRefreshFailed: true, changeRequestSnapshot: snapshot,
      selectedChangeRequest: request, changeRequestFiles: files.files,
    });
  });

  it('keeps a closed request on its captured tips when the reviewer refreshes', async () => {
    const hook = mount();
    await act(() => hook.current.selectChangeRequest(42));
    detail.mockResolvedValueOnce({ success: true, changeRequest: { ...request, state: 'MERGED', baseRefOid: 'new' } });
    await act(() => hook.current.selectChangeRequest(42));
    expect(hook.current.review).toMatchObject({
      selectedChangeRequest: { state: 'MERGED', baseRefOid: 'target' }, isRefreshingChangeRequest: false,
      changeRequestSnapshot: snapshot,
    });
    expect(capture).toHaveBeenCalledTimes(1);
  });

  it('keeps the previous review when GitHub merges during refresh confirmation', async () => {
    const hook = mount();
    await act(() => hook.current.selectChangeRequest(42));
    detail.mockResolvedValueOnce({ success: true, changeRequest: request })
      .mockResolvedValueOnce({ success: true, changeRequest: { ...request, state: 'MERGED', baseRefOid: 'merged' } });
    await act(() => hook.current.selectChangeRequest(42));
    expect(hook.current.review).toMatchObject({
      selectedChangeRequest: { state: 'MERGED', baseRefOid: 'target' }, changeRequestSnapshot: snapshot,
      isRefreshingChangeRequest: false, changeRequestRefreshFailed: false,
    });
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it.each(['CLOSED', 'MERGED'])('keeps the review on a failed check and then reports %s', async state => {
    const hook = mount();
    await act(() => hook.current.selectChangeRequest(42));
    detail.mockRejectedValueOnce(new Error('offline'));
    await act(() => hook.current.checkChangeRequestUpdates());
    expect(hook.current.review).toMatchObject({ changeRequestCheckFailed: true, changeRequestStale: false });
    detail.mockResolvedValueOnce({ success: true, changeRequest: { ...request, state } });
    await act(() => hook.current.checkChangeRequestUpdates());
    expect(hook.current.review).toMatchObject({
      changeRequestCheckFailed: false, selectedChangeRequest: { state }, changeRequestSnapshot: snapshot,
    });
  });

  it('ignores a late response after leaving the request', async () => {
    const hook = mount();
    let finish!: (value: unknown) => void;
    list.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    let opening!: Promise<void>;
    await act(async () => { opening = hook.current.selectChangeRequest(42); });
    act(() => hook.current.returnToChangeRequestOverview());
    await act(async () => { finish(files); await opening; });
    expect(hook.current.review.selectedChangeRequest).toBeNull();
    expect(capture).not.toHaveBeenCalled();
  });

  it.each(['fetch', 'confirmation'])('settles the viewer if the snapshot %s rejects', async step => {
    const hook = mount();
    if (step === 'fetch') capture.mockRejectedValueOnce(new Error('offline'));
    else detail.mockResolvedValueOnce({ success: true, changeRequest: request }).mockRejectedValueOnce(new Error('offline'));
    await act(() => hook.current.selectChangeRequest(42));
    expect(hook.current.review).toMatchObject({
      changeRequestFiles: files.files, isPreparingChangeRequestSnapshot: false,
      changeRequestSnapshotError: { code: 'snapshot_unavailable' },
    });
  });

  it('keeps refresh from moving snapshot refs while the first merge is being pinned', async () => {
    const hook = mount();
    let finish!: (value: unknown) => void;
    prepare.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    let opening!: Promise<void>;
    await act(async () => { opening = hook.current.selectChangeRequest(42); });
    expect(hook.current.review.changeRequestSnapshot).toBe(snapshot);
    await act(() => hook.current.selectChangeRequest(42));
    expect(capture).toHaveBeenCalledTimes(1);
    const merge = { files: [{ path: 'logic.txt' }], conflictCount: 1 };
    await act(async () => { finish(merge); await opening; });
    expect(hook.current.review.changeRequestMerge).toEqual(merge);
    detail.mockResolvedValueOnce({ success: true, changeRequest: request }).mockRejectedValueOnce(new Error('offline'));
    await act(() => hook.current.selectChangeRequest(42));
    expect(capture).toHaveBeenCalledTimes(2);
    expect(hook.current.review).toMatchObject({ changeRequestMerge: merge, changeRequestRefreshFailed: true });
  });

  it('coalesces focus events during refresh and checks the replacement snapshot', async () => {
    const hook = mount();
    await act(() => hook.current.selectChangeRequest(42));
    let finish!: (value: unknown) => void;
    prepare.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    let refresh!: Promise<void>;
    await act(async () => { refresh = hook.current.selectChangeRequest(42); });
    expect(hook.current.review.isRefreshingChangeRequest).toBe(true);
    detail.mockResolvedValueOnce({ success: true, changeRequest: { ...request, headRefOid: 'moved' } });
    act(() => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('focus'));
    });
    expect(detail).toHaveBeenCalledTimes(4);
    await act(async () => { finish({ files: [], conflictCount: 0 }); await refresh; });
    expect(detail).toHaveBeenCalledTimes(5);
    expect(hook.current.review.changeRequestStale).toBe(true);
  });
});
