import { describe, expect, it } from 'vitest';
import {
  buildInlineDiffModel,
  diffControllers,
  measureRoutineDiffRowHeight,
  type Instruction,
  type NormalizedController,
  type NormalizedProgram,
  type NormalizedRoutine,
  type NormalizedRung,
} from 'ladder-visualizer';

import { buildL5XDiffLayoutViewModel, buildRoutineSemanticId, buildTabId } from './adapter';
import { buildRoutineDiffRenderModel } from './routine-render-model';
import type { L5XDiffRoutineEntity } from './types';

function makeController(overrides: Partial<NormalizedController> = {}): NormalizedController {
  return {
    name: 'Controller',
    dataTypes: [],
    tags: [],
    programs: [],
    aois: [],
    modules: [],
    tasks: [],
    trends: [],
    quickWatchLists: [],
    ...overrides,
  };
}

function makeProgram(name: string, overrides: Partial<NormalizedProgram> = {}): NormalizedProgram {
  return {
    name,
    tags: [],
    localTags: [],
    routines: [],
    parameters: [],
    ...overrides,
  };
}

function makeRoutine(name: string, rungs: NormalizedRung[], overrides: Partial<NormalizedRoutine> = {}): NormalizedRoutine {
  return {
    name,
    type: 'RLL',
    rungs,
    ...overrides,
  };
}

function instruction(mnemonic: string, category: Instruction['category'], operands: string[]): Instruction {
  return {
    mnemonic,
    category,
    operands,
  };
}

function makeRung(number: number, raw: string, elements: Instruction[] = []): NormalizedRung {
  return {
    number,
    raw,
    elements,
    instructions: elements,
  };
}

function getRoutineEntity(oldController: NormalizedController, newController: NormalizedController, programName: string, routineName: string): L5XDiffRoutineEntity {
  const diff = diffControllers(oldController, newController);
  const model = buildL5XDiffLayoutViewModel({ oldController, newController, diff });
  const tabId = buildTabId(buildRoutineSemanticId(programName, routineName));
  const entity = model.entitiesByTabId[tabId];

  if (!entity || entity.kind !== 'routine') {
    throw new Error('Routine entity not found');
  }

  return entity;
}

describe('buildRoutineDiffRenderModel', () => {
  it('preserves removals and additions sharing display numbers after alignment', () => {
    const controller = (names: string[]) => makeController({
      programs: [makeProgram('Main', {
        routines: [makeRoutine('Motor', names.map((name, index) => makeRung(index, `XIC(${name})OTE(Output);`)))],
      })],
    });
    const entity = getRoutineEntity(controller(['A', 'B', 'C', 'D']), controller(['C', 'X', 'D']), 'Main', 'Motor');
    const model = buildRoutineDiffRenderModel(entity);

    expect(model.rows.map(row => [row.rungNumber, row.state, (row.newRung ?? row.oldRung)?.raw])).toEqual([
      [0, 'removed', 'XIC(A)OTE(Output);'],
      [1, 'removed', 'XIC(B)OTE(Output);'],
      [1, 'added', 'XIC(X)OTE(Output);'],
    ]);
    expect(new Set(model.rows.map(row => row.key)).size).toBe(3);
    expect(model).not.toHaveProperty('counts');
  });

  it('returns only changed rows for modified routines', () => {
    const oldController = makeController({
      programs: [makeProgram('Main', {
        routines: [makeRoutine('Motor', [
          makeRung(0, 'XIC(Start)OTE(Run)'),
          makeRung(1, 'XIC(Run)OTE(Light)'),
        ])],
      })],
    });

    const newController = makeController({
      programs: [makeProgram('Main', {
        routines: [makeRoutine('Motor', [
          makeRung(0, 'XIC(Start)OTE(Run)'),
          makeRung(1, 'XIC(Run)OTE(Horn)'),
          makeRung(2, 'XIC(Horn)OTE(Alarm)'),
        ])],
      })],
    });

    const entity = getRoutineEntity(oldController, newController, 'Main', 'Motor');
    const renderModel = buildRoutineDiffRenderModel(entity);

    expect(renderModel.rows.map((row) => [row.rungNumber, row.state])).toEqual([
      [1, 'modified'],
      [2, 'added'],
    ]);
    expect(renderModel).not.toHaveProperty('counts');
  });

  it('marks every rung as added for newly added routines', () => {
    const oldController = makeController({
      programs: [makeProgram('Main')],
    });

    const newController = makeController({
      programs: [makeProgram('Main', {
        routines: [makeRoutine('Startup', [
          makeRung(0, 'XIC(A)OTE(B)'),
          makeRung(1, 'XIC(B)OTE(C)'),
        ])],
      })],
    });

    const entity = getRoutineEntity(oldController, newController, 'Main', 'Startup');
    const renderModel = buildRoutineDiffRenderModel(entity);

    expect(renderModel.rows.map((row) => row.state)).toEqual(['added', 'added']);
    expect(renderModel.rows.map(row => row.newRung?.raw)).toEqual(['XIC(A)OTE(B)', 'XIC(B)OTE(C)']);
  });

  it('marks every rung as removed for deleted routines', () => {
    const oldController = makeController({
      programs: [makeProgram('Main', {
        routines: [makeRoutine('Shutdown', [
          makeRung(0, 'XIC(A)OTL(B)'),
          makeRung(1, 'XIC(B)OTU(C)'),
        ])],
      })],
    });

    const newController = makeController({
      programs: [makeProgram('Main')],
    });

    const entity = getRoutineEntity(oldController, newController, 'Main', 'Shutdown');
    const renderModel = buildRoutineDiffRenderModel(entity);

    expect(renderModel.rows.map((row) => row.state)).toEqual(['removed', 'removed']);
    expect(renderModel.rows.map(row => row.oldRung?.raw)).toEqual(['XIC(A)OTL(B)', 'XIC(B)OTU(C)']);
  });

  it('stores measured library-owned heights for modified and non-modified rows', () => {
    const oldModifiedRung = makeRung(0, 'XIC(Start)OTE(Run)', [
      instruction('XIC', 'input', ['StartPB']),
      instruction('OTE', 'output', ['RunCommand']),
    ]);
    const newModifiedRung = makeRung(0, 'XIC(Start)OTE(Alarm)', [
      instruction('XIC', 'input', ['UpdatedStartPermissive']),
      instruction('OTE', 'output', ['RunCommand']),
    ]);
    const addedRung = makeRung(1, 'XIC(Run)OTE(Alarm)', [
      instruction('XIC', 'input', ['RunFeedback']),
      instruction('OTE', 'output', ['AlarmHorn']),
    ]);

    const oldController = makeController({
      programs: [makeProgram('Main', {
        routines: [makeRoutine('Motor', [oldModifiedRung])],
      })],
    });
    const newController = makeController({
      programs: [makeProgram('Main', {
        routines: [makeRoutine('Motor', [newModifiedRung, addedRung])],
      })],
    });

    const entity = getRoutineEntity(oldController, newController, 'Main', 'Motor');
    const renderModel = buildRoutineDiffRenderModel(entity);

    expect(renderModel.rows).toHaveLength(2);
    expect(renderModel.rows[0]?.measuredHeight).toBe(
      measureRoutineDiffRowHeight({
        state: 'modified',
        inlineDiffModel: buildInlineDiffModel({
          oldRung: oldModifiedRung,
          newRung: newModifiedRung,
          rungNumber: 0,
        }),
      }),
    );
    expect(renderModel.rows[1]?.measuredHeight).toBe(
      measureRoutineDiffRowHeight({
        state: 'added',
        rung: addedRung,
      }),
    );
  });
});
