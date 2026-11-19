import { memo, useMemo } from 'react';
import { ComparisonPropertyGrid, RawRoutineViewer, StructuredTextComparison,
  type NormalizedFBDElement, type NormalizedFBDConnection, type NormalizedFBDAttachment,
  type NormalizedRoutine, type InstructionContext } from 'ladder-visualizer';
import { L5XRoutineViewer } from '../../file/l5x/L5XRoutineViewer';
import type { L5XDiffRoutineEntity, RoutineComparisonViewProps } from './types';
import { RoutineEditComparison } from './RoutineEditComparison';

const SourceVersion = memo(function SourceVersion({ label, routine, instructionContext, sheetIndex, onSheetIndexChange }: {
  label: string; routine?: NormalizedRoutine; instructionContext: InstructionContext;
  sheetIndex?: number; onSheetIndexChange?: (sheetIndex: number) => void;
}) {
  return <section aria-label={label} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden border-theme-default">
    <h3 className="shrink-0 border-b border-theme-default px-3 py-2 text-xs font-medium text-theme-primary">
      {label}{routine ? ` (${routine.type})` : ''}
    </h3>
    <div className="min-h-0 flex-1">
      {!routine ? <p className="p-4 text-sm text-theme-secondary">Routine absent in this version.</p>
        : routine.type === 'ST' && !routine.stContent ? <p className="p-4 text-sm text-theme-secondary">Structured Text source is unavailable. Use Raw to inspect the original.</p>
          : routine.rawSource && routine.type === 'SFC' ? <RawRoutineViewer routine={routine} className="h-full" />
            : <L5XRoutineViewer routine={routine} instructionContext={instructionContext}
              fbdSheetIndex={sheetIndex} onFbdSheetIndexChange={onSheetIndexChange} />}
    </div>
  </section>;
});

function fbdTarget(value: NormalizedFBDElement | NormalizedFBDConnection | NormalizedFBDAttachment | undefined): string {
  if (!value) return 'Not present';
  if ('id' in value) return value.id === undefined ? 'ID not supplied' : `ID ${value.id}`;
  if ('from' in value) return `${value.from.elementId}${value.from.port ? `.${value.from.port}` : ''} → ${value.to.elementId}${value.to.port ? `.${value.to.port}` : ''}`;
  return 'fromElementId' in value ? `${value.fromElementId} → ${value.toElementId}` : 'Source ID unavailable';
}

