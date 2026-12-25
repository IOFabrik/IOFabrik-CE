import {
  buildInlineDiffModel,
  buildRungModel,
  layoutRung,
  valuesEqual,
  type InlineDiffRungModel,
  type NormalizedRung,
  type PropertyChange,
  type RungDiff,
} from 'ladder-visualizer';

import type { L5XDiffRoutineEntity } from './types';

export interface L5XDiffRoutineRow extends RungDiff {
  key: string;
  /** One rung with its changes, or both versions when one drawing cannot show them. */
  drawings: InlineDiffRungModel[];
  /** Height until the row is on screen and measured. */
  estimatedHeight: number;
}

export interface L5XDiffRoutineRenderModel {
  changeKind: L5XDiffRoutineEntity['changeKind'];
  ownerName: string;
  routineName: string;
  rows: L5XDiffRoutineRow[];
  propertyChanges: PropertyChange[];
}

const ESTIMATE_WIDTH = 800;

/** Whether an instruction that both versions use has another definition, and so other parameter labels. */
function definitionsDiffer(oldRung: NormalizedRung, newRung: NormalizedRung): boolean {
  const definitions = new Map(oldRung.instructions.map(item => [item.mnemonic.toUpperCase(), item.binding?.definition]));
  return newRung.instructions.some(({ mnemonic, binding }) => definitions.has(mnemonic.toUpperCase())
    && !valuesEqual(definitions.get(mnemonic.toUpperCase()), binding?.definition));
}

function rungDrawings({ kind, oldRung, newRung, rungNumber }: RungDiff): InlineDiffRungModel[] {
  if (kind === 'modified' && !(oldRung && newRung && definitionsDiffer(oldRung, newRung))) {
    return [buildInlineDiffModel({ oldRung, newRung, rungNumber })];
  }
  return [
    ...(oldRung && kind !== 'added' ? [buildRungModel(oldRung, 'removed')] : []),
    ...(newRung && kind !== 'removed' ? [buildRungModel(newRung, 'added')] : []),
  ];
}

export function buildRoutineDiffRenderModel(entity: L5XDiffRoutineEntity): L5XDiffRoutineRenderModel {
  // Display numbers belong to each source revision; an added and a removed
  // rung may share one number. Preserve the library's complete ordered diff.
  const rungDiffs: RungDiff[] = entity.changeKind === 'added'
    ? (entity.newRoutine?.rungs ?? []).map((rung, index) => ({
        rungNumber: Number.isFinite(rung.number) ? rung.number : index, kind: 'added', newRung: rung,
      }))
    : entity.changeKind === 'removed'
      ? (entity.oldRoutine?.rungs ?? []).map((rung, index) => ({
          rungNumber: Number.isFinite(rung.number) ? rung.number : index, kind: 'removed', oldRung: rung,
        }))
      : entity.routineDiff.rungDiffs ?? [];
  const rows: L5XDiffRoutineRow[] = [];

  for (const [index, rungDiff] of rungDiffs.entries()) {
    const drawings = rungDrawings(rungDiff);
    rows.push({
      ...rungDiff,
      key: `${entity.semanticId}:rung:${index}:${rungDiff.rungNumber}`,
      drawings,
      estimatedHeight: drawings.reduce((height, model) => height + layoutRung(model, ESTIMATE_WIDTH).height, 0),
    });
  }

  return {
    changeKind: entity.changeKind,
    ownerName: entity.ownerName,
    routineName: entity.routineName,
    rows,
    propertyChanges: entity.routineDiff.propertyChanges ?? [],
  };
}
