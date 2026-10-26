import type { IntegrationSessionSnapshot } from '../../../bindings/iofabrik/services/models';

export const SESSION_NEEDS_DECISIONS = 'needs-decisions';
const FINISHED_STATES = new Set(['shared', 'completed', 'cancelled', 'obsolete']);

export function isVisibleSession(snapshot: IntegrationSessionSnapshot): boolean {
  return ['default-sync', 'merge-recovery'].includes(snapshot.updateKind ?? '')
    && Boolean(snapshot.sessionId)
    && !FINISHED_STATES.has(snapshot.state)
    && (snapshot.state === 'failed' || snapshot.active);
}
