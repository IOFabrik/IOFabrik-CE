import type { LocalMergeFile, LocalMergeVersion } from '../../../../bindings/iofabrik/services/models';
import { mergeFileCapabilities } from '../../../viewers/registry/viewer-registry';
import type { ReviewFile, ReviewVersion } from '../prototype/review-state';

export function reviewVersion(side: LocalMergeVersion, fallback: string): ReviewVersion {
  const path = side.path || fallback;
  const { ref, state, mode, fingerprint } = side;
  if (state === 'absent') return { state, ref, path, fingerprint: 'absent' };
  if (state === 'present' && ref && fingerprint) return { state, ref, path, mode, fingerprint };
  return { state: 'unavailable', ref, path, error: side.error || 'This version could not be verified.' };
}

// A clean file compares Current with the result. A conflict compares both
// pinned sides with their base, including any previous path from a rename.
export function reviewFile(file: Omit<LocalMergeFile, 'status'> & { status?: string }): ReviewFile {
  const { path, conflicted, status } = file;
  const previousPath = file.previousPath || (conflicted && file.base.path !== path ? file.base.path : undefined);
  const current = reviewVersion(file.current, conflicted ? path : previousPath || path);
  const incoming = reviewVersion(file.incoming, path);
  return {
    id: path, path, conflicted, previousPath,
    branchPaths: { current: current.path, incoming: incoming.path },
    format: mergeFileCapabilities(file).format,
    status: status === 'renamed' || status === 'added' || status === 'deleted' ? status : 'modified',
    base: reviewVersion(file.base, previousPath || path), current, incoming,
    merged: !conflicted && file.merged ? reviewVersion(file.merged, path) : undefined,
  };
}
