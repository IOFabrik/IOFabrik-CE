import { useCallback, useEffect, useRef, useState } from 'react';
import { AcquireComparisonWatch, CheckComparisonWatch, ReleaseComparisonWatch } from '../../../../bindings/iofabrik/services/filewatcherservice';
import type { ComparisonWatchBaseline, ComparisonWatchState, FileComparisonRequest } from '../../../../bindings/iofabrik/services/models';
import { useLayout } from '../../../context/LayoutContext';
import { onEvent } from '../../../shared/runtime/events';
import { EXPLORER_PREVIEWS_INVALIDATED_EVENT } from '../../../shared/runtime/explorer-preview-events';

type Pending<T> = Promise<T> & { cancel?: () => void };
interface Capture { watchBaseline?: ComparisonWatchBaseline | null; hasError: boolean }
interface ReviewState<T> { value?: T; refreshing: boolean; outdated: boolean; error?: string; monitoringUnavailable: boolean }
interface Attempt { controller: AbortController; pending?: { cancel?: () => void }; leaseId?: string;
  observed?: ComparisonWatchState; monitoringLost?: boolean }
const monitoringError = 'Changes cannot be monitored for this review. Refresh to check the project again.';
const normalize = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const disposePrepared = (value: unknown) => {
  if (value && typeof value === 'object' && 'dispose' in value && typeof value.dispose === 'function') value.dispose();
};

