import { memo } from 'react';
import { ConfigurationTable, ComparisonSequence } from 'ladder-visualizer';
import DeclarationView from '../../file/l5x/DeclarationView';
import type { L5XDiffTaskEntity, L5XDiffParameterEntity, L5XDiffMetadataEntity } from './types';

import { SourceAttributeComparison, type SourceDocuments } from './SourceAttributeComparison';

type Entity = L5XDiffTaskEntity | L5XDiffParameterEntity | L5XDiffMetadataEntity;

/** Exported headers use the shared attribute table; schedules and defaults retain their structured views. */
export const TaskProgramInspector = memo(function TaskProgramInspector({ entity, ...documents }: { entity: Entity } & SourceDocuments) {
  const task = entity.kind === 'task' ? entity.taskDiff : undefined;
  const previous = task?.oldTask ?? (entity.kind === 'parameter' ? entity.parameterDiff.oldParameter : entity.kind === 'metadata' ? entity.programDiff?.oldProgram : undefined);
  const current = task?.newTask ?? (entity.kind === 'parameter' ? entity.parameterDiff.newParameter : entity.kind === 'metadata' ? entity.programDiff?.newProgram : undefined);
  return <div className="space-y-3">
    <SourceAttributeComparison {...documents} oldValue={previous} newValue={current} />
    {entity.kind === 'parameter' && [entity.parameterDiff.oldParameter, entity.parameterDiff.newParameter]
      .some(parameter => parameter?.defaultData?.values.some(value => value.kind === 'configuration')) &&
      <ConfigurationTable pinName previousData={entity.parameterDiff.oldParameter?.defaultData ? [entity.parameterDiff.oldParameter.defaultData] : undefined}
        data={entity.parameterDiff.newParameter?.defaultData ? [entity.parameterDiff.newParameter.defaultData] : undefined} compare />}
    {entity.kind === 'parameter' && <p className="text-xs text-theme-secondary">Program {entity.programName} / Parameter {entity.parameterDiff.name}</p>}
    {entity.kind === 'parameter' && <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
      {[{ label: 'Previous defaults', parameter: entity.parameterDiff.oldParameter, document: documents.oldDocument },
        { label: 'Current defaults', parameter: entity.parameterDiff.newParameter, document: documents.newDocument }].map(side =>
        <section key={side.label} aria-label={side.label} className="min-w-0 space-y-2">
          <h3 className="text-xs font-semibold">{side.label}</h3>
          {side.parameter ? <DeclarationView document={side.document} declarations={[side.parameter]} catalog={[]} />
            : <p className="text-xs text-theme-secondary">Not present</p>}
        </section>)}
    </div>}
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
