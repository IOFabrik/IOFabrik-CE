import { memo } from 'react';
import type { NormalizedRoutine } from 'ladder-visualizer';

const LISTED_RUNGS = 10;

export const editBodyLabel = (onlineEditType?: string) => onlineEditType === undefined ? 'Unmarked body'
  : onlineEditType === '' ? 'Empty edit label' : onlineEditType;

/** Names what the drawing of a routine leaves out. It reads the model, because an ACD comparison has no warning for online edits. */
export const RoutineNotice = memo(function RoutineNotice({ routine, label }: { routine: NormalizedRoutine; label?: string }) {
  // Every body has its own list of rungs, also in the other languages. The shown body shares its list with the routine.
  const hidden = (routine.editBodies ?? []).filter(body => body.rungs !== routine.rungs).map(body => editBodyLabel(body.onlineEditType));
  const unreadable = routine.rungs.filter(rung => rung.diagnostics?.length).map(rung => rung.number);
  if (!hidden.length && !unreadable.length) return null;
  const more = unreadable.length - LISTED_RUNGS;
  return <div role="status" className="shrink-0 border-b border-theme-default px-3 py-2 text-xs text-theme-warning">
    {hidden.length > 0 && <p>{label && `${label}: `}This routine has online edits. These bodies are not shown: {hidden.join(', ')}. Use Raw to inspect them.</p>}
    {unreadable.length > 0 && <p>{label && `${label}: `}{unreadable.length === 1 ? 'This rung' : 'These rungs'} cannot be read completely: {unreadable.slice(0, LISTED_RUNGS).join(', ')}
      {more > 0 && ` and ${more} more`}. Use Raw to inspect the original.</p>}
  </div>;
});
