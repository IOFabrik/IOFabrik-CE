import { useState, type ReactNode } from 'react';
import type { RoutineDiff } from 'ladder-visualizer';
import type { L5XDiffRoutineEntity } from './types';

/** Select an already compared body without combining distinct Studio edit variants. */
export function RoutineEditComparison({ entity, children }: {
  entity: L5XDiffRoutineEntity;
  children: (selected: L5XDiffRoutineEntity) => ReactNode;
}) {
  const [selection, setSelection] = useState<number>();
  const edits = entity.routineDiff.editComparisons;
  if (!edits?.length) return children(entity);
  const preferred = edits.findIndex(edit => edit.state === 'changed' && edit.diff);
  const index = selection !== undefined && edits[selection] ? selection : preferred < 0 ? 0 : preferred;
  const edit = edits[index];
  const routineType = edit.current?.type ?? edit.previous?.type ?? entity.routineType;
  const body: RoutineDiff = {
    ...(edit.diff ?? { name: entity.routineName, kind: entity.changeKind }),
    routineType, oldRoutine: edit.previous, newRoutine: edit.current,
    editComparisons: undefined,
    bodyComparison: edit.state === 'unavailable' ? 'unavailable' : edit.diff?.bodyComparison,
    propertyChanges: edit.diff?.propertyChanges ?? entity.routineDiff.propertyChanges,
  };
  const selected = { ...entity, changeKind: body.kind, oldRoutine: edit.previous, newRoutine: edit.current, routineType,
    routineDiff: body, changedRungNumbers: body.rungDiffs?.map(rung => rung.rungNumber) ?? [] };
  return <div className="flex h-full min-h-0 flex-col">
    <label className="shrink-0 border-b border-theme-default p-3 text-xs text-theme-primary">Routine edit body
      <select aria-label="Routine edit body" value={index} onChange={event => setSelection(Number(event.target.value))}
        className="ml-2 max-w-full rounded border border-theme-default bg-theme-surface p-1">
        {edits.map((item, position) => <option key={position} value={position}>
          {item.onlineEditType === undefined ? 'Unmarked body' : item.onlineEditType === '' ? 'Empty edit label' : item.onlineEditType}
        </option>)}
      </select>
    </label>
    <div key={index} className="min-h-0 flex-1">
      {edit.state === 'unavailable' ? <p className="p-4 text-sm text-theme-secondary">This routine body comparison is unavailable. Use Raw to inspect its original files.</p>
        : children(selected)}
    </div>
  </div>;
}
