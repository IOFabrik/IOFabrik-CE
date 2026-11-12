import { memo, useEffect, useState } from 'react';
import {
  compareExplodedPreviewProperties, loadExplodedPreviewProperties, ComparisonPropertyGrid, ComparisonSequence, SourceAttributeInspector,
  type ExplodedPreviewPropertyComparison, type ExplodedPreviewPropertyComparisonSide, type ExplodedPreviewPropertyResult,
} from 'ladder-visualizer';
import { Button } from '../../../../shared/ui/button';
import LoadingState from '../../../../shared/ui/LoadingState';
import { propertyLabel, propertySourcesDiffer, type PropertyPair } from './property-model';
import type { CapturedComparison, CapturedSide } from './useACDComparison';

interface Loaded { previous: ExplodedPreviewPropertyComparisonSide; current: ExplodedPreviewPropertyComparisonSide; comparison?: ExplodedPreviewPropertyComparison }
const partialAssignmentCodes = new Set(['INCONSISTENT_TASK_ASSIGNMENT', 'MISSING_TASK_PROGRAM', 'DUPLICATE_TASK_PROGRAM_REFERENCE']);
function assignmentCoverage(result?: ExplodedPreviewPropertyResult): string {
  if (!result?.assignmentContext?.available) return 'unavailable';
  return result.diagnostics.some(issue => partialAssignmentCodes.has(issue.code)) ? 'partial' : 'available';
}
function PropertySides({ loaded, comparison }: { loaded: Loaded; comparison: CapturedComparison }) {
  return <div className="grid min-h-0 grid-cols-1 gap-4 xl:grid-cols-2">{[loaded.previous, loaded.current].map((side, index) => {
    const result = side.kind === 'loaded' ? side.result : undefined;
    return <section key={index} aria-label={`${index === 0 ? 'Previous' : 'Current'} ${(index === 0 ? comparison.previous : comparison.current).snapshot.status === 'verified' ? 'verified ' : ''}properties`}
      className="min-w-0 space-y-2 rounded border border-theme-default p-3">
      <h4 className="text-xs font-semibold text-theme-primary">{index === 0 ? 'Previous version' : 'Current version'}</h4>
      {result?.model ? <div className="h-80"><SourceAttributeInspector tableOnly pinName className="l5x-attribute-table" value={result.model.value} /></div>
        : <p className="text-sm text-theme-secondary">{side.kind === 'absent' ? 'This definition is absent from this verified preview.' : 'Supported properties unavailable. Inspect its original source.'}</p>}
    </section>;
  })}</div>;
}
function SelectedPropertyComparison({ comparison, pair, showOriginal, showChangedOriginal, onInspected }: {
  comparison: CapturedComparison; pair: PropertyPair; showOriginal: () => void; showChangedOriginal: () => void;
  onInspected: (key: string, id: string, outcome: { available: boolean; changed: number }) => void;
}) {
  const [loaded, setLoaded] = useState<Loaded>();
  useEffect(() => {
    const controller = new AbortController(), { signal } = controller;
    const load = async (side: CapturedSide, entry: PropertyPair['previous'], unavailable?: boolean): Promise<ExplodedPreviewPropertyComparisonSide> => {
      if (unavailable || side.snapshot.status !== 'verified' || !side.index?.available || !side.source) return { kind: 'unavailable' };
      if (!entry) {
        const other = pair.previous ?? pair.current, entries = side.index.propertyEntries;
        if (pair.kind === 'controller' || !entries || !other || side.index.diagnostics.length
          || entries.some(candidate => candidate.kind === pair.kind && candidate.name === pair.name)) return { kind: 'unavailable' };
        const hasOriginal = side.snapshot.files.some(file => file.path === other.sourcePath);
        const describedOriginal = entries.some(candidate => candidate.kind === pair.kind && candidate.sourcePath === other.sourcePath
          && candidate.attributes.Name === candidate.name && !!candidate.attributes.Name?.trim());
        return { kind: hasOriginal && !describedOriginal ? 'unavailable' : 'absent' };
      }
      try { return { kind: 'loaded', result: await loadExplodedPreviewProperties(side.source, side.index, entry, { signal }) }; }
      catch { return { kind: 'unavailable' }; }
    };
    void Promise.all([load(comparison.previous, pair.previous, pair.unavailablePrevious), load(comparison.current, pair.current, pair.unavailableCurrent)]).then(([previous, current]) => {
      if (signal.aborted) return;
      const permitted = comparison.previous.snapshot.status === 'verified' && comparison.current.snapshot.status === 'verified'
        && comparison.previous.index?.available && comparison.current.index?.available;
      let result: ExplodedPreviewPropertyComparison | undefined;
      try { if (permitted) result = compareExplodedPreviewProperties(previous, current); }
      catch { /* Keep independent properties and exact captured originals available. */ }
      setLoaded({ previous, current, comparison: result });
      onInspected(comparison.key, pair.id, { available: result?.available ?? false, changed: result?.propertyDiffs.length ?? 0 });
      if (result?.available && !result.propertyDiffs.length && propertySourcesDiffer(pair, comparison.previous.snapshot, comparison.current.snapshot)) showChangedOriginal();
    });
    return () => controller.abort();
  }, [comparison, pair, onInspected, showChangedOriginal]);
  const before = loaded?.previous.kind === 'loaded' ? loaded.previous.result : undefined;
  const after = loaded?.current.kind === 'loaded' ? loaded.current.result : undefined;
  const notices = [...new Set([...(before?.diagnostics ?? []), ...(after?.diagnostics ?? []), ...(loaded?.comparison?.diagnostics ?? [])].map(issue => issue.message))];
  const coverage = (side: ExplodedPreviewPropertyComparisonSide) => side.kind === 'loaded' ? side.result.model ? 'available' : 'unavailable' : side.kind;
  return <div className="flex h-full min-h-0 flex-col">
    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-theme-default px-3 py-2">
      <h3 className="truncate text-sm font-semibold text-theme-primary">{propertyLabel(pair)}</h3>
      <Button size="sm" variant="secondary" onClick={showOriginal}>View original</Button>
    </div>
    {!loaded ? <LoadingState message="Comparing selected properties…" /> : <>
      <p className="shrink-0 border-b border-theme-default px-3 py-1 text-xs text-theme-secondary">Selected property coverage: previous {coverage(loaded.previous)}; current {coverage(loaded.current)}. Uninspected items are Not compared.</p>
      {(pair.kind === 'task' || pair.kind === 'program') && <p className="shrink-0 border-b border-theme-default px-3 py-1 text-xs text-theme-secondary">
        Task assignment coverage: previous {assignmentCoverage(before)}; current {assignmentCoverage(after)}.
      </p>}
      {!!notices.length && <div role="status" className="max-h-28 shrink-0 overflow-auto border-b border-theme-default p-3 text-xs text-theme-secondary">
        <ul className="list-disc pl-4">{notices.map(message => <li key={message}>{message}</li>)}</ul>
      </div>}
      {loaded.comparison?.available ? <section aria-label="Selected property changes" className="min-h-0 flex-1 space-y-4 overflow-auto p-4">
        {loaded.comparison.propertyDiffs.length ? loaded.comparison.propertyDiffs.map((entry, index) => <div key={index} className="space-y-2">
          <p className={`text-xs font-medium ${entry.diff.kind === 'added' ? 'text-theme-added' : entry.diff.kind === 'removed' ? 'text-theme-removed' : 'text-theme-modified'}`}>
            {entry.diff.kind[0].toUpperCase() + entry.diff.kind.slice(1)}
          </p>
          {!!entry.diff.propertyChanges?.length && <ComparisonPropertyGrid rows={entry.diff.propertyChanges} label={`${propertyLabel(pair)} changes`} />}
        </div>)
          : <p role="status" className="text-sm text-theme-secondary">0 supported changes in these properties. Owning originals may still differ.</p>}
        {pair.kind === 'task' && <section aria-label="Task program schedule" className="space-y-2 text-xs text-theme-primary">
          <h4 className="font-semibold">Scheduled programs</h4>
          <ComparisonSequence label="Scheduled program order" oldItems={before?.model?.kind === 'task' ? before.model.value.scheduledProgramNames : undefined}
            newItems={after?.model?.kind === 'task' ? after.model.value.scheduledProgramNames : undefined}
            oldState={loaded.previous.kind === 'absent' ? 'not-present' : undefined} newState={loaded.current.kind === 'absent' ? 'not-present' : undefined} renderItem={name => name} />
          <p className="text-theme-secondary">Programs appear in their exported schedule order.</p>
        </section>}
        <PropertySides loaded={loaded} comparison={comparison} />
      </section> : <div className="min-h-0 flex-1 space-y-3 overflow-auto p-4">
        <p role="status" className="text-sm text-theme-secondary">Selected property comparison is unavailable. Verified properties can be inspected independently.</p>
        <PropertySides loaded={loaded} comparison={comparison} />
      </div>}
    </>}
  </div>;
}
export default memo(SelectedPropertyComparison);
