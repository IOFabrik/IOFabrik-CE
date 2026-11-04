import { memo } from 'react';
import { ComparisonSequence } from 'ladder-visualizer';
import type { L5XDiffTaskEntity, L5XDiffMetadataEntity } from './types';

import { SourceAttributeComparison, type SourceDocuments } from './SourceAttributeComparison';

type Entity = L5XDiffTaskEntity | L5XDiffMetadataEntity;

/** Exported headers use the shared attribute table; task schedules retain their exported order. */
export const TaskProgramInspector = memo(function TaskProgramInspector({ entity, ...documents }: { entity: Entity } & SourceDocuments) {
  const task = entity.kind === 'task' ? entity.taskDiff : undefined;
  const previous = task?.oldTask ?? (entity.kind === 'metadata' ? entity.programDiff?.oldProgram : undefined);
  const current = task?.newTask ?? (entity.kind === 'metadata' ? entity.programDiff?.newProgram : undefined);
  return <div className="space-y-3">
    <SourceAttributeComparison {...documents} oldValue={previous} newValue={current} />
    {task && <section aria-label="Task program schedule" className="space-y-2">
      <h3 className="text-xs font-semibold">Scheduled programs</h3>
      <ComparisonSequence label="Scheduled program order" oldItems={task.oldTask?.scheduledProgramNames}
        newItems={task.newTask?.scheduledProgramNames} oldState={entity.changeKind === 'added' ? 'not-present' : undefined}
        newState={entity.changeKind === 'removed' ? 'not-present' : undefined} renderItem={name => name} />
      <p className="text-xs text-theme-secondary">Programs appear in their exported schedule order.</p>
    </section>}
    {entity.kind === 'metadata' && entity.programDiff?.parameterDiffs?.length ? <p className="text-xs text-theme-secondary">
      Select a parameter under {entity.programDiff.name} Parameters to inspect its definition and defaults.
    </p> : null}
  </div>;
});
