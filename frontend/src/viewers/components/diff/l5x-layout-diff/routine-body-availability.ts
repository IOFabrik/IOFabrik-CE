import type { NormalizedRoutine, PlcSourceElement } from 'ladder-visualizer';

/** A context view shows a routine only when its source confirms the language of its body. */
export function routineBodyNotice(routine: NormalizedRoutine, sourceElements?: readonly PlcSourceElement[], sourcePath?: string): string | undefined {
  if (!['ST', 'RLL', 'FBD'].includes(routine.type)) return undefined;
  const unavailable = 'This routine body is unavailable in this view. Use Raw to inspect its original source.';
  const roots = sourceElements?.filter(element => element.name === 'Routine' && element.sourcePath === sourcePath) ?? [];
  if (roots.length !== 1) return unavailable;
  const bodies = sourceElements?.filter(element => element.parentPath === roots[0].sourcePath
    && ['STContent', 'RLLContent', 'FBDContent'].includes(element.name)) ?? [];
  return bodies.length && bodies.every(body => body.name === `${routine.type}Content`) ? undefined : unavailable;
}
