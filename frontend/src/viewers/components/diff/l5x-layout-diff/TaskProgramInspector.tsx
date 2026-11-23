import { memo } from 'react';
import type { L5XDiffTaskEntity, L5XDiffMetadataEntity } from './types';
import { TaskScheduleComparison } from './TaskScheduleComparison';

import { SourceAttributeComparison, type SourceDocuments } from './SourceAttributeComparison';

type Entity = L5XDiffTaskEntity | L5XDiffMetadataEntity;

/** Exported headers use the shared attribute table; task schedules retain their exported order. */
export const TaskProgramInspector = memo(function TaskProgramInspector({ entity, ...documents }: { entity: Entity } & SourceDocuments) {
  const task = entity.kind === 'task' ? entity.taskDiff : undefined;
  const previous = task?.oldTask ?? (entity.kind === 'metadata' ? entity.programDiff?.oldProgram : undefined);
  const current = task?.newTask ?? (entity.kind === 'metadata' ? entity.programDiff?.newProgram : undefined);
  return <div className="space-y-3">
    <SourceAttributeComparison {...documents} oldValue={previous} newValue={current} />
    {task && <TaskScheduleComparison previous={task.oldTask} current={task.newTask} />}
    {entity.kind === 'metadata' && entity.programDiff?.parameterDiffs?.length ? <p className="text-xs text-theme-secondary">
      Select a parameter under {entity.programDiff.name} Parameters to inspect its definition and defaults.
    </p> : null}
  </div>;
});
