import { memo, useMemo, useState } from 'react';
import { ComparisonPropertyGrid, SourceAttributeInspector, StructuredTextComparison, type NormalizedController,
  type NormalizedFBDElement, type NormalizedFBDConnection, type NormalizedFBDAttachment } from 'ladder-visualizer';
import { useLayout } from '../../../context/LayoutContext';
import { L5XRoutineViewer } from '../file/l5x/L5XRoutineViewer';
import { buildL5XDiffLayoutViewModel } from './l5x-layout-diff/adapter';
import { EntityDiffInspector } from './l5x-layout-diff/EntityDiffInspector';
import { RoutineDiffInspector } from './l5x-layout-diff/RoutineDiffInspector';
import { RoutineEditComparison } from './l5x-layout-diff/RoutineEditComparison';
import type { L5XDiffRoutineEntity } from './l5x-layout-diff/types';
import type { CapturedACDComparison, CapturedACDRevision, CapturedACDSubject } from './acd-comparison';

const controller = (side: CapturedACDRevision): NormalizedController | undefined =>
  side.preview?.parseResult.data?.resources.find(resource => resource.kind === 'controller')?.data;

function diagramTarget(value: NormalizedFBDElement | NormalizedFBDConnection | NormalizedFBDAttachment | undefined): string {
  if (!value) return 'absent';
  if ('id' in value) return `ID ${value.id}`;
  if ('from' in value) return `${value.from.elementId}${value.from.port ? `.${value.from.port}` : ''} → ${value.to.elementId}${value.to.port ? `.${value.to.port}` : ''}`;
  return 'fromElementId' in value ? `${value.fromElementId} → ${value.toElementId}` : 'Source ID unavailable';
}

function CapturedContext({ side, path, label }: { side: CapturedACDRevision; path: string; label: string }) {
  const relative = path.startsWith(`${side.metadata.previewPath}/`) ? path.slice(side.metadata.previewPath.length + 1) : undefined;
  const owners = relative === undefined ? [] : side.preview?.ownersOf(relative) ?? [];
  return <section aria-label={`${label} captured context`} className="min-w-0 space-y-3">
    <h3 className="text-xs font-semibold">{label} captured context</h3>
    {owners.map((owner, index) => <section key={`${owner.sourcePath}:${index}`} className="h-72 min-w-0 overflow-auto">
      <SourceAttributeInspector document={side.preview?.parseResult.data} value={owner.data} tableOnly pinName />
    </section>)}
  </section>;
}

/** Every displayed body and property record comes from the shared selected comparison. */
function RoutineBodyComparison({ entity, isDarkMode }: { entity: L5XDiffRoutineEntity; isDarkMode: boolean }) {
  const { oldRoutine: previous, newRoutine: current, routineDiff: body } = entity;
  const type = current?.type ?? previous?.type ?? entity.routineType;
  const typeChanged = previous && current && previous.type !== current.type;
  const unavailable = body.bodyComparison === 'unavailable' || !typeChanged && type === 'ST'
    && (previous && !previous.stContent || current && !current.stContent);
  return <div className="flex h-full min-h-0 flex-col">
    {unavailable ? <p className="p-4 text-sm text-theme-secondary">This routine body comparison is unavailable. Use Raw to inspect its original files.</p>
      : !typeChanged && type === 'ST' ? <StructuredTextComparison previous={previous?.stContent} current={current?.stContent} className="min-h-0 flex-1" />
        : !typeChanged && type === 'RLL' ? <RoutineDiffInspector entity={entity} isDarkMode={isDarkMode} />
          : <div className="min-h-0 flex-1 overflow-auto">
            {type === 'FBD' && body.fbdDiff && <section aria-label="Direct FBD changes" className="space-y-2 p-3 text-xs text-theme-primary">
              <h3 className="font-semibold">Direct FBD changes</h3>
              {body.fbdDiff.propertyChanges.length > 0 && <ComparisonPropertyGrid rows={body.fbdDiff.propertyChanges} />}
              {!body.fbdDiff.complete && <p>Some diagram counterparts are uncertain. Use Raw to inspect each original.</p>}
              {body.fbdDiff.sheets.map((sheet, index) => <section key={index} className="space-y-2">
                <h4 className="font-semibold">Sheet {sheet.key} · {sheet.kind}</h4>
                {sheet.propertyChanges.length > 0 && <ComparisonPropertyGrid rows={sheet.propertyChanges} />}
                {[{ label: 'Element', items: sheet.elements }, { label: 'Connection', items: sheet.connections },
                  { label: 'Attachment', items: sheet.attachments }].map(group => group.items.filter(item => item.kind !== 'unchanged').map((item, itemIndex) =>
                  <section key={`${group.label}:${itemIndex}`}><p>{group.label} · {item.kind}</p>
                    <p className="text-theme-secondary">Previous: {diagramTarget(item.oldValue)} · Current: {diagramTarget(item.newValue)}</p>
                    {item.propertyChanges.length > 0 && <ComparisonPropertyGrid rows={item.propertyChanges} />}
                  </section>))}
              </section>)}
            </section>}
            <div className="grid min-h-72 grid-cols-1 gap-3 xl:grid-cols-2">
              {[{ label: 'Previous version', routine: previous, context: entity.oldInstructionContext },
                { label: 'Current version', routine: current, context: entity.newInstructionContext }].map(side =>
                <section key={side.label} aria-label={`${side.label} routine`} className="min-h-72 min-w-0">
                  <h3 className="p-2 text-xs font-semibold text-theme-primary">{side.label}</h3>
                  {side.routine ? <L5XRoutineViewer routine={side.routine} instructionContext={side.context} />
                    : <p className="p-3 text-xs text-theme-secondary">Routine absent in this version.</p>}
                </section>)}
            </div>
          </div>}
  </div>;
}

