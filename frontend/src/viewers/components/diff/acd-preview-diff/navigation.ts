import type { ExplodedPreviewIndex } from 'ladder-visualizer';
import { nestOrganizerNodes } from '../../shared/l5x-hierarchy';
import type { OrganizerNode } from '../../shared/l5x-organizer-model';
import { buildDeclarationPairs, declarationLabel, type DeclarationPair } from './declaration-model';
import { buildRoutinePairs } from './model';
import { buildPropertyPairs, propertyLabel, type PropertyPair } from './property-model';
import type { CapturedComparison } from './useACDComparison';

export interface ACDNavigationSummary {
  available: boolean;
  changed: number;
  sourceChanged?: boolean;
  kind?: 'added' | 'removed' | 'modified';
}
export interface ACDNavigationDestination {
  id: string;
  label: string;
  kind: 'routine' | 'declarations' | 'property';
  pairIds: string[];
}
export interface ACDNavigation {
  tree: OrganizerNode[];
  destinations: Map<string, ACDNavigationDestination>;
  /** Pristine hierarchy retained for repeated progress updates and filter changes. */
  metadataTree?: OrganizerNode[];
}
const folder = (key: string, label: string, children: OrganizerNode[], defaultExpanded = true): OrganizerNode =>
  ({ key, label, icon: 'folder', children, defaultExpanded });
const sorted = (nodes: OrganizerNode[]) => nodes.sort((left, right) => left.label.localeCompare(right.label));
const groupKey = (...parts: unknown[]) => JSON.stringify(['acd', ...parts]);

