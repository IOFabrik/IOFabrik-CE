import type { CancellablePromise } from '@wailsio/runtime';
import { CaptureACDComparison, CaptureFileComparison, ReadChangeRequestMedia } from '../../../../bindings/iofabrik/services/gitservice';
import { type ACDComparisonCapture, ComparisonRevision, ComparisonSourceKind, FileComparisonCapture, RawDiffResult } from '../../../../bindings/iofabrik/services/models';
import { receiveACDComparison } from '../../../viewers/components/diff/acd-comparison-transfer';
import { acdRawPaths } from '../../../viewers/components/diff/acd-comparison-path';
import type { DiffRenderRequest, DiffSide } from '../../../viewers/registry/diff-registry';
import { makeReviewACDCapture } from './review-acd-capture';
import { fixturePatch } from './review-patch';
import { savedFileMode, type ReviewFile, type ReviewSide, type ReviewSubject, type ReviewVersion } from './review-state';

export interface ReviewComparison {
  side: ReviewSide;
  heading: string;
  request: DiffRenderRequest;
  rawAvailable: boolean;
  error?: string;
  resultContent?: string;
}

function comparisonRevision(path: string, version: ReviewVersion): ComparisonRevision {
  switch (version.state) {
    case 'present': return new ComparisonRevision({ state: 'present', sourceKind: ComparisonSourceKind.ComparisonSourceFile,
      path, content: version.content ?? '', revision: version.fingerprint });
    case 'absent': return new ComparisonRevision({ state: 'absent', sourceKind: ComparisonSourceKind.ComparisonSourceAbsent, path, revision: version.fingerprint });
    case 'unavailable': return new ComparisonRevision({ state: 'unavailable', sourceKind: ComparisonSourceKind.ComparisonSourceUnavailable, path, error: version.error });
  }
}

function hasRawACDComparison(capture: ACDComparisonCapture): boolean {
  return capture.fileDiffs.some(record => !record.fileDiff.hasError && acdRawPaths(capture, record)
    && record.oldRevision.state !== 'unavailable' && record.newRevision.state !== 'unavailable');
}

