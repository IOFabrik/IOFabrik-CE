import type { ExplodedPreviewIndex, ExplodedPreviewPropertyEntry } from 'ladder-visualizer';
import type { ACDPreviewSnapshot } from '../../../../../bindings/iofabrik/services/models';

export interface PropertyPair {
  id: string;
  kind: ExplodedPreviewPropertyEntry['kind'];
  name: string;
  previous?: ExplodedPreviewPropertyEntry;
  current?: ExplodedPreviewPropertyEntry;
  unavailablePrevious?: boolean;
  unavailableCurrent?: boolean;
  ambiguous?: boolean;
}
export function propertyLabel(pair: PropertyPair): string {
  if (pair.kind === 'controller') return 'Controller properties';
  const labels = { program: 'Program', aoi: 'AOI', task: 'Task', module: 'Module' };
  return `${labels[pair.kind]} ${pair.current?.name ?? pair.previous?.name ?? pair.name} properties`;
}
/** A controller name edit stays in the controller. All other names match exactly. */
export function buildPropertyPairs(previous?: ExplodedPreviewIndex, current?: ExplodedPreviewIndex): PropertyPair[] {
  const result = new Map<string, PropertyPair>();
  const add = (index: ExplodedPreviewIndex | undefined, side: 'previous' | 'current') => {
    if (!index?.available) return;
    const entries = index.propertyEntries ?? [];
    for (const [ordinal, entry] of entries.entries()) {
      const key = JSON.stringify(['property', entry.kind, entry.kind === 'controller' ? undefined : entry.name]);
      const duplicates = entries.filter(candidate => candidate.kind === entry.kind && (entry.kind === 'controller' || candidate.name === entry.name)).length !== 1;
      const unavailable = duplicates || !entry.attributes.Name?.trim() || entry.attributes.Name !== entry.name;
      let pair = result.get(key);
      if (pair?.[side]) {
        const duplicateKey = JSON.stringify([key, side, entry.sourcePath, ordinal]);
        pair = { id: duplicateKey, kind: entry.kind, name: entry.name };
        result.set(duplicateKey, pair);
      } else if (!pair) {
        pair = { id: key, kind: entry.kind, name: entry.name };
        result.set(key, pair);
      }
      pair[side] = entry;
      if (side === 'previous') pair.unavailablePrevious = unavailable;
      else pair.unavailableCurrent = unavailable;
      pair.ambiguous ||= unavailable;
    }
  };
  add(previous, 'previous'); add(current, 'current');
  return [...result.values()];
}
export function propertySourcesDiffer(pair: PropertyPair, previous: ACDPreviewSnapshot, current: ACDPreviewSnapshot): boolean {
  const before = previous.files.find(file => file.path === pair.previous?.sourcePath);
  const after = current.files.find(file => file.path === pair.current?.sourcePath);
  return before?.path !== after?.path || before?.sha256 !== after?.sha256;
}
