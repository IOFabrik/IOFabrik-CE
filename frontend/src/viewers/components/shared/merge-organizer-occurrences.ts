import type { OrganizerNode } from './l5x-organizer-model';

/** Display locations merge only when both their identity and label agree. */
export function mergeOrganizerOccurrences(current: OrganizerNode[], previous: OrganizerNode[],
  onMatch?: (current: OrganizerNode, previous: OrganizerNode) => void): OrganizerNode[] {
  const result: OrganizerNode[] = current.map(node => ({ ...node, children: node.children ? [...node.children] : undefined }));
  for (const old of previous) {
    const existing = result.find(node => node.key === old.key && node.label === old.label);
    if (existing) {
      onMatch?.(existing, old);
      existing.children = mergeOrganizerOccurrences(existing.children ?? [], old.children ?? [], onMatch);
    } else result.push({ ...old,
      key: result.some(node => node.key === old.key) ? JSON.stringify([old.key, 'old', old.label]) : old.key,
      notice: old.notice ?? 'Previous version location.' });
  }
  return result;
}
