import type { BoundedPreviewDetail, BoundedPreviewItem } from 'ladder-visualizer';
import type { BoundedCapturedComparison, IndexedACDSelection } from './bounded-acd-comparison';
import { acdBrowseEntry } from '../file/acd-organizer';
import { resolveACDProgram } from '../file/acd-program-reference';

export type ACDContextSide = 'previous' | 'current';
export interface ACDRelatedView { label: string; target?: IndexedACDSelection; notice?: string }

export function acdContextItem(comparison: BoundedCapturedComparison, side: ACDContextSide, item: BoundedPreviewItem): IndexedACDSelection | undefined {
  if (!comparison.bounded[side].items.includes(item)) return;
  const routine = item.selection.type === 'routine' ? item.selection : undefined;
  const title = routine ? `${routine.owner.kind === 'program' ? 'Program' : 'AOI'} ${routine.owner.name} / ${item.name}` : item.name;
  return { id: JSON.stringify(['context', side, item.id]), contextSide: side,
    title: `${title} · ${side === 'previous' ? 'Previous' : 'Current'} version`, [side]: item };
}

export function acdScheduledProgramTarget(comparison: BoundedCapturedComparison, side: ACDContextSide, task: BoundedPreviewItem, name: string) {
  const revision = comparison.bounded[side], index = revision.index;
  if (!index || !revision.items.includes(task) || task.kind !== 'task') return;
  const program = resolveACDProgram(index, name);
  const entries = program ? index.propertyEntries?.filter(entry => entry.kind === 'program' && entry.sourcePath === program.sourcePath) ?? [] : [];
  const targets = entries.length === 1 ? revision.items.filter(item => item.selection.type === 'properties' && item.selection.entry === entries[0]) : [];
  return targets.length === 1 ? acdContextItem(comparison, side, targets[0]) : undefined;
}

/** Related navigation is an index lookup in the invoking capture and revision. */
export function acdRelatedViews(comparison: BoundedCapturedComparison, side: ACDContextSide, item: BoundedPreviewItem): ACDRelatedView[] {
  const revision = comparison.bounded[side], index = revision.index;
  if (!index || !revision.items.includes(item) || item.selection.type !== 'properties' || item.kind !== 'controller') return [];
  const selection = { kind: 'collection' as const, scope: 'controller' as const, ownerPath: '', kinds: ['tag' as const], name: 'Controller Tags' };
  const items = revision.items.filter(candidate => candidate.selection.type === 'declaration' && candidate.selection.entry.scope === 'controller'
    && candidate.selection.entry.kind === 'tag');
  return [{ label: selection.name, target: {
    id: JSON.stringify(['context', side, acdBrowseEntry(index, selection).id]), contextSide: side,
    title: `${selection.name} · ${side === 'previous' ? 'Previous' : 'Current'} version`, [side]: item, collection: { side, items },
  } }];
}

/** Retain only the invoking revision when the existing resolver supplies a comparison pair. */
export function acdContextDetail(detail: BoundedPreviewDetail, side?: ACDContextSide, itemId?: string): BoundedPreviewDetail {
  if (!side) return detail;
  const entries: BoundedPreviewDetail['entries'] = detail.entries.flatMap(entry => {
    const value = entry[side];
    return value && (!itemId || value.item.id === itemId) ? [{ [side]: value, changes: [] }] : [];
  });
  const available = entries.length > 0 && entries.every(entry => {
    const value = entry[side];
    return value?.declaration?.model || value?.properties?.model || value?.routine?.routine || value?.item.kind === 'protected';
  });
  return { ...detail, state: available ? 'context' : 'unavailable', entries,
    diagnostics: detail.diagnostics.filter(issue => !issue.revision || issue.revision === 'shared' || issue.revision === side),
  };
}
