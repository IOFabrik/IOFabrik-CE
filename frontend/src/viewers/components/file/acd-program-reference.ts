import type { ExplodedPreviewIndex } from 'ladder-visualizer';
import { nameKey } from './l5x/data-type-reference';

/** A schedule name resolves only to one captured program with an available exported name. */
export function resolveACDProgram(index: ExplodedPreviewIndex, name: string) {
  const matches = index.programs.filter(program => program.nameAvailable !== false && nameKey(program.name) === nameKey(name));
  return matches.length === 1 ? matches[0] : undefined;
}
