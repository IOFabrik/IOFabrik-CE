import type { AOIDiff, NormalizedController, PlcDocument } from 'ladder-visualizer';
import { buildOrganizerTree, type OrganizerNode } from '../../shared/l5x-organizer-model';
import { generateTabId, type TabData } from '../../file/l5x/useTabs';
import { collectAmbiguousProgramUids, findProgram } from '../../file/l5x/program-identity';
import type { L5XDiffChangeEntity, L5XDiffLayoutViewModel, L5XDiffNavigationEntity } from './types';

export function comparisonSelectionId(data: TabData): string {
  const normalized = ['program-tags', 'program-local-tags', 'program-parameters'].includes(data.type)
    ? { ...data, type: 'program-declarations' } as TabData : data;
  // The supported comparator matches programs by name. Keep its reported
  // removals/additions separate even when an export retains a UID after rename.
  const identity = 'programIndex' in normalized ? { ...normalized, programUid: undefined, programUidAmbiguous: undefined }
    : normalized.type === 'metadata' && normalized.target.kind === 'program'
      ? { ...normalized, target: { ...normalized.target, uid: undefined, ambiguousUid: undefined } } : normalized;
  const view = identity.type === 'data-type' && identity.view === 'table' ? ':table' : '';
  return `navigation:${generateTabId(identity)}${view}`;
}

function aoiDeclarationCount(data: TabData | undefined, diff: AOIDiff) {
  if (data?.type !== 'aoi-parameters' && data?.type !== 'aoi-local-tags') return undefined;
  const parameters = data.type === 'aoi-parameters';
  const summary = parameters ? diff.parameterSummary : diff.localTagSummary;
  if (summary) return summary.added + summary.removed + summary.modified;
  const aoi = diff.newAOI ?? diff.oldAOI;
  return (parameters ? aoi?.parameters : aoi?.localTags)?.length ?? 0;
}

function matchingChanges(data: TabData, controller: NormalizedController, changes: L5XDiffChangeEntity[]): L5XDiffChangeEntity[] {
  return changes.flatMap<L5XDiffChangeEntity>(change => {
    if (data.type === 'metadata') {
      if (data.target.kind === 'task') return change.kind === 'task' && change.taskDiff.name === data.target.name ? [change] : [];
      return change.kind === 'metadata' && data.target.kind === change.target.kind
        && (data.target.kind === 'controller' || ('name' in change.target && change.target.name === data.target.name)) ? [change] : [];
    }
    if (data.type === 'data-type') return change.kind === 'metadata' && change.target.kind === 'data-type' && change.target.name === data.dataTypeName ? [change] : [];
    if (data.type === 'routine') {
      const program = findProgram(controller.programs, { name: data.programName, uid: data.programUid, index: data.programIndex, ambiguousUid: data.programUidAmbiguous });
      return change.kind === 'routine' && change.ownerKind === 'program' && (change.oldOwner === program || change.newOwner === program)
        && change.routineName === data.routineName ? [change] : [];
    }
    if (data.type === 'aoi-routine') return change.kind === 'routine' && change.ownerKind === 'aoi'
      && change.ownerName === data.aoiName && change.routineName === data.routineName ? [change] : [];
    if (data.type === 'aoi-parameters' || data.type === 'aoi-local-tags') {
      return change.kind === 'metadata' && change.aoiDiff?.name === data.aoiName
        && aoiDeclarationCount(data, change.aoiDiff) ? [change] : [];
    }
    if (data.type === 'controller-tags') return change.kind === 'controller-tags' ? [change] : [];
    if (data.type === 'program-declarations') return ['program-tags', 'program-local-tags', 'parameter'].includes(change.kind)
      && 'programName' in change && change.programName === data.programName ? [change] : [];
    if (data.type === 'tag' && change.kind === 'controller-tags') {
      const diffs = change.changedTagDiffs.filter(diff => diff.name === data.name);
      const kinds = new Set(diffs.map(diff => diff.kind));
      return diffs.length ? [{ ...change, changeKind: kinds.size === 1 ? diffs[0].kind : 'mixed', oldTags: change.oldTags.filter(tag => tag.name === data.name), newTags: change.newTags.filter(tag => tag.name === data.name), changedTagDiffs: diffs }] : [];
    }
    return [];
  });
}

/** Preserve both revision paths. Moved/removed entries retain their original ancestors. */
function mergeTrees(current: OrganizerNode[], previous: OrganizerNode[]): OrganizerNode[] {
  const merged: OrganizerNode[] = current.map(node => ({ ...node, children: node.children ? [...node.children] : undefined }));
  for (const node of previous) {
    const existing = merged.find(candidate => candidate.key === node.key);
    if (existing) existing.children = mergeTrees(existing.children ?? [], node.children ?? []);
    else merged.push({ ...node, notice: node.notice ?? 'Previous version location.' });
  }
  return merged;
}

