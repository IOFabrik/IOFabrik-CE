import type { BoundedPreviewDetail, BoundedPreviewItem, BoundedPreviewValue, ExplodedPreviewDeclaration, ExplodedPreviewOwner, NormalizedTag } from 'ladder-visualizer';
import type { BoundedCapturedComparison, IndexedACDSelection } from './bounded-acd-comparison';
import { acdBrowseEntry } from '../file/acd-organizer';
import { resolveACDDataType } from '../file/acd-data-type-reference';
import { dataTypeNameKey } from '../file/l5x/data-type-reference';
import { resolveACDProgram } from '../file/acd-program-reference';

export type ACDContextSide = 'previous' | 'current';
export interface ACDRelatedView { label: string; target?: IndexedACDSelection; notice?: string }
const unique = <T,>(values: readonly T[]) => values.length === 1 ? values[0] : undefined;
const nameKey = (name: string) => name.trim().toUpperCase();

export function acdContextItem(comparison: BoundedCapturedComparison, side: ACDContextSide, item: BoundedPreviewItem): IndexedACDSelection | undefined {
  if (!comparison.bounded[side].items.includes(item)) return;
  const routine = item.selection.type === 'routine' ? item.selection : undefined;
  const title = routine ? `${routine.owner.kind === 'program' ? 'Program' : 'AOI'} ${routine.owner.name} / ${item.name}` : item.name;
  return { id: JSON.stringify(['context', side, item.id]), contextSide: side,
    title: `${title} · ${side === 'previous' ? 'Previous' : 'Current'} version`, [side]: item };
}

export function acdContextTagTarget(comparison: BoundedCapturedComparison, side: ACDContextSide, value: BoundedPreviewValue, tag: NormalizedTag) {
  const model = value.declaration?.model;
  if (model?.kind !== 'tag' || model.value !== tag) return;
  return acdContextItem(comparison, side, value.item);
}

export function acdContextDataTypeTarget(comparison: BoundedCapturedComparison, side: ACDContextSide, value: BoundedPreviewValue, name: string) {
  const revision = comparison.bounded[side];
  if (!revision.index || !revision.items.includes(value.item)) return;
  const entry = resolveACDDataType(revision.index, name, value.declaration?.dataTypeCatalog);
  const item = entry && unique(revision.items.filter(item => item.selection.type === 'declaration' && item.selection.entry === entry));
  return item ? acdContextItem(comparison, side, item) : undefined;
}

export function acdContextDataTypeNotice(comparison: BoundedCapturedComparison, side: ACDContextSide, value: BoundedPreviewValue, name: string) {
  if (acdContextDataTypeTarget(comparison, side, value, name)
    || value.declaration?.dataTypeCatalog?.some(type => type.resolution === 'Atomic' && dataTypeNameKey(type.name) === dataTypeNameKey(name))) return;
  return `The data type ${name} has no unambiguous captured definition.`;
}

function routineTarget(comparison: BoundedCapturedComparison, side: ACDContextSide, owner: ExplodedPreviewOwner, name: string) {
  const entry = unique(owner.routines.filter(routine => nameKey(routine.name) === nameKey(name)));
  const item = entry && unique(comparison.bounded[side].items.filter(item => item.selection.type === 'routine'
    && item.selection.owner === owner && item.selection.entry === entry));
  return item ? acdContextItem(comparison, side, item) : undefined;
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
  if (!index || !revision.items.includes(item) || item.selection.type !== 'properties'
    || !['controller', 'program', 'aoi'].includes(item.kind)) return [];
  const owner = item.kind === 'controller' ? undefined : unique((item.kind === 'program' ? index.programs : index.aois)
    .filter(owner => owner.sourcePath === item.path));
  const collection = (label: string, kinds: ExplodedPreviewDeclaration['kind'][]): ACDRelatedView => {
    const selection = { kind: 'collection' as const, scope: owner?.kind ?? 'controller' as const,
      ownerPath: owner?.sourcePath ?? '', kinds, name: owner ? `${owner.name} ${label}` : label };
    const items = revision.items.filter(candidate => candidate.selection.type === 'declaration' && candidate.selection.entry.scope === selection.scope
      && (candidate.ownerPath ?? '') === selection.ownerPath && kinds.includes(candidate.selection.entry.kind));
    return { label, target: { id: JSON.stringify(['context', side, acdBrowseEntry(index, selection).id]), contextSide: side,
      title: `${selection.name} · ${side === 'previous' ? 'Previous' : 'Current'} version`, [side]: item, collection: { side, items } } };
  };
  if (item.kind === 'controller') return [collection('Controller Tags', ['tag'])];
  if (!owner) return [];
  if (owner.kind === 'aoi') return [collection('Parameters', ['parameter']), collection('Local Tags', ['localTag']),
    ...[...new Set(owner.routines.map(routine => routine.name))].map(name => ({ label: `Routine: ${name}`,
      target: routineTarget(comparison, side, owner, name), notice: 'The related routine is missing or ambiguous in this add-on instruction.' })),
  ];
  return [collection('Parameters and Local Tags', ['tag', 'parameter', 'localTag']),
    ...[['Main routine', 'MainRoutineName'], ['Pre-state routine', 'PreStateRoutineName'], ['Fault routine', 'FaultRoutineName']].flatMap(([label, attribute]) => {
      const name = item.selection.type === 'properties' ? item.selection.entry.attributes[attribute] : undefined;
      return name ? [{ label: `${label}: ${name}`, target: routineTarget(comparison, side, owner, name),
        notice: 'The related routine is missing or ambiguous in this program.' }] : [];
    }),
  ];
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
