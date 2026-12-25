import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { InlineDiffRung, type InlineDiffRungModel } from 'ladder-visualizer';

import { buildRoutineDiffRenderModel, type L5XDiffRoutineRow } from './routine-render-model';
import type { L5XDiffRoutineEntity, RoutineComparisonViewProps } from './types';
import { RoutineContentDiff } from './RoutineContentDiff';
import { RoutineEditComparison } from './RoutineEditComparison';
import { RoutineNotice } from '../../file/l5x/RoutineNotice';

const OVERSCAN_ROWS = 6;
/** Each drawing shows the background of its card. */
const CARD_THEME = { rowEvenBg: 'transparent' };

function useMeasuredElementWidth<T extends HTMLElement>(): [React.RefObject<T>, number | undefined] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState<number>();

  useEffect(() => {
    const element = ref.current;
    if (!element) {
      return undefined;
    }

    const updateWidth = () => {
      const nextWidth = element.clientWidth;
      if (nextWidth <= 0) {
        return;
      }

      setWidth((currentWidth) => (currentWidth === nextWidth ? currentWidth : nextWidth));
    };

    updateWidth();

    const observer = new ResizeObserver(updateWidth);
    observer.observe(element);

    return () => observer.disconnect();
  }, []);

  return [ref, width];
}

const CHANGE_TONE = {
  added: 'bg-theme-added text-theme-added',
  removed: 'bg-theme-removed text-theme-removed',
  modified: 'bg-theme-modified text-theme-modified',
};

function RungCard({ model, label }: { model: InlineDiffRungModel; label?: string }): JSX.Element {
  const [containerRef, containerWidth] = useMeasuredElementWidth<HTMLDivElement>();
  const tone = model.rungState === 'added' ? 'bg-theme-added'
    : model.rungState === 'removed' ? 'bg-theme-removed' : 'border border-shell-divider bg-theme-elevated/30';

  return (
    <div className={tone}>
      {label && <div className="border-b border-theme-default/40 px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-theme-secondary">
        {label}
      </div>}
      <div ref={containerRef} className="overflow-x-auto">
        <InlineDiffRung model={model} width={containerWidth} theme={CARD_THEME} />
      </div>
    </div>
  );
}

function drawingLabel(row: L5XDiffRoutineRow, model: InlineDiffRungModel): string | undefined {
  if (row.kind === 'added') return 'Added';
  if (row.kind === 'removed') return 'Removed';
  if (row.drawings.length > 1) return model.rungState === 'removed' ? 'Previous version' : 'Current version';
}

