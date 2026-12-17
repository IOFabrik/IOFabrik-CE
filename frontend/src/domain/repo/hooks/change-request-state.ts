import type { ChangeRequestMerge, ChangeRequestMergeFile } from '../../../../bindings/iofabrik/services/models';
import type { ChangeRequestSnapshot, GitHubChangeRequest, GitHubChangeRequestError, GitHubChangeRequestFile } from '../context/RepoContext.types';
import { mergeFileCapabilities, reviewCapabilities } from '../../../viewers/registry/viewer-registry';
import type { PlcDisplayMode } from '../../../viewers/registry/diff-registry';

export interface ReviewPresentation {
  merged: boolean;
  mode: PlcDisplayMode;
  routine?: string | null;
  routineTitle?: string;
}
const defaultView: ReviewPresentation = { merged: false, mode: 'pretty' };
type Selection = { path: string | null; view: ReviewPresentation };
type Inventory = { files: GitHubChangeRequestFile[]; totalFiles: number; isTruncated: boolean };
type Evidence = Readonly<{ request: GitHubChangeRequest; inventory: Inventory; snapshot: ChangeRequestSnapshot }>;
type Ready = Evidence & {
  phase: 'ready';
  merge: ChangeRequestMerge | null;
  refresh: 'idle' | 'pending' | 'failed';
  freshness: 'current' | 'outdated' | 'unknown';
  checkFailed: boolean;
  status: string;
  live?: Pick<GitHubChangeRequest, 'isDraft' | 'reviewDecision' | 'mergeStateStatus' | 'reviewers' | 'updatedAt'>;
};

export type ReviewState = Selection & (
  | { phase: 'idle' }
  | { phase: 'loading'; request: GitHubChangeRequest | null; inventory?: Inventory }
  | { phase: 'failed'; request: GitHubChangeRequest | null; inventory?: Inventory; error: GitHubChangeRequestError }
  | Ready
);
export const idle: ReviewState = { phase: 'idle', path: null, view: defaultView };
type Event =
  | { type: 'open'; request: GitHubChangeRequest | null }
  | { type: 'retry' }
  | { type: 'detail'; request: GitHubChangeRequest }
  | { type: 'listed'; inventory: Inventory; restore?: string | null }
  | { type: 'refresh' }
  | { type: 'ready'; evidence: Evidence; merge: ChangeRequestMerge | null }
  | { type: 'prepared'; merge: ChangeRequestMerge }
  | { type: 'failure'; error: GitHubChangeRequestError }
  | { type: 'checked'; latest: GitHubChangeRequest | null }
  | { type: 'select'; path: string | null }
  | { type: 'present'; changes: Partial<ReviewPresentation> }
  | { type: 'close' };

export const finished = (state?: string) => state === 'CLOSED' || state === 'MERGED';

export function compareRequestTips(request: GitHubChangeRequest, latest: GitHubChangeRequest) {
  let incomplete = false;
  for (const key of ['headRefName', 'baseRefName', 'headRefOid', 'baseRefOid'] as const) {
    if (!latest[key]) incomplete = true;
    else if (latest[key] !== request[key]) return 'moved';
  }
  return incomplete ? 'unknown' : 'same';
}

function selectedPath(path: string | null, files: GitHubChangeRequestFile[]) {
  if (!path || files.some(file => file.path === path)) return path;
  const renamed = files.filter(file => file.status === 'renamed' && file.previousPath === path);
  return renamed.length === 1 ? renamed[0].path : null;
}

// A conflict without a verified common base uses the ordinary request Diff.
export function pairedConflict(row?: ChangeRequestMergeFile) {
  const conflict = row?.conflict;
  return conflict?.base?.ref && conflict.base.state !== 'unavailable' ? conflict : undefined;
}

// The displayed document and its refresh use the same path and viewer policy.
export function requestDocument(file: Pick<GitHubChangeRequestFile, 'path' | 'previousPath'>, row: ChangeRequestMergeFile | undefined, showMerged: boolean) {
  const conflict = pairedConflict(row);
  const merged = Boolean(!conflict && showMerged && row?.merged);
  const capabilities = conflict ? mergeFileCapabilities(conflict)
    : merged ? reviewCapabilities(row?.merged?.path || file.path, 'merged')
      : reviewCapabilities(file.path);
  return { conflict, merged, capabilities };
}

