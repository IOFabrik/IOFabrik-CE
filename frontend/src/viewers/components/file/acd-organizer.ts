
import type {
  ExplodedPreviewDeclaration, ExplodedPreviewIndex, ExplodedPreviewOwner,
  ExplodedPreviewPropertyEntry, ExplodedPreviewRoutineEntry,
} from 'ladder-visualizer';
import type { OrganizerNode } from '../shared/l5x-organizer-model';
import type { ACDContentSelection } from './ACDSelectedContent';
import { DATA_TYPE_CATEGORIES, dataTypeCategory } from '../shared/data-type-category';
import { acdModuleNodes } from './acd-module-hierarchy';
import { logicalNodes } from '../shared/l5x-hierarchy';

export type ACDBrowseSelection = ACDContentSelection | { readonly kind: 'routine'; readonly entry: ExplodedPreviewRoutineEntry };
export interface ACDBrowseEntry { readonly id: string; readonly selection: ACDBrowseSelection }

const upper = (value: string) => value.trim().toUpperCase();

/** Identity belongs to the semantic destination, independent of its tree occurrence. */
export function acdBrowseEntry(index: ExplodedPreviewIndex, selection: ACDBrowseSelection): ACDBrowseEntry {
  if (selection.kind === 'collection') return { selection,
    id: JSON.stringify(['collection', selection.scope, selection.ownerPath, selection.kinds]) };
  if (selection.kind === 'routine') return { selection, id: selection.entry.id };
  if (selection.kind === 'properties') return { selection, id: JSON.stringify(['properties', selection.entry.kind, selection.entry.sourcePath]) };
  const declaration = selection.entry;
  const peers = index.declarations.filter(candidate => candidate.kind === declaration.kind && candidate.scope === declaration.scope
    && candidate.ownerPath === declaration.ownerPath && candidate.sourcePath === declaration.sourcePath && candidate.name === declaration.name);
  return { selection, id: JSON.stringify(['declaration', declaration.scope, declaration.ownerPath, declaration.kind,
    declaration.sourcePath, declaration.name, peers.length > 1 ? peers.indexOf(declaration) : null]) };
}

export function acdSelectionTitle(selection: ACDBrowseSelection): string {
  return selection.kind === 'collection' ? selection.name
    : selection.kind === 'properties' ? `${selection.entry.kind === 'controller' ? 'Controller' : selection.entry.name} Properties`
      : selection.entry.name;
}

export function acdSelectionSource(index: ExplodedPreviewIndex, selection: ACDBrowseSelection): string | undefined {
  if (selection.kind === 'routine') return selection.entry.structuredTextPath ?? selection.entry.sourcePath;
  if (selection.kind !== 'collection') return selection.entry.sourcePath;
  const paths = [...new Set(index.declarations.filter(entry => entry.scope === selection.scope
    && (entry.ownerPath ?? '') === selection.ownerPath && selection.kinds.includes(entry.kind)).map(entry => entry.sourcePath))];
  return paths.length === 1 ? paths[0] : undefined;
}

