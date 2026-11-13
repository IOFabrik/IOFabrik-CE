
import type {
  ExplodedPreviewDeclaration, ExplodedPreviewIndex, ExplodedPreviewOwner,
  ExplodedPreviewPropertyEntry, ExplodedPreviewRoutineEntry,
} from 'ladder-visualizer';
import type { OrganizerNode } from '../shared/l5x-organizer-model';
import type { ACDContentSelection } from './ACDSelectedContent';

export type ACDBrowseSelection = ACDContentSelection | { readonly kind: 'routine'; readonly entry: ExplodedPreviewRoutineEntry };
export interface ACDBrowseEntry { readonly id: string; readonly selection: ACDBrowseSelection }

const upper = (value: string) => value.trim().toUpperCase();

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
    const id = JSON.stringify(['declaration', entry.scope, entry.ownerPath, entry.kind, entry.sourcePath, entry.name, index.declarations.indexOf(entry)]);
    return select(id, { kind: 'declaration', entry }, {
      key: id, label: entry.name, icon: entry.kind === 'dataType' ? 'type' : 'tags',
      accessibleLabel: accessibleLabel ?? (entry.kind === 'dataType' ? entry.name
        : owner + ' ' + (entry.kind === 'localTag' ? 'local tag' : entry.kind) + ' ' + entry.name),
    });
  };
  const declarations = (kind: ExplodedPreviewDeclaration['kind'], owner?: ExplodedPreviewOwner) =>
    index.declarations.filter(entry => entry.kind === kind && (owner
      ? entry.scope === owner.kind && entry.ownerPath === owner.sourcePath : entry.scope === 'controller'));
  const ownerNode = (owner: ExplodedPreviewOwner): OrganizerNode => {
    const key = JSON.stringify([owner.kind, owner.sourcePath]);
    const children = [
      ...(['tag', 'parameter', 'localTag'] as const).flatMap(kind => {
        const entries = declarations(kind, owner);
        return entries.length ? [folder(key + ':' + kind, kind === 'tag' ? 'Tags' : kind === 'parameter' ? 'Parameters' : 'Local Tags', entries.map(entry => declaration(entry)))] : [];
      }),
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
      defaultExpanded: true, children: [folder('controller-tags', 'Controller Tags', declarations('tag').map(entry => declaration(entry)))],
    }),
    folder('tasks', 'Tasks', [...tasks, folder('unscheduled', 'Unscheduled', index.programs.filter(owner => !scheduled.has(owner.sourcePath)).map(ownerNode), true)], true),
    folder('motion-groups', 'Motion Groups', [
      ...motionGroups,
      ...(ungrouped.length ? [folder('ungrouped-motion', 'Ungrouped Axes', ungrouped.map(entry => motionLeaf(entry)))] : []),
      ...(unresolved.length ? [folder('unresolved-motion', 'Unresolved Motion Members', unresolved.map(entry => motionLeaf(entry,
        entry.motion?.membership === 'named' ? 'The exported motion group is missing or has more than one match.' : 'Motion group membership was not supplied.')))] : []),
    ]),
    folder('aois', 'Add-On Instructions', index.aois.map(ownerNode), true),
    folder('data-types', 'Data Types', declarations('dataType').map(entry => declaration(entry))),
    folder('io', 'I/O Configuration', (index.propertyEntries ?? []).filter(entry => entry.kind === 'module').map(entry =>
      property(entry, { key: entry.sourcePath, label: entry.name, icon: 'module' }))),
  ];
  return { tree, selections };
}
