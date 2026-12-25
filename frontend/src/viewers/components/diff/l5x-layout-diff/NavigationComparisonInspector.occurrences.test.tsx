import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { parseL5XDocument } from '../../shared/l5x-document';
import { NavigationComparisonInspector } from './NavigationComparisonInspector';
import { comparisonDeclarationRows } from './ProgramDeclarationComparison';
import type { L5XDiffNavigationEntity } from './types';

vi.mock('../../text/CodeMirrorTextViewer', () => ({ default: ({ content }: { content: string }) => <pre>{content}</pre> }));

const source = (body: string) => `<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="34.01" TargetType="Controller" TargetName="C"><Controller Name="C">${body}</Controller></RSLogix5000Content>`;
const base = { kind: 'navigation' as const, semanticId: 'exact', navigatorItemId: 'exact',
  tab: { id: 'exact', semanticId: 'exact', kind: 'navigation' as const, title: 'Repeated' } };

describe('exact original comparison context', () => {
  it('inspects the selected duplicate module and explicitly retains an unavailable opposite context', () => {
    const module = (address: string) => `<Module Name="Repeated" CatalogNumber="1756-CNB" ParentModule="Local" ParentModPortId="1"><Ports><Port Id="1" Type="ICP" Address="1" Upstream="true"/><Port Id="2" Type="ControlNet" Address="${address}" Upstream="false"/></Ports></Module>`;
    const previous = parseL5XDocument(source(`<Modules>${module('5')}${module('15')}</Modules>`));
    const entity: L5XDiffNavigationEntity = { ...base,
      oldContext: { state: 'available', controller: previous.controller!, document: previous.data },
      newContext: { state: 'unavailable', reason: 'The current project context is unavailable.' },
      oldSelection: { data: { type: 'metadata', target: { kind: 'module', name: 'Repeated' } },
        value: previous.controller!.modules[1], sourcePath: '/RSLogix5000Content/Controller[1]/Modules[1]/Module[2]' },
      pairing: 'uncertain', changes: [],
    };
    render(<NavigationComparisonInspector entity={entity} onOpen={vi.fn()} />);
    expect(screen.getByText('The current project context is unavailable.')).toBeVisible();
    const port = screen.getByRole('region', { name: 'Previous version Port 2 exported properties' });
    expect(within(port).getByRole('row', { name: 'Address 15' })).toBeVisible();
    expect(within(port).queryByRole('row', { name: 'Address 5' })).not.toBeInTheDocument();
    expect(screen.getByText('/RSLogix5000Content/Controller[1]/Modules[1]/Module[2]')).toBeVisible();
  });

  it('renders the exact same-name AOI routine occurrence through its own owner', () => {
    const aoi = (value: string) => `<AddOnInstructionDefinition Name="Repeated"><Parameters/><LocalTags/><Routines><Routine Name="Logic" Type="ST"><STContent><Line Number="4"><![CDATA[${value}]]></Line></STContent></Routine></Routines></AddOnInstructionDefinition>`;
    const previous = parseL5XDocument(source(`<AddOnInstructionDefinitions>${aoi('FirstOwner := 1;')}${aoi('SelectedOwner := 2;')}</AddOnInstructionDefinitions>`));
    const owner = previous.controller!.aois[1];
    const entity: L5XDiffNavigationEntity = { ...base,
      oldContext: { state: 'available', controller: previous.controller!, document: previous.data },
      newContext: { state: 'absent' }, pairing: 'uncertain', changes: [],
      oldSelection: { data: { type: 'aoi-routine', aoiName: 'Repeated', routineIndex: 0, routineName: 'Logic' },
        value: owner.routines[0], owner },
    };
    render(<NavigationComparisonInspector entity={entity} onOpen={vi.fn()} />);
    expect(screen.getByRole('region', { name: 'Previous version' })).toHaveTextContent('SelectedOwner := 2;');
    expect(screen.getByRole('region', { name: 'Previous version' })).not.toHaveTextContent('FirstOwner := 1;');
    expect(screen.getByText('This project is absent in this revision.')).toBeVisible();
  });

  it('uses exact program selections when duplicate names and stale positional descriptors disagree', () => {
    const program = (value: string) => `<Program Name="Repeated"><Tags><Tag Name="SelectedTag" TagType="Base" DataType="DINT"><Data Format="Decorated"><DataValue DataType="DINT" Radix="Decimal" Value="${value}"/></Data></Tag></Tags><Routines/></Program>`;
    const previous = parseL5XDocument(source(`<Programs>${program('1')}${program('2')}</Programs>`));
    const current = parseL5XDocument(source(`<Programs>${program('3')}${program('4')}</Programs>`));
    const oldProgram = previous.controller!.programs[1], newProgram = current.controller!.programs[1];
    const oldTag = oldProgram.tags[0], newTag = newProgram.tags[0];
    const entity: L5XDiffNavigationEntity = { ...base,
      oldContext: { state: 'available', controller: previous.controller!, document: previous.data },
      newContext: { state: 'available', controller: current.controller!, document: current.data },
      oldSelection: { data: { type: 'program-declarations', programName: 'Repeated', programIndex: 0 }, value: oldProgram },
      newSelection: { data: { type: 'program-declarations', programName: 'Repeated', programIndex: 0 }, value: newProgram },
      pairing: 'matched', changes: [{ kind: 'program-tags', semanticId: 'tags', navigatorItemId: 'tags',
        tab: { id: 'tags', semanticId: 'tags', kind: 'program-tags', title: 'tags' },
        changeKind: 'modified', title: 'Selected tags', programName: 'Repeated', oldProgram, newProgram,
        oldTags: [oldTag], newTags: [newTag], oldDataTypes: [], newDataTypes: [],
        changedTagDiffs: [{ name: 'SelectedTag', kind: 'modified', oldTag, newTag }] }],
    };
    const rows = comparisonDeclarationRows(entity);
    expect(rows[0]?.previous?.value).toBe(oldTag);
    expect(rows[0]?.current?.value).toBe(newTag);
  });

  it('opens a related view with the selected same-name AOI owner and its original side', () => {
    const aoi = (description: string) => `<AddOnInstructionDefinition Name="Repeated"><Description><![CDATA[${description}]]></Description><Parameters/><LocalTags/><Routines/></AddOnInstructionDefinition>`;
    const previous = parseL5XDocument(source(`<AddOnInstructionDefinitions>${aoi('First owner')}${aoi('Second owner')}</AddOnInstructionDefinitions>`));
    const selected = previous.controller!.aois[1];
    const onOpen = vi.fn();
    const entity: L5XDiffNavigationEntity = { ...base,
      oldContext: { state: 'available', controller: previous.controller!, document: previous.data }, newContext: { state: 'absent' },
      oldSelection: { data: { type: 'metadata', target: { kind: 'aoi', name: 'Repeated' } }, value: selected },
      pairing: 'uncertain', changes: [],
    };
    render(<NavigationComparisonInspector entity={entity} onOpen={onOpen} />);
    const view = within(screen.getByRole('region', { name: 'Previous version' }));
    fireEvent.click(view.getByRole('button', { name: 'Parameters' }));
    expect(onOpen).toHaveBeenCalledWith({ type: 'aoi-parameters', aoiName: 'Repeated' }, 'Parameters', selected, 'old');
    expect(onOpen.mock.calls[0][2]).toBe(selected);
  });

  it('opens the exported datatype original from a real source-backed member reference', () => {
    const previous = parseL5XDocument(source('<DataTypes><DataType Name="Outer" Family="NoFamily" Class="User"><Members><Member Name="InnerValue" DataType="Inner" Dimension="0" Hidden="false"/></Members></DataType><DataType Name="Inner" Family="NoFamily" Class="User"><Members><Member Name="Value" DataType="DINT" Dimension="0" Hidden="false"/></Members></DataType></DataTypes>'));
    const [outer, inner] = previous.controller!.dataTypes;
    expect(previous.controller!.dataTypeCatalog?.find(type => type.name === 'Inner')).not.toBe(inner);
    const onOpen = vi.fn();
    const entity: L5XDiffNavigationEntity = { ...base,
      oldContext: { state: 'available', controller: previous.controller!, document: previous.data }, newContext: { state: 'absent' },
      oldSelection: { data: { type: 'data-type', dataTypeName: 'Outer', view: 'table' }, value: outer },
      pairing: 'old-only', changes: [],
    };
    render(<NavigationComparisonInspector entity={entity} onOpen={onOpen} />);
    fireEvent.click(within(screen.getByRole('region', { name: 'Previous version' })).getByRole('button', { name: 'Open Inner' }));
    expect(onOpen).toHaveBeenCalledWith({ type: 'data-type', dataTypeName: 'Inner', view: 'table' }, 'Inner', inner, 'old');
    expect(onOpen.mock.calls[0][2]).toBe(inner);
  });

  it('opens a parent module whose name is written in another letter case', () => {
    const previous = parseL5XDocument(source('<Modules><Module Name="Rack" CatalogNumber="1756-CNB"/><Module Name="Card" CatalogNumber="1756-IB16" ParentModule="RACK"/></Modules>'));
    const [rack, card] = previous.controller!.modules;
    const onOpen = vi.fn();
    const entity: L5XDiffNavigationEntity = { ...base,
      oldContext: { state: 'available', controller: previous.controller!, document: previous.data }, newContext: { state: 'absent' },
      oldSelection: { data: { type: 'metadata', target: { kind: 'module', name: 'Card' } }, value: card },
      pairing: 'old-only', changes: [],
    };
    render(<NavigationComparisonInspector entity={entity} onOpen={onOpen} />);
    fireEvent.click(screen.getByRole('button', { name: 'Parent module' }));
    expect(onOpen.mock.calls[0][2]).toBe(rack);
  });
});
