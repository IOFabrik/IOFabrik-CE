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
  observed?: ComparisonWatchState; monitoringLost?: boolean; recheck?: boolean; invalidations?: Set<string> }
const monitoringError = 'Changes cannot be monitored for this review. Refresh to check the project again.';
const normalize = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const disposePrepared = (value: unknown) => {
  if (value && typeof value === 'object' && 'dispose' in value && typeof value.dispose === 'function') value.dispose();
};

/** One published pair survives invalidation and failed replacement attempts. */
export function useCapturedPlcReview<C extends Capture, T>({ repoPath, request, capture, prepare, paths, reviewTabId, isActive = true,
  watchMode = 'verify-after-prepare' }: {
  repoPath?: string | null; request: FileComparisonRequest;
  capture: (repoPath: string, request: FileComparisonRequest) => Pending<C>;
  prepare: (capture: C, signal: AbortSignal) => Promise<T> | T;
  paths: (value: T) => readonly string[];
  reviewTabId?: string; isActive?: boolean;
  watchMode?: 'verify-after-prepare' | 'on-change' | 'none';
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
  const check = useRef<{ id: string; pending: Pending<ComparisonWatchState>; again: boolean }>();
  const release = useCallback((id?: string) => { if (id) void ReleaseComparisonWatch(id).catch(() => {}); }, []);
  const releaseAttempt = useCallback((operation?: Attempt) => {
    if (!operation) return;
    const id = operation.leaseId; operation.leaseId = undefined; release(id);
  }, [release]);
  const observe = useCallback((observed: ComparisonWatchState) => {
    const candidate = attempt.current;
    if (candidate?.leaseId === observed.leaseId) {
      candidate.observed = { ...observed, changed: !!(candidate.observed?.changed || observed.changed) };
      if (observed.state !== 'watching') candidate.monitoringLost = true;
      return;
    }
    if (observed.leaseId !== lease.current?.leaseId) return;
    lease.current = observed;
    setState(previous => ({ ...previous, outdated: previous.outdated || !!observed.changed,
      monitoringUnavailable: previous.monitoringUnavailable || observed.state !== 'watching' || !baseline.current }));
  }, []);
  const checkLease = useCallback(function checkLease(id: string) {
    const pending = CheckComparisonWatch(id);
    const operation = { id, pending, again: false }; check.current = operation;
    void pending.then(observed => { if (alive.current && check.current === operation) observe(observed); }).catch(() => {
      if (alive.current && check.current === operation && lease.current?.leaseId === operation.id) {
        setState(previous => ({ ...previous, monitoringUnavailable: true }));
      }
    }).finally(() => {
      if (check.current !== operation) return;
      check.current = undefined;
      if (operation.again && alive.current && lease.current?.leaseId === id && !lease.current.changed) checkLease(id);
    });
  }, [observe]);
  const revalidate = useCallback(() => {
    if (!alive.current || watchMode === 'none') return;
    if (attempt.current) {
      if (watchMode === 'on-change') attempt.current.recheck = true;
      return;
    }
    if (!lease.current || latest.current.outdated) return;
    if (check.current) {
      if (watchMode === 'on-change') check.current.again = true;
      return;
    }
    checkLease(lease.current.leaseId);
  }, [checkLease, watchMode]);

  const affectsReview = useCallback((changed: string, value?: T) => {
    const root = normalize(repoPath ?? '');
    const relevant = value ? paths(value) : [request.path, request.oldPath];
    return relevant.some(path => {
      if (!path) return false;
      const target = normalize(/^(?:[a-z]:[\\/]|[\\/])/i.test(path) ? path : `${root}/${path}`);
      return changed === target || changed.startsWith(target + '/') || target.startsWith(changed + '/');
    });
  }, [paths, repoPath, request]);

  const refresh = useCallback(() => {
    const focusCheck = check.current; check.current = undefined; focusCheck?.pending.cancel?.();
    const previousAttempt = attempt.current;
    previousAttempt?.controller.abort(); previousAttempt?.pending?.cancel?.();
    releaseAttempt(previousAttempt);
    const operation: Attempt = { controller: new AbortController() };
    attempt.current = operation;
    const active = () => alive.current && attempt.current === operation && !operation.controller.signal.aborted;
    const needsCheck = (value?: T) => operation.recheck || operation.invalidations
      && [...operation.invalidations].some(changed => affectsReview(changed, value));
    setState(previous => ({ ...previous, refreshing: true, error: undefined }));
    void (async () => {
      try {
        if (!repoPath || !request.kind) throw new Error('Invalid comparison request');
        // Keep Acquire uncanceled so a late returned lease can always be released.
        const acquired = watchMode === 'none' ? undefined : await AcquireComparisonWatch(repoPath, request);
        operation.leaseId = acquired?.leaseId;
        operation.observed = acquired;
        operation.monitoringLost = !!acquired && acquired.state !== 'watching';
        if (!active()) { releaseAttempt(operation); return; }
        const pending = capture(repoPath, acquired ? { ...request, watchLeaseId: acquired.leaseId } : request); operation.pending = pending;
        const captured = await pending; operation.pending = undefined;
        if (!active()) { releaseAttempt(operation); return; }
        if (captured.hasError) throw new Error('Comparison unavailable');
        const value = await prepare(captured, operation.controller.signal);
        if (!active()) { disposePrepared(value); releaseAttempt(operation); return; }
        let observed = operation.observed;
        if (acquired && watchMode === 'verify-after-prepare') {
          try {
            const checking = CheckComparisonWatch(acquired.leaseId); operation.pending = checking;
            observed = await checking; operation.pending = undefined;
          } catch { observed = { ...acquired, state: 'unavailable' } as ComparisonWatchState; }
        }
        if (!active()) { disposePrepared(value); releaseAttempt(operation); return; }
        const capturedBaseline = captured.watchBaseline ?? undefined;
        const unavailable = !!acquired && (operation.monitoringLost || observed?.state !== 'watching' || !capturedBaseline || capturedBaseline.leaseId !== acquired.leaseId);
        const outdated = !!(observed?.changed || operation.observed?.changed);
        const oldLease = lease.current?.leaseId;
        baseline.current = capturedBaseline; lease.current = observed;
        operation.leaseId = undefined; attempt.current = undefined;
        setState({ value, refreshing: false, outdated, monitoringUnavailable: unavailable });
        release(oldLease);
        // ACD capture installs the byte baseline. Check only activity that arrived
        // while preparing this snapshot, without holding up its publication.
        if (acquired && !outdated && needsCheck(value)) checkLease(acquired.leaseId);
      } catch {
        operation.pending = undefined; releaseAttempt(operation);
        if (!active()) return;
        attempt.current = undefined;
        setState(previous => ({ ...previous, refreshing: false,
          error: previous.value ? 'Could not refresh the comparison. The loaded review is unchanged. Try Refresh again.'
            : 'Cannot load the comparison. Check that the project files are available, then refresh to try again.' }));
        if (needsCheck(latest.current.value)) revalidate();
      }
    })();
  }, [affectsReview, capture, checkLease, prepare, release, releaseAttempt, repoPath, request, revalidate, watchMode]);

  useEffect(() => {
    alive.current = true;
    const unsubscribe = watchMode === 'none' ? undefined
      : onEvent('comparison-watch-changed', ({ data }: { data: ComparisonWatchState }) => observe(data));
    const invalidate = (event: Event) => {
      const data = (event as CustomEvent<{ repoPath: string; relativePath?: string }>).detail;
      if (!repoPath || !data || normalize(data.repoPath) !== normalize(repoPath)) return;
      if (!data.relativePath) { revalidate(); return; }
      const root = normalize(repoPath);
      const changed = normalize(`${root}/${data.relativePath}`);
      if (watchMode === 'on-change' && attempt.current) {
        // The new source and preview paths can differ from the requested or old paths.
        (attempt.current.invalidations ??= new Set()).add(changed);
      } else if (affectsReview(changed, latest.current.value)) revalidate();
    };
    const focus = () => { if (activity.current) revalidate(); };
    const visible = () => { if (activity.current && document.visibilityState === 'visible') revalidate(); };
    window.addEventListener(EXPLORER_PREVIEWS_INVALIDATED_EVENT, invalidate);
    window.addEventListener('focus', focus); document.addEventListener('visibilitychange', visible);
    refresh();
    return () => {
      alive.current = false; unsubscribe?.();
      window.removeEventListener(EXPLORER_PREVIEWS_INVALIDATED_EVENT, invalidate);
      window.removeEventListener('focus', focus); document.removeEventListener('visibilitychange', visible);
      const pending = attempt.current; attempt.current = undefined;
      pending?.controller.abort(); pending?.pending?.cancel?.(); releaseAttempt(pending);
      check.current?.pending.cancel?.(); check.current = undefined;
      release(lease.current?.leaseId); lease.current = undefined;
    };
  }, [affectsReview, observe, refresh, release, releaseAttempt, repoPath, revalidate, watchMode]);
  useEffect(() => reviewTabId && repoPath ? registerPlcReview(reviewTabId, repoPath) : undefined,
    [registerPlcReview, repoPath, reviewTabId]);
  const wasActive = useRef(isActive);
  useEffect(() => {
    if (isActive && !wasActive.current) revalidate();
    wasActive.current = isActive;
  }, [isActive, revalidate]);
  return { ...state, refresh, revalidate, monitoringError: state.monitoringUnavailable ? monitoringError : undefined };
}
