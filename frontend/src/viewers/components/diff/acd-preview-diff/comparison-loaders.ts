import {
  compareExplodedPreviewRoutines, loadExplodedPreviewRoutine,
  compareExplodedPreviewDeclarations, loadExplodedPreviewDeclaration,
  compareExplodedPreviewProperties, loadExplodedPreviewProperties,
  type ExplodedPreviewRoutineComparison, type ExplodedPreviewRoutineComparisonSide, type ExplodedPreviewRoutineResult,
  type ExplodedPreviewDeclarationComparison, type ExplodedPreviewDeclarationComparisonSide,
  type ExplodedPreviewPropertyComparison, type ExplodedPreviewPropertyComparisonSide,
} from 'ladder-visualizer';
import { buildRoutinePairs, capturedSourcesDiffer, type RoutinePair } from './model';
import { buildDeclarationPairs, declarationSourcesDiffer, type DeclarationPair } from './declaration-model';
import { buildPropertyPairs, propertySourcesDiffer, type PropertyPair } from './property-model';
import type { CapturedComparison, CapturedSide } from './useACDComparison';
import type { ComparisonItem } from './comparison-session';

export interface RoutineLoaded { previous: ExplodedPreviewRoutineComparisonSide; current: ExplodedPreviewRoutineComparisonSide; comparison?: ExplodedPreviewRoutineComparison }
export interface DeclarationLoaded { previous: ExplodedPreviewDeclarationComparisonSide; current: ExplodedPreviewDeclarationComparisonSide; comparison?: ExplodedPreviewDeclarationComparison }
export interface PropertyLoaded { previous: ExplodedPreviewPropertyComparisonSide; current: ExplodedPreviewPropertyComparisonSide; comparison?: ExplodedPreviewPropertyComparison }
export type ComparisonDetail = { family: 'routine'; loaded: RoutineLoaded } | { family: 'declaration'; loaded: DeclarationLoaded } | { family: 'property'; loaded: PropertyLoaded };
const needsInstructionContext = (result: ExplodedPreviewRoutineResult) => result.routine?.type === 'RLL' || result.routine?.type === 'FBD';

export async function compareRoutine(comparison: CapturedComparison, pair: RoutinePair, signal: AbortSignal) {
    const load = async (side: CapturedSide, entry: RoutinePair['previous']): Promise<ExplodedPreviewRoutineComparisonSide> => {
      if (pair.ambiguous || side.snapshot.status !== 'verified' || !side.index?.available || !side.source) return { kind: 'unavailable' };
      if (!entry) {
        // A partial index can omit an owner or fall back to a physical name.
        // Neither case establishes that the selected logical routine is absent.
        const other = pair.previous ?? pair.current;
        const hasOriginal = !!other && side.snapshot.files.some(file => file.path === other.sourcePath);
        return { kind: side.index.diagnostics.length || hasOriginal ? 'unavailable' : 'absent' };
      }
      try { return { kind: 'loaded', result: await loadExplodedPreviewRoutine(side.source, side.index, entry.id, { signal }) }; }
      catch { return { kind: 'unavailable' }; }
    };
    const [previous, current] = await Promise.all([load(comparison.previous, pair.previous), load(comparison.current, pair.current)]);
    signal.throwIfAborted();
      const permitted = comparison.previous.snapshot.status === 'verified' && comparison.current.snapshot.status === 'verified'
        && comparison.previous.index?.available && comparison.current.index?.available && !pair.ambiguous;
      // Ladder and FBD retain their own contexts. ST has no instruction registry.
      const contextsAvailable = [previous, current].every(side => side.kind !== 'loaded' || !needsInstructionContext(side.result) || !!side.result.instructionContext);
      let result: ExplodedPreviewRoutineComparison | undefined;
      try { if (permitted && contextsAvailable) result = compareExplodedPreviewRoutines(previous, current); }
      catch { /* Retain independently readable routines and captured originals. */ }

    signal.throwIfAborted();
    const changed = result?.routineDiffs.length ?? 0;
    return { summary: { available: result?.available ?? false, changed,
      sourceChanged: capturedSourcesDiffer(pair, comparison.previous.snapshot, comparison.current.snapshot),
      kind: (!pair.previous ? 'added' : !pair.current ? 'removed' : 'modified') as 'added' | 'removed' | 'modified',
    }, detail: { family: 'routine' as const, loaded: { previous, current, comparison: result } } };
}

