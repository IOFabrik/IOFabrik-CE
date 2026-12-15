import { ComparisonRevision, ComparisonSourceKind, FileComparisonCapture, RawDiffResult } from '../../../../bindings/iofabrik/services/models';
import type { DiffRenderRequest, DiffSide } from '../../../viewers/registry/diff-registry';
import { makeReviewACDCapture } from './review-acd-capture';
import { fixturePatch } from './review-patch';
import type { ReviewFile, ReviewSide, ReviewSubject, ReviewVersion } from './review-state';

export interface ReviewComparison {
  side: ReviewSide;
  heading: string;
  request: DiffRenderRequest;
  rawAvailable: boolean;
  error?: string;
}

function comparisonRevision(path: string, version: ReviewVersion): ComparisonRevision {
  switch (version.state) {
    case 'present': return new ComparisonRevision({ state: 'present', sourceKind: ComparisonSourceKind.ComparisonSourceFile,
      path, content: version.content ?? '', revision: version.fingerprint });
    case 'absent': return new ComparisonRevision({ state: 'absent', sourceKind: ComparisonSourceKind.ComparisonSourceAbsent, path, revision: version.fingerprint });
    case 'unavailable': return new ComparisonRevision({ state: 'unavailable', sourceKind: ComparisonSourceKind.ComparisonSourceUnavailable, path, error: version.error });
  }
}

function binarySide(path: string, version: ReviewVersion): DiffSide | undefined {
  if (version.state === 'absent') return { kind: 'missing', path };
  if (version.state === 'present' && version.binary) return { kind: 'captured-binary', path, identity: version.fingerprint, payload: version.binary };
}

export function reviewDiffRequests(file: ReviewFile, subject: ReviewSubject): ReviewComparison[] {
  const sides: readonly ReviewSide[] = file.conflicted ? ['current', 'incoming'] : ['incoming'];
  const oldPath = file.previousPath ?? file.path;
  const before = file.base;
  return sides.map(side => {
    const after = file[side];
    const newPath = file.branchPaths?.[side] ?? file.path;
    const renamedFrom = oldPath === newPath ? undefined : oldPath;
    const availability = file.comparisons?.[side];
    const error = before.state === 'unavailable' ? before.error : after.state === 'unavailable' ? after.error : availability?.rawError;
    const status = before.state === 'absent' ? 'added' : after.state === 'absent' ? 'deleted' : renamedFrom ? 'renamed' : 'modified';
    const request: DiffRenderRequest = { filePath: newPath, fileStatus: status, oldPath: renamedFrom, showHeader: false, cacheContents: false };
    const branch = side === 'current' ? subject.currentBranch : subject.incomingBranch;
    const heading = file.conflicted ? `Changes from ${branch}` : 'Diff';
    const comparison = { side, heading, request, rawAvailable: !error };
    if (file.format === 'acd') {
      const capture = makeReviewACDCapture({ ...file, path: newPath, previousPath: renamedFrom }, before, after, error, availability?.prettyError);
      request.capture = { kind: 'acd', value: capture, readMode: 'bytes' };
      return { ...comparison, rawAvailable: capture.fileDiffs.some(record => !record.fileDiff.hasError) };
    }
    if (file.format === 'binary') {
      request.oldSide = binarySide(oldPath, before);
      request.newSide = binarySide(newPath, after);
      request.binary = true;
      return request.oldSide && request.newSide && !error ? comparison
        : { ...comparison, rawAvailable: false, error: error ?? 'A content comparison is unavailable for this binary file.' };
    }
    const oldRevision = comparisonRevision(oldPath, before);
    const newRevision = comparisonRevision(newPath, after);
    const fileDiff = new RawDiffResult({ path: newPath, oldPath: renamedFrom, status,
      hasError: Boolean(error), error, rawDiff: error ? '' : fixturePatch(oldRevision.content, newRevision.content) });
    if (file.format === 'l5x') {
      request.capture = { kind: 'l5x', value: new FileComparisonCapture({
        identity: JSON.stringify([oldPath, newPath, oldRevision.revision, newRevision.revision, error]), oldRevision, newRevision, fileDiff,
      }) };
      return comparison;
    }
    request.fileDiff = fileDiff;
    return { ...comparison, error };
  });
}
