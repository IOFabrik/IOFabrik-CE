import { memo, useMemo, useState } from 'react';
import { ConfigurationTable, ComparisonPropertyGrid, ComparisonSequence, type ComparisonPropertyRow, type PropertyChange } from 'ladder-visualizer';
import { Button } from '../../../../shared/ui/button';
import type { L5XDiffTaskEntity, L5XDiffParameterEntity, L5XDiffMetadataEntity } from './types';

import { SourceAttributeComparison, type SourceDocuments } from './SourceAttributeComparison';

const fieldLabels: Record<string, string> = {
  name: 'Name', description: 'Description', type: 'Type', priority: 'Priority', rate: 'Rate',
  watchdog: 'Watchdog', disableUpdateOutputs: 'Disable output updates', inhibitTask: 'Task inhibited',
  eventInfo: 'Event settings', scheduledProgramNames: 'Scheduled programs',
  usage: 'Usage', dataType: 'Data type', dimensions: 'Dimensions', defaultValue: 'Default value',
  defaultData: 'Default data', externalAccess: 'External access', constant: 'Constant',
  required: 'Required', visible: 'Visible', uid: 'UID', parentUid: 'Parent UID', useAsFolder: 'Use as folder',
  mainRoutineName: 'Main routine', faultRoutineName: 'Fault routine', preStateRoutineName: 'Pre-state routine',
  executingTaskName: 'Declared executing task', programType: 'Program type', disabled: 'Disabled',
  initialState: 'Initial state', initialStepIndex: 'Initial step index', lastScanTime: 'Last scan time', maxScanTime: 'Maximum scan time', equipmentId: 'Equipment ID',
  recipePhaseNames: 'Recipe phase names', testEdits: 'Test edits', verified: 'Verified',
};

type Entity = L5XDiffTaskEntity | L5XDiffParameterEntity | L5XDiffMetadataEntity;

/** Field labels and context are presentation only; equality and matching come from the engine. */
export const TaskProgramInspector = memo(function TaskProgramInspector({ entity, ...documents }: { entity: Entity } & SourceDocuments) {
  const [showContext, setShowContext] = useState(false);
  const [page, setPage] = useState(0);
  const task = entity.kind === 'task' ? entity.taskDiff : undefined;
  const data = task ?? (entity.kind === 'parameter' ? entity.parameterDiff : entity.kind === 'metadata' ? entity.programDiff : undefined);
  const previous = task?.oldTask ?? (entity.kind === 'parameter' ? entity.parameterDiff.oldParameter : entity.kind === 'metadata' ? entity.programDiff?.oldProgram : undefined);
  const current = task?.newTask ?? (entity.kind === 'parameter' ? entity.parameterDiff.newParameter : entity.kind === 'metadata' ? entity.programDiff?.newProgram : undefined);
  const rows = useMemo(() => {
    const changes = data?.propertyChanges ?? [];
    const decorate = (change: PropertyChange, unchanged = false): ComparisonPropertyRow => ({ ...change,
      label: fieldLabels[change.property] ?? change.property.replace(/([a-z])([A-Z])/g, '$1 $2'), unchanged,
      oldState: entity.changeKind === 'added' ? 'not-present' : undefined,
      newState: entity.changeKind === 'removed' ? 'not-present' : undefined,
    });
    const changedFields = new Set(changes.map(change => change.property));
    const context = Object.keys({ ...previous, ...current }).filter(property =>
      !['routines', 'tags', 'localTags', 'parameters', 'scheduledProgramNames'].includes(property) && !changedFields.has(property));
    // Added/removed entities expose their exported definition without fabricating fields.
    const includeContext = showContext || entity.changeKind !== 'modified';
    return [...changes.filter(change => change.property !== 'scheduledProgramNames').map(change => decorate(change)),
      ...(includeContext ? context.map(property => decorate({ property,
        oldValue: previous?.[property as keyof typeof previous],
        newValue: current?.[property as keyof typeof current] }, entity.changeKind === 'modified')) : [])];
  }, [data, previous, current, entity.changeKind, showContext]);
  const pages = Math.max(1, Math.ceil(rows.length / 50));
  const currentPage = Math.min(page, pages - 1);
  return <div className="space-y-3">
    <SourceAttributeComparison {...documents} oldValue={previous} newValue={current} />
    {entity.kind === 'parameter' && [entity.parameterDiff.oldParameter, entity.parameterDiff.newParameter]
      .some(parameter => parameter?.defaultData?.values.some(value => value.kind === 'configuration')) &&
      <ConfigurationTable previousData={entity.parameterDiff.oldParameter?.defaultData ? [entity.parameterDiff.oldParameter.defaultData] : undefined}
        data={entity.parameterDiff.newParameter?.defaultData ? [entity.parameterDiff.newParameter.defaultData] : undefined} compare />}
    {entity.kind === 'parameter' && <p className="text-xs text-theme-secondary">Program {entity.programName} / Parameter {entity.parameterDiff.name}</p>}
    {entity.changeKind === 'modified' && <Button size="sm" variant="ghost" aria-pressed={showContext}
      onClick={() => { setShowContext(value => !value); setPage(0); }}>{showContext ? 'Hide unchanged fields' : 'Show unchanged fields'}</Button>}
    {rows.length > 0 && <ComparisonPropertyGrid label={`${entity.tab.title} fields`} rows={rows.slice(currentPage * 50, (currentPage + 1) * 50)} />}
    {pages > 1 && <nav aria-label="Comparison field pages" className="flex items-center gap-2 text-xs">
      <Button size="sm" variant="ghost" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous fields</Button>
      <span>Page {currentPage + 1} of {pages}</span>
      <Button size="sm" variant="ghost" disabled={currentPage + 1 === pages} onClick={() => setPage(currentPage + 1)}>Next fields</Button>
    </nav>}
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
