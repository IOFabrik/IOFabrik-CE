import type { ExplodedPreviewIndex } from 'ladder-visualizer';

/** A schedule name resolves only to one captured program with an available exported name. */
export function resolveACDProgram(index: ExplodedPreviewIndex, name: string) {
  const key = name.trim().toUpperCase();
  const matches = index.programs.filter(program => program.nameAvailable !== false && program.name.trim().toUpperCase() === key);
  return matches.length === 1 ? matches[0] : undefined;
}
