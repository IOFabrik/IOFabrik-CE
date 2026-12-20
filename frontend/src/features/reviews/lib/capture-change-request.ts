import type { LocalMergeFile, LocalMergeVersion } from '../../../../bindings/iofabrik/services/models';
import { isACDPreviewSourcePath } from '../../../domain/repo/preview-path';
import { EnsureChangeRequestFileContent } from '../../../domain/repo/services/repo-commands';
import { mergeFileCapabilities, reviewCapabilities } from '../../../viewers/registry/viewer-registry';
import { buildChangeRequestDiffRequest } from '../../../viewers/registry/diff-request-adapters';
import { captureReviewComparisons, type ReviewComparison } from '../prototype/review-diff-request';
import { reviewVersion } from './review-file';
import type { ReviewSubject, ReviewVersion } from '../prototype/review-state';

export async function checkChangeRequestContent(repoPath: string, oldRef: string, oldPath: string, newRef: string, newPath: string) {
  // ACD capture verifies the signed preview against the pointer's digest.
  // The original project never crosses the bridge or needs downloading.
  if (isACDPreviewSourcePath(newPath || oldPath)) return;
  return EnsureChangeRequestFileContent(repoPath, oldRef, oldPath, newRef, newPath);
}

// A clean request compares the base to the source. A preview reads the
// prepared tree on both sides, so it never needs the destination checkout.
export async function captureChangeRequestFile(
  subject: ReviewSubject,
  input: Parameters<typeof buildChangeRequestDiffRequest>[0] & { repoPath: string; view?: 'diff' | 'merged'; conflict?: LocalMergeFile; before?: LocalMergeVersion; after?: LocalMergeVersion },
  signal: AbortSignal,
): Promise<ReviewComparison> {
  const { repoPath, filePath, baseRef, headRef, oldPath } = input;
  const diff = buildChangeRequestDiffRequest(input);
  const state = diff.fileStatus;
  const paired = input.conflict && mergeFileCapabilities(input.conflict);
  const { format } = paired ?? reviewCapabilities(filePath, input.view);
  // Diff can open before merge preparation completes. Until then the exact
  // revision and path identify the file, with no inferred file mode.
  const before: ReviewVersion = input.before ? reviewVersion(input.before, oldPath || filePath) : { state: state === 'added' ? 'absent' : 'present',
    ref: baseRef, path: oldPath || filePath, fingerprint: baseRef };
  const after: ReviewVersion = input.after ? reviewVersion(input.after, filePath) : { state: state === 'deleted' ? 'absent' : 'present',
    ref: headRef, path: filePath, fingerprint: headRef };
  signal.throwIfAborted();
  const [comparison] = await captureReviewComparisons(repoPath, {
    id: filePath, path: filePath, previousPath: oldPath,
    format,
    status: state === 'added' || state === 'deleted' || state === 'renamed' ? state : 'modified',
    conflicted: false, base: before, current: before, incoming: after,
  }, subject, signal);
  return comparison;
}