export function withComparisonOrganizer(model: L5XDiffLayoutViewModel, oldDocument?: PlcDocument, newDocument?: PlcDocument): L5XDiffLayoutViewModel {
  const changes = Object.values(model.entitiesByTabId).filter((entity): entity is L5XDiffChangeEntity => entity.kind !== 'navigation');
  const ambiguousUids = collectAmbiguousProgramUids(model.newController.programs,
    collectAmbiguousProgramUids(model.oldController.programs, new Set()));
  const destinations = new Map<string, L5XDiffNavigationEntity>();
  const destination = (data: TabData, title: string, side: 'old' | 'new') => {
    const id = comparisonSelectionId(data);
    const entity: L5XDiffNavigationEntity = destinations.get(id) ?? {
      kind: 'navigation', semanticId: id, navigatorItemId: id,
      tab: { id, semanticId: id, kind: 'navigation', title },
      oldController: model.oldController, newController: model.newController, oldDocument, newDocument, changes: [],
    };
    if (side === 'old') entity.oldData = data;
    else { entity.newData = data; entity.tab.title = title; }
    destinations.set(id, entity);
    return entity;
  };
  const decorate = (nodes: OrganizerNode[], side: 'old' | 'new', controller: NormalizedController): OrganizerNode[] => nodes.map(node => {
    const children = node.children ? decorate(node.children, side, controller) : undefined;
    if (!node.data) return { ...node, children };
    const entity = destination(node.data, node.label, side);
    const id = entity.tab.id;
    for (const change of matchingChanges(node.data, controller, changes)) {
      if (!entity.changes.some(existing => existing.tab.id === change.tab.id)) entity.changes.push(change);
    }
    if (node.data.type === 'metadata' && node.data.target.kind === 'module') {
      const name = node.data.target.name;
      const modules = controller.modules.filter(module => module.name === name);
      if (modules.length === 1) destination({ type: 'module', moduleName: modules[0].name, moduleId: modules[0].id }, `${modules[0].name} configuration`, side);
    }
    if (node.data.type === 'data-type') destination({ ...node.data, view: 'table' }, `${node.data.dataTypeName} members`, side);
    const accessibleLabel = node.data.type === 'routine' ? `Program ${node.data.programName} / ${node.label}`
      : node.data.type === 'aoi-routine' ? `AOI ${node.data.aoiName} / ${node.label}` : node.label;
    return { ...node, key: id, children, selectionId: id, accessibleLabel };
  });
  const present = (controller: NormalizedController) => controller.name !== '' || controller.programs.length + controller.tags.length
    + controller.modules.length + controller.aois.length + controller.dataTypes.length > 0;
  const previous = decorate(present(model.oldController) ? buildOrganizerTree(model.oldController, ambiguousUids, oldDocument, { focusTargets: false }) : [], 'old', model.oldController);
  const current = decorate(present(model.newController) ? buildOrganizerTree(model.newController, ambiguousUids, newDocument, { focusTargets: false }) : [], 'new', model.newController);
  const changeCounts = new Map(model.navigatorSections.flatMap(section => section.items.map(item => [item.tabId, item.changedCount] as const)));
  const badge = (node: OrganizerNode): OrganizerNode => {
    const entries = node.selectionId ? destinations.get(node.selectionId)?.changes ?? [] : [];
    const kinds = new Set(entries.map(change => change.changeKind));
    const count = entries.reduce((sum, change) => {
      if (change.kind === 'controller-tags' || change.kind === 'program-tags') return sum + change.changedTagDiffs.length;
      if (change.kind === 'program-local-tags') return sum + change.changedLocalTagDiffs.length;
      const declarations = change.kind === 'metadata' && change.aoiDiff ? aoiDeclarationCount(node.data, change.aoiDiff) : undefined;
      return sum + (declarations ?? changeCounts.get(change.tab.id) ?? 1);
    }, 0);
    return { ...node, children: node.children?.map(badge),
      change: count ? { kind: kinds.size === 1 ? entries[0].changeKind : 'mixed', count } : undefined };
  };
  const tree = mergeTrees(current, previous).map(badge);
  const navigation = [...destinations.values()];
  const tabs = [...navigation.filter(entity => entity.changes.length), ...navigation.filter(entity => !entity.changes.length)].map(entity => entity.tab);
  return { ...model, navigationTree: tree, tabs,
    entitiesByTabId: { ...model.entitiesByTabId, ...Object.fromEntries(navigation.map(entity => [entity.tab.id, entity])) },
    initialTabId: navigation.find(entity => entity.changes.length)?.tab.id ?? null };
}

export function changedOrganizerTree(nodes: OrganizerNode[]): OrganizerNode[] {
  return nodes.flatMap(node => {
    const children = changedOrganizerTree(node.children ?? []);
    return node.change || children.length ? [{ ...node, defaultExpanded: node.key !== 'logical-model', children }] : [];
  });
}