const RoutineDiffRowCard = memo(function RoutineDiffRowCard({ row }: { row: L5XDiffRoutineRow }): JSX.Element {
  return (
    <div className="overflow-hidden border-b border-shell-divider">
      <div className="flex items-center justify-between gap-3 px-3 py-1.5">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-mono text-theme-secondary">Rung #{row.rungNumber}</span>
          <span className={`rounded-full border border-transparent px-2 py-0.5 text-[11px] font-medium ${CHANGE_TONE[row.kind]}`}>
            {row.kind}
          </span>
        </div>
      </div>

      {row.propertyChanges?.length ? (
        <div className="border-t border-theme-default/30 px-3 py-2 text-xs text-theme-secondary">
          <div className="flex flex-wrap gap-2">
            {row.propertyChanges.map((propertyChange) => (
              <span
                key={`${row.key}:${propertyChange.property}`}
                className="rounded border border-theme-default bg-theme-elevated px-2 py-0.5"
              >
                {propertyChange.property}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      <div className="space-y-2 px-3 py-2">
        {row.drawings.map((model, index) => <RungCard key={index} model={model} label={drawingLabel(row, model)} />)}
      </div>
    </div>
  );
});

const RLLRoutineDiffInspector = memo(function RLLRoutineDiffInspector({
  entity,
  compact,
}: {
  entity: L5XDiffRoutineEntity;
  compact: boolean;
}): JSX.Element {
  const model = useMemo(() => buildRoutineDiffRenderModel(entity), [entity]);
  const propertyChanges = model.propertyChanges.filter(change => change.property !== 'description');
  const parentRef = useRef<HTMLDivElement>(null);

  const rowVirtualizer = useVirtualizer({
    count: model.rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: (index) => model.rows[index]?.estimatedHeight ?? 0,
    overscan: OVERSCAN_ROWS,
    paddingStart: 8,
    paddingEnd: 8,
    gap: 12,
  });

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      {propertyChanges.length > 0 ? (
        <div className="border-b border-theme-default bg-theme-surface px-4 py-2 text-sm text-theme-secondary">
          <div className="flex flex-wrap gap-2">
            {propertyChanges.map((propertyChange) => (
              <span
                key={`${model.routineName}:${propertyChange.property}`}
                className="rounded border border-theme-default bg-theme-elevated px-2 py-0.5 text-xs"
              >
                {propertyChange.property}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {model.rows.length > 0 && <>
        {entity.oldRoutine && <RoutineNotice routine={entity.oldRoutine} label="Previous version" />}
        {entity.newRoutine && <RoutineNotice routine={entity.newRoutine} label="Current version" />}
      </>}

      <div className="flex-1 min-h-0 overflow-hidden">
        {model.rows.length === 0 ? (
          <div className="flex h-full min-h-96 flex-col">
            <p className="shrink-0 p-3 text-xs text-theme-secondary">No direct rung edits were reported. Complete bodies are shown as context.</p>
            <div className="min-h-0 flex-1"><RoutineContentDiff entity={entity} /></div>
          </div>
        ) : (
          <div ref={parentRef} className={`h-full overflow-auto bg-theme-surface ${compact ? 'min-h-0' : 'min-h-[420px]'}`}>
            <div
              className="relative w-full"
              style={{ height: `${rowVirtualizer.getTotalSize()}px` }}
            >
              {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                const row = model.rows[virtualRow.index];
                return (
                  <div
                    key={row.key}
                    data-index={virtualRow.index}
                    ref={rowVirtualizer.measureElement}
                    className="absolute left-0 top-0 w-full"
                    style={{ transform: `translateY(${virtualRow.start}px)` }}
                  >
                    <RoutineDiffRowCard row={row} />
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
});

export const RoutineDiffInspector = memo(function RoutineDiffInspector({ entity, compact = false, ...view }: {
  entity: L5XDiffRoutineEntity; compact?: boolean;
} & RoutineComparisonViewProps) {
  if (entity.routineDiff.editComparisons?.length) return <RoutineEditComparison entity={entity}>
    {selected => <RoutineDiffInspector entity={selected} compact={compact} {...view} />}
  </RoutineEditComparison>;
  const typeChanged = entity.oldRoutine && entity.newRoutine && entity.oldRoutine.type !== entity.newRoutine.type;
  const useRll = !typeChanged && entity.routineType === 'RLL';
  const propertyChanges = !useRll || entity.routineDiff.bodyComparison === 'unavailable'
    ? (entity.routineDiff.propertyChanges ?? []).filter(change => change.property !== 'description') : [];
  return <section aria-label={`${entity.tab.subtitle} / ${entity.routineName} comparison`} className="flex h-full min-h-0 flex-col bg-theme-surface">
    {(!compact || propertyChanges.length > 0) && <div className="shrink-0 border-b border-theme-default px-3 py-2 text-xs text-theme-primary">
      {!compact && <>
        <span className="font-medium">{entity.tab.subtitle} / {entity.routineName}</span>
        <span className="ml-3 text-theme-secondary">{entity.changeKind.charAt(0).toUpperCase() + entity.changeKind.slice(1)}</span>
      </>}
      {propertyChanges.map(change => <span key={change.property} className="ml-3 text-theme-secondary">
        {change.property}: {String(change.oldValue ?? '(empty)')} → {String(change.newValue ?? '(empty)')}
      </span>)}
    </div>}
    <div className="min-h-0 flex-1">{entity.routineDiff.bodyComparison === 'unavailable'
      ? <p className="p-4 text-sm text-theme-secondary">Structured body comparison is unavailable. Use Raw to inspect the original source.</p>
      : useRll ? <RLLRoutineDiffInspector entity={entity} compact={compact} />
      : <RoutineContentDiff entity={entity} {...view} />}</div>
  </section>;
});
