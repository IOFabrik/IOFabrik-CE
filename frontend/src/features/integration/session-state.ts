import type { IntegrationSessionSnapshot } from '../../../bindings/iofabrik/services/models';

export const SESSION_NEEDS_DECISIONS = 'needs-decisions';
const FINISHED_STATES = new Set(['shared', 'cancelled']);

export function isVisibleSession(snapshot: IntegrationSessionSnapshot): boolean {
  return snapshot.updateKind === 'default-sync'
    && Boolean(snapshot.sessionId)
    && !FINISHED_STATES.has(snapshot.state)
    && (snapshot.state === 'failed' || snapshot.active);
}
