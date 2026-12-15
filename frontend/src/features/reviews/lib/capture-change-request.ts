import type { GitHubChangeRequest } from '../../../domain/repo/context/RepoContext.types';
import { isACDPreviewSourcePath } from '../../../domain/repo/preview-path';
import { fileKindFromPath } from '../../../shared/constants/file-types';
import { buildChangeRequestDiffRequest } from '../../../viewers/registry/diff-request-adapters';
import { captureReviewComparisons } from '../prototype/review-diff-request';
import type { ReviewFile, ReviewVersion } from '../prototype/review-state';

// A clean request compares the base to the source. A preview reads the
// prepared tree on both sides, so it never needs the destination checkout.
export async function captureChangeRequestFile(
  request: GitHubChangeRequest,
  input: Parameters<typeof buildChangeRequestDiffRequest>[0] & { repoPath: string },
  signal: AbortSignal,
) {
  const { repoPath, filePath, baseRef, headRef, oldPath } = input;
  const diff = buildChangeRequestDiffRequest(input);
  const state = diff.fileStatus;
  const before: ReviewVersion = { state: state === 'added' ? 'absent' : 'present',
    ref: baseRef, path: oldPath || filePath, fingerprint: baseRef };
  const after: ReviewVersion = { state: state === 'deleted' ? 'absent' : 'present',
    ref: headRef, path: filePath, fingerprint: headRef };
  const kind = fileKindFromPath(filePath);
  const format: ReviewFile['format'] = isACDPreviewSourcePath(filePath) ? 'acd'
    : kind === 'l5x' ? 'l5x' : kind === 'image' || kind === 'pdf' || kind === 'model3d' ? 'binary' : 'text';
  const [comparison] = await captureReviewComparisons(repoPath, {
    id: filePath, path: filePath, previousPath: oldPath, format,
    status: state === 'added' || state === 'deleted' || state === 'renamed' ? state : 'modified',
    conflicted: false, base: before, current: before, incoming: after,
  }, {
    id: String(request.number), kind: 'change-request', title: request.title, description: request.body ?? '',
    currentBranch: request.baseRefName, incomingBranch: request.headRefName,
    actionLabel: 'Open on GitHub', requestUrl: request.url, readOnly: true,
  }, signal);
  return comparison;
}