/** Build only from captured metadata. A pending item never requires a PLC model or an original-file read. */
export function buildACDNavigation(comparison: CapturedComparison, summaries: Readonly<Record<string, ACDNavigationSummary>>,
  { complete, showUnchanged = false }: { complete: boolean; showUnchanged?: boolean }): ACDNavigation {
  const before = comparison.previous.index?.available ? comparison.previous.index : undefined;
  const after = comparison.current.index?.available ? comparison.current.index : undefined;
  const routines = buildRoutinePairs(before, after), declarations = buildDeclarationPairs(before, after), properties = buildPropertyPairs(before, after);
  const destinations = new Map<string, ACDNavigationDestination>();
  const destination = (id: string, label: string, icon: OrganizerNode['icon'], kind: ACDNavigationDestination['kind'], pairIds: string[], children?: OrganizerNode[], accessibleLabel = label): OrganizerNode => {
    destinations.set(id, { id, label, kind, pairIds });
    return { key: id, selectionId: id, label, icon, children, accessibleLabel };
  };
  const collection = (id: string, label: string, pairs: DeclarationPair[], accessibleLabel = label): OrganizerNode => pairs.length
    ? destination(id, label, 'tags', 'declarations', pairs.map(pair => pair.id), undefined, accessibleLabel)
    : { key: id, label, icon: 'tags', notice: 'No entries in this export.' };
  const propertyNodes = (kind: PropertyPair['kind'], name: string, children?: OrganizerNode[]) => {
    const matches = properties.filter(pair => pair.kind === kind && (kind === 'controller' || pair.name === name));
    if (!matches.length) return { key: groupKey(kind, name), label: kind === 'controller' ? `Controller ${name}` : name,
      icon: (kind === 'controller' ? 'controller' : kind === 'aoi' ? 'aoi' : kind === 'task' ? 'task' : kind === 'module' ? 'module' : 'program') as OrganizerNode['icon'], children };
    // Duplicate or untrustworthy identities remain selectable. The comparator reports their unavailable coverage.
    return destination(groupKey('properties', kind, kind === 'controller' ? undefined : name), kind === 'controller' ? `Controller ${name}` : name,
      kind === 'controller' ? 'controller' : kind === 'aoi' ? 'aoi' : kind === 'task' ? 'task' : kind === 'module' ? 'module' : 'program',
      'property', matches.map(pair => pair.id), children, propertyLabel(matches[0]));
  };
  const owners = (kind: 'program' | 'aoi') => [...new Set([
    ...(after?.[kind === 'program' ? 'programs' : 'aois'].map(owner => owner.name) ?? []),
    ...(before?.[kind === 'program' ? 'programs' : 'aois'].map(owner => owner.name) ?? []),
    ...properties.filter(pair => pair.kind === kind).map(pair => pair.name),
  ])];
  const ownerDeclarations = (kind: 'program' | 'aoi', name: string, declarationKind?: DeclarationPair['kind']) => declarations.filter(pair =>
    pair.scope === kind && pair.ownerName === name && !pair.ambiguous && (!declarationKind || pair.kind === declarationKind));
  const routineNodes = (kind: 'program' | 'aoi', name: string) => sorted(routines.filter(pair => pair.ownerKind === kind && pair.ownerName === name)
    .map(pair => destination(pair.id, pair.name, 'routine', 'routine', [pair.id], undefined, `${kind === 'program' ? 'Program' : 'AOI'} ${name} / ${pair.name}`)));
  const programs = owners('program').map(name => propertyNodes('program', name, [
    collection(groupKey('program-declarations', name), 'Parameters and Local Tags', ownerDeclarations('program', name), `Program ${name} / Parameters and Local Tags`),
    ...routineNodes('program', name),
  ]));
  const programByName = new Map(programs.map(node => [node.label, node]));
  const scheduled = new Set<string>();
  const taskNames = [...new Set([...(after?.tasks.map(task => task.name) ?? []), ...(before?.tasks.map(task => task.name) ?? []),
    ...properties.filter(pair => pair.kind === 'task').map(pair => pair.name)])];
  const tasks = taskNames.map(name => {
    const currentTask = after?.tasks.find(task => task.name === name);
    const previousTask = before?.tasks.find(task => task.name === name);
    const names = [...new Set([...(currentTask?.scheduledPrograms ?? []), ...(previousTask?.scheduledPrograms.filter(program => !after?.programs.some(owner => owner.name === program)) ?? [])])];
    const children = names.flatMap(program => {
      const node = programByName.get(program);
      if (!node) return [];
      scheduled.add(program);
      return [node];
    });
    return { ...propertyNodes('task', name, children), defaultExpanded: true };
  });
  const aois = owners('aoi').map(name => propertyNodes('aoi', name, [
    collection(groupKey('aoi-parameters', name), 'Parameters', ownerDeclarations('aoi', name, 'parameter'), `AOI ${name} / Parameters`),
    collection(groupKey('aoi-local-tags', name), 'Local Tags', ownerDeclarations('aoi', name, 'localTag'), `AOI ${name} / Local Tags`),
    folder(groupKey('aoi-routines', name), 'Routines', routineNodes('aoi', name), false),
  ]));
  const dataTypes = declarations.filter(pair => pair.kind === 'dataType');
  const typeCategory = (pair: DeclarationPair) => {
    const attributes = (pair.current ?? pair.previous)!.attributes;
    return attributes.Family === 'StringFamily' ? 'String' : attributes.Class === 'AddOnDefined' ? 'AddOnDefined'
      : attributes.Class === 'ModuleDefined' ? 'ModuleDefined' : attributes.Class === 'User' || attributes.Class === undefined ? 'UserDefined' : 'Predefined';
  };
  const categories = [['UserDefined', 'User Defined'], ['String', 'Strings'], ['AddOnDefined', 'Add-On Defined'], ['Predefined', 'Predefined'], ['ModuleDefined', 'Module Defined']];
  const types = categories.map(([category, label]) => folder(groupKey('types', category), label,
    sorted(dataTypes.filter(pair => typeCategory(pair) === category).map(pair => destination(pair.id, pair.name, 'type', 'declarations', [pair.id], undefined, `Data type ${pair.name}`))), false));
  // No metadata-only fallback may silently lose a declaration whose logical owner is ambiguous.
  const assigned = new Set([...destinations.values()].flatMap(entry => entry.pairIds));
  const unresolved = declarations.filter(pair => pair.kind !== 'dataType' && pair.scope !== 'controller' && !assigned.has(pair.id));
  const controllerName = after?.controllerName ?? before?.controllerName ?? '(unavailable name)';
  const controller = propertyNodes('controller', controllerName, [
    collection(groupKey('controller-tags'), 'Controller Tags', declarations.filter(pair => pair.scope === 'controller' && pair.kind !== 'dataType')),
  ]);
  const logical = complete ? logicalPrograms(programs, before, after) : [];
  const modules = [...new Set(properties.filter(pair => pair.kind === 'module').map(pair => pair.name))].map(name => propertyNodes('module', name));
  const tree: OrganizerNode[] = [
    { ...controller, defaultExpanded: true },
    folder('tasks', 'Tasks', [...tasks, folder('unscheduled', 'Unscheduled', programs.filter(node => !scheduled.has(node.label)))]),
    folder('assets', 'Assets', [folder('aois', 'Add-On Instructions', aois), folder('data-types', 'Data Types', types)]),
    folder('logical-model', 'Logical Model', logical, false),
    folder('io', 'I/O Configuration', modules),
    ...(unresolved.length ? [folder('unresolved-declarations', 'Unresolved declarations', unresolved.map(pair =>
      destination(pair.id, pair.name, 'tags', 'declarations', [pair.id], undefined, declarationLabel(pair))))] : []),
  ];
  return applyACDNavigationSummaries({ tree, destinations }, summaries, { complete, showUnchanged });
}

