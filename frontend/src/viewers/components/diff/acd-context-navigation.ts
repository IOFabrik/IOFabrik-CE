import type { BoundedPreviewDetail, BoundedPreviewItem } from 'ladder-visualizer';
import type { BoundedCapturedComparison, IndexedACDSelection } from './bounded-acd-comparison';
import { acdBrowseEntry } from '../file/acd-organizer';

export type ACDContextSide = 'previous' | 'current';
export interface ACDRelatedView { label: string; target?: IndexedACDSelection; notice?: string }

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
export function acdContextDetail(detail: BoundedPreviewDetail, side?: ACDContextSide): BoundedPreviewDetail {
  if (!side) return detail;
  return { ...detail, state: detail.state === 'unavailable' ? detail.state : 'context',
    entries: detail.entries.flatMap(entry => entry[side] ? [{ [side]: entry[side], changes: [] }] : []),
    diagnostics: detail.diagnostics.filter(issue => !issue.revision || issue.revision === 'shared' || issue.revision === side),
  };
}
