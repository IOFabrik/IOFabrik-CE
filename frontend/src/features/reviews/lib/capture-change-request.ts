import { ReadChangeRequestMedia } from '../../../../bindings/iofabrik/services/gitservice';
import { isACDPreviewSourcePath } from '../../../domain/repo/preview-path';
import { EnsureChangeRequestFileContent } from '../../../domain/repo/services/repo-commands';
import { reviewCapabilities } from '../../../viewers/registry/viewer-registry';
import type { DiffSide } from '../../../viewers/registry/diff-registry';
import { buildChangeRequestDiffRequest } from '../../../viewers/registry/diff-request-adapters';
import { receiveACDComparison } from '../../../viewers/components/diff/acd-comparison-transfer';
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
  signal.throwIfAborted();
  const file = await ReadChangeRequestMedia(repoPath, side.ref, side.path);
  if (!file.success || !file.data) return;
  return { kind: 'captured-binary', path: side.path, identity: side.ref,
    payload: { base64Data: file.data, mimeType: file.mimeType, size: file.size } };
}

// A clean request compares the base to the source. A preview reads the
// prepared tree on both sides, so it never needs the destination checkout.
export async function captureChangeRequestFile(
  subject: ReviewSubject,
  input: Parameters<typeof buildChangeRequestDiffRequest>[0] & { repoPath: string; view?: 'diff' | 'merged' },
  signal: AbortSignal,
): Promise<ReviewComparison> {
  const { repoPath, filePath, baseRef, headRef, oldPath } = input;
  const diff = buildChangeRequestDiffRequest(input);
  const state = diff.fileStatus;
  const { format } = reviewCapabilities(filePath, input.view);
  if (format === 'binary') {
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
  signal.throwIfAborted();
  // Wails cancellation rejects before the Go reader has stopped. Once a Git
  // read starts, wait for its real completion before releasing the capture.
  const [comparison] = await captureReviewComparisons(repoPath, {
    id: filePath, path: filePath, previousPath: oldPath,
    format,
    status: state === 'added' || state === 'deleted' || state === 'renamed' ? state : 'modified',
    conflicted: false, base: before, current: before, incoming: after,
  }, subject, new AbortController().signal);
  const { capture } = comparison.request;
  if (capture?.kind === 'acd' && capture.value.transferId) {
    // Both Diff and Merged Preview consume the same completed, immutable pair.
    const value = await receiveACDComparison(capture.value, signal);
    return { ...comparison, request: { ...comparison.request, capture: { ...capture, value } } };
  }
  return comparison;
}
