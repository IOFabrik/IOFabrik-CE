import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChangeRequestMerge } from '../../../../bindings/iofabrik/services/models';
import { EnsureChangeRequestSnapshotsLocal, PrepareChangeRequestMerge } from '../services/repo-commands';
import { GetChangeRequest, ListChangeRequestFiles } from '../services/repo-queries';
import type {
  ChangeRequestSnapshot, GitHubChangeRequest, GitHubChangeRequestError, GitHubChangeRequestFile,
} from '../context/RepoContext.types';

export interface ChangeRequestReview {
  selectedChangeRequest: GitHubChangeRequest | null;
  changeRequestFiles: GitHubChangeRequestFile[];
  changeRequestTotalFiles: number;
  isChangeRequestFilesTruncated: boolean;
  selectedChangeRequestFilePath: string | null;
  isLoadingChangeRequestDetail: boolean;
  changeRequestDetailError: GitHubChangeRequestError | null;
  changeRequestSnapshot: ChangeRequestSnapshot | null;
  changeRequestMerge: ChangeRequestMerge | null;
  isPreparingChangeRequestSnapshot: boolean;
  changeRequestSnapshotError: GitHubChangeRequestError | null;
  changeRequestStale: boolean;
  changeRequestCheckFailed: boolean;
  changeRequestRefreshFailed: boolean;
  isRefreshingChangeRequest: boolean;
}

const empty: ChangeRequestReview = {
  selectedChangeRequest: null,
  changeRequestFiles: [],
  changeRequestTotalFiles: 0,
  isChangeRequestFilesTruncated: false,
  selectedChangeRequestFilePath: null,
  isLoadingChangeRequestDetail: false,
  changeRequestDetailError: null,
  changeRequestSnapshot: null,
  changeRequestMerge: null,
  isPreparingChangeRequestSnapshot: false,
  changeRequestSnapshotError: null,
  changeRequestStale: false,
  changeRequestCheckFailed: false,
  changeRequestRefreshFailed: false,
  isRefreshingChangeRequest: false,
};

function sameRequestTips(request: GitHubChangeRequest, latest: GitHubChangeRequest) {
  return request.headRefName === latest.headRefName && request.baseRefName === latest.baseRefName
    && request.headRefOid === latest.headRefOid && request.baseRefOid === latest.baseRefOid;
}