const FBDRoutineComparison = memo(function FBDRoutineComparison({ entity, fbdSheetIndexes, onFbdSheetIndexChange }: { entity: L5XDiffRoutineEntity } & RoutineComparisonViewProps) {
  const diff = entity.routineDiff.fbdDiff;
  // The pinned public component takes source bodies, not a precomputed diff prop.
  // Recomputing normalized differences here would highlight inherited definition changes.
  const categories = useMemo(() => [...new Set([
    ...(diff?.propertyChanges.map(change => change.category) ?? []),
    ...(diff?.sheets.flatMap(sheet => [...sheet.categories,
      ...[...sheet.elements, ...sheet.connections, ...sheet.attachments].flatMap(item => item.categories)]) ?? []),
  ])], [diff]);
  const messages = [...new Set(diff?.diagnostics.map(diagnostic => diagnostic.message) ?? [])];
  return <div className="flex h-full min-h-0 flex-col">
    <div className="shrink-0 border-b border-theme-default px-3 py-2 text-xs text-theme-secondary" role="status">
      {categories.length > 0 && <p>{categories.map(category => `${category.charAt(0).toUpperCase() + category.slice(1)} changes`).join(', ')}</p>}
      {diff?.complete === false && <p className="text-theme-warning">Comparison incomplete. Unpaired items do not establish additions or removals. Use Raw to inspect their source.</p>}
      {messages.length > 0 && <details open={diff?.complete === false}>
        <summary className="cursor-pointer">Comparison diagnostics</summary>
        <ul className="max-h-32 overflow-auto py-1">{messages.map(message => <li key={message}>{message}</li>)}</ul>
      </details>}
    </div>
    <div className="min-h-0 flex-1 overflow-auto">
      {diff && <section aria-label="Direct FBD changes" className="space-y-3 border-b border-theme-default p-3 text-xs text-theme-primary">
        <h3 className="font-semibold">Direct FBD changes</h3>
        {diff.propertyChanges.length > 0 && <ComparisonPropertyGrid rows={diff.propertyChanges} />}
        {diff.sheets.filter(sheet => sheet.kind !== 'unchanged' || sheet.ambiguous).map((sheet, index) => {
          const previous = sheet.oldValue?.number.value, current = sheet.newValue?.number.value;
          const label = previous !== undefined && previous === current ? `Sheet ${previous}`
            : `Previous sheet ${previous ?? 'not supplied'} · Current sheet ${current ?? 'not supplied'}`;
          return <section key={index} className="space-y-2">
            <h4 className="font-semibold">{label}</h4>
            {sheet.ambiguous && <p>Sheet counterparts are uncertain. Inspect each original in Raw.</p>}
            {sheet.propertyChanges.length > 0 && <ComparisonPropertyGrid rows={sheet.propertyChanges} />}
            {[{ label: 'Element', items: sheet.elements }, { label: 'Connection', items: sheet.connections },
              { label: 'Attachment', items: sheet.attachments }].map(group => group.items.filter(item => item.kind !== 'unchanged' || item.ambiguous).map((item, itemIndex) =>
              <section key={`${group.label}:${itemIndex}`} className="space-y-1">
                <p>{group.label} · {item.kind.charAt(0).toUpperCase() + item.kind.slice(1)}</p>
                <p className="text-theme-secondary">Previous: {fbdTarget(item.oldValue)} · Current: {fbdTarget(item.newValue)}</p>
                {item.ambiguous && <p>Counterpart uncertain. Use Raw to inspect the original.</p>}
                {item.propertyChanges.length > 0 && <ComparisonPropertyGrid rows={item.propertyChanges} />}
              </section>))}
          </section>;
        })}
      </section>}
      <div className="grid min-h-96 grid-cols-1 gap-3 xl:grid-cols-2">
        {[{ side: 'previous' as const, label: 'Previous version', routine: entity.oldRoutine, context: entity.oldInstructionContext },
          { side: 'current' as const, label: 'Current version', routine: entity.newRoutine, context: entity.newInstructionContext }].map(side =>
          <section key={side.label} aria-label={`${side.label} routine`} className="min-h-96 min-w-0">
            <h3 className="p-2 text-xs font-semibold text-theme-primary">{side.label}</h3>
            <div className="h-96">{side.routine ? <L5XRoutineViewer routine={side.routine} instructionContext={side.context}
              fbdSheetIndex={fbdSheetIndexes?.[side.side]} onFbdSheetIndexChange={index => onFbdSheetIndexChange?.(side.side, index)} />
              : <p className="p-3 text-xs text-theme-secondary">Routine absent in this version.</p>}</div>
          </section>)}
      </div>
    </div>
  </div>;
});

export const RoutineContentDiff = memo(function RoutineContentDiff({ entity, ...view }: { entity: L5XDiffRoutineEntity } & RoutineComparisonViewProps) {
  if (entity.routineDiff.editComparisons?.length) return <RoutineEditComparison entity={entity}>
    {selected => <RoutineContentDiff entity={selected} {...view} />}
  </RoutineEditComparison>;
  const typeChanged = entity.oldRoutine && entity.newRoutine && entity.oldRoutine.type !== entity.newRoutine.type;
  if (!typeChanged && entity.routineType === 'FBD') return <FBDRoutineComparison entity={entity} {...view} />;
  if (!typeChanged && entity.routineType === 'ST' && (entity.changeKind !== 'modified' || entity.routineDiff.stDiff)) {
    if ((entity.oldRoutine && !entity.oldRoutine.stContent) || (entity.newRoutine && !entity.newRoutine.stContent)) {
      return <p className="p-4 text-sm text-theme-secondary">Structured Text comparison is unavailable. Use Raw to inspect the original source.</p>;
    }
    return <StructuredTextComparison previous={entity.oldRoutine?.stContent} current={entity.newRoutine?.stContent} className="h-full" />;
  }
  return <div className="flex h-full min-h-0 divide-x divide-theme-default">
    <SourceVersion label="Previous version" routine={entity.oldRoutine} instructionContext={entity.oldInstructionContext}
      sheetIndex={view.fbdSheetIndexes?.previous} onSheetIndexChange={index => view.onFbdSheetIndexChange?.('previous', index)} />
    <SourceVersion label="Current version" routine={entity.newRoutine} instructionContext={entity.newInstructionContext}
      sheetIndex={view.fbdSheetIndexes?.current} onSheetIndexChange={index => view.onFbdSheetIndexChange?.('current', index)} />
  </div>;
});