/** One published pair survives invalidation and failed replacement attempts. */
export function useCapturedPlcReview<C extends Capture, T>({ repoPath, request, capture, prepare, paths, reviewTabId, isActive = true }: {
  repoPath?: string | null; request: FileComparisonRequest;
  capture: (repoPath: string, request: FileComparisonRequest) => Pending<C>;
  prepare: (capture: C, signal: AbortSignal) => Promise<T> | T;
  paths: (value: T) => readonly string[];
  reviewTabId?: string; isActive?: boolean;
}) {
  const { registerPlcReview } = useLayout();
  const activity = useRef(isActive !== false);
  activity.current = isActive !== false;
  const [state, setState] = useState<ReviewState<T>>({ refreshing: true, outdated: false, monitoringUnavailable: false });
  const latest = useRef(state); latest.current = state;
  useEffect(() => () => disposePrepared(state.value), [state.value]);
  const attempt = useRef<Attempt>();
  const lease = useRef<ComparisonWatchState>();
  const baseline = useRef<ComparisonWatchBaseline>();
  const alive = useRef(false);
  const check = useRef<{ id: string; pending: Pending<ComparisonWatchState> }>();
  const invalidations = useRef(0);
  const release = useCallback((id?: string) => { if (id) void ReleaseComparisonWatch(id).catch(() => {}); }, []);
  const releaseAttempt = useCallback((operation?: Attempt) => {
    if (!operation) return;
    const id = operation.leaseId; operation.leaseId = undefined; release(id);
  }, [release]);
  const markOutdated = useCallback((unavailable = false) => {
    invalidations.current++;
    setState(previous => previous.outdated && (!unavailable || previous.monitoringUnavailable) ? previous
      : { ...previous, outdated: true, monitoringUnavailable: previous.monitoringUnavailable || unavailable });
  }, []);
  const observe = useCallback((observed: ComparisonWatchState) => {
    const candidate = attempt.current;
    if (candidate?.leaseId === observed.leaseId) {
      const before = candidate.observed;
      candidate.observed = observed;
      if (observed.state !== 'watching') candidate.monitoringLost = true;
      if (observed.state !== 'watching' || before?.revision !== observed.revision || before?.identity !== observed.identity) markOutdated(observed.state !== 'watching');
      return;
    }
    if (observed.leaseId !== lease.current?.leaseId) return;
    lease.current = observed;
    if (observed.state !== 'watching' || !baseline.current) markOutdated(true);
    else if (observed.revision !== baseline.current.revision || observed.identity !== baseline.current.identity) markOutdated();
  }, [markOutdated]);
  const revalidate = useCallback(() => {
    const current = lease.current;
    if (!alive.current || !activity.current || !current || latest.current.outdated || attempt.current || check.current) return;
    const pending = CheckComparisonWatch(current.leaseId);
    const operation = { id: current.leaseId, pending }; check.current = operation;
    void pending.then(observed => { if (alive.current && check.current === operation) observe(observed); }).catch(() => {
      if (alive.current && check.current === operation && lease.current?.leaseId === operation.id) markOutdated(true);
    }).finally(() => { if (check.current === operation) check.current = undefined; });
  }, [markOutdated, observe]);

  const refresh = useCallback(() => {
    const focusCheck = check.current; check.current = undefined; focusCheck?.pending.cancel?.();
    const previousAttempt = attempt.current;
    previousAttempt?.controller.abort(); previousAttempt?.pending?.cancel?.();
    releaseAttempt(previousAttempt);
    const operation: Attempt = { controller: new AbortController() };
    attempt.current = operation;
    const version = invalidations.current;
    const active = () => alive.current && attempt.current === operation && !operation.controller.signal.aborted;
    setState(previous => ({ ...previous, refreshing: true, error: undefined }));
    void (async () => {
      try {
        if (!repoPath || !request.kind) throw new Error('Invalid comparison request');
        // Keep Acquire uncanceled so a late returned lease can always be released.
        const acquired = await AcquireComparisonWatch(repoPath, request);
        operation.leaseId = acquired.leaseId;
        operation.observed = acquired;
        operation.monitoringLost = acquired.state !== 'watching';
        if (!active()) { releaseAttempt(operation); return; }
        const pending = capture(repoPath, { ...request, watchLeaseId: acquired.leaseId }); operation.pending = pending;
        const captured = await pending; operation.pending = undefined;
        if (!active()) { releaseAttempt(operation); return; }
        if (captured.hasError) throw new Error('Comparison unavailable');
        const value = await prepare(captured, operation.controller.signal);
        if (!active()) { disposePrepared(value); releaseAttempt(operation); return; }
        let observed = acquired;
        try {
          const checking = CheckComparisonWatch(acquired.leaseId); operation.pending = checking;
          observed = await checking; operation.pending = undefined;
        } catch { observed = { ...acquired, state: 'unavailable' } as ComparisonWatchState; }
        if (!active()) { disposePrepared(value); releaseAttempt(operation); return; }
        const capturedBaseline = captured.watchBaseline ?? undefined;
        const unavailable = operation.monitoringLost || observed.state !== 'watching' || !capturedBaseline || capturedBaseline.leaseId !== acquired.leaseId;
        const outdated = unavailable || invalidations.current !== version || capturedBaseline?.revision !== observed.revision
          || capturedBaseline?.identity !== observed.identity;
        const oldLease = lease.current?.leaseId;
        baseline.current = capturedBaseline; lease.current = observed;
        operation.leaseId = undefined; attempt.current = undefined;
        setState({ value, refreshing: false, outdated, monitoringUnavailable: unavailable });
        release(oldLease);
      } catch {
        operation.pending = undefined; releaseAttempt(operation);
        if (!active()) return;
        attempt.current = undefined;
        setState(previous => ({ ...previous, refreshing: false, outdated: !!previous.value,
          error: previous.value ? 'Could not refresh the comparison. The loaded review is unchanged. Try Refresh again.'
            : 'Cannot load the comparison. Check that the project files are available, then refresh to try again.' }));
      }
    })();
  }, [capture, prepare, release, releaseAttempt, repoPath, request]);

  useEffect(() => {
    alive.current = true;
    const unsubscribe = onEvent('comparison-watch-changed', ({ data }: { data: ComparisonWatchState }) => observe(data));
    const invalidate = (event: Event) => {
      const data = (event as CustomEvent<{ repoPath: string; relativePath?: string }>).detail;
      if (!repoPath || !data || normalize(data.repoPath) !== normalize(repoPath)) return;
      if (!data.relativePath) { markOutdated(); return; }
      const root = normalize(repoPath);
      const changed = normalize(`${root}/${data.relativePath}`);
      const relevant = latest.current.value ? paths(latest.current.value) : [request.path, request.oldPath].filter(Boolean);
      if (relevant.some(path => {
        if (!path) return false;
        const target = normalize(/^(?:[a-z]:[\\/]|[\\/])/i.test(path) ? path : `${root}/${path}`);
        return changed === target || changed.startsWith(target + '/') || target.startsWith(changed + '/');
      })) markOutdated();
    };
    const focus = () => revalidate();
    const visible = () => { if (document.visibilityState === 'visible') revalidate(); };
    window.addEventListener(EXPLORER_PREVIEWS_INVALIDATED_EVENT, invalidate);
    window.addEventListener('focus', focus); document.addEventListener('visibilitychange', visible);
    refresh();
    return () => {
      alive.current = false; unsubscribe();
      window.removeEventListener(EXPLORER_PREVIEWS_INVALIDATED_EVENT, invalidate);
      window.removeEventListener('focus', focus); document.removeEventListener('visibilitychange', visible);
      const pending = attempt.current; attempt.current = undefined;
      pending?.controller.abort(); pending?.pending?.cancel?.(); releaseAttempt(pending);
      check.current?.pending.cancel?.(); check.current = undefined;
      release(lease.current?.leaseId); lease.current = undefined;
    };
  }, [markOutdated, observe, paths, refresh, release, releaseAttempt, repoPath, request, revalidate]);
  useEffect(() => reviewTabId && repoPath ? registerPlcReview(reviewTabId, repoPath) : undefined,
    [registerPlcReview, repoPath, reviewTabId]);
  const wasActive = useRef(isActive);
  useEffect(() => {
    if (isActive && !wasActive.current) revalidate();
    wasActive.current = isActive;
  }, [isActive, revalidate]);
  return { ...state, refresh, markOutdated, monitoringError: state.monitoringUnavailable ? monitoringError : undefined };
}
