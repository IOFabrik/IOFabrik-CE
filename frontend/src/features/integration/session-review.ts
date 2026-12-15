import { CaptureACDComparison, CaptureFileComparison } from '../../../bindings/iofabrik/services/gitservice';
import type { IntegrationSessionSnapshot, SessionReviewFile, SessionReviewVersion } from '../../../bindings/iofabrik/services/models';
import type { ReviewComparison } from '../reviews/prototype/review-diff-request';
import type { ReviewFile, ReviewSide, ReviewSubject, ReviewVersion } from '../reviews/prototype/review-state';

export function reviewSubject(session: IntegrationSessionSnapshot): ReviewSubject {
  const sync = session.updateKind === 'default-sync';
  return {
    id: session.sessionId,
    kind: sync ? 'sync' : 'merge-recovery',
    title: sync ? 'Sync' : 'Resume merge',
    currentBranch: session.sourceBranch,
    incomingBranch: session.upstream || session.targetBranch,
    description: 'Choose a complete version for each conflict.',
    actionLabel: sync ? 'Sync' : 'Finish merge',
    readOnly: false,
  };
}

function version(side: SessionReviewVersion): ReviewVersion {
  if (side.state === 'present' || side.state === 'absent') {
    return { state: side.state, fingerprint: side.fingerprint };
  }
  return { state: 'unavailable', error: 'This version could not be verified.' };
}

export function reviewFile(file: SessionReviewFile): ReviewFile {
  const ext = file.path.split('.').pop()?.toLowerCase();
  return {
    id: file.path, path: file.path, conflicted: file.conflicted,
    previousPath: file.base.path,
    branchPaths: { current: file.current.path, incoming: file.incoming.path },
    format: ext === 'acd' || ext === 'l5x' ? ext : 'text',
    status: file.base.path ? 'renamed' : file.base.state === 'absent' ? 'added' : file.incoming.state === 'absent' ? 'deleted' : 'modified',
    base: version(file.base), current: version(file.current), incoming: version(file.incoming),
  };
}

// Read the two immutable comparisons independently. A missing visualization
// does not invalidate a whole-file version verified by the session service.
export function captureSessionFile(repo: string, subject: ReviewSubject, file: SessionReviewFile,
  signal: AbortSignal): Promise<ReviewComparison[]> {
  const sides: ReviewSide[] = file.conflicted ? ['current', 'incoming'] : ['incoming'];
  const { format } = reviewFile(file);
  const showModes = file.current.mode && file.incoming.mode && file.current.mode !== file.incoming.mode;
  return Promise.all(sides.map(async side => {
    const branch = side === 'current' ? subject.currentBranch : subject.incomingBranch;
    const after = file[side];
    const filePath = after.path || file.path;
    const oldPath = file.base.path || file.path;
    const status = filePath !== oldPath ? 'renamed' : file.base.state === 'absent' ? 'added' : after.state === 'absent' ? 'deleted' : 'modified';
    const mode = !showModes ? '' : after.mode === '100755' ? ' · Executable file' : ' · Regular file';
    const pair: ReviewComparison = {
      side, heading: file.conflicted ? `Changes from ${branch}${mode}` : 'Diff',
      request: { filePath, oldPath: oldPath !== filePath ? oldPath : undefined, fileStatus: status, showHeader: false, cacheContents: false },
      rawAvailable: false,
    };
    if (file.base.state === 'unavailable' || after.state === 'unavailable') {
      return { ...pair, error: 'This version could not be verified.' };
    }
    const request = { kind: 'refs', path: filePath, oldPath, oldRef: file.base.ref, newRef: after.ref, status };
    try {
      if (format === 'acd') {
        const value = await CaptureACDComparison(repo, request).cancelOn(signal);
        if (value.hasError) return { ...pair, error: value.error || 'Could not load this comparison.' };
        pair.request.capture = { kind: 'acd', value };
        pair.rawAvailable = value.fileDiffs.some(record => !record.fileDiff.hasError);
      } else {
        const value = await CaptureFileComparison(repo, request).cancelOn(signal);
        if (value.hasError) return { ...pair, error: value.error || 'Could not load this comparison.' };
        if (format === 'l5x') pair.request.capture = { kind: 'l5x', value };
        else pair.request.fileDiff = value.fileDiff;
        pair.rawAvailable = !value.fileDiff.hasError && !value.fileDiff.binary;
        if (value.fileDiff.binary) {
          pair.request.binary = true;
          pair.error = 'A content comparison is unavailable for this binary file.';
        }
      }
    } catch {
      pair.error = 'Could not load this comparison. Try again.';
    }
    return pair;
  }));
}
