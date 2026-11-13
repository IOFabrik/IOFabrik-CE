import type { RoutineLoaded } from './comparison-loaders';
import { lazy, memo, Suspense, useMemo } from 'react';
import {
  createEmptyInstructionRegistry,
  type ExplodedPreviewRoutineResult,
} from 'ladder-visualizer';
import { Button } from '../../../../shared/ui/button';
import LoadingState from '../../../../shared/ui/LoadingState';
import { useLayout } from '../../../../context/LayoutContext';
import type { L5XDiffRoutineEntity } from '../l5x-layout-diff/types';
import { type RoutinePair } from './model';

const RoutineDiffInspector = lazy(() => import('../l5x-layout-diff/RoutineDiffInspector').then(module => ({ default: module.RoutineDiffInspector })));
const L5XRoutineViewer = lazy(() => import('../../file/l5x/L5XRoutineViewer').then(module => ({ default: module.L5XRoutineViewer })));
const needsInstructionContext = (result: ExplodedPreviewRoutineResult) => result.routine?.type === 'RLL' || result.routine?.type === 'FBD';

function SelectedRoutineComparison({ pair, showOriginal, loaded }: {
  pair: RoutinePair; showOriginal: () => void; loaded?: RoutineLoaded;
}) {
  const { theme } = useLayout();

  const entities = useMemo(() => loaded?.comparison?.available ? loaded.comparison.routineDiffs.map((diff, index): L5XDiffRoutineEntity => {
    const previousContext = loaded.previous.kind === 'loaded' ? loaded.previous.result.instructionContext : undefined;
    const currentContext = loaded.current.kind === 'loaded' ? loaded.current.result.instructionContext : undefined;
    return { kind: 'routine', semanticId: `${pair.id}:${index}`, navigatorItemId: pair.id,
      tab: { id: pair.id, semanticId: pair.id, kind: 'routine', title: pair.name, subtitle: `${pair.ownerKind === 'program' ? 'Program' : 'AOI'} ${pair.ownerName}` },
      changeKind: diff.kind, ownerKind: pair.ownerKind, ownerName: pair.ownerName, routineName: pair.name,
      routineType: diff.newRoutine?.type ?? diff.oldRoutine?.type ?? pair.current?.type ?? pair.previous!.type,
      oldRoutine: diff.oldRoutine, newRoutine: diff.newRoutine, routineDiff: diff,
      oldInstructionContext: previousContext ?? { instructionRegistry: createEmptyInstructionRegistry() },
      newInstructionContext: currentContext ?? { instructionRegistry: createEmptyInstructionRegistry() },
      changedRungNumbers: [],
    };
  }) : [], [loaded, pair]);
  const diagnostics = loaded ? [...new Set([
    ...([loaded.previous, loaded.current] as const).flatMap((side, index) => side.kind === 'loaded'
      ? [...side.result.diagnostics, ...(side.result.routine?.fbd?.diagnostics ?? [])].map(diagnostic => `${index === 0 ? 'Previous version' : 'Current version'}: ${diagnostic.message}`) : []),
    ...(loaded.comparison?.diagnostics.map(diagnostic => diagnostic.message) ?? []),
  ])] : [];
  const isDarkMode = theme === 'dark' || (theme === 'system' && document.documentElement.classList.contains('dark'));
  return <div className="flex h-full min-h-0 flex-col">
    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-theme-default px-3 py-2">
      <h3 className="truncate text-sm font-semibold text-theme-primary">{pair.ownerName} / {pair.name}</h3>
      <Button size="sm" variant="secondary" onClick={showOriginal}>View original</Button>
    </div>
    {!loaded ? <LoadingState message="Comparing selected routine…" /> : <>
      {loaded.comparison && <p className="shrink-0 border-b border-theme-default px-3 py-1 text-xs text-theme-secondary">
        Selected routine coverage: previous {loaded.comparison.coverage.previous}; current {loaded.comparison.coverage.current}.
      </p>}
      {!!diagnostics.length && <div role="status" className="max-h-28 shrink-0 overflow-auto border-b border-theme-default p-3 text-xs text-theme-secondary">
        <ul className="list-disc pl-4">{diagnostics.map((message, index) => <li key={index}>{message}</li>)}</ul>
      </div>}
      {loaded.comparison?.available ? entities.length ? <div className="min-h-0 flex-1 overflow-auto"><Suspense fallback={<LoadingState message="Opening routine comparison…" />}>
        {entities.map(entity => <div key={entity.semanticId} className="h-full min-h-64"><RoutineDiffInspector entity={entity} isDarkMode={isDarkMode} /></div>)}
      </Suspense></div> : <p role="status" className="p-4 text-sm text-theme-secondary">0 supported changes in this routine. Original source may still differ.</p>
        : <><p className="shrink-0 p-3 text-sm text-theme-secondary">Selected routine comparison is unavailable. Each verified version can be inspected independently.</p>
          <div className="flex min-h-0 flex-1 divide-x divide-theme-default">{([loaded.previous, loaded.current] as const).map((side, index) => {
            const result: ExplodedPreviewRoutineResult | undefined = side.kind === 'loaded' ? side.result : undefined;
            return <section key={index} aria-label={`${index === 0 ? 'Previous' : 'Current'} ${side.kind === 'loaded' ? 'verified ' : ''}routine`} className="flex min-h-0 min-w-0 flex-1 flex-col">
              <p className="border-b border-theme-default p-2 text-xs text-theme-secondary">{index === 0 ? 'Previous version' : 'Current version'}</p>
              {result?.routine && (!needsInstructionContext(result) || result.instructionContext) ? <Suspense fallback={<LoadingState message="Opening routine…" />}><L5XRoutineViewer routine={result.routine} instructionContext={result.instructionContext} /></Suspense>
                : result?.routine ? <p className="p-4 text-sm text-theme-secondary">This version's instruction context is unavailable. Use its original source.</p>
                : <p className="p-4 text-sm text-theme-secondary">{side.kind === 'absent' ? 'This routine is absent from this verified preview.' : 'Routine preview unavailable.'}</p>}
            </section>;
          })}</div></>}
    </>}
  </div>;
}
export default memo(SelectedRoutineComparison);
