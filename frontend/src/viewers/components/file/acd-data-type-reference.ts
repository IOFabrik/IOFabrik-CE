import type { ExplodedPreviewIndex, NormalizedDataType } from 'ladder-visualizer';
import { dataTypeNameKey } from './l5x/data-type-reference';

/** Resolve a captured semantic type only when the index identifies one actual definition. */
export function resolveACDDataType(index: ExplodedPreviewIndex, name: string | undefined, catalog: readonly NormalizedDataType[] = []) {
  if (!name) return undefined;
  const types = catalog.filter(type => dataTypeNameKey(type.name) === dataTypeNameKey(name));
  if (types.length > 1 || types.some(type => type.resolution === 'Conflict')) return undefined;
  const matches = (index.declarations ?? []).filter(entry => entry.kind === 'dataType' && entry.scope === 'controller'
    && dataTypeNameKey(entry.name) === dataTypeNameKey(name));
  return matches.length === 1 ? matches[0] : undefined;
}