export const ACDSubjectComparison = memo(function ACDSubjectComparison({ comparison, subject }: {
  comparison: CapturedACDComparison; subject: CapturedACDSubject;
}) {
  const { theme } = useLayout();
  const previous = controller(comparison.previous), current = controller(comparison.current);
  const model = useMemo(() => previous && current && subject.scoped?.typed ? buildL5XDiffLayoutViewModel({
    oldController: previous, newController: current, diff: subject.scoped.typed,
  }) : undefined, [previous, current, subject.scoped?.typed]);
  const entities = model ? Object.values(model.entitiesByTabId) : [];
  const [selected, setSelected] = useState<string>();
  const entity = entities.find(entity => entity.tab.id === selected) ?? entities.find(entity => entity.tab.id === model?.initialTabId) ?? entities[0];
  const problem = subject.problem ?? (subject.scoped?.state === 'unavailable'
    ? 'This file comparison is unavailable. Use Raw to inspect its captured original files.' : undefined);
  return <section aria-label="PLC file comparison" className="flex h-full min-h-0 flex-col overflow-hidden text-theme-primary">
    <div className="shrink-0 space-y-2 border-b border-theme-default p-3 text-xs">
      <h2 className="break-all font-semibold">{subject.record.file.path}</h2>
      {problem ? <p role="status" className="text-theme-secondary">{problem}</p>
        : <p className="text-theme-secondary">{subject.scoped?.state === 'changed' ? 'Supported changes are available.'
          : subject.scoped?.state === 'source-only' ? 'Original source differs. No supported direct field changes were established.' : 'No supported direct field changes.'}</p>}
      {subject.scoped?.correspondence.length ? <p role="status" className="text-theme-secondary">Some entries have uncertain counterparts. Use Raw to inspect each original.</p> : null}
      {entities.length > 1 && <label>PLC entry <select aria-label="PLC entry" className="ml-2 max-w-full rounded border border-theme-default bg-theme-surface p-1"
        value={entity?.tab.id ?? ''} onChange={event => setSelected(event.target.value)}>
        {entities.map(entity => <option key={entity.tab.id} value={entity.tab.id}>{entity.tab.title}{entity.tab.subtitle ? ` (${entity.tab.subtitle})` : ''}</option>)}
      </select></label>}
    </div>
    <div className="min-h-0 flex-1 overflow-auto">
      {entity?.kind === 'routine' ? <RoutineEditComparison key={entity.tab.id} entity={entity}>
        {selected => <RoutineBodyComparison entity={selected} isDarkMode={theme === 'dark'} />}
      </RoutineEditComparison>
        : entity && entity.kind !== 'navigation' ? <EntityDiffInspector entity={entity}
          oldDocument={comparison.previous.preview?.parseResult.data} newDocument={comparison.current.preview?.parseResult.data} />
          : <div className="grid gap-3 p-3 xl:grid-cols-2">
            <CapturedContext side={comparison.previous} path={subject.record.oldRevision.path} label="Previous version" />
            <CapturedContext side={comparison.current} path={subject.record.newRevision.path} label="Current version" />
          </div>}
    </div>
  </section>;
});
