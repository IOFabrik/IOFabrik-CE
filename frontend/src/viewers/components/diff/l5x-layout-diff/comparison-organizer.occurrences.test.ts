import { describe, expect, it } from 'vitest';
import { diffControllers } from 'ladder-visualizer';
import { navigationDocument, navigationSource } from '../../shared/l5x-navigation.test-support';
import { buildOrganizerTree, type OrganizerNode } from '../../shared/l5x-organizer-model';
import * as organizer from './comparison-organizer';
import { buildL5XDiffLayoutViewModel } from './adapter';
import { capture, revision, routinePath, stPath } from '../acd-comparison-fixtures.test-support';
import { openCapturedACDComparison } from '../complete-acd-reference.test-support';
import { ACDComparisonCapture } from '../../../../../bindings/iofabrik/services/models';

const flatten = (nodes: OrganizerNode[]): OrganizerNode[] => nodes.flatMap(node => [node, ...flatten(node.children ?? [])]);
const available = (side: ReturnType<typeof navigationDocument>) => ({ state: 'available' as const, controller: side.controller, document: side.document });
const duplicateSource = () => navigationSource().replace('<AddOnInstructionDefinitions/>', `<AddOnInstructionDefinitions>
  <AddOnInstructionDefinition Name="Same"><Parameters/><LocalTags/><Routines><Routine Name="Logic" Type="RLL"><RLLContent><Rung Number="0"><Text>OTE(First);</Text></Rung></RLLContent></Routine><Routine Name="Logic" Type="RLL"><RLLContent><Rung Number="0"><Text>OTE(Second);</Text></Rung></RLLContent></Routine></Routines></AddOnInstructionDefinition>
  <AddOnInstructionDefinition Name="Same"><Parameters/><LocalTags/><Routines><Routine Name="Logic" Type="RLL"><RLLContent><Rung Number="0"><Text>OTE(Third);</Text></Rung></RLLContent></Routine></Routines></AddOnInstructionDefinition>
  <AddOnInstructionDefinition><Parameters/><LocalTags/><Routines/></AddOnInstructionDefinition>
  </AddOnInstructionDefinitions>`);