export function reviewReducer(state: ReviewState, event: Event): ReviewState {
  switch (event.type) {
    case 'close': return idle;
    case 'open': return { ...idle, phase: 'loading', request: event.request };
    case 'retry': return state.phase === 'loading' ? { ...state, inventory: undefined } : state;
    case 'detail': return state.phase === 'loading' ? { ...state, request: event.request } : state;
    case 'listed': return state.phase === 'loading' ? { ...state, inventory: event.inventory,
      path: selectedPath(event.restore === undefined ? state.path : event.restore, event.inventory.files) } : state;
    case 'select': return event.path === state.path ? state : { ...state, path: event.path, view: defaultView };
    case 'present': return { ...state, view: { ...state.view, ...event.changes } };
    case 'refresh': return state.phase === 'ready' ? { ...state, refresh: 'pending' } : state;
    case 'ready': {
      const path = selectedPath(state.path, event.evidence.inventory.files);
      const row = event.merge?.files.find(file => file.path === path);
      // A routine identifier belongs to one captured document. Never replay it against new content.
      const file = event.evidence.inventory.files.find(item => item.path === path);
      const document = file && requestDocument(file, row, state.view.merged);
      const previous = state.phase === 'ready' && state.inventory.files.find(item => item.path === path);
      const prior = previous && requestDocument(previous, state.merge?.files.find(item => item.path === path), state.view.merged);
      const sameRevision = prior && document && !!prior.conflict === !!document.conflict && prior.merged === document.merged
        && prior.capabilities.format === document.capabilities.format && previous.previousPath === file?.previousPath
        && state.phase === 'ready' && state.snapshot.headOid === event.evidence.snapshot.headOid
        && state.snapshot.baseTipOid === event.evidence.snapshot.baseTipOid
        && state.snapshot.baseOid === event.evidence.snapshot.baseOid && path === state.path;
      const view = { ...(document?.capabilities.pretty ? sameRevision ? state.view : { mode: state.view.mode } : defaultView),
        merged: document?.merged ?? false };
      return { ...event.evidence, phase: 'ready', path, view, merge: event.merge,
        status: event.evidence.request.state, refresh: 'idle', freshness: 'current', checkFailed: false };
    }
    case 'prepared': {
      if (state.phase !== 'ready') return state;
      const paired = pairedConflict(event.merge.files.find(file => file.path === state.path));
      // The paired organizer has its own routine identifiers.
      return { ...state, merge: event.merge, view: paired ? { mode: state.view.mode, merged: false } : state.view };
    }
    case 'failure': {
      const stale = event.error.code === 'snapshot_stale';
      if (state.phase === 'ready') return { ...state, refresh: 'failed', freshness: stale ? 'outdated' : state.freshness };
      if (state.phase !== 'loading') return state;
      return { ...state, phase: 'failed', error: event.error,
        ...(stale && { path: null, inventory: undefined }) };
    }
    case 'checked': {
      if (state.phase !== 'ready') return state;
      const latest = event.latest;
      const tips = latest ? compareRequestTips(state.request, latest) : 'unknown';
      const status = latest?.state || state.status;
      const checkFailed = tips === 'unknown' && !finished(status);
      const live = latest && tips === 'same' ? {
        isDraft: latest.isDraft, reviewDecision: latest.reviewDecision, mergeStateStatus: latest.mergeStateStatus,
        reviewers: latest.reviewers, updatedAt: latest.updatedAt,
      } : state.live;
      return { ...state, status, checkFailed, live,
        refresh: finished(status) ? 'idle' : state.refresh,
        freshness: state.freshness === 'outdated' || tips === 'moved' ? 'outdated' : checkFailed ? 'unknown' : 'current' };
    }
  }
}

const emptyFiles: GitHubChangeRequestFile[] = [];

// Derive the view from the lifecycle. Only the reducer owns transitions.
export function reviewModel(state: ReviewState) {
  const request = state.phase === 'idle' ? null : state.request;
  const inventory = state.phase === 'idle' ? undefined : state.inventory;
  const ready = state.phase === 'ready' ? state : undefined;
  const error = state.phase === 'failed' ? state.error : null;
  const status = ready?.status ?? request?.state;
  const stale = error?.code === 'snapshot_stale';
  return {
    phase: state.phase, freshness: ready?.freshness ?? (stale ? 'outdated' : 'unknown'),
    view: state.view,
    selectedChangeRequest: request && status && (ready?.live || status !== request.state)
      ? { ...request, ...ready?.live, state: status } : request,
    changeRequestFiles: inventory?.files ?? emptyFiles,
    changeRequestTotalFiles: inventory?.totalFiles ?? 0,
    isChangeRequestFilesTruncated: inventory?.isTruncated ?? false,
    selectedChangeRequestFilePath: state.path,
    isLoadingChangeRequestDetail: state.phase === 'loading' && !inventory,
    isPreparingChangeRequestSnapshot: state.phase === 'loading' && !!inventory,
    changeRequestDetailError: inventory ? null : error,
    changeRequestSnapshotError: inventory || stale ? error : null,
    changeRequestSnapshot: ready?.snapshot ?? null,
    changeRequestMerge: ready?.merge ?? null,
    changeRequestStale: ready?.freshness === 'outdated' || stale,
    changeRequestCheckFailed: ready?.checkFailed ?? false,
    changeRequestRefreshFailed: ready?.refresh === 'failed',
    isRefreshingChangeRequest: ready?.refresh === 'pending',
  } as const;
}
