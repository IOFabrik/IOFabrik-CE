import { fireEvent, render, screen, within } from '@testing-library/react';
import { clearAOIs, diffControllers, getInstructionParameterLabels, parseDocumentString, registerAOIsFromController,
  type VirtualizedLadderDiagramProps } from 'ladder-visualizer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NavigationComparisonInspector } from './NavigationComparisonInspector';
import type { L5XDiffNavigationEntity, RoutineOwnerKind } from './types';
import type { TabData } from '../../file/l5x/useTabs';
import { buildL5XDiffLayoutViewModel } from './adapter';
import { buildComparisonOrganizer } from './comparison-organizer';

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

// Controlled source-backed revisions retain exact routine resource ownership.
function revision(parameterName: string, ownerKind: RoutineOwnerKind) {
  const routines = '<Routines><Routine Name="Logic" Type="RLL"><RLLContent><Rung Number="0" Type="N"><Text><![CDATA[Shared(Instance,Value);]]></Text></Rung></RLLContent></Routine></Routines>';
  const source = `<RSLogix5000Content SoftwareRevision="34.01" TargetType="Controller" TargetName="C"><Controller Name="C">
    <AddOnInstructionDefinitions><AddOnInstructionDefinition Name="Shared"><Parameters><Parameter Name="${parameterName}" TagType="Base" DataType="DINT" Usage="Input" Required="true" Visible="true" ExternalAccess="ReadWrite" /></Parameters>
      ${ownerKind === 'aoi' ? routines : ''}</AddOnInstructionDefinition></AddOnInstructionDefinitions>
    ${ownerKind === 'program' ? `<Programs><Program Name="Main">${routines}</Program></Programs>` : ''}
  </Controller></RSLogix5000Content>`;
  const document = parseDocumentString(source, 'l5x').data!;
  const controller = document.resources.find(resource => resource.kind === 'controller')!.data;
  const routine = (ownerKind === 'aoi' ? controller.aois[0] : controller.programs[0]).routines[0];
  return { controller, document, routine };
}

afterEach(() => clearAOIs());

it('searches both unchanged tag contexts independently and opens the exact original from each side', () => {
  const source = (description: string) => `<RSLogix5000Content SoftwareRevision="34.01" TargetType="Controller" TargetName="C"><Controller Name="C"><Description>${description}</Description><Tags>
    <Tag Name="First" DataType="DINT" TagType="Base"><Data Format="L5K"><![CDATA[0]]></Data></Tag>
    <Tag Name="Selected" DataType="DINT" TagType="Base"><Data Format="L5K"><![CDATA[42]]></Data></Tag>
  </Tags></Controller></RSLogix5000Content>`;
  const revision = (description: string) => {
    const document = parseDocumentString(source(description), 'l5x').data!;
    return { state: 'available' as const, document, controller: document.resources.find(resource => resource.kind === 'controller')!.data };
  };
  const previous = revision('Before'), current = revision('After');
  const diff = diffControllers(previous.controller, current.controller);
  const model = buildL5XDiffLayoutViewModel({ oldController: previous.controller, newController: current.controller, diff });
  const organizer = buildComparisonOrganizer({ oldContext: previous, newContext: current,
    changes: Object.values(model.entitiesByTabId).filter(entity => entity.kind !== 'navigation'), correspondence: diff.correspondence });
  const entity = Object.values(organizer.entitiesByTabId).find(entity => entity.newSelection?.data.type === 'controller-tags')!;
  expect(entity.pairing).toBe('matched');
  expect(entity.oldSelection).toBeDefined(); expect(entity.changes).toEqual([]);
  const onOpen = vi.fn();
  render(<NavigationComparisonInspector entity={entity} isDarkMode={false} onOpen={onOpen} />);
  for (const [label, context, side] of [['Previous version', previous, 'old'], ['Current version', current, 'new']] as const) {
    const view = within(screen.getByRole('region', { name: label }));
    fireEvent.change(view.getByRole('searchbox', { name: 'Filter tags...' }), { target: { value: 'Selected' } });
    expect(view.queryByRole('row', { name: /First/ })).not.toBeInTheDocument();
    fireEvent.click(view.getByRole('row', { name: /Selected/ }));
    expect(onOpen).toHaveBeenLastCalledWith({ type: 'tag', name: 'Selected' }, 'Selected', context.controller.tags[1], side);
  }
});

describe('unchanged routine comparison context', () => {
  it.each(['program', 'aoi'] as const)('renders each %s routine with the AOI labels from its own revision despite unrelated global metadata', ownerKind => {
    const previous = revision('OldParameter', ownerKind);
    const current = revision('NewParameter', ownerKind);
    registerAOIsFromController(revision('UnrelatedParameter', ownerKind).controller);
    expect(getInstructionParameterLabels('Shared')).toContain('UnrelatedParameter');
    const data: TabData = ownerKind === 'program'
      ? { type: 'routine', programIndex: 0, routineIndex: 0, programName: 'Main', routineName: 'Logic' }
      : { type: 'aoi-routine', aoiName: 'Shared', routineIndex: 0, routineName: 'Logic' };
    const entity: L5XDiffNavigationEntity = {
      kind: 'navigation', semanticId: 'context', navigatorItemId: 'context',
      tab: { id: 'context', semanticId: 'context', kind: 'navigation', title: 'Logic' },
      oldContext: { state: 'available', controller: previous.controller, document: previous.document },
      newContext: { state: 'available', controller: current.controller, document: current.document },
      oldSelection: { data, value: previous.routine, owner: ownerKind === 'program' ? previous.controller.programs[0] : previous.controller.aois[0], origins: [] },
      newSelection: { data, value: current.routine, owner: ownerKind === 'program' ? current.controller.programs[0] : current.controller.aois[0], origins: [] },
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
  const { controller } = revision('RunInput', 'program');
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
