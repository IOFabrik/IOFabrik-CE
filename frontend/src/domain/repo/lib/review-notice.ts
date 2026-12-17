import { toast } from 'sonner';
import type { IntegrationSessionSnapshot } from '../../../../bindings/iofabrik/services/models';

// The review itself closes as soon as its draft expires. Keep the next step
// visible in the project even if the action and its refresh both report it.
export function showClosedReview(message: string): void {
  toast.info(message, { id: 'closed-review', duration: 12_000 });
}

export function reportClosedReview(snapshot: IntegrationSessionSnapshot | null): void {
  if (snapshot?.message && !snapshot.sessionId && !snapshot.error) showClosedReview(snapshot.message);
}
