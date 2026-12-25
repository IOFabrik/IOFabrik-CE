import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  diffControllers, findSourceElement,
  type BoundedPreviewDetail, type BoundedPreviewDetailEntry, type BoundedPreviewValue,
  type NormalizedRoutineType,
} from 'ladder-visualizer';
import { parseL5XDocument } from '../shared/l5x-document';
import { routineXml, sourceXml } from './l5x-layout-diff/routine-fixtures.test-support';
import { ACDBoundedDetails } from './ACDBoundedDetails';

function detail(entry: BoundedPreviewDetailEntry, state: BoundedPreviewDetail['state'] = 'changed'): BoundedPreviewDetail {
  return { identity: 'captured-pair', id: 'selection', state, entries: [entry], diagnostics: [] };
}

function toggleProperties(open: boolean) {
  const panel = screen.getByText('Properties', { selector: 'summary' }).parentElement as HTMLDetailsElement;
  panel.open = open;
  fireEvent(panel, new Event('toggle'));
}

function declaration(value: string, side: string): BoundedPreviewValue {
  const document = parseL5XDocument(`<RSLogix5000Content SchemaRevision="1.0" SoftwareRevision="35.01" TargetType="Controller" TargetName="C"><Controller Name="C"><Tags>
    <Tag Name="Delay" TagType="Base" DataType="TIMER"><Data Format="Decorated"><Structure DataType="TIMER">
      <DataValueMember Name="PRE" DataType="DINT" Value="${value}"/>
    </Structure></Data></Tag></Tags></Controller></RSLogix5000Content>`);
  const model = document.controller!.tags[0];
  const sourcePath = `RSLogix5000Content/Tags/${side}.xml`;
  const entry = { kind: 'tag', name: 'Delay', dataType: 'TIMER', scope: 'controller', sourcePath, attributes: { Name: 'Delay', DataType: 'TIMER' } } as const;
  return { item: { id: side, kind: 'tag', name: 'Delay', path: sourcePath, selection: { type: 'declaration', entry } },
    declaration: { declaration: entry, model: { kind: 'tag', value: model }, diagnostics: [],
      sourceElements: document.data!.sourceElements, sourceElementPath: findSourceElement(document.data, model)?.sourcePath } };
}

function routineEntry(type: NormalizedRoutineType): BoundedPreviewDetailEntry {
  const oldDocument = parseL5XDocument(sourceXml('program', routineXml(type)));
  const newDocument = parseL5XDocument(sourceXml('program', routineXml(type, 'new')));
  const previous = oldDocument.controller!, current = newDocument.controller!;
  const sourcePath = 'RSLogix5000Content/Programs/Shared/Routines/Logic.xml';
  const entry = { id: 'Logic', name: 'Logic', type, sourcePath };
  const owner = { kind: 'program', name: 'Shared', sourcePath: 'RSLogix5000Content/Programs/Shared/Shared.xml', routines: [entry] } as const;
  const value = (model: typeof previous, side: string): BoundedPreviewValue => ({
    item: { id: side, kind: 'routine', path: sourcePath, name: 'Logic', ownerPath: owner.sourcePath,
      selection: { type: 'routine', entry, owner } },
    routine: { routine: model.programs[0].routines[0], diagnostics: [], references: [],
      sourceElements: (side === 'previous' ? oldDocument : newDocument).data!.sourceElements,
      sourceElementPath: findSourceElement((side === 'previous' ? oldDocument : newDocument).data, model.programs[0].routines[0])?.sourcePath },
  });
  const routineDiff = diffControllers(previous, current).programs[0].routineDiffs[0];
  return { previous: value(previous, 'previous'), current: value(current, 'current'), changes: [], routineDiff, changeKind: 'modified' };
}

beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }));
afterEach(() => vi.unstubAllGlobals());

