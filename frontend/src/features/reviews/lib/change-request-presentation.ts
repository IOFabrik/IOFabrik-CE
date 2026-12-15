import type {
  GitHubChangeRequestErrorCode,
  GitHubChangeRequestFile,
} from '../../../domain/repo/context/RepoContext.types';

export type ChangeRequestReviewStatus = 'approved' | 'changes-requested' | 'pending' | 'unavailable';

export interface ChangeRequestErrorCopy {
  title: string;
  detail: string;
}

function extensionFromPath(filePath: string): string {
  const fileName = filePath.split(/[/\\]/).pop() ?? '';
  const separator = fileName.lastIndexOf('.');
  return separator > 0 ? fileName.slice(separator + 1).toLowerCase() : '';
}

export function reviewStatusFromDecision(decision: string | null | undefined): ChangeRequestReviewStatus {
  switch ((decision ?? '').toUpperCase()) {
    case 'APPROVED':
      return 'approved';
    case 'CHANGES_REQUESTED':
      return 'changes-requested';
    case 'REVIEW_REQUIRED':
      return 'pending';
    default:
      return 'unavailable';
  }
}

/** Short label for compact surfaces such as table cells and badges. */
export function reviewStatusLabel(status: ChangeRequestReviewStatus): string {
  switch (status) {
    case 'approved':
      return 'Approved';
    case 'changes-requested':
      return 'Changes requested';
    case 'pending':
      return 'Review pending';
    default:
      return 'Not available';
  }
}

/** Review status shown in Request details. */
export function reviewStatusDetail(status: ChangeRequestReviewStatus): string {
  if (status === 'unavailable') {
    return 'Review status not available yet.';
  }
  return reviewStatusLabel(status);
}

/**
 * GitHub reports merge readiness as raw GraphQL enum values. Translate them for
 * users who do not think in Git or GitHub terminology.
 */
export function mergeReadinessLabel(mergeStateStatus: string | null | undefined): string | undefined {
  switch ((mergeStateStatus ?? '').toUpperCase()) {
    case 'CLEAN':
      return 'Ready to merge on GitHub';
    case 'HAS_HOOKS':
      return 'GitHub applies additional rules during merge';
    case 'UNSTABLE':
      return 'Some GitHub checks have yet to pass';
    case 'BEHIND':
      return 'Needs the latest changes from the target branch';
    case 'BLOCKED':
      return 'Merge blocked on GitHub';
    case 'DIRTY':
      return 'Conflicts must be resolved before merging';
    case 'DRAFT':
      return 'Still a draft on GitHub';
    default:
      return undefined;
  }
}

export function changeRequestOverviewStatus(
  requestState: string | undefined,
  reviewStatus: ChangeRequestReviewStatus,
  mergeState: string | undefined,
): string {
  if (requestState === 'MERGED') return 'Merged';
  if (requestState === 'CLOSED') return 'Closed';
  if (mergeState === 'DRAFT') return 'Draft';
  if (reviewStatus === 'changes-requested') return reviewStatusLabel(reviewStatus);
  if (mergeState === 'DIRTY') return 'Files have conflicts';
  if (reviewStatus === 'pending' && mergeState !== 'BEHIND') return 'Review needed';
  return mergeReadinessLabel(mergeState) ?? reviewStatusDetail(reviewStatus);
}

export function changeRequestDescriptionExcerpt(body: string | null | undefined): string | undefined {
  const heading = /^ {0,3}#{1,6}[ \t]+/;
  const imageOnly = /^\s*(?:!\[[^\]\n]*\]\([^()\n]*\)|\[!\[[^\]\n]*\]\([^()\n]*\)\]\([^()\n]*\))\s*$/;
  const lines = body?.replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .split(/\r?\n/)
    .filter((line) => !imageOnly.test(line));
  const prose = lines?.map((line) => heading.test(line) ? '' : line).join('\n').trim();
  return prose
    ? prose.split(/\n\s*\n/, 1)[0]
    : lines?.find((line) => heading.test(line))?.replace(heading, '').trim();
}

