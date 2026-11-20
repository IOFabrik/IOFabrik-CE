import { readFileSync } from 'node:fs';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { diffControllers, parseString, type NormalizedController, type NormalizedDataType, type NormalizedProgram,
  type NormalizedProgramLocalTag, type NormalizedTag, type PlcDocument } from 'ladder-visualizer';
import { parseL5XDocument } from '../../shared/l5x-document';
import { buildL5XDiffLayoutViewModel } from './adapter';
import { EntityDiffInspector } from './EntityDiffInspector';
import type { L5XDiffRenderableEntity } from './types';

function controller(overrides: Partial<NormalizedController> = {}): NormalizedController {
  return { name: 'Controller', programs: [], tags: [], dataTypes: [], aois: [], modules: [], tasks: [], trends: [], quickWatchLists: [], ...overrides };
}
function program(name = 'Shared', overrides: Partial<NormalizedProgram> = {}): NormalizedProgram {
  return { name, tags: [], localTags: [], parameters: [], routines: [], ...overrides };
}
const tag = (name: string, dataType = 'BOOL'): NormalizedTag => ({ name, dataType, tagType: 'Base', scope: 'Controller' });
const local = (name: string, programName = 'Shared'): NormalizedProgramLocalTag => ({ name, programName, scope: 'Program', dataType: 'BOOL', comments: [] });
const datatype = (member: string): NormalizedDataType => ({ name: 'Record', class: 'User', members: [{ name: member, dataType: 'DINT', dimension: 0 }] });
function entities(oldController: NormalizedController, newController: NormalizedController) {
  return Object.values(buildL5XDiffLayoutViewModel({ oldController, newController, diff: diffControllers(oldController, newController) }).entitiesByTabId);
}
function show(entity: L5XDiffRenderableEntity | undefined, documents: { oldDocument?: PlcDocument; newDocument?: PlcDocument } = {}) {
  if (!entity || (entity.kind === 'routine' || entity.kind === 'navigation')) throw new Error('Expected an entity inspector');
  return render(<EntityDiffInspector entity={entity} {...documents} />);
}
function fixture(name: string) {
  const result = parseString(readFileSync(`src/viewers/components/shared/__fixtures__/l5x/${name}.L5X`, 'utf8'), 'l5x');
  if (!result.data) throw new Error('Fixture did not parse');
  return result.data;
}

