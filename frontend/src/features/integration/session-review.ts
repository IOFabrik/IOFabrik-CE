import type { IntegrationSessionSnapshot, SessionReviewFile, SessionReviewVersion } from '../../../bindings/iofabrik/services/models';
import { reviewCapabilities } from '../../viewers/registry/viewer-registry';
import type { ReviewFile, ReviewSubject, ReviewVersion } from '../reviews/prototype/review-state';

export function reviewSubject(session: IntegrationSessionSnapshot): ReviewSubject {
  return {
    id: session.sessionId,
    kind: 'sync',
    title: 'Sync',
    currentBranch: session.sourceBranch,
    incomingBranch: session.upstream || session.targetBranch,
    description: 'Choose a complete version for each conflict.',
    actionLabel: 'Sync',
    readOnly: false,
  };
}

function version(side: SessionReviewVersion, fallbackPath: string): ReviewVersion {
  const path = side.path || fallbackPath;
  const { ref, state, mode, fingerprint } = side;
  if (state === 'absent') return { state, ref, path, fingerprint: 'absent' };
  if (state === 'present' && ref && fingerprint) {
    return { state, ref, path, fingerprint: mode ? `${mode}:${fingerprint}` : fingerprint };
  }
  return { state: 'unavailable', ref, path, error: 'This version could not be verified.' };
}

export function reviewFile(file: SessionReviewFile): ReviewFile {
  const { path, conflicted, status } = file;
  const previousPath = file.previousPath || (file.base.path !== path ? file.base.path : undefined);
  const current = version(file.current, conflicted ? path : previousPath || path);
  const incoming = version(file.incoming, path);
  return {
    id: path, path, conflicted, previousPath,
    branchPaths: { current: current.path, incoming: incoming.path },
    format: conflicted ? reviewCapabilities(path, 'diff', current.path, incoming.path, previousPath).format
      : reviewCapabilities(path).format,
    status: status === 'renamed' || status === 'added' || status === 'deleted' ? status : 'modified',
    base: version(file.base, previousPath || path), current, incoming,
    merged: !conflicted && file.merged ? version(file.merged, path) : undefined,
  };
}
