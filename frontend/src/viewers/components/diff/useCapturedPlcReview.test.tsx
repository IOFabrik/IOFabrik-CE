import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCapturedPlcReview } from './useCapturedPlcReview';
import { EXPLORER_PREVIEWS_INVALIDATED_EVENT } from '../../../shared/runtime/explorer-preview-events';

const mocks = vi.hoisted(() => ({ acquire: vi.fn(), check: vi.fn(), release: vi.fn(), register: vi.fn(), unregister: vi.fn(),
  handlers: new Map<string, (event: { data: unknown }) => void>() }));
vi.mock('../../../../bindings/iofabrik/services/filewatcherservice', () => ({ AcquireComparisonWatch: mocks.acquire,
  CheckComparisonWatch: mocks.check, ReleaseComparisonWatch: mocks.release }));
vi.mock('../../../context/LayoutContext', () => ({ useLayout: () => ({ registerPlcReview: mocks.register }) }));
vi.mock('../../../shared/runtime/events', () => ({ onEvent: (name: string, handler: (event: { data: unknown }) => void) => {
  mocks.handlers.set(name, handler); return () => mocks.handlers.delete(name);
} }));

interface Watch { leaseId: string; state: string; revision: string; identity: string; error: string; changed: boolean }
const watches = new Map<string, Watch>();
const request = { kind: 'working', path: 'Projects/Plant.ACD', oldPath: '', oldRef: '', newRef: '', status: 'modified' };
const paths = () => ['Projects/Plant.ACD', 'Projects/Plant.preview'];
const prepare = vi.fn(async (value: { label: string }, _signal: AbortSignal) => ({ label: value.label }));
interface TestCapture { label: string; hasError: boolean; watchBaseline?: Watch }
const capture = vi.fn<(_repo: string, request: { watchLeaseId?: string }) => Promise<TestCapture>>();
const value = (label: string, leaseId: string) => ({ label, hasError: false, watchBaseline: { ...watches.get(leaseId)! } });
const options = { repoPath: '/repo', request, capture, prepare, paths };
const watchedACD = { ...options, watchMode: 'on-change' as const };
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: Error) => void;
  const promise = Object.assign(new Promise<T>((done, fail) => { resolve = done; reject = fail; }), { cancel: vi.fn() });
  return { promise, resolve, reject };
}
const invalidate = (repoPath = '/repo', relativePath?: string) => window.dispatchEvent(new CustomEvent(EXPLORER_PREVIEWS_INVALIDATED_EVENT,
  { detail: { repoPath, relativePath } }));

beforeEach(() => {
  vi.clearAllMocks(); watches.clear(); mocks.handlers.clear();
  mocks.register.mockReturnValue(mocks.unregister);
  mocks.acquire.mockImplementation(async () => {
    const leaseId = `lease-${watches.size + 1}`;
    const watch = { leaseId, state: 'watching', revision: '1', identity: `identity-${leaseId}`, error: '', changed: false };
    watches.set(leaseId, watch); return watch;
  });
  mocks.check.mockImplementation(async (id: string) => watches.get(id));
  mocks.release.mockResolvedValue({ success: true });
  capture.mockImplementation((_repo: string, next: { watchLeaseId?: string }) => Promise.resolve(value('A', next.watchLeaseId!)));
});

