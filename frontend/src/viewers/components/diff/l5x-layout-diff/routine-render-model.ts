import {
  buildInlineDiffModel,
  buildInlineDiffRungLayout,
  calculateInlineDiffRungMinWidth,
  calculateMinDiagramWidth,
  calculateRungLayouts,
  RAIL_VISUAL_WIDTH,
  valuesEqual,
  MIN_RUNG_HEIGHT,
  type InlineDiffRungModel,
  type InstructionContext,
  type NormalizedRung,
  type PropertyChange,
  type RungDiff,
} from 'ladder-visualizer';

import type { L5XDiffRoutineEntity } from './types';

export type L5XDiffRoutineRowState = 'added' | 'removed' | 'modified';

export interface L5XDiffRoutineRow {
  key: string;
  rungNumber: number;
  state: L5XDiffRoutineRowState;
  measuredHeight: number;
  oldRung?: NormalizedRung;
  newRung?: NormalizedRung;
  inlineDiffModel?: InlineDiffRungModel;
  separateVersions?: boolean;
  propertyChanges: PropertyChange[];
}

export interface L5XDiffRoutineRenderModel {
  changeKind: L5XDiffRoutineEntity['changeKind'];
  ownerName: string;
  routineName: string;
  rows: L5XDiffRoutineRow[];
  propertyChanges: PropertyChange[];
  counts: Record<'unchanged' | L5XDiffRoutineRowState, number>;
}

function getMeasuredRoutineDiffRowHeight(
  state: L5XDiffRoutineRowState,
  oldRung: NormalizedRung | undefined,
  newRung: NormalizedRung | undefined,
  inlineDiffModel: InlineDiffRungModel | undefined,
  instructionContext: InstructionContext,
): number {
  if (state === 'modified') {
    return inlineDiffModel
      ? buildInlineDiffRungLayout(inlineDiffModel, {
          rightRailX: calculateInlineDiffRungMinWidth(inlineDiffModel, instructionContext) - RAIL_VISUAL_WIDTH,
          instructionContext,
        }).height
      : MIN_RUNG_HEIGHT;
  }

  const rung = newRung ?? oldRung;
  return rung
    ? calculateRungLayouts([rung], calculateMinDiagramWidth([rung], instructionContext), instructionContext)[0]?.height ?? MIN_RUNG_HEIGHT
    : MIN_RUNG_HEIGHT;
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
  const alignmentLength = entity.routineDiff.rungAlignment?.length
    ?? Math.max(entity.oldRoutine?.rungs?.length ?? 0, entity.newRoutine?.rungs?.length ?? 0);
  const unchangedCount = Math.max(0, alignmentLength - rungDiffs.length);
  const counts: Record<L5XDiffRoutineRowState, number> = { added: 0, removed: 0, modified: 0 };
  const rows: L5XDiffRoutineRow[] = [];

  for (const [index, rungDiff] of rungDiffs.entries()) {
    const { rungNumber, oldRung, newRung } = rungDiff;
    const inlineDiffModel = rungDiff.kind === 'modified'
      ? buildInlineDiffModel({
          oldRung,
          newRung,
          rungNumber,
        })
      : undefined;
    // InlineDiffRung accepts one context. Separate versions preserve labels when AOI definitions differ.
    const separateVersions = rungDiff.kind === 'modified' && [...(oldRung?.instructions ?? []), ...(newRung?.instructions ?? [])]
      .some(instruction => !valuesEqual(entity.oldInstructionContext.instructionRegistry.get(instruction.mnemonic),
        entity.newInstructionContext.instructionRegistry.get(instruction.mnemonic)));
    const row = {
      separateVersions,
      key: `${entity.semanticId}:rung:${index}:${rungNumber}`,
      rungNumber,
      state: rungDiff.kind,
      measuredHeight: separateVersions
        ? Math.max(getMeasuredRoutineDiffRowHeight('removed', oldRung, undefined, undefined, entity.oldInstructionContext),
          getMeasuredRoutineDiffRowHeight('added', undefined, newRung, undefined, entity.newInstructionContext))
        : getMeasuredRoutineDiffRowHeight(rungDiff.kind, oldRung, newRung, inlineDiffModel,
          rungDiff.kind === 'removed' ? entity.oldInstructionContext : entity.newInstructionContext),
      oldRung,
      newRung,
      inlineDiffModel,
      propertyChanges: rungDiff.propertyChanges ?? [],
    } satisfies L5XDiffRoutineRow;
    counts[row.state] += 1;
    rows.push(row);
  }

  return {
    changeKind: entity.changeKind,
    ownerName: entity.ownerName,
    routineName: entity.routineName,
    rows,
    propertyChanges: entity.routineDiff.propertyChanges ?? [],
    counts: {
      unchanged: unchangedCount,
      ...counts,
    },
  };
}