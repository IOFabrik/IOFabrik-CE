import type { ExplodedPreviewDeclaration, ExplodedPreviewIndex } from 'ladder-visualizer';
import type { ACDPreviewSnapshot } from '../../../../../bindings/iofabrik/services/models';

export interface DeclarationPair {
  id: string;
  name: string;
  kind: ExplodedPreviewDeclaration['kind'];
  scope: ExplodedPreviewDeclaration['scope'];
  ownerName?: string;
  ambiguous?: boolean;
  previous?: ExplodedPreviewDeclaration;
  current?: ExplodedPreviewDeclaration;
}
export function declarationLabel(pair: DeclarationPair): string {
  if (pair.kind === 'dataType') return `Data type ${pair.name}`;
  const owner = pair.scope === 'controller' ? 'Controller' : `${pair.scope === 'program' ? 'Program' : 'AOI'} ${pair.ownerName ?? '(unavailable owner)'}`;
  const kind = pair.kind === 'tag' ? 'Tag' : pair.kind === 'localTag' ? 'Local tag' : 'Parameter';
  return `${owner} / ${kind} ${pair.name}`;
}
/** Logical names pair exactly, independently of renamed physical owner files. */
export function buildDeclarationPairs(previous?: ExplodedPreviewIndex, current?: ExplodedPreviewIndex): DeclarationPair[] {
  const result = new Map<string, DeclarationPair>();
  const add = (index: ExplodedPreviewIndex | undefined, side: 'previous' | 'current') => {
    if (!index?.available) return;
    for (const entry of index.declarations) {
      const owners = entry.scope === 'controller' ? [] : [...index.programs, ...index.aois].filter(owner => owner.kind === entry.scope && owner.sourcePath === entry.ownerPath);
      const ownerName = owners.length === 1 ? owners[0].name : undefined;
      const ambiguousOwner = entry.scope !== 'controller' && (owners.length !== 1
        || [...index.programs, ...index.aois].filter(owner => owner.kind === entry.scope && owner.name === ownerName).length !== 1);
      const key = JSON.stringify(['declaration', entry.scope, ambiguousOwner ? entry.ownerPath : ownerName ?? entry.ownerPath, entry.kind, entry.name]);
      let pair = result.get(key);
      if (pair?.[side]) {
        pair.ambiguous = true;
        const duplicate = JSON.stringify([key, side, entry.sourcePath]);
        pair = { id: duplicate, kind: entry.kind, scope: entry.scope, name: entry.name, ownerName, ambiguous: true };
        result.set(duplicate, pair);
      } else if (!pair) {
        pair = { id: key, kind: entry.kind, scope: entry.scope, name: entry.name, ownerName,
          ambiguous: ambiguousOwner || undefined };
        result.set(key, pair);
      }
      pair[side] = entry;
    }
  };
  add(previous, 'previous'); add(current, 'current');
  return [...result.values()];
}
export function declarationSourcesDiffer(pair: DeclarationPair, previous: ACDPreviewSnapshot, current: ACDPreviewSnapshot): boolean {
  const before = previous.files.find(file => file.path === pair.previous?.sourcePath);
  const after = current.files.find(file => file.path === pair.current?.sourcePath);
  return before?.path !== after?.path || before?.sha256 !== after?.sha256;
}
