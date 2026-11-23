import { memo } from 'react';
import { ComparisonSequence, type NormalizedTask } from 'ladder-visualizer';

/** Selected task revisions retain their exported order and independent presence. */
export const TaskScheduleComparison = memo(function TaskScheduleComparison({ previous, current }: {
  previous?: NormalizedTask; current?: NormalizedTask;
}) {
  return <section aria-label="Task program schedule" className="space-y-2">
    <h3 className="text-xs font-semibold">Scheduled programs</h3>
    <ComparisonSequence label="Scheduled program order" oldItems={previous?.scheduledProgramNames}
      newItems={current?.scheduledProgramNames} oldState={!previous ? 'not-present' : undefined}
      newState={!current ? 'not-present' : undefined} renderItem={name => name} />
    <p className="text-xs text-theme-secondary">Programs appear in their exported schedule order.</p>
  </section>;
});