describe('frozen captured review lifecycle', () => {
  it('publishes the prepared ACD while verifying a preview invalidation received before its paths were known', async () => {
    const loading = deferred<{ label: string }>(), checking = deferred<Watch>();
    prepare.mockReturnValueOnce(loading.promise);
    mocks.check.mockReturnValueOnce(checking.promise);
    const view = renderHook(() => useCapturedPlcReview(watchedACD));
    await waitFor(() => expect(prepare).toHaveBeenCalledOnce());
    act(() => invalidate('/repo', 'Projects/Plant.preview/RSLogix5000Content/Routine.xml'));
    expect(mocks.check).not.toHaveBeenCalled();
    await act(async () => loading.resolve({ label: 'A' }));
    expect(view.result.current.value?.label).toBe('A');
    expect(view.result.current.refreshing).toBe(false);
    expect(view.result.current.outdated).toBe(false);
    expect(mocks.check).toHaveBeenCalledWith('lease-1');
    await act(async () => checking.resolve({ ...watches.get('lease-1')!, changed: true }));
    expect(view.result.current.outdated).toBe(true);
    expect(capture).toHaveBeenCalledOnce();
  });

  it('keeps verified ACD changes and coverage loss across later quiet events during preparation', async () => {
    const loading = deferred<{ label: string }>();
    prepare.mockReturnValueOnce(loading.promise);
    const view = renderHook(() => useCapturedPlcReview(watchedACD));
    await waitFor(() => expect(prepare).toHaveBeenCalledOnce());
    const notify = mocks.handlers.get('comparison-watch-changed')!, watch = watches.get('lease-1')!;
    act(() => {
      notify({ data: { ...watch, changed: true } });
      notify({ data: { ...watch, state: 'unavailable' } });
      notify({ data: watch });
      invalidate('/repo', 'Other/Unrelated.ACD');
    });
    await act(async () => loading.resolve({ label: 'A' }));
    expect(view.result.current).toMatchObject({ outdated: true, monitoringUnavailable: true });
    expect(mocks.check).not.toHaveBeenCalled();
    act(() => view.result.current.refresh());
    await waitFor(() => expect(view.result.current.refreshing).toBe(false));
    expect(view.result.current).toMatchObject({ outdated: false, monitoringUnavailable: false });
    expect(mocks.release).toHaveBeenCalledWith('lease-1');
    expect(mocks.release).not.toHaveBeenCalledWith('lease-2');
  });

  it('coalesces focus requests during ACD preparation and discards a late check after refresh', async () => {
    const loading = deferred<{ label: string }>(), checking = deferred<Watch>();
    prepare.mockReturnValueOnce(loading.promise);
    mocks.check.mockReturnValueOnce(checking.promise);
    const view = renderHook(() => useCapturedPlcReview(watchedACD));
    await waitFor(() => expect(prepare).toHaveBeenCalledOnce());
    act(() => { window.dispatchEvent(new Event('focus')); invalidate(); });
    await act(async () => loading.resolve({ label: 'A' }));
    expect(view.result.current.value?.label).toBe('A');
    expect(mocks.check).toHaveBeenCalledOnce();
    capture.mockImplementationOnce((_repo, next) => Promise.resolve(value('B', next.watchLeaseId!)));
    act(() => view.result.current.refresh());
    await waitFor(() => expect(view.result.current.value?.label).toBe('B'));
    expect(checking.promise.cancel).toHaveBeenCalledOnce();
    await act(async () => checking.resolve({ ...watches.get('lease-1')!, changed: true }));
    expect(view.result.current.outdated).toBe(false);
    expect(mocks.check).toHaveBeenCalledOnce();
    expect(mocks.release).toHaveBeenCalledWith('lease-1');
  });

  it('disposes prepared models only after replacement or close, preserving failed refreshes', async () => {
    const first = vi.fn(), second = vi.fn();
    const prepareDisposable = vi.fn(async (captured: { label: string }) => ({ label: captured.label,
      dispose: captured.label === 'A' ? first : second }));
    const view = renderHook(() => useCapturedPlcReview({ ...options, prepare: prepareDisposable }));
    await waitFor(() => expect(view.result.current.value?.label).toBe('A'));
    capture.mockRejectedValueOnce(new Error('unavailable'));
    act(() => view.result.current.refresh());
    await waitFor(() => expect(view.result.current.refreshing).toBe(false));
    expect(first).not.toHaveBeenCalled();
    capture.mockImplementationOnce((_repo, next) => Promise.resolve(value('B', next.watchLeaseId!)));
    act(() => view.result.current.refresh());
    await waitFor(() => expect(view.result.current.value?.label).toBe('B'));
    expect(first).toHaveBeenCalledOnce();
    expect(second).not.toHaveBeenCalled();
    view.unmount();
    expect(second).toHaveBeenCalledOnce();
  });

  it('disposes a preparation that finishes after its review closed', async () => {
    const pending = deferred<{ label: string; dispose: () => void }>();
    const dispose = vi.fn();
    const prepareDisposable = vi.fn(() => pending.promise);
    const view = renderHook(() => useCapturedPlcReview({ ...options, prepare: prepareDisposable }));
    await waitFor(() => expect(prepareDisposable).toHaveBeenCalledOnce());
    view.unmount();
    await act(async () => pending.resolve({ label: 'late', dispose }));
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('verifies relevant invalidation and retains the pair once a real change is proven', async () => {
    const view = renderHook(() => useCapturedPlcReview(options));
    await waitFor(() => expect(view.result.current.value).toEqual({ label: 'A' }));
    const original = view.result.current.value;
    act(() => { invalidate('/other'); invalidate('/repo', 'Other/file.xml'); });
    expect(view.result.current.outdated).toBe(false);
    watches.set('lease-1', { ...watches.get('lease-1')!, changed: true });
    act(() => { invalidate('/repo', 'Projects/Plant.preview/RSLogix5000Content/Programs/P/Routines/Deep.st'); });
    await waitFor(() => expect(view.result.current.outdated).toBe(true));
    act(() => { invalidate('/repo', 'Projects'); invalidate(); window.dispatchEvent(new Event('focus')); });
    expect(view.result.current.value).toBe(original);
    expect(capture).toHaveBeenCalledOnce(); expect(prepare).toHaveBeenCalledOnce(); expect(mocks.check).toHaveBeenCalledTimes(2);
  });

  it('ignores unrelated path invalidation when an absent side has no captured path', async () => {
    const capturedPaths = () => ['', ...paths()];
    const view = renderHook(() => useCapturedPlcReview({ ...options, paths: capturedPaths }));
    await waitFor(() => expect(view.result.current.value).toEqual({ label: 'A' }));
    act(() => invalidate('/repo', 'Other/file.xml'));
    expect(view.result.current.outdated).toBe(false);
  });

  it('keeps the old review through failed Refresh and releases only the failed candidate lease', async () => {
    const next = deferred<ReturnType<typeof value>>();
    const view = renderHook(() => useCapturedPlcReview(options));
    await waitFor(() => expect(view.result.current.value).toEqual({ label: 'A' }));
    capture.mockReturnValueOnce(next.promise);
    act(() => view.result.current.refresh());
    await waitFor(() => expect(capture).toHaveBeenCalledTimes(2));
    expect(view.result.current.value).toEqual({ label: 'A' });
    await act(async () => next.reject(new Error('private backend diagnostic')));
    expect(view.result.current.value).toEqual({ label: 'A' });
    expect(view.result.current.outdated).toBe(false); expect(view.result.current.error).toMatch(/Could not refresh/);
    expect(mocks.release).toHaveBeenCalledWith('lease-2'); expect(mocks.release).not.toHaveBeenCalledWith('lease-1');
    capture.mockImplementationOnce((_repo: string, next: { watchLeaseId?: string }) => Promise.resolve(value('B', next.watchLeaseId!)));
    act(() => view.result.current.refresh());
    await waitFor(() => expect(view.result.current.value).toEqual({ label: 'B' }));
    expect(view.result.current.outdated).toBe(false); expect(mocks.release).toHaveBeenCalledWith('lease-1');
  });

  it('releases a late acquired lease after closing without capturing or preparing', async () => {
    const acquired = deferred<Watch>(); mocks.acquire.mockReturnValueOnce(acquired.promise);
    const view = renderHook(() => useCapturedPlcReview(options)); view.unmount();
    await act(async () => acquired.resolve({ leaseId: 'late', state: 'watching', revision: '1', identity: 'late-id', error: '', changed: false }));
    expect(mocks.release).toHaveBeenCalledExactlyOnceWith('late');
    expect(capture).not.toHaveBeenCalled(); expect(prepare).not.toHaveBeenCalled();
  });

  it('releases only the closed review when two reviews share a repository', async () => {
    const first = renderHook(() => useCapturedPlcReview(options));
    const second = renderHook(() => useCapturedPlcReview(options));
    await waitFor(() => expect(first.result.current.value).toEqual({ label: 'A' }));
    await waitFor(() => expect(second.result.current.value).toEqual({ label: 'A' }));
    first.unmount();
    expect(mocks.release).toHaveBeenCalledExactlyOnceWith('lease-1');
    expect(second.result.current.value).toEqual({ label: 'A' });
    second.unmount();
    expect(mocks.release.mock.calls).toEqual([['lease-1'], ['lease-2']]);
  });

  it('cannot publish a superseded preparation that finishes after the replacement', async () => {
    const prepared = deferred<{ label: string }>();
    const view = renderHook(() => useCapturedPlcReview(options));
    await waitFor(() => expect(view.result.current.value).toEqual({ label: 'A' }));
    prepare.mockReturnValueOnce(prepared.promise);
    capture.mockImplementationOnce((_repo: string, next: { watchLeaseId?: string }) => Promise.resolve(value('B', next.watchLeaseId!)));
    act(() => view.result.current.refresh());
    await waitFor(() => expect(prepare).toHaveBeenCalledTimes(2));
    const signal = prepare.mock.calls[1][1] as AbortSignal;
    expect(view.result.current.value).toEqual({ label: 'A' });
    capture.mockImplementationOnce((_repo: string, next: { watchLeaseId?: string }) => Promise.resolve(value('C', next.watchLeaseId!)));
    act(() => view.result.current.refresh());
    await waitFor(() => expect(view.result.current.value).toEqual({ label: 'C' }));
    expect(signal.aborted).toBe(true);
    await act(async () => prepared.resolve({ label: 'late B' }));
    expect(view.result.current.value).toEqual({ label: 'C' });
    expect(view.result.current.error).toBeUndefined();
    expect(mocks.release.mock.calls.filter(([id]) => id === 'lease-2')).toHaveLength(1);
  });

  it('checks identity on outer-tab activation and focus without recapturing', async () => {
    const view = renderHook(({ active }) => useCapturedPlcReview({ ...options, reviewTabId: 'plc-tab', isActive: active }),
      { initialProps: { active: false } });
    await waitFor(() => expect(view.result.current.value).toEqual({ label: 'A' }));
    expect(mocks.register).toHaveBeenCalledWith('plc-tab', '/repo');
    act(() => window.dispatchEvent(new Event('focus'))); expect(mocks.check).toHaveBeenCalledOnce();
    view.rerender({ active: true }); await waitFor(() => expect(mocks.check).toHaveBeenCalledTimes(2));
    watches.set('lease-1', { ...watches.get('lease-1')!, identity: 'new HEAD identity', changed: true });
    act(() => window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(view.result.current.outdated).toBe(true));
    expect(capture).toHaveBeenCalledOnce(); expect(prepare).toHaveBeenCalledOnce();
    view.unmount(); expect(mocks.unregister).toHaveBeenCalledOnce();
  });

  it('ignores another lease and retains useful source with explicit monitoring uncertainty', async () => {
    const view = renderHook(() => useCapturedPlcReview(options));
    await waitFor(() => expect(view.result.current.value).toEqual({ label: 'A' }));
    act(() => mocks.handlers.get('comparison-watch-changed')!({ data: { ...watches.get('lease-1'), leaseId: 'other', state: 'unavailable' } }));
    expect(view.result.current.outdated).toBe(false);
    act(() => mocks.handlers.get('comparison-watch-changed')!({ data: { ...watches.get('lease-1'), state: 'unavailable', error: 'private native diagnostic' } }));
    expect(view.result.current.outdated).toBe(false);
    expect(view.result.current.monitoringError).toMatch(/cannot be monitored/);
    expect(view.result.current.monitoringError).not.toContain('private');
    expect(view.result.current.value).toEqual({ label: 'A' }); expect(capture).toHaveBeenCalledOnce();
  });

  it('does not call a capture current when the requested lease has no captured baseline', async () => {
    capture.mockResolvedValueOnce({ label: 'useful', hasError: false });
    const view = renderHook(() => useCapturedPlcReview(options));
    await waitFor(() => expect(view.result.current.value).toEqual({ label: 'useful' }));
    expect(view.result.current.outdated).toBe(false); expect(view.result.current.monitoringUnavailable).toBe(true);
  });

  it.each(['changed', 'unavailable'])('retains a candidate %s event delivered before a stale Check response', async kind => {
    const checked = deferred<Watch>();
    const view = renderHook(() => useCapturedPlcReview(options));
    await waitFor(() => expect(view.result.current.value).toEqual({ label: 'A' }));
    act(() => mocks.handlers.get('comparison-watch-changed')!({ data: { ...watches.get('lease-1'), state: 'unavailable' } }));
    expect(view.result.current.monitoringUnavailable).toBe(true);
    mocks.check.mockReturnValueOnce(checked.promise);
    capture.mockImplementationOnce((_repo: string, next: { watchLeaseId?: string }) => Promise.resolve(value('B', next.watchLeaseId!)));
    act(() => view.result.current.refresh());
    await waitFor(() => expect(mocks.check).toHaveBeenCalledWith('lease-2'));
    act(() => mocks.handlers.get('comparison-watch-changed')!({ data: { ...watches.get('lease-2'), revision: '2', changed: kind === 'changed',
      state: kind === 'unavailable' ? 'unavailable' : 'watching' } }));
    await act(async () => checked.resolve(watches.get('lease-2')!));
    expect(view.result.current.value).toEqual({ label: 'B' });
    expect(view.result.current.outdated).toBe(kind === 'changed');
    expect(view.result.current.monitoringUnavailable).toBe(kind === 'unavailable');
  });

  it('cancels a pending focus Check on Refresh and permits checks for the replacement lease', async () => {
    const checked = deferred<Watch>();
    const view = renderHook(() => useCapturedPlcReview(options));
    await waitFor(() => expect(view.result.current.value).toEqual({ label: 'A' }));
    mocks.check.mockReturnValueOnce(checked.promise);
    act(() => window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(mocks.check).toHaveBeenCalledTimes(2));
    capture.mockImplementationOnce((_repo: string, next: { watchLeaseId?: string }) => Promise.resolve(value('B', next.watchLeaseId!)));
    act(() => view.result.current.refresh());
    await waitFor(() => expect(view.result.current.value).toEqual({ label: 'B' }));
    expect(checked.promise.cancel).toHaveBeenCalledOnce();
    act(() => window.dispatchEvent(new Event('focus')));
    await waitFor(() => expect(mocks.check).toHaveBeenCalledTimes(4));
    await act(async () => checked.resolve({ ...watches.get('lease-1')!, state: 'unavailable' }));
    expect(view.result.current.outdated).toBe(false);
  });

  it('verifies activity during preparation rather than treating notifications as changed bytes', async () => {
    const next = deferred<ReturnType<typeof value>>();
    const view = renderHook(() => useCapturedPlcReview(options));
    await waitFor(() => expect(view.result.current.value).toEqual({ label: 'A' }));
    capture.mockReturnValueOnce(next.promise); act(() => view.result.current.refresh());
    await waitFor(() => expect(capture).toHaveBeenCalledTimes(2));
    act(() => invalidate()); await act(async () => next.resolve(value('B', 'lease-2')));
    expect(view.result.current.value).toEqual({ label: 'B' }); expect(view.result.current.outdated).toBe(false);
  });

  it('ignores metadata generations during reads, renders, focus, and tab activation', async () => {
    const view = renderHook(({ active }) => useCapturedPlcReview({ ...options, isActive: active }), { initialProps: { active: true } });
    await waitFor(() => expect(view.result.current.value?.label).toBe('A'));
    for (let generation = 2; generation < 5; generation++) {
      watches.set('lease-1', { ...watches.get('lease-1')!, revision: String(generation), identity: `metadata-${generation}` });
      act(() => mocks.handlers.get('comparison-watch-changed')!({ data: watches.get('lease-1') }));
      await act(async () => invalidate());
      view.rerender({ active: false });
      await act(async () => view.rerender({ active: true }));
    }
    expect(view.result.current.outdated).toBe(false);
    expect(view.result.current.monitoringUnavailable).toBe(false);
    expect(capture).toHaveBeenCalledOnce(); expect(prepare).toHaveBeenCalledOnce();
  });

  it('retains a verified change during preparation and clears it only after successful Refresh', async () => {
    const next = deferred<{ label: string }>();
    prepare.mockReturnValueOnce(next.promise);
    const view = renderHook(() => useCapturedPlcReview(options));
    await waitFor(() => expect(prepare).toHaveBeenCalledOnce());
    watches.set('lease-1', { ...watches.get('lease-1')!, changed: true });
    act(() => mocks.handlers.get('comparison-watch-changed')!({ data: watches.get('lease-1') }));
    await act(async () => next.resolve({ label: 'A' }));
    expect(view.result.current.outdated).toBe(true);
    act(() => mocks.handlers.get('comparison-watch-changed')!({ data: { ...watches.get('lease-1'), changed: false } }));
    expect(view.result.current.outdated).toBe(true);
    capture.mockRejectedValueOnce(new Error('refresh failed'));
    act(() => view.result.current.refresh());
    await waitFor(() => expect(view.result.current.refreshing).toBe(false));
    expect(view.result.current.outdated).toBe(true);
    act(() => view.result.current.refresh());
    await waitFor(() => expect(view.result.current.outdated).toBe(false));
  });
});
