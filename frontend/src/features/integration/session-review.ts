import type { IntegrationSessionSnapshot } from '../../../bindings/iofabrik/services/models';
export { reviewFile } from '../reviews/lib/review-file';
import type { ReviewSubject } from '../reviews/prototype/review-state';

export function reviewSubject(session: IntegrationSessionSnapshot): ReviewSubject {
  const restore = session.updateKind === 'restore';
  return {
    id: session.sessionId,
    kind: restore ? 'merge-recovery' : 'sync',
    title: restore ? 'Restore' : 'Sync',
    currentBranch: session.sourceBranch,
    incomingBranch: restore ? 'Before the selected save' : session.upstream || session.targetBranch,
    description: 'Choose a complete version for each conflict.',
    actionLabel: restore ? 'Save restore' : 'Save locally',
    readOnly: false,
  };
}
