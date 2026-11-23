import type { NormalizedRoutine, PlcSourceElement } from 'ladder-visualizer';

/** A context view cannot separate edit bodies combined by normalization. */
export function routineBodyNotice(routine: NormalizedRoutine, sourceElements?: readonly PlcSourceElement[], sourcePath?: string): string | undefined {
  if (!['ST', 'RLL', 'FBD'].includes(routine.type)) return undefined;
  const unavailable = 'This routine body is unavailable in this view. Use Raw to inspect its original source.';
  const roots = sourceElements?.filter(element => element.name === 'Routine' && element.sourcePath === sourcePath) ?? [];
  if (roots.length !== 1) return unavailable;
  const bodies = sourceElements?.filter(element => element.parentPath === roots[0].sourcePath
    && ['STContent', 'RLLContent', 'FBDContent'].includes(element.name)) ?? [];
  if (bodies.length > 1) return 'Separate routine edit body views are unavailable here. Use Raw to inspect each original body.';
  if (bodies.length !== 1 || bodies[0].name !== `${routine.type}Content`
    || routine.type === 'FBD' && Object.prototype.hasOwnProperty.call(bodies[0].attributes, 'OnlineEditType')) return unavailable;
  return undefined;
}
