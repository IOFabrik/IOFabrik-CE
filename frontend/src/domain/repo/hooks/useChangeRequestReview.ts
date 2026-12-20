import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import { GitHubChangeRequestErrorCode as ErrorCode, type ChangeRequestMerge } from '../../../../bindings/iofabrik/services/models';
import {
  EnsureChangeRequestSnapshotsLocal, PrepareChangeRequestMerge, RecoverChangeRequestReviews, ReleaseChangeRequestReview,
} from '../services/repo-commands';
import { GetChangeRequest, ListChangeRequestFiles } from '../services/repo-queries';
import type { GitHubChangeRequest, GitHubChangeRequestErrorCode } from '../context/RepoContext.types';
import { compareRequestTips, finished, idle, reviewModel, reviewReducer, type ReviewPresentation } from './change-request-state';
import { createReviewReads } from './review-reads';

type Check = { controller: AbortController; recheck: boolean };
type RequestKey = { number: number; url?: string };
type Load = Check & RequestKey & { refresh: boolean };
type ReviewOwner = ReturnType<typeof createReviewReads> & { handle: string };

// Numbers are repository-local. A partial GitHub response can omit the URL.
function sameRequest(a: RequestKey, b: RequestKey) {
  return a.number === b.number && (!a.url || !b.url || a.url.toLowerCase() === b.url.toLowerCase());
}

// GitHub queries have no resources to dispose. A capture, on the other hand,
// must always return its handle to this owner, even after cancellation.
function query<T>(operation: Promise<T> & { cancelOn?: (signal: AbortSignal) => Promise<T> }, signal: AbortSignal) {
  return operation.cancelOn?.(signal) ?? operation;
}

