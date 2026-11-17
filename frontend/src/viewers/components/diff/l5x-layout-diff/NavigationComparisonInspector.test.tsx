import { render, screen, within } from '@testing-library/react';
import { clearAOIs, getInstructionParameterLabels, registerAOIsFromController,
  type Instruction, type NormalizedController, type NormalizedRoutine, type VirtualizedLadderDiagramProps } from 'ladder-visualizer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NavigationComparisonInspector } from './NavigationComparisonInspector';
import { controller as aoiController } from './routine-fixtures.test-support';
import type { L5XDiffNavigationEntity, RoutineOwnerKind } from './types';
import type { TabData } from '../../file/l5x/useTabs';

vi.mock('ladder-visualizer', async importOriginal => {
  const actual = await importOriginal<typeof import('ladder-visualizer')>();
  return {
    ...actual,
    // Avoid viewport measurement while retaining the real controller-scoped AOI label renderer.
    VirtualizedLadderDiagram: ({ routine, instructionContext }: VirtualizedLadderDiagramProps) => <svg>
      {routine?.rungs.flatMap(rung => rung.instructions.map((instruction, index) => <actual.BoxSymbol
        key={`${rung.number}-${index}`} mnemonic={instruction.mnemonic} operands={instruction.operands} instructionContext={instructionContext} />))}
    </svg>,
  };
});

const instruction: Instruction = { mnemonic: 'Shared', category: 'aoi', operands: ['Instance', 'Value'] };
const routine: NormalizedRoutine = {
  name: 'Logic', type: 'RLL', rungs: [{ number: 0, raw: 'Shared(Instance,Value);',
    elements: [instruction], instructions: [instruction],
  }],
};

function revision(parameterName: string, ownerKind: RoutineOwnerKind): NormalizedController {
  const controller = aoiController('aoi', '');
  controller.aois[0].parameters = [{ name: parameterName, tagType: 'Base', dataType: 'DINT', usage: 'Input',
    required: true, visible: true, externalAccess: 'ReadWrite' }];
  if (ownerKind === 'aoi') controller.aois[0].routines = [routine];
  else controller.programs = [{ name: 'Main', tags: [], parameters: [], localTags: [], routines: [routine] }];
  return controller;
}

afterEach(() => clearAOIs());

describe('unchanged routine comparison context', () => {
  it.each(['program', 'aoi'] as const)('renders each %s routine with the AOI labels from its own revision despite unrelated global metadata', ownerKind => {
    const previous = revision('OldParameter', ownerKind);
    const current = revision('NewParameter', ownerKind);
    registerAOIsFromController(revision('UnrelatedParameter', ownerKind));
    expect(getInstructionParameterLabels('Shared')).toContain('UnrelatedParameter');
    const data: TabData = ownerKind === 'program'
      ? { type: 'routine', programIndex: 0, routineIndex: 0, programName: 'Main', routineName: 'Logic' }
      : { type: 'aoi-routine', aoiName: 'Shared', routineIndex: 0, routineName: 'Logic' };
    const entity: L5XDiffNavigationEntity = {
      kind: 'navigation', semanticId: 'context', navigatorItemId: 'context',
      tab: { id: 'context', semanticId: 'context', kind: 'navigation', title: 'Logic' },
      oldContext: { state: 'available', controller: previous }, newContext: { state: 'available', controller: current },
      oldSelection: { data, value: routine, owner: ownerKind === 'program' ? previous.programs[0] : previous.aois[0], origins: [] },
      newSelection: { data, value: routine, owner: ownerKind === 'program' ? current.programs[0] : current.aois[0], origins: [] },
      pairing: 'matched', changes: [],
    };

    render(<NavigationComparisonInspector entity={entity} isDarkMode={false} onOpen={vi.fn()} />);

    const oldView = within(screen.getByRole('region', { name: 'Previous version' }));
    const newView = within(screen.getByRole('region', { name: 'Current version' }));
    expect(oldView.getByText('OldParameter')).toBeVisible();
    expect(oldView.queryByText('NewParameter')).not.toBeInTheDocument();
    expect(newView.getByText('NewParameter')).toBeVisible();
    expect(newView.queryByText('OldParameter')).not.toBeInTheDocument();
    expect(screen.queryByText('UnrelatedParameter')).not.toBeInTheDocument();
    expect(getInstructionParameterLabels('Shared')).toContain('UnrelatedParameter');
  });
});

it.each(['aoi-parameters', 'program-declarations'] as const)('keeps unchanged %s browsable when the organizer shows context', type => {
  const controller = revision('RunInput', 'program');
  controller.programs[0].tags = [{ name: 'RunInput', scope: 'Program', tagType: 'Base', dataType: 'BOOL' }];
  const data = type === 'aoi-parameters' ? { type, aoiName: 'Shared' } : { type, programName: 'Main', programIndex: 0 };
  const entity: L5XDiffNavigationEntity = {
    kind: 'navigation', semanticId: 'context', navigatorItemId: 'context',
    tab: { id: 'context', semanticId: 'context', kind: 'navigation', title: 'Declarations' },
    oldContext: { state: 'available', controller }, newContext: { state: 'available', controller },
    oldSelection: { data, value: type === 'aoi-parameters' ? controller.aois[0] : controller.programs[0], origins: [] },
    newSelection: { data, value: type === 'aoi-parameters' ? controller.aois[0] : controller.programs[0], origins: [] },
    pairing: 'matched', changes: [],
  };
  render(<NavigationComparisonInspector entity={entity} isDarkMode={false} onOpen={vi.fn()} />);
  for (const name of ['Previous version', 'Current version']) {
    expect(within(screen.getByRole('region', { name })).getByText('RunInput')).toBeVisible();
  }
});