export function useChangeRequestReview(repoPath: string | null, requests: GitHubChangeRequest[]) {
  const [review, setReview] = useState(empty);
  const load = useRef(0);
  const check = useRef(0);
  const pendingFocus = useRef(false);
  const selection = useRef(0);
  const current = useRef(review);
  current.current = review;

  const returnToChangeRequestOverview = useCallback(() => {
    load.current++;
    check.current++;
    pendingFocus.current = false;
    setReview(empty);
  }, []);

  const selectChangeRequestFile = useCallback((path: string | null) => {
    selection.current++;
    setReview(previous => ({ ...previous, selectedChangeRequestFilePath: path }));
  }, []);

  const checkChangeRequestUpdates = useCallback(async () => {
    const { selectedChangeRequest: request, changeRequestSnapshot, isRefreshingChangeRequest } = current.current;
    if (!repoPath || !request || !changeRequestSnapshot) return;
    if (isRefreshingChangeRequest) {
      pendingFocus.current = true;
      return;
    }
    const id = ++check.current;
    const result = await GetChangeRequest(repoPath, request.number).catch(() => null);
    if (id !== check.current) return;
    if (!result?.success || !result.changeRequest) {
      setReview(previous => ({ ...previous, changeRequestCheckFailed: true }));
      return;
    }
    const latest = result.changeRequest;
    const verified = Boolean(latest.headRefOid && latest.baseRefOid);
    setReview(previous => ({
      ...previous,
      changeRequestStale: previous.changeRequestStale || (verified && !sameRequestTips(request, latest)),
      changeRequestCheckFailed: !verified && latest.state === 'OPEN',
      selectedChangeRequest: request.state === latest.state ? request : { ...request, state: latest.state },
    }));
  }, [repoPath]);

  useEffect(() => {
    if (!review.changeRequestSnapshot) return;
    const onFocus = () => { void checkChangeRequestUpdates(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [checkChangeRequestUpdates, review.changeRequestSnapshot]);

  useEffect(() => {
    if (review.isRefreshingChangeRequest || !pendingFocus.current) return;
    pendingFocus.current = false;
    void checkChangeRequestUpdates();
  }, [checkChangeRequestUpdates, review.isRefreshingChangeRequest]);

  const selectChangeRequest = useCallback(async (entry: number | GitHubChangeRequest, retryFilePath?: string) => {
    if (!repoPath) return;
    const number = typeof entry === 'number' ? entry : entry.number;
    const id = ++load.current;
    check.current++;
    const selectionId = selection.current;
    const previous = current.current;
    const sameRequest = previous.selectedChangeRequest?.number === number;
    const retained = sameRequest && previous.changeRequestSnapshot ? previous.selectedChangeRequest : null;
    const known = typeof entry !== 'number' ? entry
      : sameRequest ? previous.selectedChangeRequest : requests.find(request => request.number === number);
    const active = () => id === load.current;
    setReview(retained
      ? { ...previous, isRefreshingChangeRequest: true, changeRequestRefreshFailed: false }
      : { ...empty, isLoadingChangeRequestDetail: true });

    const fail = (error: GitHubChangeRequestError, snapshot = false) => {
      if (!active()) return;
      const stale = error.code === 'snapshot_stale';
      setReview(state => retained ? {
        ...state, isRefreshingChangeRequest: false, changeRequestRefreshFailed: true,
        changeRequestStale: state.changeRequestStale || stale,
      } : {
        ...state, isLoadingChangeRequestDetail: false, isPreparingChangeRequestSnapshot: false,
        selectedChangeRequest: state.selectedChangeRequest ?? known ?? null,
        changeRequestDetailError: snapshot && !stale ? null : error,
        changeRequestSnapshotError: snapshot ? error : null,
        changeRequestStale: stale,
        ...(stale && { changeRequestFiles: [], selectedChangeRequestFilePath: null }),
      });
    };

    const updateRetained = (latest: GitHubChangeRequest) => {
      if (!retained) return false;
      const closed = latest.state === 'CLOSED' || latest.state === 'MERGED';
      const moved = Boolean(latest.headRefOid && latest.baseRefOid && !sameRequestTips(retained, latest));
      if (closed || moved) setReview(state => ({
        ...state, changeRequestStale: state.changeRequestStale || moved, isRefreshingChangeRequest: !closed,
        selectedChangeRequest: closed ? { ...retained, state: latest.state } : retained,
        changeRequestCheckFailed: false,
      }));
      return closed;
    };

    // GitHub paginates a moving request. Only publish a comparison after the
    // file list, fetched commits and request metadata agree on both tips.
    const capture = async (retry: boolean): Promise<void> => {
      const detail = await GetChangeRequest(repoPath, number);
      if (!active()) return;
      if (!detail.success || !detail.changeRequest) return fail({ code: detail.errorCode });
      const request = detail.changeRequest;
      if (updateRetained(request)) return;
      if (!retained) setReview(state => ({ ...state, selectedChangeRequest: request }));
      const list = await ListChangeRequestFiles(repoPath, number);
      if (!active()) return;
      if (!list.success) return fail({ code: list.errorCode });
      const inventory = {
        selectedChangeRequest: request, changeRequestFiles: list.files,
        changeRequestTotalFiles: list.totalFiles, isChangeRequestFilesTruncated: list.isTruncated,
      };
      const selectedPath = (state: ChangeRequestReview) => {
        const path = selectionId === selection.current && sameRequest && retryFilePath !== undefined
          ? retryFilePath : state.selectedChangeRequestFilePath;
        return list.files.some(file => file.path === path) ? path : null;
      };
      if (!retained) setReview(state => ({
        ...state, ...inventory, selectedChangeRequestFilePath: selectedPath(state),
        isLoadingChangeRequestDetail: false, isPreparingChangeRequestSnapshot: true,
      }));
      const fetched = await EnsureChangeRequestSnapshotsLocal(
        repoPath, number, request.baseRefName, request.headRefOid, request.isCrossRepository,
      ).catch(() => null);
      if (!active()) return;
      if (!fetched) return fail({ code: 'snapshot_unavailable' }, true);
      const snapshot = fetched.snapshot;
      if (!fetched.success && fetched.errorCode !== 'snapshot_stale') return fail({ code: fetched.errorCode }, true);
      const moved = !snapshot || fetched.errorCode === 'snapshot_stale'
        || request.headRefOid !== snapshot.headOid || request.baseRefOid !== snapshot.baseTipOid;
      const confirmation = moved ? null : await GetChangeRequest(repoPath, number).catch(() => null);
      if (!active()) return;
      if (!moved && !confirmation?.success) return fail({ code: confirmation?.errorCode ?? 'snapshot_unavailable' }, true);
      if (confirmation?.changeRequest && updateRetained(confirmation.changeRequest)) return;
      if (!snapshot || moved || !confirmation?.changeRequest || !sameRequestTips(request, confirmation.changeRequest)) {
        if (retry) {
          setReview(state => ({ ...state, isLoadingChangeRequestDetail: true, changeRequestFiles: [],
            changeRequestTotalFiles: 0, isChangeRequestFilesTruncated: false }));
          return capture(false);
        }
        return fail({ code: 'snapshot_stale' }, true);
      }
      const captured = {
        ...empty, ...inventory, selectedChangeRequest: confirmation.changeRequest, changeRequestSnapshot: snapshot,
      };
      // Initial Diff can open immediately. During refresh keep the entire
      // previous review, including a selected result, until its replacement is ready.
      if (!retained) setReview(state => ({ ...captured, selectedChangeRequestFilePath: selectedPath(state) }));
      const merge = await PrepareChangeRequestMerge(repoPath, snapshot, list.files).catch(() => ({
        files: [], conflictCount: 0, error: 'Could not prepare Merged Preview. Refresh the review to try again.',
      }));
      if (!retained) {
        // A refresh may have started while this snapshot was still being
        // prepared. Publish the result only while that same snapshot is visible.
        setReview(state => state.changeRequestSnapshot === snapshot ? { ...state, changeRequestMerge: merge } : state);
        return;
      }
      if (!active()) return;
      if (merge.error) return fail({ code: 'snapshot_unavailable' });
      setReview(state => ({
        ...captured, selectedChangeRequestFilePath: selectedPath(state), changeRequestMerge: merge,
      }));
    };
    try {
      await capture(!retained && !sameRequest);
    } catch {
      fail({ code: 'internal_error' });
    }
  }, [repoPath, requests]);

  return { review, selectChangeRequest, selectChangeRequestFile, returnToChangeRequestOverview, checkChangeRequestUpdates };
}
