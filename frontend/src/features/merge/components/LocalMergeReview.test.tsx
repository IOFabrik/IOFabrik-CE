import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import LocalMergeReview from './LocalMergeReview';
import type { ReviewSubject } from '../../reviews/prototype/review-state';

const repo = vi.hoisted(() => ({
  projectDefaultBranch: { identity: 'known', effectiveBranch: 'main' },
  repoStatus: { branch: 'old-status', hasChanges: false },
}));

vi.mock('../../../context', () => ({ useRepo: () => repo }));

vi.mock('../../../../bindings/iofabrik/services/integrationsessionservice', () => ({
  GetLocalMergeBranches: vi.fn(async () => ({ sourceBranch: 'checked-out', targets: ['main', 'release'] })),
  GetLocalMergeReviewStatus: vi.fn(),
  PrepareLocalMergeReview: vi.fn(),
  ApplyLocalMergeReview: vi.fn(),
}));

vi.mock('../../reviews/prototype/ReviewWorkspace', () => ({
  ReviewWorkspace: ({ subject }: { subject: ReviewSubject | null }) => subject && (
    <output>{subject.incomingBranch} into {subject.currentBranch}</output>
  ),
}));

describe('local merge target', () => {
  it('keeps the suggested target when a newer default arrives during review', async () => {
    const props = { repoPath: '/project', onBack: vi.fn(), renderShell: vi.fn() };
    const { rerender } = render(<LocalMergeReview {...props} />);
    expect(await screen.findByText('checked-out into main')).toBeVisible();

    repo.projectDefaultBranch = { identity: 'known', effectiveBranch: 'release' };
    rerender(<LocalMergeReview {...props} />);

    expect(screen.getByText('checked-out into main')).toBeVisible();
  });
});
