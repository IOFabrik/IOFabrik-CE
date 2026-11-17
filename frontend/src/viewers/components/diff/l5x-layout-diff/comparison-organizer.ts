import { findSourceElement, type CorrespondenceIssue, type NormalizedAOI, type NormalizedProgram, type PlcDocument, type PlcResource, type PlcSourceMapping, type PreviewResourcePair } from 'ladder-visualizer';
import { buildOrganizerTree, type OrganizerNode } from '../../shared/l5x-organizer-model';
import type { TabData } from '../../file/l5x/useTabs';
import type { L5XComparisonContext, L5XComparisonSelection, L5XDiffChangeEntity, L5XDiffNavigationEntity, L5XDiffTabDescriptor } from './types';

type Side = 'old' | 'new';
const objectIds = new WeakMap<object, number>();
let nextObjectId = 0;
const objectId = (value: object) => {
  let id = objectIds.get(value);
  if (id === undefined) { id = ++nextObjectId; objectIds.set(value, id); }
  return id;
};
const view = (data: TabData) => data.type === 'metadata' ? `metadata:${data.target.kind}`
  : data.type === 'data-type' ? `data-type:${data.view ?? 'other'}` : data.type;

export interface ComparisonOrganizerInput {
  oldContext: L5XComparisonContext;
  newContext: L5XComparisonContext;
  changes: readonly L5XDiffChangeEntity[];
  pairings?: readonly PreviewResourcePair[];
  correspondence?: readonly CorrespondenceIssue[];
}
export interface ComparisonOrganizerResult {
  navigationTree: OrganizerNode[];
  tabs: L5XDiffTabDescriptor[];
  entitiesByTabId: Record<string, L5XDiffNavigationEntity>;
  initialTabId: string | null;
  selectionIdsFor(side: Side, original: object): readonly string[];
}

