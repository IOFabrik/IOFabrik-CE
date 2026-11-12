import { memo, useEffect, useMemo, useState } from 'react';
import {
  compareExplodedPreviewDeclarations, loadExplodedPreviewDeclaration, ComparisonPropertyGrid, SourceAttributeInspector, TagTable,
  type ExplodedPreviewDeclarationComparison, type ExplodedPreviewDeclarationComparisonSide, type ExplodedPreviewDeclarationModel,
} from 'ladder-visualizer';
import { Button } from '../../../../shared/ui/button';
import LoadingState from '../../../../shared/ui/LoadingState';
import { TagChangeTable } from '../l5x-layout-diff/TagChangeTable';
import { tagChanges } from '../l5x-layout-diff/tag-diff-rows';
import { DataTypeTable } from '../../file/l5x/DataTypeTable';
import { DeclarationDetails } from '../../file/l5x/DeclarationView';
import OrderedItems from '../../file/l5x/OrderedItems';
import { declarationLabel, declarationSourcesDiffer, type DeclarationPair } from './declaration-model';
import type { CapturedComparison, CapturedSide } from './useACDComparison';

interface Loaded { previous: ExplodedPreviewDeclarationComparisonSide; current: ExplodedPreviewDeclarationComparisonSide; comparison?: ExplodedPreviewDeclarationComparison }
function SelectedModel({ model }: { model: ExplodedPreviewDeclarationModel }) {
  return model.kind === 'dataType' ? <><div className="h-80"><SourceAttributeInspector tableOnly value={model.value} /></div><DataTypeTable dataType={model.value} /></> : model.kind === 'tag'
    ? <><div className="h-80"><SourceAttributeInspector tableOnly value={model.value} /></div><TagTable tags={[model.value]} /></>
    : <DeclarationDetails declaration={model.value} catalog={[]} />;
}
function SelectedDeclarationComparison({ comparison, pair, showOriginal, showChangedOriginal, onInspected }: {
  comparison: CapturedComparison; pair: DeclarationPair; showOriginal: () => void; showChangedOriginal: () => void;
  onInspected: (key: string, id: string, outcome: { available: boolean; changed: number }) => void;
}) {
  const [loaded, setLoaded] = useState<Loaded>();
  useEffect(() => {
    const controller = new AbortController(), { signal } = controller;
    const load = async (side: CapturedSide, entry: DeclarationPair['previous']): Promise<ExplodedPreviewDeclarationComparisonSide> => {
      if (pair.ambiguous || side.snapshot.status !== 'verified' || !side.index?.available || !side.source) return { kind: 'unavailable' };
      if (!entry) {
        const other = pair.previous ?? pair.current;
        if (side.index.diagnostics.length || !other) return { kind: 'unavailable' };
        const owners = [...side.index.programs, ...side.index.aois].filter(owner => owner.kind === pair.scope && owner.name === pair.ownerName);
        if (pair.scope !== 'controller' && owners.length !== 1) return { kind: 'unavailable' };
        const hasOriginal = side.snapshot.files.some(file => file.path === other.sourcePath);
        // A known shared owner can remain after one declaration was removed.
        // An otherwise unindexed original cannot establish logical absence.
        const describedOriginal = other.inline || side.index.declarations.some(candidate => candidate.sourcePath === other.sourcePath);
        return { kind: hasOriginal && !describedOriginal ? 'unavailable' : 'absent' };
      }
      try { return { kind: 'loaded', result: await loadExplodedPreviewDeclaration(side.source, side.index, entry, { signal }) }; }
      catch { return { kind: 'unavailable' }; }
    };
    void Promise.all([load(comparison.previous, pair.previous), load(comparison.current, pair.current)]).then(([previous, current]) => {
      if (signal.aborted) return;
      const permitted = comparison.previous.snapshot.status === 'verified' && comparison.current.snapshot.status === 'verified'
        && comparison.previous.index?.available && comparison.current.index?.available && !pair.ambiguous;
      let result: ExplodedPreviewDeclarationComparison | undefined;
      try { if (permitted) result = compareExplodedPreviewDeclarations(previous, current); }
      catch { /* Keep independently loaded values and exact originals available. */ }
      setLoaded({ previous, current, comparison: result });
      onInspected(comparison.key, pair.id, { available: result?.available ?? false, changed: result?.declarationDiffs.length ?? 0 });
      if (result?.available && !result.declarationDiffs.length && declarationSourcesDiffer(pair, comparison.previous.snapshot, comparison.current.snapshot)) showChangedOriginal();
    });
    return () => controller.abort();
  }, [comparison, pair, onInspected, showChangedOriginal]);
  const before = loaded?.previous.kind === 'loaded' ? loaded.previous.result : undefined;
  const after = loaded?.current.kind === 'loaded' ? loaded.current.result : undefined;
  const valuePair = useMemo(() => ({
    previous: before?.model?.kind !== 'dataType' ? before?.model?.value : undefined,
    current: after?.model?.kind !== 'dataType' ? after?.model?.value : undefined,
    collection: pair.kind === 'tag' ? 'Tag' : pair.kind === 'parameter' ? 'Parameter' : 'Local tag',
  }), [before?.model, after?.model, pair.kind]);
  const hasValueChanges = useMemo(() => tagChanges(valuePair).length > 0, [valuePair]);
  const notices = [...new Set([...(before?.diagnostics ?? []), ...(after?.diagnostics ?? []), ...(loaded?.comparison?.diagnostics ?? [])].map(diagnostic => diagnostic.message))];
  const coverage = (side: ExplodedPreviewDeclarationComparisonSide) => side.kind === 'loaded' ? side.result.model ? 'available' : 'unavailable' : side.kind;
  return <div className="flex h-full min-h-0 flex-col">
    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-theme-default px-3 py-2">
      <h3 className="truncate text-sm font-semibold text-theme-primary">{declarationLabel(pair)}</h3>
      <Button size="sm" variant="secondary" onClick={showOriginal}>View original</Button>
    </div>
    {!loaded ? <LoadingState message="Comparing selected declaration…" /> : <>
      <p className="shrink-0 border-b border-theme-default px-3 py-1 text-xs text-theme-secondary">Selected declaration coverage: previous {coverage(loaded.previous)}; current {coverage(loaded.current)}. Only supported fields are compared. Uninspected items are Not compared.</p>
      {!!notices.length && <div role="status" className="max-h-28 shrink-0 overflow-auto border-b border-theme-default p-3 text-xs text-theme-secondary">
        <ul className="list-disc pl-4">{notices.map(message => <li key={message}>{message}</li>)}</ul>
      </div>}
      {loaded.comparison?.available ? loaded.comparison.declarationDiffs.length ? <section aria-label="Selected declaration changes" className="min-h-0 flex-1 space-y-4 overflow-auto p-4">
        {loaded.comparison.declarationDiffs.map((entry, index) => entry.kind === 'dataType' ? <div key={index} className="space-y-4">
          {entry.diff.kind !== 'modified' && <section aria-label={`${entry.diff.kind === 'added' ? 'Added' : 'Removed'} data type`}>
            {(entry.diff.newDataType ?? entry.diff.oldDataType) && <SelectedModel model={{ kind: 'dataType', value: (entry.diff.newDataType ?? entry.diff.oldDataType)! }} />}
          </section>}
          <ComparisonPropertyGrid rows={entry.diff.propertyChanges ?? []} label="Data type header changes" />
          <OrderedItems items={entry.diff.memberDiffs} label="Changed members" summary={member => `${member.name}: ${member.kind}`}>
            {member => <><ComparisonPropertyGrid rows={member.propertyChanges ?? []} label={`${member.name} changes`} />
              <div className="grid grid-cols-2 gap-4">{[member.oldMember, member.newMember].map((value, side) => <div key={side} className="h-80">
                <SourceAttributeInspector tableOnly value={value} />
              </div>)}</div></>}
          </OrderedItems>
        </div> : <div key={index} className="space-y-4">
          {hasValueChanges && <TagChangeTable title="Declaration value changes" pairs={[valuePair]} />}
          {!!entry.diff.propertyChanges?.length && (hasValueChanges
            ? <OrderedItems items={entry.diff.propertyChanges} label="Declaration field changes" summary={change => change.property}>
              {change => <ComparisonPropertyGrid rows={[change]} label={`${change.property} changes`} />}
            </OrderedItems>
            : <ComparisonPropertyGrid rows={entry.diff.propertyChanges} label="Declaration field changes" />)}
        </div>)}
      </section> : <p role="status" className="p-4 text-sm text-theme-secondary">0 supported changes in this declaration. Owning originals may still differ.</p>
        : <><p role="status" className="shrink-0 p-3 text-sm text-theme-secondary">Selected declaration comparison is unavailable. Verified values can be inspected independently.</p>
          <div className="flex min-h-0 flex-1 divide-x divide-theme-default">{[before, after].map((result, index) => <section key={index}
            aria-label={`${index === 0 ? 'Previous' : 'Current'} ${(index === 0 ? comparison.previous : comparison.current).snapshot.status === 'verified' ? 'verified ' : ''}declaration`} className="min-h-0 min-w-0 flex-1 space-y-3 overflow-auto p-3">
            <h4 className="text-xs font-semibold text-theme-primary">{index === 0 ? 'Previous version' : 'Current version'}</h4>
            {result?.model ? <SelectedModel model={result.model} /> : <p className="text-sm text-theme-secondary">Declaration value unavailable. Inspect its original source.</p>}
          </section>)}</div></>}
    </>}
  </div>;
}
export default memo(SelectedDeclarationComparison);