export function changeRequestFileSummaryText(files: GitHubChangeRequestFile[]): string {
  const total = files.length;
  if (total === 0) return 'No project files changed.';
  const projectCount = files.filter((file) => extensionFromPath(file.path) === 'acd').length;
  if (projectCount === 0) return `${total} ${total === 1 ? 'file' : 'files'} changed`;
  const projectSummary = `${projectCount} ACD project ${projectCount === 1 ? 'file' : 'files'}`;
  const otherCount = total - projectCount;
  return otherCount > 0
    ? `${projectSummary}, ${otherCount} other ${otherCount === 1 ? 'file' : 'files'}`
    : projectSummary;
}

export function changeRequestFileStatusLabel(status: string): string {
  switch (status.toLowerCase()) {
    case 'added':
      return 'Added';
    case 'removed':
    case 'deleted':
      return 'Removed';
    case 'renamed':
      return 'Renamed';
    case 'copied':
      return 'Copied';
    default:
      return 'Changed';
  }
}

/**
 * Single source of user-facing recovery copy for every Change Request surface.
 * Views switch on the stable ErrorCode, never on backend error text.
 */
export function changeRequestErrorCopy(code: GitHubChangeRequestErrorCode): ChangeRequestErrorCopy {
  switch (code) {
    case 'gh_unavailable':
      return {
        title: 'GitHub tools are required',
        detail: 'Install the GitHub CLI to browse Change Requests for this project.',
      };
    case 'auth_required':
      return {
        title: 'Connect GitHub to continue',
        detail: 'Connect GitHub from Settings, then return here to refresh Change Requests.',
      };
    case 'host_unsupported':
      return {
        title: 'This GitHub host is not supported yet',
        detail: 'Change Requests currently support projects connected to github.com only.',
      };
    case 'origin_missing':
      return {
        title: 'This project has no primary GitHub connection',
        detail: 'Add an origin connection for this project before using Change Requests.',
      };
    case 'origin_not_github':
      return {
        title: 'This project is not connected to GitHub',
        detail: 'Change Requests are currently available only for GitHub-connected projects.',
      };
    case 'repository_unresolved':
      return {
        title: 'We could not identify this GitHub project',
        detail: 'Check the origin connection and your GitHub access, then try again.',
      };
    case 'permission_denied':
      return {
        title: 'GitHub did not grant access to this project',
        detail: 'Ask a project administrator to confirm your GitHub permissions.',
      };
    case 'network_unavailable':
      return {
        title: 'GitHub could not be reached',
        detail: 'Check your connection and try again.',
      };
    case 'rate_limited':
      return {
        title: 'GitHub is temporarily limiting requests',
        detail: 'Wait a moment, then refresh Change Requests.',
      };
    case 'target_unavailable':
      return { title: 'Choose an available destination', detail: 'Refresh branches in the Change Request form and explicitly choose a destination.' };
    case 'merge_unavailable':
      return {
        title: 'Merged Preview is unavailable',
        detail: 'We could not prepare Merged Preview. You can still review Diff or refresh the review to try again.',
      };
    case 'snapshot_unavailable':
      return {
        title: 'The changed files could not be downloaded',
        detail: 'We could not download this Change Request from GitHub. Check your connection, then try again.',
      };
    case 'snapshot_stale':
      return {
        title: 'This Change Request was updated on GitHub',
        detail: 'Someone added new work since this was opened. Refresh to review the latest version.',
      };
    case 'snapshot_unsupported':
      return {
        title: 'This Change Request cannot be previewed here',
        detail: 'It comes from a copy of the project outside your team. Review it on GitHub instead.',
      };
    case 'content_too_large':
      return {
        title: 'This file is too large to preview',
        detail: 'Open the file on GitHub, or open the project folder to inspect it with its own application.',
      };
    case 'content_lfs_unavailable':
      return {
        title: 'This file has not finished downloading',
        detail: 'Large files are stored separately and could not be downloaded. Check your connection, then try again.',
      };
    default:
      return {
        title: 'Change Requests could not be loaded',
        detail: 'Try refreshing. If this continues, check the GitHub connection in Settings.',
      };
  }
}
