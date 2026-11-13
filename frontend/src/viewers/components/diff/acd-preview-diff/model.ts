import type { ExplodedPreviewIndex, ExplodedPreviewRoutineEntry } from 'ladder-visualizer';
import type { ACDPreviewSnapshot } from '../../../../../bindings/iofabrik/services/models';

export const integrityMessage = 'Cannot show diff as code integrity cannot be verified.';
export const hasIntegrityFailure = (status: string) => ['stale', 'untrusted', 'invalid', 'unsafe'].includes(status);
export const isTransientCaptureStatus = (status: string) => ['busy', 'unreadable'].includes(status);
export const normalizeCapturePath = (path: string) => path.replace(/\\/g, '/').replace(/([^/])\/{2,}/g, '$1/').replace(/\/+$/, '').toLowerCase();

export const captureMessages: Readonly<Record<string, string>> = {
  missing: 'No generated preview was found for this ACD.',
  'source-missing': 'The ACD is missing from this snapshot.',
  unavailable: 'The saved ACD or preview files are unavailable offline.',
  stale: 'The preview belongs to a different version of this ACD.',
  untrusted: 'The preview has no trusted publisher signature.',
  invalid: 'The preview files do not match their verified identities.',
  unsafe: 'The preview contains an unsafe path or file.',
  oversized: 'The preview exceeds the limit of 2,048 files or 10 MiB.',
  changed: 'The ACD or preview changed while it was being read.',
  unreadable: 'The ACD or preview could not be read.',
  busy: 'Too many ACD previews are open. Close a preview and retry.',
};

export interface RoutinePair {
  id: string;
  ownerKind: 'program' | 'aoi';
  ownerName: string;
  name: string;
  previous?: ExplodedPreviewRoutineEntry;
  current?: ExplodedPreviewRoutineEntry;
  ambiguous?: boolean;
}

/** Match existing PLC names and scopes exactly; a changed name stays a separate entry. */
export function buildRoutinePairs(previous?: ExplodedPreviewIndex, current?: ExplodedPreviewIndex): RoutinePair[] {
  const result = new Map<string, RoutinePair>();
  const add = (index: ExplodedPreviewIndex | undefined, side: 'previous' | 'current') => {
    if (!index?.available) return;
    for (const owner of [...index.programs, ...index.aois]) for (const routine of owner.routines) {
      const key = JSON.stringify([owner.kind, owner.name, routine.name]);
      let pair = result.get(key);
      if (pair?.[side]) {
        pair.ambiguous = true;
        const duplicateKey = JSON.stringify([key, side, routine.sourcePath]);
        pair = { id: duplicateKey, ownerKind: owner.kind, ownerName: owner.name, name: routine.name, ambiguous: true };
        result.set(duplicateKey, pair);
      } else if (!pair) {
        pair = { id: key, ownerKind: owner.kind, ownerName: owner.name, name: routine.name };
        result.set(key, pair);
      }
      pair[side] = routine;
    }
  };
  add(previous, 'previous'); add(current, 'current');
  return [...result.values()];
}

export function capturedSourcesDiffer(pair: RoutinePair, previous?: ACDPreviewSnapshot, current?: ACDPreviewSnapshot): boolean {
  const paths = (entry: ExplodedPreviewRoutineEntry | undefined) => entry
    ? [entry.sourcePath, ...(entry.structuredTextSources?.map(source => source.path) ?? (entry.structuredTextPath ? [entry.structuredTextPath] : []))] : [];
  const oldPaths = paths(pair.previous), newPaths = paths(pair.current);
  if (JSON.stringify(oldPaths) !== JSON.stringify(newPaths)) return true;
  return oldPaths.some(path => previous?.files.find(file => file.path === path)?.sha256 !== current?.files.find(file => file.path === path)?.sha256);
}
