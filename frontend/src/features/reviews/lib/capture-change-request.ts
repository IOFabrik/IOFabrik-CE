import { ReadChangeRequestMedia } from '../../../../bindings/iofabrik/services/gitservice';
import { isACDPreviewSourcePath } from '../../../domain/repo/preview-path';
import { EnsureChangeRequestFileContent } from '../../../domain/repo/services/repo-commands';
import { fileKindFromPath } from '../../../shared/constants/file-types';
import { acdComparisonPath } from '../../../viewers/components/diff/acd-comparison-path';
import type { DiffSide } from '../../../viewers/registry/diff-registry';
import { buildChangeRequestDiffRequest } from '../../../viewers/registry/diff-request-adapters';
import { captureReviewComparisons, type ReviewComparison } from '../prototype/review-diff-request';
import type { ReviewSubject, ReviewVersion } from '../prototype/review-state';

export async function checkChangeRequestContent(repoPath: string, oldRef: string, oldPath: string, newRef: string, newPath: string) {
  // ACD capture verifies the signed preview against the pointer's digest.
  // The original project never crosses the bridge or needs downloading.
  if (isACDPreviewSourcePath(newPath || oldPath)) return;
  return EnsureChangeRequestFileContent(repoPath, oldRef, oldPath, newRef, newPath);
}

async function mediaSide(repoPath: string, side: DiffSide | undefined, signal: AbortSignal): Promise<DiffSide | undefined> {
  if (side?.kind !== 'ref') return side;
  const file = await ReadChangeRequestMedia(repoPath, side.ref, side.path).cancelOn(signal);
  if (!file.success || !file.data) return;
  return { kind: 'captured-binary', path: side.path, identity: side.ref,
    payload: { base64Data: file.data, mimeType: file.mimeType, size: file.size } };
}

// A clean request compares the base to the source. A preview reads the
// prepared tree on both sides, so it never needs the destination checkout.
export async function captureChangeRequestFile(
  subject: ReviewSubject,
  input: Parameters<typeof buildChangeRequestDiffRequest>[0] & { repoPath: string },
  signal: AbortSignal,
): Promise<ReviewComparison> {
  const { repoPath, filePath, baseRef, headRef, oldPath } = input;
  const diff = buildChangeRequestDiffRequest(input);
  const state = diff.fileStatus;
  const kind = fileKindFromPath(filePath);
  const acd = acdComparisonPath(filePath);
  if (!acd && kind === 'unknown' && diff.fileDiff) {
    return { side: 'incoming', heading: 'Diff', rawAvailable: true, request: diff };
  }
  // A generated file has project navigation in Diff. Its own merged
  // contents stay readable even if the owning ACD cannot be reconstructed.
  const physicalPreview = acd?.relative && baseRef === headRef;
  if (!acd && (kind === 'image' || kind === 'pdf' || kind === 'model3d')) {
    // Change Requests allow larger media than the text comparison budget.
    // Hydration has already run against the exact supplying commits.
    const oldSide = await mediaSide(repoPath, diff.oldSide, signal);
    const newSide = await mediaSide(repoPath, diff.newSide, signal);
    return {
      side: 'incoming', heading: 'Diff', rawAvailable: false,
      request: { repoPath, filePath, oldSide, newSide, cacheContents: false, showHeader: false, binary: true },
      error: !oldSide || !newSide ? 'Could not verify this file. Try again or open the Change Request on GitHub.' : undefined,
    };
  }
  const before: ReviewVersion = { state: state === 'added' ? 'absent' : 'present',
    ref: baseRef, path: oldPath || filePath, fingerprint: baseRef };
  const after: ReviewVersion = { state: state === 'deleted' ? 'absent' : 'present',
    ref: headRef, path: filePath, fingerprint: headRef };
  const [comparison] = await captureReviewComparisons(repoPath, {
    id: filePath, path: filePath, previousPath: oldPath,
    format: physicalPreview ? 'text' : acd ? 'acd' : kind === 'l5x' ? 'l5x' : 'text',
    status: state === 'added' || state === 'deleted' || state === 'renamed' ? state : 'modified',
    conflicted: false, base: before, current: before, incoming: after,
  }, subject, signal);
  return comparison;
}