function capturedBinarySide(revision: ComparisonRevision): DiffSide | undefined {
  const { path, binary } = revision;
  if (revision.state === 'absent') return { kind: 'missing', path };
  if (revision.state !== 'present' || !binary?.success || !binary.data) return;
  return { kind: 'captured-binary', path, identity: revision.revision,
    payload: { base64Data: binary.data, mimeType: binary.mimeType, size: binary.size } };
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
      return { ...comparison, rawAvailable: hasRawACDComparison(capture) };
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

async function readMediaSide(repoPath: string, version: ReviewVersion, path: string, signal: AbortSignal): Promise<DiffSide | undefined> {
  if (version.state === 'absent') return { kind: 'missing', path };
  if (!version.ref) return;
  signal.throwIfAborted();
  const file = await ReadChangeRequestMedia(repoPath, version.ref, path);
  if (!file.success || !file.data) return;
  return { kind: 'captured-binary', path, identity: version.ref,
    payload: { base64Data: file.data, mimeType: file.mimeType, size: file.size } };
}

/** Load immutable versions for the selected file. The fixture diff builder uses in-memory samples only. */
export function captureReviewComparisons(repoPath: string, file: ReviewFile, subject: ReviewSubject, signal: AbortSignal): Promise<ReviewComparison[]> {
  // A cancelled Wails call can settle before the Git reader stops. Hold
  // Change Request refs until the native read ends, then cancel any transfer.
  const read = <T>(operation: CancellablePromise<T>) => subject.kind === 'change-request' ? operation : operation.cancelOn(signal);
  const sides: readonly ReviewSide[] = file.conflicted ? ['current', 'incoming'] : ['incoming'];
  return Promise.all(sides.map(async side => {
    const before = file.conflicted ? file.base : file.current;
    const after = file.conflicted ? file[side] : file.merged ?? file.incoming;
    const newPath = after.path ?? file.branchPaths?.[side] ?? file.path;
    const basePath = before.path ?? file.previousPath ?? file.path;
    const oldPath = before.state === 'absent' ? newPath : basePath;
    const filePath = after.state === 'absent' ? oldPath : newPath;
    const status = before.state === 'absent' ? 'added' : after.state === 'absent' ? 'deleted' : oldPath !== filePath ? 'renamed' : 'modified';
    const request: DiffRenderRequest = {
      filePath, fileStatus: status, oldPath: oldPath !== filePath ? oldPath : undefined, showHeader: false, cacheContents: false,
    };
    const branch = side === 'current' ? subject.currentBranch : subject.incomingBranch;
    const heading = file.conflicted ? `Changes from ${branch}` : 'Diff';
    const comparison = { side, heading, request, rawAvailable: false };
    if (before.state === 'unavailable' || after.state === 'unavailable' || !before.ref || !after.ref) {
      const error = before.state === 'unavailable' ? before.error
        : after.state === 'unavailable' ? after.error : 'A captured revision is unavailable.';
      return { ...comparison, error };
    }

    const pair = { kind: 'local-merge', path: filePath, oldPath, oldRef: before.ref, newRef: after.ref, status };
    try {
      if (file.format === 'binary') {
        request.binary = true;
        request.oldSide = await readMediaSide(repoPath, before, oldPath, signal);
        request.newSide = before.ref === after.ref && oldPath === filePath && before.state === after.state
          ? request.oldSide : await readMediaSide(repoPath, after, filePath, signal);
        if (!request.oldSide || !request.newSide) return { ...comparison, error: 'Could not load the captured comparison.' };
        return comparison;
      }
      if (file.format === 'acd') {
        const capture = await receiveACDComparison(await read(CaptureACDComparison(repoPath, pair)), signal);
        if (capture.hasError) return { ...comparison, error: capture.error || 'Could not load the captured comparison.' };
        request.capture = { kind: 'acd', value: capture };
        return { ...comparison, rawAvailable: hasRawACDComparison(capture) };
      }

      const capture = await read(CaptureFileComparison(repoPath, pair));
      if (capture.hasError) return { ...comparison, error: capture.error || 'Could not load the captured comparison.' };
      if (file.format === 'l5x' && (capture.oldRevision.state === 'unavailable' || capture.newRevision.state === 'unavailable')) {
        return { ...comparison, error: capture.oldRevision.error || capture.newRevision.error || capture.fileDiff.error || 'Could not load the saved file.' };
      }
      if (capture.oldRevision.binary || capture.newRevision.binary) {
        request.oldSide = capturedBinarySide(capture.oldRevision);
        request.newSide = capturedBinarySide(capture.newRevision);
        if (!request.oldSide || !request.newSide) {
          return { ...comparison, error: capture.oldRevision.error || capture.newRevision.error || 'A content comparison is unavailable for this binary file.' };
        }
        request.binary = true;
        return comparison;
      }
      // The private text comparison uses regular temporary files. Its
      // addition/deletion header must reflect the actual captured mode.
      const mode = status === 'added' ? savedFileMode(after) : status === 'deleted' ? savedFileMode(before) : undefined;
      if (mode && mode !== '100644') {
        capture.fileDiff.rawDiff = capture.fileDiff.rawDiff.replace(/^(new|deleted) file mode 100644$/m, `$1 file mode ${mode}`);
      }
      if (file.format === 'l5x') {
        request.capture = { kind: 'l5x', value: capture };
      } else {
        request.fileDiff = capture.fileDiff;
        request.binary = capture.fileDiff.binary;
      }
      return { ...comparison, rawAvailable: !capture.fileDiff.hasError,
        resultContent: !capture.fileDiff.binary && capture.newRevision.state === 'present' ? capture.newRevision.content : undefined };
    } catch {
      return { ...comparison, error: 'Could not load the captured comparison.' };
    }
  }));
}