describe('captured selected comparison details', () => {
  it.each((['controller', 'module', 'task', 'program', 'tag', 'aoi', 'dataType'] as const)
    .flatMap(kind => (['stable', 'changed', 'unsupplied'] as const).map(text => ({ kind, text }))))
    ('preserves supplied $kind descriptions with unrelated edits, text=$text', ({ kind, text }) => {
      const value = (side: 'previous' | 'current'): BoundedPreviewValue => {
        const description = text === 'unsupplied' ? '' : `<Description>${text === 'stable' ? 'Stable context' : `${side} context`}</Description>`;
        const document = parseL5XDocument(`<RSLogix5000Content SoftwareRevision="35.01" TargetType="Controller" TargetName="C"><Controller Name="C">${description}
          <Modules><Module Name="M" CatalogNumber="1756-EN2T">${description}</Module></Modules>
          <Tasks><Task Name="T" Type="PERIODIC" Rate="${side === 'previous' ? 10 : 20}">${description}</Task></Tasks>
          <Programs><Program Name="P" Disabled="${side === 'previous' ? 'false' : 'true'}">${description}<Routines/></Program></Programs>
          <Tags><Tag Name="Tag" TagType="Base" DataType="DINT">${description}<Data Format="L5K">${side === 'previous' ? 1 : 2}</Data></Tag></Tags>
          <AddOnInstructionDefinitions><AddOnInstructionDefinition Name="A" Revision="1.0">${description}<Parameters/><LocalTags/><Routines/></AddOnInstructionDefinition></AddOnInstructionDefinitions>
          <DataTypes><DataType Name="D" Family="NoFamily" Class="User">${description}<Members><Member Name="Count" DataType="DINT" Dimension="0"/></Members></DataType></DataTypes>
        </Controller></RSLogix5000Content>`);
        const controller = document.controller!;
        const sourcePath = `RSLogix5000Content/${kind}.xml`;
        if (kind === 'tag' || kind === 'dataType') {
          const model = kind === 'tag' ? { kind: 'tag' as const, value: controller.tags[0] }
            : { kind: 'dataType' as const, value: controller.dataTypes[0] };
          const entry = { kind, name: model.value.name, scope: 'controller', sourcePath, attributes: { Name: model.value.name } } as const;
          return { item: { id: side, kind, name: entry.name, path: sourcePath, selection: { type: 'declaration', entry } },
            declaration: { declaration: entry, model, diagnostics: [], sourceElements: document.data!.sourceElements,
              sourceElementPath: findSourceElement(document.data, model.value)?.sourcePath } };
        }
        const model = kind === 'controller' ? { kind, value: controller }
          : kind === 'module' ? { kind, value: controller.modules[0] }
            : kind === 'task' ? { kind, value: controller.tasks[0] }
              : kind === 'program' ? { kind, value: controller.programs[0] } : { kind, value: controller.aois[0] };
        const entry = { kind, name: model.value.name, sourcePath, attributes: { Name: model.value.name } };
        return { item: { id: side, kind, name: entry.name, path: sourcePath, selection: { type: 'properties', entry } },
          properties: { model, diagnostics: [], sourceElements: document.data!.sourceElements,
            sourceElementPath: findSourceElement(document.data, model.value)?.sourcePath } };
      };
      render(<ACDBoundedDetails detail={detail({ previous: value('previous'), current: value('current'), changes: [], changeKind: 'modified' })} showDeveloperDetails />);
      if (kind === 'tag') toggleProperties(true);
      if (text === 'unsupplied') {
        expect(screen.queryByRole('region', { name: 'Previous description' })).not.toBeInTheDocument();
        expect(screen.queryByRole('region', { name: 'Current description' })).not.toBeInTheDocument();
      } else {
        for (const side of ['Previous', 'Current']) {
          const region = screen.getByRole('region', { name: `${side} description` });
          expect(region).toHaveTextContent(text === 'stable' ? 'Stable context' : `${side.toLowerCase()} context`);
          if (text === 'stable') expect(region.querySelector('[class*="added"], [class*="removed"]')).not.toBeInTheDocument();
        }
      }
    });

  it('names an unknown external access without Developer Mode and leaves other notices out', () => {
    const current = declaration('200', 'current');
    const diagnostics = [{ code: 'UNSUPPORTED_PREVIEW_EXTERNAL_ACCESS', path: 'Delay.xml', message: 'Tag Delay has the unknown external access "Sometimes".' },
      { code: 'PARTIAL_PREVIEW_DECLARATION', path: 'Delay.xml', message: 'Some value representations are preserved.' }];
    const comparison = detail({ previous: declaration('100', 'previous'), changes: [], changeKind: 'modified',
      current: { ...current, declaration: { ...current.declaration!, diagnostics } } });
    render(<ACDBoundedDetails detail={comparison} />);
    fireEvent.click(screen.getByText('Current version notices'));
    expect(screen.getByText('Tag Delay has the unknown external access "Sometimes".')).toBeVisible();
    expect(screen.queryByText('Some value representations are preserved.')).not.toBeInTheDocument();
    expect(screen.queryByText('Previous version notices')).not.toBeInTheDocument();
  });

  it('reuses declaration changes and inspects each projection without inventing a complete document', () => {
    const comparison = detail({ previous: declaration('100', 'previous'), current: declaration('200', 'current'), changes: [], changeKind: 'modified' });
    const view = render(<ACDBoundedDetails detail={comparison} />);
    const table = screen.getByRole('table', { name: 'Member changes' });
    expect(screen.queryByRole('table', { name: 'Declaration changes' })).not.toBeInTheDocument();
    expect(table).toHaveTextContent('Delay.PRE');
    expect(table).toHaveTextContent('100');
    expect(table).toHaveTextContent('200');
    expect(screen.queryByText('Properties', { selector: 'summary' })).not.toBeInTheDocument();
    expect(within(table).queryByRole('button', { name: /Inspect Delay properties/ })).not.toBeInTheDocument();
    view.rerender(<ACDBoundedDetails detail={comparison} showDeveloperDetails />);
    fireEvent.click(within(table).getAllByRole('button', { name: /Inspect Delay properties/ })[0]);
    expect(screen.queryByText(/Exported attributes are unavailable for one or both selections/)).not.toBeInTheDocument();
    expect(screen.queryByText('RSLogix5000Content/Tags/previous.xml')).not.toBeInTheDocument();
    expect(screen.queryByText('RSLogix5000Content/Tags/current.xml')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Find exported element' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Previous version exported attributes' })).toBeVisible();
    expect(screen.getByRole('region', { name: 'Current version exported attributes' })).toBeVisible();
    expect(screen.getAllByRole('region', { name: 'Captured exported attributes' })).toHaveLength(1);
    expect(screen.getAllByText('Properties', { selector: 'summary' })).toHaveLength(1);
    expect(screen.queryByText('Exported attributes', { selector: 'summary' })).not.toBeInTheDocument();
  });

  it('keeps one Properties action reachable for an exported-attributes-only declaration edit', () => {
    const previous = declaration('100', 'previous'), current = declaration('100', 'current');
    const root = current.declaration!.sourceElements!.find(element => element.sourcePath === current.declaration!.sourceElementPath)!;
    root.attributes.ExternalAccess = 'None';
    render(<ACDBoundedDetails detail={detail({ previous, current, changes: [], changeKind: 'modified' })} showDeveloperDetails />);
    expect(screen.queryByRole('table', { name: 'Member changes' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Captured exported attributes' })).not.toBeInTheDocument();
    toggleProperties(true);
    expect(screen.getAllByRole('region', { name: 'Captured exported attributes' })).toHaveLength(1);
    expect(screen.getByRole('table', { name: 'Exported property changes' })).toHaveTextContent('ExternalAccess');
    toggleProperties(false);
    expect(screen.queryByRole('region', { name: 'Captured exported attributes' })).not.toBeInTheDocument();
  });

  it('distinguishes unavailable exported attributes from an absent declaration revision', () => {
    const current = declaration('200', 'current');
    const unavailable = { ...current, declaration: { ...current.declaration!, sourceElements: undefined, sourceElementPath: undefined } };
    render(<ACDBoundedDetails detail={detail({ current: unavailable, changes: [], changeKind: 'added' })} showDeveloperDetails />);
    toggleProperties(true);
    expect(screen.getByRole('region', { name: 'Previous version exported attributes' })).toHaveTextContent('Not present in this version.');
    expect(screen.getByRole('region', { name: 'Current version exported attributes' })).toHaveTextContent('Exported attributes are unavailable.');
    expect(screen.queryByRole('table', { name: 'Exported property changes' })).not.toBeInTheDocument();
  });

  it('renders the captured Structured Text lines through the existing routine comparison', () => {
    render(<ACDBoundedDetails detail={detail(routineEntry('ST'))} />);
    expect(screen.getByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Output := 1;');
    expect(screen.getByRole('table', { name: 'Structured Text comparison' })).toHaveTextContent('Output := 2;');
  });

  it('renders direct FBD changes and both captured routine sheets', () => {
    render(<ACDBoundedDetails detail={detail(routineEntry('FBD'))} />);
    expect(screen.getByRole('region', { name: 'Direct FBD changes' })).toBeVisible();
    expect(screen.getByRole('region', { name: 'Previous version routine' })).toBeVisible();
    expect(screen.getByRole('region', { name: 'Current version routine' })).toBeVisible();
  });

  it('shows exact side-specific parser errors in ordinary mode without claiming empty changes', () => {
    const selected = declaration('200', 'current');
    const current = { ...selected, declaration: { diagnostics: [{ code: 'XML_NODE_LIMIT_EXCEEDED', path: selected.item.path, message: 'The selected declaration exceeds its element budget.' }] } };
    render(<ACDBoundedDetails detail={detail({ previous: declaration('100', 'previous'), current, changes: [] }, 'unavailable')} />);
    const status = screen.getByRole('region', { name: 'Current version parser errors' });
    expect(status).toHaveTextContent('XML_NODE_LIMIT_EXCEEDED');
    expect(status).toHaveTextContent('The selected declaration exceeds its element budget.');
    expect(screen.queryByText('No tag or declaration changes.')).not.toBeInTheDocument();
  });

  it('does not present an unavailable counterpart as an added or removed declaration', () => {
    render(<ACDBoundedDetails detail={detail({ previous: declaration('100', 'previous'), changes: [] }, 'unavailable')} />);
    expect(screen.queryByRole('table', { name: 'Declaration changes' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('A structured view is unavailable');
  });

  it('shows captured context values neutrally without calculating declaration changes', () => {
    render(<ACDBoundedDetails detail={detail({ previous: declaration('100', 'previous'), current: declaration('200', 'current'), changes: [] }, 'context')} />);
    expect(screen.getByText('Captured project context. This entry has no direct file comparison in this review.')).toBeVisible();
    const previous = within(screen.getByRole('region', { name: 'Previous version captured context' }));
    const current = within(screen.getByRole('region', { name: 'Current version captured context' }));
    fireEvent.click(previous.getByRole('button', { name: 'Expand Delay' }));
    fireEvent.click(current.getByRole('button', { name: 'Expand Delay' }));
    expect(previous.getByText('100')).toBeVisible();
    expect(current.getByText('200')).toBeVisible();
    expect(screen.queryByRole('table', { name: 'Declaration changes' })).not.toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Property comparison' })).not.toBeInTheDocument();
  });

  it('does not highlight dependency-derived FBD differences in a context selection', () => {
    render(<ACDBoundedDetails detail={detail(routineEntry('FBD'), 'context')} />);
    expect(screen.queryByRole('region', { name: 'Direct FBD changes' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Previous version routine source' })).toBeVisible();
    expect(screen.getByRole('region', { name: 'Current version routine source' })).toBeVisible();
  });

  it('keeps modeled program changes visible and shows exported properties only in Developer Mode', () => {
    const value = (description: string, marker: string): BoundedPreviewValue => {
      const sourcePath = `RSLogix5000Content/Programs/${marker}/Program.xml`;
      const entry = { kind: 'program', name: 'Main', sourcePath, attributes: { Name: 'Main', ExportedMarker: marker } } as const;
      return { item: { id: marker, kind: 'program', path: sourcePath, name: 'Main', selection: { type: 'properties', entry } },
        properties: { model: { kind: 'program', value: { name: 'Main', description } }, diagnostics: [], sourceElementPath: '/Program[1]',
          sourceElements: [{ name: 'Program', sourcePath: '/Program[1]', attributes: entry.attributes }] } };
    };
    const comparison = detail({
      previous: value('Previous description', 'previous'),
      current: value('Current description', 'current'),
      changes: [{ property: 'description', oldValue: 'Previous description', newValue: 'Current description' },
        { property: 'disabled', oldValue: false, newValue: true }],
      changeKind: 'modified',
    });
    const viewer = (showDeveloperDetails: boolean) => <ACDBoundedDetails detail={comparison} showDeveloperDetails={showDeveloperDetails} />;
    const view = render(viewer(false));
    expect(screen.getByRole('region', { name: 'Previous description' })).toHaveTextContent('Previous description');
    expect(screen.getByRole('region', { name: 'Current description' })).toHaveTextContent('Current description');
    expect(screen.getByRole('table', { name: 'Property comparison' })).toHaveTextContent('disabled');
    expect(screen.queryByRole('region', { name: 'Captured exported attributes' })).not.toBeInTheDocument();

    view.rerender(viewer(true));
    expect(screen.getByRole('table', { name: 'Exported property changes' })).toHaveTextContent('ExportedMarker');
    for (const side of ['Previous', 'Current']) {
      expect(screen.getByRole('region', { name: `${side} version exported attributes` })).toBeVisible();
    }

    view.rerender(viewer(false));
    expect(screen.queryByRole('region', { name: 'Captured exported attributes' })).not.toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Property comparison' })).toHaveTextContent('disabled');
  });

  it('keeps protected content as source-only evidence without constructing a PLC object', () => {
    const protectedValue: BoundedPreviewValue = { item: { id: 'protected', kind: 'protected', name: 'LockedAOI',
      path: 'RSLogix5000Content/AddOnInstructionDefinitions/LockedAOI.xml',
      selection: { type: 'protected', attributes: { Name: 'LockedAOI', EncodedType: 'AddOnInstructionDefinition' } } } };
    render(<ACDBoundedDetails detail={detail({ previous: protectedValue, current: protectedValue, changes: [] }, 'source-only')} />);
    expect(screen.getByText(/Protected PLC content/)).toBeVisible();
    expect(screen.queryByRole('table', { name: 'Declaration changes' })).not.toBeInTheDocument();
    screen.getAllByRole('status').forEach(status => expect(status).not.toHaveTextContent(/No tag or declaration changes|No changes|unchanged/i));
  });
});