/** Reuse explicit original-reference records; no name or occurrence path pairs revisions. */
export function buildComparisonOrganizer({ oldContext, newContext, changes, pairings = [], correspondence = [] }: ComparisonOrganizerInput): ComparisonOrganizerResult {
  const oldToNew = new Map<object, object>(), newToOld = new Map<object, object>();
  const documents = new Map<PlcDocument, {
    resources: Map<object, PlcResource>;
    headers: Map<string, NonNullable<PlcDocument['sourceElements']>[number]>;
    mappings: Map<string | undefined, PlcSourceMapping[]>;
    children: Map<string, PlcResource[]>;
  }>();
  const recordsFor = (document: PlcDocument) => {
    let records = documents.get(document);
    if (!records) {
      records = { resources: new Map(document.resources.map(resource => [resource.data, resource])),
        headers: new Map(document.sourceElements?.map(element => [element.sourcePath, element]) ?? []), mappings: new Map(), children: new Map() };
      for (const mapping of document.mappings) {
        const fields = records.mappings.get(mapping.resourceId) ?? [];
        fields.push(mapping); records.mappings.set(mapping.resourceId, fields);
      }
      for (const resource of document.resources) if (resource.ownerId) {
        const children = records.children.get(resource.ownerId) ?? [];
        children.push(resource); records.children.set(resource.ownerId, children);
      }
      documents.set(document, records);
    }
    return records;
  };
  const uncertain = new Set<object>(correspondence.flatMap(issue => [...issue.oldItems, ...issue.newItems]));
  for (const item of pairings) if (item.state === 'unavailable') {
    if (item.previous) uncertain.add(item.previous.data);
    if (item.current) uncertain.add(item.current.data);
  }
  const pair = (previous: object | undefined, current: object | undefined) => {
    if (!previous || !current) return;
    const oldMatch = oldToNew.get(previous), newMatch = newToOld.get(current);
    if (oldMatch && oldMatch !== current || newMatch && newMatch !== previous) {
      uncertain.add(previous); uncertain.add(current);
      if (oldMatch) uncertain.add(oldMatch); if (newMatch) uncertain.add(newMatch);
      return;
    }
    oldToNew.set(previous, current); newToOld.set(current, previous);
  };
  for (const item of pairings) if (item.state === 'matched') pair(item.previous?.data, item.current?.data);
  for (const change of changes) {
    if (change.kind === 'routine') { pair(change.oldRoutine, change.newRoutine); pair(change.oldOwner, change.newOwner); }
    if (change.kind === 'metadata') {
      pair(change.oldValue, change.newValue);
      for (const item of change.aoiDiff?.parameterDiffs ?? []) pair(item.oldParameter, item.newParameter);
      for (const item of change.aoiDiff?.localTagDiffs ?? []) pair(item.oldTag, item.newTag);
    }
    if (change.kind === 'task') pair(change.taskDiff.oldTask, change.taskDiff.newTask);
    if (change.kind === 'parameter') { pair(change.parameterDiff.oldParameter, change.parameterDiff.newParameter); pair(change.oldProgram, change.newProgram); }
    if (change.kind === 'program-tags' || change.kind === 'program-local-tags') pair(change.oldProgram, change.newProgram);
    if (change.kind === 'controller-tags' || change.kind === 'program-tags') {
      for (const item of change.changedTagDiffs) pair(item.oldTag, item.newTag);
      if (change.kind === 'controller-tags' && oldContext.state === 'available' && newContext.state === 'available'
        && change.oldTags === oldContext.controller.tags && change.newTags === newContext.controller.tags) pair(oldContext.controller, newContext.controller);
    }
    if (change.kind === 'program-local-tags') for (const item of change.changedLocalTagDiffs) pair(item.oldTag, item.newTag);
  }
  const treeFor = (context: L5XComparisonContext) => context.state === 'available'
    ? buildOrganizerTree(context.controller, undefined, context.document ?? context.preview?.parseResult.data, { focusTargets: false }) : [];
  const oldTree = treeFor(oldContext), newTree = treeFor(newContext);
  const inspect = (nodes: OrganizerNode[], context: L5XComparisonContext) => {
    const peers = new Map<string, Set<object>>();
    const document = context.state === 'available' ? context.document ?? context.preview?.parseResult.data : undefined;
    const visit = (items: OrganizerNode[]) => items.forEach(node => {
      if (node.value && node.data) {
        const records = document && recordsFor(document);
        const resource = records?.resources.get(node.value);
        const source = resource ? records?.headers.get(resource.sourcePath) : findSourceElement(document, node.value);
        if ('name' in node.value && (typeof node.value.name !== 'string' || node.value.name.trim() === '' || source && !source.attributes.Name)) uncertain.add(node.value);
        const key = JSON.stringify([view(node.data), node.owner ? objectId(node.owner) : null, 'name' in node.value ? node.value.name : null]);
        const values = peers.get(key) ?? new Set<object>(); values.add(node.value); peers.set(key, values);
      }
      if (node.children) visit(node.children);
    });
    visit(nodes);
    for (const values of peers.values()) if (values.size > 1) for (const value of values) uncertain.add(value);
  };
  inspect(oldTree, oldContext); inspect(newTree, newContext);
  const selections = { old: new Map<object, string[]>(), new: new Map<object, string[]>() };
  const destinations = new Map<string, L5XDiffNavigationEntity>();
  type SelectionSource = Pick<L5XComparisonSelection, 'sourcePath' | 'origins'>;
  const sourceCache = { old: new Map<object, Map<string, SelectionSource>>(), new: new Map<object, Map<string, SelectionSource>>() };
  const original = (node: OrganizerNode, context: L5XComparisonContext, side: Side): L5XComparisonSelection => {
    const selectedView = view(node.data!);
    const cached = sourceCache[side].get(node.value!)?.get(selectedView);
    if (cached) return { data: node.data!, value: node.value!, owner: node.owner, ...cached };
    const document = context.state === 'available' ? context.document ?? context.preview?.parseResult.data : undefined;
    const records = document && recordsFor(document);
    const resource = records?.resources.get(node.value!);
    const sourcePath = resource?.sourcePath ?? findSourceElement(document, node.value!)?.sourcePath;
    const preview = context.state === 'available' ? context.preview : undefined;
    const program = node.value as NormalizedProgram, aoi = node.value as NormalizedAOI;
    const contained = node.data?.type === 'controller-tags' && context.state === 'available' ? context.controller.tags
      : node.data?.type === 'program-declarations' ? [...program.tags, ...(program.localTags ?? []), ...(program.parameters ?? [])]
        : node.data?.type === 'aoi-parameters' ? aoi.parameters
          : node.data?.type === 'aoi-local-tags' ? aoi.localTags
            : node.data?.type === 'watch-lists' && context.state === 'available' ? context.controller.quickWatchLists ?? [] : [];
    const origins = new Set<L5XComparisonSelection['origins'][number]>();
    if (document && preview) for (const value of [node.value!, ...contained]) {
      const owned = records!.resources.get(value);
      const ownedPath = owned?.sourcePath ?? findSourceElement(document, value)?.sourcePath;
      if (ownedPath) for (const origin of preview.resolveSource(ownedPath)) origins.add(origin);
      const ids = new Set(owned ? [owned.id] : []);
      // A routine also owns mapped rung resources; their physical text can be detached from its descriptor.
      if (owned?.kind === 'routine') for (const child of records!.children.get(owned.id) ?? []) ids.add(child.id);
      const mappings = owned ? [...ids].flatMap(id => records!.mappings.get(id) ?? []) : document.mappings;
      for (const mapping of mappings) {
        if (!owned && (!ownedPath || !mapping.sourcePath.startsWith(ownedPath + '/'))) continue;
        for (const origin of preview.resolveSource({ resourceId: mapping.resourceId, field: mapping.field })) origins.add(origin);
      }
    }
    const source = { sourcePath, origins: [...origins] };
    const views = sourceCache[side].get(node.value!) ?? new Map<string, SelectionSource>();
    views.set(selectedView, source); sourceCache[side].set(node.value!, views);
    return { data: node.data!, value: node.value!, owner: node.owner, ...source };
  };
  const matching = (node: OrganizerNode, side: Side): L5XDiffChangeEntity[] => {
    const value = node.value, data = node.data;
    if (!value || !data) return [];
    return changes.flatMap<L5XDiffChangeEntity>(change => {
      if (change.kind === 'routine') return (side === 'old' ? change.oldRoutine : change.newRoutine) === value ? [change] : [];
      if (change.kind === 'task') return (side === 'old' ? change.taskDiff.oldTask : change.taskDiff.newTask) === value ? [change] : [];
      if (change.kind === 'metadata') {
        if ((side === 'old' ? change.oldValue : change.newValue) !== value) return [];
        if (data.type === 'aoi-parameters') return change.aoiDiff?.parameterDiffs?.length ? [change] : [];
        if (data.type === 'aoi-local-tags') return change.aoiDiff?.localTagDiffs?.length ? [change] : [];
        return data.type === 'metadata' || data.type === 'data-type' || data.type === 'module' ? [change] : [];
      }
      if (change.kind === 'controller-tags') {
        const context = side === 'old' ? oldContext : newContext;
        if (data.type === 'controller-tags') return context.state === 'available' && value === context.controller ? [change] : [];
        if (data.type === 'tag') {
          const diffs = change.changedTagDiffs.filter(item => (side === 'old' ? item.oldTag : item.newTag) === value);
          return diffs.length ? [{ ...change, changedTagDiffs: diffs, oldTags: diffs.flatMap(item => item.oldTag ?? []), newTags: diffs.flatMap(item => item.newTag ?? []) }] : [];
        }
      }
      if (data.type === 'program-declarations' && (change.kind === 'program-tags' || change.kind === 'program-local-tags' || change.kind === 'parameter')) {
        return (side === 'old' ? change.oldProgram : change.newProgram) === value ? [change] : [];
      }
      return [];
    });
  };
  const decorate = (nodes: OrganizerNode[], side: Side, context: L5XComparisonContext): OrganizerNode[] => nodes.map(node => {
    const children = node.children ? decorate(node.children, side, context) : undefined;
    if (!node.data || !node.value) {
      if (!node.value) return { ...node, children };
      // A canonical bus folder still belongs to an original module. Do not replace its old owner with a current one.
      const opposite = side === 'old' ? oldToNew.get(node.value) : newToOld.get(node.value);
      const matched = opposite && !uncertain.has(node.value) && !uncertain.has(opposite);
      const name = (value: object | undefined) => value && 'name' in value ? value.name : undefined;
      return { ...node, children, key: JSON.stringify([node.key, node.label, matched
        ? ['matched', name(side === 'old' ? node.value : opposite), name(side === 'new' ? node.value : opposite)] : [side, objectId(node.value)]]) };
    }
    const value = node.value, opposite = side === 'old' ? oldToNew.get(value) : newToOld.get(value);
    const isUncertain = uncertain.has(value) || !!node.owner && uncertain.has(node.owner) || !!opposite && uncertain.has(opposite);
    const matched = opposite && !isUncertain;
    const previous = side === 'old' ? value : opposite, current = side === 'new' ? value : opposite;
    // Names label an established pair. They never establish the pair itself.
    const label = (item: object | undefined) => item && 'name' in item ? item.name : undefined;
    const ownerName = node.data.type === 'routine' || node.data.type === 'aoi-routine' ? node.owner && label(node.owner) : undefined;
    const id = JSON.stringify(['navigation', matched ? 'matched' : side, view(node.data),
      matched ? [ownerName, label(previous), label(current)] : objectId(value)]);
    const entity: L5XDiffNavigationEntity = destinations.get(id) ?? {
      kind: 'navigation', semanticId: id, navigatorItemId: id,
      tab: { id, semanticId: id, kind: 'navigation', title: node.label },
      oldContext, newContext, pairing: matched ? 'matched' : isUncertain ? 'uncertain' : side === 'old' ? 'old-only' : 'new-only', changes: [],
    };
    const selection = original(node, context, side);
    if (side === 'old') entity.oldSelection = selection;
    else { entity.newSelection = selection; entity.tab.title = node.label; }
    for (const change of matching(node, side)) if (!entity.changes.some(existing => existing.tab.id === change.tab.id)) entity.changes.push(change);
    destinations.set(id, entity);
    const ids = selections[side].get(value) ?? [];
    if (!ids.includes(id)) ids.push(id);
    selections[side].set(value, ids);
    if (node.data.type === 'metadata' && node.data.target.kind === 'module' && 'id' in value && typeof value.id === 'number') {
      decorate([{ ...node, label: `${node.label} configuration`, children: undefined,
        data: { type: 'module', moduleId: value.id, moduleName: node.data.target.name } }], side, context);
    }
    if (node.data.type === 'data-type' && node.data.view !== 'table') {
      decorate([{ ...node, label: `${node.label} members`, children: undefined, data: { ...node.data, view: 'table' } }], side, context);
    }
    const accessibleLabel = node.data.type === 'routine' ? `Program ${node.data.programName} / ${node.label}`
      : node.data.type === 'aoi-routine' ? `AOI ${node.data.aoiName} / ${node.label}` : node.label;
    return { ...node, key: JSON.stringify([id, node.label]), selectionId: id, children, accessibleLabel,
      notice: isUncertain ? 'This entry has no reliable counterpart. Use Raw to inspect its original.' : node.notice };
  });
  const previous = decorate(oldTree, 'old', oldContext), current = decorate(newTree, 'new', newContext);
  const merge = (next: OrganizerNode[], before: OrganizerNode[]): OrganizerNode[] => {
    const result: OrganizerNode[] = next.map(node => ({ ...node, children: node.children ? [...node.children] : undefined }));
    for (const node of before) {
      const existing = result.find(item => item.key === node.key && item.label === node.label);
      if (existing) existing.children = merge(existing.children ?? [], node.children ?? []);
      else result.push({ ...node, key: result.some(item => item.key === node.key) ? JSON.stringify([node.key, 'old', node.label]) : node.key,
        notice: node.notice ?? 'Previous version location.' });
    }
    return result;
  };
  const decorateChanges = (nodes: OrganizerNode[]): OrganizerNode[] => nodes.map(node => {
    const entries = node.selectionId ? destinations.get(node.selectionId)?.changes ?? [] : [];
    const kinds = new Set(entries.map(change => change.changeKind));
    return { ...node, children: node.children ? decorateChanges(node.children) : undefined,
      change: entries.length ? { kind: kinds.size === 1 ? entries[0].changeKind : 'mixed' } : undefined };
  });
  const entities = [...destinations.values()];
  const ordered = [...entities.filter(entity => entity.changes.length), ...entities.filter(entity => !entity.changes.length)];
  return { navigationTree: decorateChanges(merge(current, previous)), tabs: ordered.map(entity => entity.tab),
    entitiesByTabId: Object.fromEntries(entities.map(entity => [entity.tab.id, entity])), initialTabId: ordered.find(entity => entity.changes.length)?.tab.id ?? null,
    selectionIdsFor: (side, value) => selections[side].get(value) ?? [] };
}

export function changedOrganizerTree(nodes: OrganizerNode[]): OrganizerNode[] {
  return nodes.flatMap(node => {
    const children = changedOrganizerTree(node.children ?? []);
    return node.change || children.length ? [{ ...node, defaultExpanded: node.key !== 'logical-model', children }] : [];
  });
}