/** Every selection keeps its physical owner in the same immutable capture. */
export function buildACDOrganizer(index: ExplodedPreviewIndex) {
  const selections = new Map<string, ACDBrowseEntry>();
  function select(id: string, selection: ACDBrowseSelection, node: Omit<OrganizerNode, 'selectionId'>): OrganizerNode {
    selections.set(id, { id, selection });
    return { ...node, selectionId: id };
  }
  const folder = (key: string, label: string, children: OrganizerNode[], expanded = false): OrganizerNode => ({
    key, label, icon: 'folder', defaultExpanded: expanded, children,
    notice: children.length ? undefined : 'No browsable entries were found. Use Raw to inspect the captured files.',
  });
  const property = (entry: ExplodedPreviewPropertyEntry | undefined, node: OrganizerNode): OrganizerNode =>
    entry ? select(JSON.stringify(['properties', entry.kind, entry.sourcePath]), { kind: 'properties', entry }, node) : node;
  const properties = (kind: ExplodedPreviewPropertyEntry['kind'], sourcePath?: string) => {
    const entries = (index.propertyEntries ?? []).filter(entry => entry.kind === kind && (sourcePath === undefined || entry.sourcePath === sourcePath));
    return entries.length === 1 ? entries[0] : undefined;
  };
  const declaration = (entry: ExplodedPreviewDeclaration, accessibleLabel?: string): OrganizerNode => {
    const owner = entry.scope === 'controller' ? 'Controller'
      : (entry.scope === 'program' ? 'Program ' : 'AOI ') + ([...index.programs, ...index.aois].find(owner => owner.sourcePath === entry.ownerPath)?.name ?? entry.ownerPath);
    const { id } = acdBrowseEntry(index, { kind: 'declaration', entry });
    return select(id, { kind: 'declaration', entry }, {
      key: id, label: entry.name, icon: entry.kind === 'dataType' ? 'type' : 'tags',
      accessibleLabel: accessibleLabel ?? (entry.kind === 'dataType' ? entry.name
        : owner + ' ' + (entry.kind === 'localTag' ? 'local tag' : entry.kind) + ' ' + entry.name),
    });
  };
  const declarations = (kind: ExplodedPreviewDeclaration['kind'], owner?: ExplodedPreviewOwner) =>
    index.declarations.filter(entry => entry.kind === kind && (owner
      ? entry.scope === owner.kind && entry.ownerPath === owner.sourcePath : entry.scope === 'controller'));
  const collection = (name: string, kinds: readonly ExplodedPreviewDeclaration['kind'][], owner?: ExplodedPreviewOwner): OrganizerNode => {
    const selection: ACDContentSelection = { kind: 'collection', scope: owner?.kind ?? 'controller', ownerPath: owner?.sourcePath ?? '', kinds,
      name: owner ? `${owner.name} ${name}` : name };
    const { id } = acdBrowseEntry(index, selection);
    return select(id, selection, { key: id, label: name, icon: 'tags' });
  };
  const ownerNode = (owner: ExplodedPreviewOwner): OrganizerNode => {
    const key = JSON.stringify([owner.kind, owner.sourcePath]);
    const children = [
      ...(owner.kind === 'program' ? [collection('Parameters and Local Tags', ['tag', 'parameter', 'localTag'], owner)]
        : [
          ...(declarations('tag', owner).length ? [collection('Tags', ['tag'], owner)] : []),
          collection('Parameters', ['parameter'], owner),
          collection('Local Tags', ['localTag'], owner),
        ]),
      ...owner.routines.map(entry => select(entry.id, { kind: 'routine', entry }, {
        key: entry.id, label: entry.name, icon: 'routine',
      })),
    ];
    return property(properties(owner.kind, owner.sourcePath), {
      key, label: owner.name, icon: owner.kind, children,
      notice: owner.nameAvailable === false ? 'The exported owner name is missing or ambiguous. View its original.' : undefined,
    });
  };

  const scheduled = new Set<string>();
  const tasks = index.tasks.map(task => {
    const children = [...new Set(task.scheduledPrograms.map(upper))].flatMap(name => {
      const owners = index.programs.filter(owner => owner.nameAvailable !== false && upper(owner.name) === name);
      if (owners.length !== 1) return [{ key: task.sourcePath + ':' + name, label: name, icon: 'program' as const,
        notice: 'The scheduled program is missing or has more than one match. View the task original.' }];
      scheduled.add(owners[0].sourcePath);
      return [ownerNode(owners[0])];
    });
    return property(properties('task', task.sourcePath), {
      key: task.sourcePath, label: task.name, icon: 'task', defaultExpanded: true, children,
    });
  });

  const motion = declarations('tag').filter(entry => entry.motion);
  const groups = motion.filter(entry => entry.motion?.kind === 'group');
  const members = motion.filter(entry => entry.motion?.kind !== 'group');
  const assigned = new Set<ExplodedPreviewDeclaration>();
  const motionLeaf = (entry: ExplodedPreviewDeclaration, notice?: string): OrganizerNode => ({
    ...declaration(entry, 'Motion ' + (entry.motion?.kind === 'coordinateSystem' ? 'coordinate system' : entry.motion?.kind === 'axis' ? 'axis' : 'group') + ' ' + entry.name), notice,
  });
  const motionGroups = groups.map(group => {
    const children = members.filter(entry => entry.motion?.membership === 'named'
      && upper(entry.motion.groupName ?? '') === upper(group.name)
      && groups.filter(candidate => upper(candidate.name) === upper(group.name)).length === 1);
    children.forEach(entry => assigned.add(entry));
    return { ...motionLeaf(group), children: children.map(entry => motionLeaf(entry)) };
  });
  const ungrouped = members.filter(entry => entry.motion?.membership === 'ungrouped');
  const unresolved = members.filter(entry => !assigned.has(entry) && !ungrouped.includes(entry));

  const tree: OrganizerNode[] = [
    property(properties('controller'), {
      key: 'controller', label: index.controllerName ? 'Controller ' + index.controllerName : 'Controller', icon: 'controller',
      defaultExpanded: true, children: [collection('Controller Tags', ['tag'])],
    }),
    folder('tasks', 'Tasks', [...tasks, folder('unscheduled', 'Unscheduled', index.programs.filter(owner => !scheduled.has(owner.sourcePath)).map(ownerNode), true)], true),
    folder('motion-groups', 'Motion Groups', [
      ...motionGroups,
      ...(ungrouped.length ? [folder('ungrouped-motion', 'Ungrouped Axes', ungrouped.map(entry => motionLeaf(entry)))] : []),
      ...(unresolved.length ? [folder('unresolved-motion', 'Unresolved Motion Members', unresolved.map(entry => motionLeaf(entry,
        entry.motion?.membership === 'named' ? 'The exported motion group is missing or has more than one match.' : 'Motion group membership was not supplied.')))] : []),
    ]),
    folder('aois', 'Add-On Instructions', index.aois.map(ownerNode), true),
    folder('data-types', 'Data Types', declarations('dataType').length ? DATA_TYPE_CATEGORIES.map(([category, label]) =>
      folder(`types:${category}`, label, declarations('dataType').filter(entry => dataTypeCategory({
        // Indexed DataType files are declared definitions, matching normalizeDataType.
        category: entry.attributes.Family === 'StringFamily' ? 'String' : 'UserDefined',
      }) === category).map(entry => declaration(entry)))) : []),
    folder('logical-model', 'Logical Model', logicalNodes(index.programs.map(owner => {
      const attributes = properties('program', owner.sourcePath)?.attributes;
      const useAsFolder = attributes?.UseAsFolder;
      return { uid: attributes?.UId, parentUid: attributes?.ParentUId,
        useAsFolder: useAsFolder === undefined ? undefined : useAsFolder === '1' || ['true', 'yes'].includes(useAsFolder.toLowerCase()) };
    }), index.programs.map(ownerNode))),
    folder('io', 'I/O Configuration', acdModuleNodes(index, property)),
  ];
  return { tree, selections };
}