export async function compareDeclaration(comparison: CapturedComparison, pair: DeclarationPair, signal: AbortSignal) {
    const load = async (side: CapturedSide, entry: DeclarationPair['previous']): Promise<ExplodedPreviewDeclarationComparisonSide> => {
      if (pair.ambiguous || side.snapshot.status !== 'verified' || !side.index?.available || !side.source) return { kind: 'unavailable' };
      if (!entry) {
        const other = pair.previous ?? pair.current;
        if (side.index.diagnostics.length || !other) return { kind: 'unavailable' };
        const owners = [...side.index.programs, ...side.index.aois].filter(owner => owner.kind === pair.scope && owner.name === pair.ownerName);
        if (pair.scope !== 'controller' && owners.length !== 1) {
          // A complete verified inventory can establish that the whole owner was
          // added or removed. Retained owner/declaration files require metadata.
          const ownerAbsent = owners.length === 0 && !!pair.ownerName?.trim() && !!other.ownerPath
            && !side.snapshot.files.some(file => file.path === other.ownerPath || file.path === other.sourcePath);
          return { kind: ownerAbsent ? 'absent' : 'unavailable' };
        }
        const hasOriginal = side.snapshot.files.some(file => file.path === other.sourcePath);
        // A known shared owner can remain after one declaration was removed.
        // An otherwise unindexed original cannot establish logical absence.
        const describedOriginal = other.inline || side.index.declarations.some(candidate => candidate.sourcePath === other.sourcePath);
        return { kind: hasOriginal && !describedOriginal ? 'unavailable' : 'absent' };
      }
      try { return { kind: 'loaded', result: await loadExplodedPreviewDeclaration(side.source, side.index, entry, { signal }) }; }
      catch { return { kind: 'unavailable' }; }
    };
    const [previous, current] = await Promise.all([load(comparison.previous, pair.previous), load(comparison.current, pair.current)]);
    signal.throwIfAborted();
      const permitted = comparison.previous.snapshot.status === 'verified' && comparison.current.snapshot.status === 'verified'
        && comparison.previous.index?.available && comparison.current.index?.available && !pair.ambiguous;
      let result: ExplodedPreviewDeclarationComparison | undefined;
      try { if (permitted) result = compareExplodedPreviewDeclarations(previous, current); }
      catch { /* Keep independently loaded values and exact originals available. */ }

    signal.throwIfAborted();
    const changed = result?.declarationDiffs.length ?? 0;
    return { summary: { available: result?.available ?? false, changed,
      sourceChanged: declarationSourcesDiffer(pair, comparison.previous.snapshot, comparison.current.snapshot),
      kind: (!pair.previous ? 'added' : !pair.current ? 'removed' : 'modified') as 'added' | 'removed' | 'modified',
    }, detail: { family: 'declaration' as const, loaded: { previous, current, comparison: result } } };
}

export async function compareProperty(comparison: CapturedComparison, pair: PropertyPair, signal: AbortSignal) {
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
    const [previous, current] = await Promise.all([load(comparison.previous, pair.previous, pair.unavailablePrevious), load(comparison.current, pair.current, pair.unavailableCurrent)]);
    signal.throwIfAborted();
      const permitted = comparison.previous.snapshot.status === 'verified' && comparison.current.snapshot.status === 'verified'
        && comparison.previous.index?.available && comparison.current.index?.available;
      let result: ExplodedPreviewPropertyComparison | undefined;
      try { if (permitted) result = compareExplodedPreviewProperties(previous, current); }
      catch { /* Keep independent properties and exact captured originals available. */ }

    signal.throwIfAborted();
    const changed = result?.propertyDiffs.length ?? 0;
    return { summary: { available: result?.available ?? false, changed,
      sourceChanged: propertySourcesDiffer(pair, comparison.previous.snapshot, comparison.current.snapshot),
      kind: (!pair.previous ? 'added' : !pair.current ? 'removed' : 'modified') as 'added' | 'removed' | 'modified',
    }, detail: { family: 'property' as const, loaded: { previous, current, comparison: result } } };
}

/** Every indexed supported item runs, including items with unchanged source hashes. */
export function comparisonItems(comparison: CapturedComparison): ComparisonItem<ComparisonDetail>[] {
  return [
    ...buildRoutinePairs(comparison.previous.index, comparison.current.index).map(pair => ({ id: pair.id, compare: (signal: AbortSignal) => compareRoutine(comparison, pair, signal) })),
    ...buildDeclarationPairs(comparison.previous.index, comparison.current.index).map(pair => ({ id: pair.id, compare: (signal: AbortSignal) => compareDeclaration(comparison, pair, signal) })),
    ...buildPropertyPairs(comparison.previous.index, comparison.current.index).map(pair => ({ id: pair.id, compare: (signal: AbortSignal) => compareProperty(comparison, pair, signal) })),
  ];
}