describe('comparison original occurrences', () => {
  it('retains exact originals and owners on equal-name organizer occurrences', () => {
    const side = navigationDocument(duplicateSource());
    const nodes = flatten(buildOrganizerTree(side.controller, undefined, side.document, { focusTargets: false }));
    const routines = nodes.filter(node => node.data?.type === 'aoi-routine');
    expect(routines.map(node => node.value)).toEqual(side.controller.aois.flatMap(aoi => aoi.routines));
    expect(routines.map(node => node.owner)).toEqual([side.controller.aois[0], side.controller.aois[0], side.controller.aois[1]]);
    expect(new Set(routines.map(node => node.key)).size).toBe(3);
  });

  it('keeps every ambiguous original destination side-specific instead of overwriting equal names', () => {
    const old = navigationDocument(duplicateSource()), current = navigationDocument(duplicateSource());
    const diff = diffControllers(old.controller, current.controller);
    const result = organizer.buildComparisonOrganizer({ oldContext: available(old), newContext: available(current), changes: [], correspondence: diff.correspondence });
    const originals = [...old.controller.aois, ...current.controller.aois];
    for (const original of originals) {
      const side = old.controller.aois.includes(original) ? 'old' : 'new';
      const ids = result.selectionIdsFor(side, original);
      expect(ids.length).toBeGreaterThan(0);
      for (const id of ids) {
        const entry = result.entitiesByTabId[id];
        expect(entry.pairing).toBe('uncertain');
        expect(side === 'old' ? entry.oldSelection?.value : entry.newSelection?.value).toBe(original);
        expect(side === 'old' ? entry.newSelection : entry.oldSelection).toBeUndefined();
      }
    }
    const routineIds = [...old.controller.aois.flatMap(aoi => aoi.routines).flatMap(routine => result.selectionIdsFor('old', routine)),
      ...current.controller.aois.flatMap(aoi => aoi.routines).flatMap(routine => result.selectionIdsFor('new', routine))];
    expect(new Set(routineIds).size).toBe(6);
  });

  it('does not pair unchanged contexts by equal names or document-local paths', () => {
    const old = navigationDocument(), current = navigationDocument();
    const result = organizer.buildComparisonOrganizer({ oldContext: available(old), newContext: available(current), changes: [] });
    const oldIds = result.selectionIdsFor('old', old.controller.modules[1]);
    const newIds = result.selectionIdsFor('new', current.controller.modules[1]);
    expect(oldIds.length).toBeGreaterThan(0); expect(newIds.length).toBeGreaterThan(0);
    expect(oldIds.some(id => newIds.includes(id))).toBe(false);
    expect(oldIds.every(id => !result.entitiesByTabId[id].newSelection)).toBe(true);
  });

  it('uses actual change references to retain moved modules at both ancestor locations', () => {
    const old = navigationDocument(), current = navigationDocument(navigationSource().replace('Address="2"', 'Address="3"').replace('Name="InputCard" CatalogNumber="1756-IB16" ParentModule="Local"', 'Name="InputCard" CatalogNumber="1756-IB16" ParentModule="Missing"'));
    const diff = diffControllers(old.controller, current.controller);
    const model = buildL5XDiffLayoutViewModel({ oldController: old.controller, newController: current.controller, diff });
    const changes = Object.values(model.entitiesByTabId).filter(entry => entry.kind !== 'navigation');
    const result = organizer.buildComparisonOrganizer({ oldContext: available(old), newContext: available(current), changes });
    const ids = result.selectionIdsFor('old', old.controller.modules[1]);
    expect(ids).toEqual(result.selectionIdsFor('new', current.controller.modules[1]));
    const id = ids[0], entry = result.entitiesByTabId[id];
    expect(entry.pairing).toBe('matched');
    expect(entry.oldSelection?.value).toBe(old.controller.modules[1]); expect(entry.newSelection?.value).toBe(current.controller.modules[1]);
    const paths: string[][] = [];
    const visit = (nodes: OrganizerNode[], ancestors: string[]) => nodes.forEach(node => {
      const path = [...ancestors, node.label]; if (node.selectionId === id) paths.push(path);
      visit(node.children ?? [], path);
    });
    visit(result.navigationTree, []);
    expect(paths.some(path => path.includes('Backplane (17 slots)'))).toBe(true);
    expect(paths.some(path => path.includes('Unresolved relationships'))).toBe(true);
    expect(flatten(result.navigationTree).some(node => node.label.startsWith('[0] 1756-L73'))).toBe(true);
  });

  it('preserves absence and unavailable contexts without inventing old controllers or counterparts', () => {
    const current = navigationDocument();
    for (const oldContext of [{ state: 'absent' as const }, { state: 'unavailable' as const, reason: 'Historical preview unavailable.' }]) {
      const result = organizer.buildComparisonOrganizer({ oldContext, newContext: available(current), changes: [] });
      const entry = result.entitiesByTabId[result.selectionIdsFor('new', current.controller)[0]];
      expect(entry.oldContext).toBe(oldContext); expect(entry.oldSelection).toBeUndefined();
      expect(entry.newSelection?.value).toBe(current.controller);
    }
  });

  it('reuses a proven destination after reparsing the same captured pair while keeping unknown occurrences separate', () => {
    const compare = () => {
      const old = navigationDocument(), current = navigationDocument(navigationSource().replace('1756-IB16', '1756-IB32'));
      const model = buildL5XDiffLayoutViewModel({ oldController: old.controller, newController: current.controller, diff: diffControllers(old.controller, current.controller) });
      const result = organizer.buildComparisonOrganizer({ oldContext: available(old), newContext: available(current), changes: Object.values(model.entitiesByTabId).filter(entry => entry.kind !== 'navigation') });
      return result.selectionIdsFor('new', current.controller.modules[1]);
    };
    expect(compare()).toEqual(compare());
  });

  it('retains public field origins for a routine sidecar as well as its owning descriptor', async () => {
    const pair = await openCapturedACDComparison(ACDComparisonCapture.createFrom(capture(revision(1), revision(2), [stPath])), new AbortController().signal);
    const oldPreview = pair.previous.preview!, newPreview = pair.current.preview!;
    const oldDocument = oldPreview.parseResult.data!, newDocument = newPreview.parseResult.data!;
    const oldController = oldDocument.resources.find(resource => resource.kind === 'controller')!.data;
    const newController = newDocument.resources.find(resource => resource.kind === 'controller')!.data;
    const model = buildL5XDiffLayoutViewModel({ oldController, newController, diff: pair.subjects[0].scoped!.typed! });
    const result = organizer.buildComparisonOrganizer({
      oldContext: { state: 'available', controller: oldController, preview: oldPreview },
      newContext: { state: 'available', controller: newController, preview: newPreview },
      changes: Object.values(model.entitiesByTabId).filter(entry => entry.kind !== 'navigation'),
      pairings: pair.subjects[0].scoped!.entries,
    });
    const routine = newDocument.resources.find(resource => resource.kind === 'routine')!;
    const id = result.selectionIdsFor('new', routine.data)[0];
    const origins = result.entitiesByTabId[id].newSelection!.origins;
    const source = newPreview.resolveSource({ resourceId: routine.id, field: 'stContent.0.text' })[0];
    expect(source.filePath).toBe(stPath);
    expect(origins).toContain(source);
    expect(origins.some(origin => /Logic.xml$/.test(origin.filePath))).toBe(true);
  });

  it('keeps module configuration and UDT member destinations on the same exact original', () => {
    const current = navigationDocument(navigationSource().replace('<DataTypes/>', '<DataTypes><DataType Name="T" Family="NoFamily" Class="User"><Members><Member Name="Value" DataType="DINT" Dimension="0"/></Members></DataType></DataTypes>'));
    const result = organizer.buildComparisonOrganizer({ oldContext: { state: 'absent' }, newContext: available(current), changes: [] });
    const module = current.controller.modules[1], type = current.controller.dataTypes[0];
    expect(result.selectionIdsFor('new', module).map(id => result.entitiesByTabId[id].newSelection?.data.type)).toContain('module');
    expect(result.selectionIdsFor('new', type).map(id => result.entitiesByTabId[id].newSelection?.data)).toContainEqual({ type: 'data-type', dataTypeName: 'T', view: 'table' });
    for (const value of [module, type]) for (const id of result.selectionIdsFor('new', value)) expect(result.entitiesByTabId[id].newSelection?.value).toBe(value);
  });

  it('keeps the secondary Logical Model collapsed while exposing changed task ancestors', () => {
    const old = navigationDocument(), current = navigationDocument(navigationSource('9'));
    const model = buildL5XDiffLayoutViewModel({ oldController: old.controller, newController: current.controller, diff: diffControllers(old.controller, current.controller) });
    const result = organizer.buildComparisonOrganizer({ oldContext: available(old), newContext: available(current), changes: Object.values(model.entitiesByTabId).filter(entry => entry.kind !== 'navigation') });
    const changed = organizer.changedOrganizerTree(result.navigationTree);
    expect(changed.find(node => node.label === 'Logical Model')?.defaultExpanded).toBe(false);
    expect(changed.find(node => node.label === 'Tasks')?.defaultExpanded).toBe(true);
  });

  it('keeps the original previous bus owner above a removed module', () => {
    const old = navigationDocument(), current = navigationDocument(navigationSource().replace(/<Module Name="InputCard"[\s\S]*?<\/Module>/, ''));
    const model = buildL5XDiffLayoutViewModel({ oldController: old.controller, newController: current.controller, diff: diffControllers(old.controller, current.controller) });
    const result = organizer.buildComparisonOrganizer({ oldContext: available(old), newContext: available(current), changes: Object.values(model.entitiesByTabId).filter(entry => entry.kind !== 'navigation') });
    const id = result.selectionIdsFor('old', old.controller.modules[1])[0];
    const owners: object[][] = [];
    const visit = (nodes: OrganizerNode[], ancestors: object[]) => nodes.forEach(node => {
      if (node.selectionId === id) owners.push(ancestors);
      visit(node.children ?? [], node.value ? [...ancestors, node.value] : ancestors);
    });
    visit(result.navigationTree, []);
    expect(owners.some(values => values.includes(old.controller.modules[0]))).toBe(true);
    expect(owners.every(values => !values.includes(current.controller.modules[0]))).toBe(true);
  });

  it('preserves separate physical-subject records for two changed edit sidecars on the same routine', async () => {
    const first = stPath.replace('.st', '.Original.st'), second = stPath.replace('.st', '.Pending.st');
    const descriptor = '<Routine Name="Logic" Type="ST"><STContent OnlineEditType="Original"/><STContent OnlineEditType="Pending"/></Routine>';
    const pair = await openCapturedACDComparison(ACDComparisonCapture.createFrom(capture(
      revision(1, undefined, { [routinePath]: descriptor, [first]: 'First := 10;\n', [second]: 'Second := 30;\n' }),
      revision(1, undefined, { [routinePath]: descriptor, [first]: 'First := 20;\n', [second]: 'Second := 40;\n' }), [first, second])), new AbortController().signal);
    const oldPreview = pair.previous.preview!, newPreview = pair.current.preview!;
    const oldController = oldPreview.parseResult.data!.resources.find(resource => resource.kind === 'controller')!.data;
    const newController = newPreview.parseResult.data!.resources.find(resource => resource.kind === 'controller')!.data;
    const changes = pair.subjects.flatMap(subject => Object.values(buildL5XDiffLayoutViewModel({ oldController, newController, diff: subject.scoped!.typed!, scope: subject.id }).entitiesByTabId).filter(entry => entry.kind !== 'navigation'));
    const result = organizer.buildComparisonOrganizer({ oldContext: { state: 'available', controller: oldController, preview: oldPreview },
      newContext: { state: 'available', controller: newController, preview: newPreview }, changes, pairings: pair.subjects.flatMap(subject => subject.scoped!.entries) });
    const id = result.selectionIdsFor('new', newController.programs[0].routines[0])[0];
    const records = result.entitiesByTabId[id].changes.filter(entry => entry.kind === 'routine');
    expect(records.map(entry => entry.routineDiff)).toEqual(pair.subjects.map(subject => subject.scoped!.typed!.programs[0].routineDiffs[0]));
    expect(new Set(records.map(entry => entry.tab.id)).size).toBe(2);
    expect(records.every(entry => entry.oldOwner === oldController.programs[0] && entry.newOwner === newController.programs[0])).toBe(true);
  });

  it('retains task and logical-model move locations with the exact original program', () => {
    const before = navigationSource();
    const after = before.replace('<ScheduledProgram Name="MainProgram"/>', '')
      .replace('</Tasks>', '<Task Name="OtherTask" Type="CONTINUOUS"><ScheduledPrograms><ScheduledProgram Name="MainProgram"/></ScheduledPrograms></Task></Tasks>')
      .replace('ParentUId="10"', 'ParentUId="30"').replace('<Program Name="Folder"', '<Program Name="FolderB" UId="30" UseAsFolder="true"/><Program Name="Folder"');
    const old = navigationDocument(before), current = navigationDocument(after);
    const model = buildL5XDiffLayoutViewModel({ oldController: old.controller, newController: current.controller, diff: diffControllers(old.controller, current.controller) });
    const result = organizer.buildComparisonOrganizer({ oldContext: available(old), newContext: available(current), changes: Object.values(model.entitiesByTabId).filter(entry => entry.kind !== 'navigation') });
    const program = current.controller.programs.find(program => program.name === 'MainProgram')!;
    const id = result.selectionIdsFor('new', program).find(id => result.entitiesByTabId[id].newSelection?.data.type === 'metadata')!;
    const paths: string[][] = [];
    const visit = (nodes: OrganizerNode[], ancestors: string[]) => nodes.forEach(node => {
      const path = [...ancestors, node.label]; if (node.selectionId === id) paths.push(path);
      visit(node.children ?? [], path);
    });
    visit(result.navigationTree, []);
    expect(paths.some(path => path.includes('MainTask'))).toBe(true); expect(paths.some(path => path.includes('OtherTask'))).toBe(true);
    expect(paths.some(path => path.includes('Logical Model') && path.includes('Folder'))).toBe(true);
    expect(paths.some(path => path.includes('Logical Model') && path.includes('FolderB'))).toBe(true);
    expect(result.entitiesByTabId[id].oldSelection?.value).toBe(old.controller.programs[1]);
    expect(result.entitiesByTabId[id].newSelection?.value).toBe(program);
  });
});