/** Update progress without pairing metadata or rebuilding the captured destination hierarchy. */
export function applyACDNavigationSummaries(base: ACDNavigation, summaries: Readonly<Record<string, ACDNavigationSummary>>,
  { complete, showUnchanged = false }: { complete: boolean; showUnchanged?: boolean }): ACDNavigation {
  const metadataTree = base.metadataTree ?? base.tree;
  const changedOnly = complete && !showUnchanged;
  const annotate = (nodes: OrganizerNode[]): OrganizerNode[] => nodes.flatMap(node => {
    const children = node.children ? annotate(node.children) : undefined;
    const destination = node.selectionId ? base.destinations.get(node.selectionId) : undefined;
    if (!destination) return changedOnly && !children?.length ? [] : [{ ...node, children }];
    const entries = destination.pairIds.map(pairId => summaries[pairId]);
    const pending = entries.some(entry => !entry);
    const unavailable = entries.some(entry => entry && !entry.available);
    const sourceChanged = entries.some(entry => entry?.available && entry.changed === 0 && entry.sourceChanged);
    const changes = entries.filter((entry): entry is ACDNavigationSummary => !!entry?.available && entry.changed > 0);
    // A routine and a property owner each count as one destination. A declarations collection counts changed declarations.
    const count = destination.kind === 'declarations' ? changes.length : changes.length ? 1 : 0;
    const kinds = new Set(changes.map(entry => entry.kind ?? 'modified'));
    const changeKind = kinds.size > 1 ? 'mixed' : changes[0]?.kind ?? 'modified';
    if (changedOnly && !pending && !unavailable && !sourceChanged && !count && !children?.length) return [];
    const statusNotice = unavailable ? 'Comparison unavailable' : pending ? 'Not compared' : sourceChanged ? 'Source changed' : undefined;
    const notice = statusNotice && node.notice ? `${statusNotice}. ${node.notice}` : statusNotice ?? node.notice;
    return [{ ...node, children, notice,
      statusLabel: unavailable ? 'Unavailable' : pending ? 'Pending' : sourceChanged ? 'Source changed' : undefined,
      change: count ? { kind: changeKind, count } : undefined }];
  });
  return { tree: annotate(metadataTree), metadataTree, destinations: base.destinations };
}

/** Logical Model can reuse exported root attributes without loading declaration values or comparison details. */
function logicalPrograms(programs: OrganizerNode[], previous?: ExplodedPreviewIndex, current?: ExplodedPreviewIndex): OrganizerNode[] {
  const attributes = programs.map(program => (current?.propertyEntries?.find(entry => entry.kind === 'program' && entry.name === program.label)
    ?? previous?.propertyEntries?.find(entry => entry.kind === 'program' && entry.name === program.label))?.attributes);
  const unresolved = new Set<number>();
  const parents = attributes.map((entry, index) => {
    const parent = entry?.ParentUId;
    if (parent === undefined || parent === '' || parent === '0') return undefined;
    const matches = attributes.flatMap((candidate, candidateIndex) => candidate?.UId === parent ? [candidateIndex] : []);
    if (matches.length !== 1 || attributes[matches[0]]?.UseAsFolder?.toLowerCase() === 'false') {
      unresolved.add(index);
      return undefined;
    }
    return matches[0];
  });
  return nestOrganizerNodes(programs, parents, unresolved);
}