describe('entity comparisons from the public diff contract', () => {
  it('shows a single exact attribute comparison for controller and program changes', () => {
    const source = readFileSync('src/viewers/components/shared/__fixtures__/l5x/properties-catalog.L5X', 'utf8');
    const old = parseL5XDocument(source.replace('FutureProgram="program-value"', 'Disabled="true"'));
    const current = parseL5XDocument(source.replace('1756-L85E', '1756-L84E').replace('FutureProgram="program-value"', 'Disabled="false" LastScanTime="0"'));
    const items = entities(old.controller!, current.controller!);
    const documents = { oldDocument: old.data, newDocument: current.data };
    const view = show(items.find(item => item.kind === 'metadata' && item.target.kind === 'controller'), documents);
    expect(screen.getByRole('table', { name: 'Exported property changes' })).toHaveTextContent('ProcessorTypemodified1756-L85E1756-L84E');
    expect(screen.queryByRole('table', { name: 'Changed fields' })).not.toBeInTheDocument();
    view.unmount();
    show(items.find(item => item.kind === 'metadata' && item.target.kind === 'program'), documents);
    expect(screen.getByRole('row', { name: 'Disabled modified true false' })).toBeVisible();
    expect(screen.getByRole('row', { name: 'LastScanTime added Not present 0' })).toBeVisible();
    expect(screen.getAllByRole('table')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /unchanged fields/ })).not.toBeInTheDocument();
  });

  it('keeps removed members inspectable beside added and unchanged members', async () => {
    const oldType = datatype('RemovedMember');
    const newType = datatype('AddedMember');
    oldType.members.push({ name: 'StableMember', dataType: 'BOOL', dimension: 0 });
    newType.members.push({ name: 'StableMember', dataType: 'BOOL', dimension: 0 });
    show(entities(controller({ dataTypes: [oldType] }), controller({ dataTypes: [newType] }))[0]);
    const changed = within(screen.getByRole('region', { name: 'Changed members' }));
    fireEvent.click(changed.getByRole('button', { name: /RemovedMember: Removed/ }));
    expect(screen.getByRole('region', { name: 'Previous member' })).toHaveTextContent('RemovedMember');
    expect(screen.getByRole('region', { name: 'Current member' })).toHaveTextContent('Not present');
    fireEvent.click(within(screen.getByRole('region', { name: 'Current version' })).getByText('members', { selector: 'summary' }));
    fireEvent.click(await within(screen.getByRole('region', { name: 'Current version' })).findByText('1', { selector: 'summary' }));
    expect(await within(screen.getByRole('region', { name: 'Current version' })).findByRole('row', { name: 'name StableMember' })).toBeVisible();
    expect(screen.getByRole('region', { name: 'Current version' })).not.toHaveTextContent('RemovedMember');
    expect(changed.getByRole('button', { name: /AddedMember: Added/ })).toBeVisible();
  });

  it.each(['added', 'removed'] as const)('shows full context for %s programs, data types, modules and AOIs', kind => {
    const populated = fixture('aoi-interface-metadata-v34');
    populated.programs = [program()];
    populated.dataTypes = [datatype('DeclaredMember')];
    populated.dataTypeCatalog = populated.dataTypes;
    populated.modules = [{ id: 1, name: 'Device', catalogNumber: '1756', inhibited: false, majorFault: false, safetyEnabled: false, ports: [], connections: [] }];
    const items = entities(kind === 'added' ? controller() : populated, kind === 'added' ? populated : controller());
    for (const target of ['program', 'data-type', 'module', 'aoi']) {
      const entity = items.find(item => item.kind === 'metadata' && item.target.kind === target);
      const view = show(entity);
      if (target === 'program') {
        expect(screen.getByText(/Exported attributes are unavailable/)).toBeVisible();
        view.unmount();
        continue;
      }
      const present = within(screen.getByRole('region', { name: kind === 'added' ? 'Current version' : 'Previous version' }));
      expect(present.getAllByRole('table').length).toBeGreaterThan(0);
      expect(screen.getByRole('region', { name: kind === 'added' ? 'Previous version' : 'Current version' })).toHaveTextContent('Not present');
      view.unmount();
    }
  });

  it('shows module headers and each native port without an export browser', () => {
    const source = readFileSync('src/viewers/components/shared/__fixtures__/l5x/properties-catalog.L5X', 'utf8');
    const old = parseL5XDocument(source);
    const current = parseL5XDocument(source.replace('Inhibited="false"', 'Inhibited="true"').replace('Address="0"', 'Address="1"'));
    show(entities(old.controller!, current.controller!).find(item => item.kind === 'metadata' && item.target.kind === 'module'), { oldDocument: old.data, newDocument: current.data });
    expect(screen.getByRole('row', { name: 'Inhibited modified false true' })).toBeVisible();
    const side = within(screen.getByRole('region', { name: 'Current version' }));
    expect(side.getByRole('row', { name: 'Inhibited true' })).toBeVisible();
    expect(side.queryByRole('button', { name: /Ports/ })).not.toBeInTheDocument();
    const ports = within(side.getByRole('region', { name: 'Current version module ports' }));
    expect(ports.getByRole('row', { name: 'Address 1' })).toBeVisible();
    expect(ports.getByText(/\/RSLogix5000Content/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Parent element' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Export root' })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Find exported element' })).not.toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Changed fields' })).not.toBeInTheDocument();
  });

  it('keeps same-name controller tags, program tags and locals under different owners separate', () => {
    const old = controller({ tags: [tag('Shared')], programs: [program('Shared', { tags: [tag('Shared')], localTags: [local('Shared')] }),
      program('Other', { localTags: [local('Shared', 'Other')] })] });
    const current = structuredClone(old);
    current.tags[0].value = true;
    current.programs[0].tags[0].value = false;
    current.programs[0].localTags[0].defaultValue = 0;
    current.programs[1].localTags[0].defaultValue = false;
    const items = entities(old, current);
    expect(new Set(items.map(item => item.tab.id)).size).toBe(4);
    const entity = items.find(item => item.kind === 'program-local-tags' && item.tab.title === 'Other Local Tags');
    show(entity);
    const rows = within(screen.getByRole('table', { name: 'Member changes' })).getAllByRole('row');
    expect(rows).toHaveLength(3);
    expect(rows[1]).toHaveTextContent('− PreviousSharedBOOL—');
    expect(rows[2]).toHaveTextContent('+ CurrentSharedBOOLfalse');
  });

  it('shows added and removed locals once and omits unchanged locals', () => {
    const old = controller({ programs: [program('Shared', { localTags: [local('Removed'), local('Stable')] })] });
    const current = controller({ programs: [program('Shared', { localTags: [local('Added'), local('Stable')] })] });
    show(entities(old, current)[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Expand Added' }));
    expect(within(screen.getByRole('table', { name: 'Member changes' })).getByRole('row', { name: /Current.*Added/ })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Expand Removed' }));
    const members = within(screen.getByRole('table', { name: 'Member changes' }));
    expect(members.getByRole('row', { name: /Previous.*Removed/ })).toBeVisible();
    expect(members.queryByRole('row', { name: /Current.*Added/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Expand Stable' })).not.toBeInTheDocument();
  });

  it('keeps a raw tag description change on its own row pair without expanding inferred members', () => {
    const rawTag = { ...tag('RecordTag', 'Record'), dimensions: [1], data: [{ format: 'Raw', text: '00 00 00 00', values: [] }] };
    const old = controller({ tags: [rawTag, tag('Removed')], dataTypeCatalog: [datatype('OldField')] });
    const current = controller({ tags: [{ ...rawTag, description: 'Updated' }, tag('Added')], dataTypeCatalog: [datatype('NewField')] });
    show(entities(old, current).find(item => item.kind === 'controller-tags'));
    expect(screen.getByRole('button', { name: 'Expand Added' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Expand Removed' })).toBeVisible();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter tag changes' }), { target: { value: 'RecordTag' } });
    fireEvent.click(screen.getByRole('button', { name: 'Expand RecordTag' }));
    const members = within(screen.getByRole('table', { name: 'Member changes' }));
    expect(members.getAllByRole('row')).toHaveLength(3);
    expect(members.getByRole('row', { name: /Current.*Updated/ })).toBeVisible();
    expect(screen.queryByText(/OldField|NewField/)).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Inspect changes for RecordTag' })[0]);
    expect(screen.getByText(/Exported attributes are unavailable/)).toBeVisible();
  });

  it('shows a modified AOI parameter in adjacent revision rows', () => {
    const old = fixture('aoi-interface-metadata-v34');
    const current = structuredClone(old);
    const parameter = current.aois[0].parameters[0];
    parameter.constant = !parameter.constant;
    show(entities(old, current).find(item => item.kind === 'metadata' && item.target.kind === 'aoi'));
    const rows = within(screen.getByRole('table', { name: 'Member changes' })).getAllByRole('row');
    expect(rows).toHaveLength(3);
    expect(rows[1]).toHaveTextContent('− Previous' + parameter.name);
    expect(rows[2]).toHaveTextContent('+ Current' + parameter.name);
    expect(rows[0]).toHaveTextContent('Constant');
  });

  it('retains unnamed modules as uncertain source occurrences without inferring pairs from generated IDs', () => {
    const module = (id: number) => ({ id, name: '', inhibited: false, majorFault: false, safetyEnabled: false, ports: [], connections: [] });
    const old = controller({ modules: [module(1), module(2)] });
    const current = controller({ modules: [module(1), { ...module(2), inhibited: true }] });
    const diff = diffControllers(old, current);
    expect(diff.modules).toEqual([]);
    const uncertainty = diff.correspondence?.find(issue => issue.collection === 'modules');
    expect(uncertainty?.reason).toBe('missing-key');
    expect(uncertainty?.oldItems).toEqual(old.modules);
    expect(uncertainty?.newItems).toEqual(current.modules);
    expect(uncertainty?.oldItems[1]).toBe(old.modules[1]);
    expect(uncertainty?.newItems[1]).toBe(current.modules[1]);
    expect(entities(old, current)).toEqual([]);
  });

  it('inspects exact AOI scalar and array defaults from an older export without inventing field-level changes', () => {
    const source = readFileSync('src/viewers/components/shared/__fixtures__/l5x/aoi-defaults-v17.L5X', 'utf8');
    const old = parseL5XDocument(source);
    const current = parseL5XDocument(source.replace('<![CDATA[5]]>', '<![CDATA[0]]>').replace('Index="[1]" Value="0"', 'Index="[1]" Value="42"'));
    show(entities(old.controller!, current.controller!).find(entity => entity.kind === 'metadata' && entity.target.kind === 'aoi'),
      { oldDocument: old.data, newDocument: current.data });
    expect(screen.getByRole('region', { name: 'AOI declaration changes' })).not.toHaveTextContent(/\d+ (added|removed|modified)/);
    expect(screen.queryByRole('table', { name: 'Changed fields' })).not.toBeInTheDocument();
    const params = within(within(screen.getByRole('table', { name: 'AOI parameter changes' })).getByRole('table', { name: 'Member changes' }));
    const locals = within(within(screen.getByRole('table', { name: 'AOI local tag changes' })).getByRole('table', { name: 'Member changes' }));
    expect(params.getByRole('row', { name: /Previous.*Input.*5/ })).toBeVisible();
    expect(params.getByRole('row', { name: /Current.*Input.*0/ })).toBeVisible();
    expect(locals.getAllByRole('row')).toHaveLength(3);
    expect(locals.getByRole('row', { name: /Previous.*CurrentTS\[1\].*0/ })).toBeVisible();
    expect(locals.getByRole('row', { name: /Current.*CurrentTS\[1\].*42/ })).toBeVisible();
    fireEvent.click(params.getAllByRole('button', { name: 'Inspect changes for Input' })[0]);
    expect(within(screen.getByRole('table', { name: 'AOI parameter changes' }))
      .getByRole('row', { name: 'DataType unchanged DINT DINT' })).toBeVisible();
    fireEvent.click(locals.getAllByRole('button', { name: 'Inspect CurrentTS properties for CurrentTS[1]' })[0]);
    expect(within(screen.getByRole('table', { name: 'AOI local tag changes' }))
      .getByRole('row', { name: 'Dimensions unchanged 2 2' })).toBeVisible();
    expect(within(screen.getByRole('region', { name: 'Current version' })).getByRole('row', { name: 'Name SampleDefaults' })).toBeVisible();
  });
});