export function useChangeRequestReview(repoPath: string | null, requests: GitHubChangeRequest[]) {
  const [session, dispatch] = useReducer(reviewReducer, idle);
  const state = useMemo(() => reviewModel(session), [session]);
  const current = useRef(session);
  current.current = session;
  const load = useRef<Load | null>(null);
  const checking = useRef<Check | null>(null);
  const visible = useRef(false);
  const recheck = useRef(false);
  const selection = useRef(0);
  const owner = useRef<ReviewOwner | null>(null);

  const close = useCallback(() => {
    recheck.current = false;
    load.current?.controller.abort();
    load.current = null;
    checking.current?.controller.abort();
    checking.current = null;
    owner.current?.retire();
    owner.current = null;
    dispatch({ type: 'close' });
  }, []);

  useEffect(() => {
    if (!repoPath) return;
    void RecoverChangeRequestReviews(repoPath)?.catch(() => {});
    return close;
  }, [close, repoPath]);

  const selectFile = useCallback((path: string | null) => {
    selection.current++;
    dispatch({ type: 'select', path });
  }, []);
  const present = useCallback((changes: Partial<ReviewPresentation>) => dispatch({ type: 'present', changes }), []);

  const check = useCallback(async () => {
    const displayed = current.current;
    // Focus can arrive after a switch retires the capture but before React
    // renders the new request. Only check the review that still owns its refs.
    if (!repoPath || displayed.phase !== 'ready' || owner.current?.handle !== displayed.snapshot.handle) return;
    if (load.current?.refresh) {
      load.current.recheck = true;
      return;
    }
    if (checking.current) {
      checking.current.recheck = true;
      return;
    }
    const operation: Check = { controller: new AbortController(), recheck: false };
    checking.current = operation;
    const { signal } = operation.controller;
    const { number } = displayed.request;
    let latest: GitHubChangeRequest | null;
    // Focus can return after GitHub sampled the tips but before the reply arrives.
    do {
      operation.recheck = false;
      try {
        const result = await query(GetChangeRequest(repoPath, number), signal);
        latest = result.success && result.changeRequest && sameRequest(displayed.request, result.changeRequest)
          ? result.changeRequest : null;
      } catch {
        latest = null;
      }
      if (signal.aborted) return;
    } while (operation.recheck);
    checking.current = null;
    dispatch({ type: 'checked', latest });
  }, [repoPath]);

  const watch = useCallback(() => {
    visible.current = true;
    // Returning to Reviews can mount the page and focus the window in one turn.
    let focused = false;
    const onFocus = () => {
      if (focused) return;
      focused = true;
      queueMicrotask(() => { focused = false; });
      void check();
    };
    window.addEventListener('focus', onFocus);
    // Returning from Home need not produce a window focus event.
    onFocus();
    return () => {
      visible.current = false;
      checking.current?.controller.abort();
      checking.current = null;
      window.removeEventListener('focus', onFocus);
    };
  }, [check]);

  const open = useCallback(async (entry: number | GitHubChangeRequest, retryFilePath?: string) => {
    if (!repoPath) return;
    const target = typeof entry === 'number' ? { number: entry } : entry;
    const { number } = target;
    if (load.current && sameRequest(load.current, target)) return;
    const previous = current.current;
    const same = previous.phase !== 'idle' && previous.request && sameRequest(previous.request, target);
    const retained = same && previous.phase === 'ready' ? previous : null;
    if (retained && (!retained.merge || finished(retained.status))) return;
    const known = typeof entry !== 'number' ? entry
      : same ? previous.request : requests.find(request => request.number === number) ?? null;
    const operation: Load = {
      number, url: known?.url || (same ? previous.request?.url : ''),
      controller: new AbortController(), refresh: !!retained, recheck: false,
    };
    function withHandoff(detail: GitHubChangeRequest) {
      operation.url ||= detail.url;
      return !detail.url && operation.url ? { ...detail, url: operation.url } : detail;
    }
    const { signal } = operation.controller;
    const selectionId = selection.current;
    checking.current?.controller.abort();
    checking.current = null;
    load.current?.controller.abort();
    load.current = operation;
    if (!retained) {
      owner.current?.retire();
      owner.current = null;
      dispatch({ type: 'open', request: known });
    } else dispatch({ type: 'refresh' });

    const fail = (code: GitHubChangeRequestErrorCode) => {
      if (!signal.aborted) dispatch({ type: 'failure', error: { code } });
    };
    const observe = (latest: GitHubChangeRequest) => {
      if (!retained) return false;
      dispatch({ type: 'checked', latest });
      return finished(latest.state);
    };

    try {
      // GitHub paginates a moving request. Retry one inconsistent initial read.
      for (let attempts = same ? 1 : 2; attempts > 0; attempts--) {
        const detail = await query(GetChangeRequest(repoPath, number), signal);
        if (signal.aborted) return;
        if (!detail.success || !detail.changeRequest) return fail(detail.errorCode);
        if (!sameRequest(operation, detail.changeRequest)) return fail('snapshot_stale');
        const request = withHandoff(detail.changeRequest);
        if (observe(request)) return;
        if (!retained) dispatch({ type: 'detail', request });
        if (!request.headRefOid || !request.baseRefOid || !request.headRefName || !request.baseRefName) {
          return fail('snapshot_unavailable');
        }
        const list = await query(ListChangeRequestFiles(repoPath, number), signal);
        if (signal.aborted) return;
        if (!list.success) return fail(list.errorCode);
        const inventory = { files: list.files, totalFiles: list.totalFiles, isTruncated: list.isTruncated };
        if (!retained) dispatch({ type: 'listed', inventory,
          restore: selectionId === selection.current && same ? retryFilePath : undefined });
        const fetched = await EnsureChangeRequestSnapshotsLocal(
          repoPath, number, request.baseRefName, request.headRefOid, request.isCrossRepository,
        ).catch(() => null);
        const snapshot = fetched?.snapshot;
        const candidate = snapshot?.handle ? createReviewReads(() => {
          void ReleaseChangeRequestReview(repoPath, snapshot.handle).catch(() => {});
        }) : null;
        let adopted = false;
        try {
          if (signal.aborted) return;
          if (!fetched) return fail('snapshot_unavailable');
          if (!fetched.success && fetched.errorCode !== 'snapshot_stale') return fail(fetched.errorCode);
          if (fetched.success && (!snapshot?.headOid || !snapshot.baseTipOid)) return fail('snapshot_unavailable');
          const moved = fetched.errorCode === 'snapshot_stale'
            || request.headRefOid !== snapshot?.headOid || request.baseRefOid !== snapshot?.baseTipOid;
          const confirmation = moved ? null : await query(GetChangeRequest(repoPath, number), signal).catch(() => null);
          if (signal.aborted) return;
          if (!moved && !confirmation?.success) return fail(confirmation?.errorCode ?? 'snapshot_unavailable');
          if (confirmation?.changeRequest && !sameRequest(operation, confirmation.changeRequest)) return fail('snapshot_stale');
          const latest = confirmation?.changeRequest ? withHandoff(confirmation.changeRequest) : null;
          if (latest && observe(latest)) return;
          const comparison = latest ? compareRequestTips(request, latest) : 'unknown';
          if (moved || comparison === 'moved') {
            if (attempts === 1) return fail('snapshot_stale');
            dispatch({ type: 'retry' });
            continue;
          }
          if (!candidate || !snapshot || !latest || comparison === 'unknown') return fail('snapshot_unavailable');
          const publish = (merge: ChangeRequestMerge | null) => {
            owner.current?.retire();
            owner.current = { ...candidate, handle: snapshot.handle };
            adopted = true;
            dispatch({ type: 'ready', evidence: { request: latest, inventory, snapshot }, merge });
          };
          // Diff can open before the first merge. Refresh swaps the whole review.
          if (!retained) publish(null);
          const merge = await PrepareChangeRequestMerge(repoPath, snapshot, list.files).catch(() => ({
            files: [], conflictCount: 0, errorCode: ErrorCode.GitHubChangeRequestErrorMergeUnavailable,
          }));
          if (signal.aborted) return;
          if (!retained) dispatch({ type: 'prepared', merge });
          else if (merge.errorCode) fail(merge.errorCode);
          else publish(merge);
          return;
        } finally {
          if (!adopted) candidate?.retire();
        }
      }
    } catch {
      fail('internal_error');
    } finally {
      if (load.current === operation) {
        load.current = null;
        if (operation.recheck && visible.current) recheck.current = true;
      }
    }
  }, [repoPath, requests]);

  useEffect(() => {
    if (!recheck.current || load.current) return;
    recheck.current = false;
    if (visible.current) void check();
  }, [check, session]);

  const refresh = useCallback(() => {
    const review = current.current;
    if (review.phase !== 'idle' && review.request) return open(review.request.number, review.path ?? undefined);
  }, [open]);

  const read = session.phase === 'ready' && owner.current?.handle === session.snapshot.handle ? owner.current.read : undefined;
  return useMemo(() => ({
    state,
    actions: { open, refresh, check, close, selectFile, present, watch, read },
    capabilities: {
      canRefresh: !!state.selectedChangeRequest && !finished(state.selectedChangeRequest.state)
        && state.phase !== 'loading' && !state.isRefreshingChangeRequest && (!state.changeRequestSnapshot || !!state.changeRequestMerge),
    },
  }), [state, open, refresh, check, close, selectFile, present, watch, read]);
}

export type ChangeRequestReview = ReturnType<typeof useChangeRequestReview>;
