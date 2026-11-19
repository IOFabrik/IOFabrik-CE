import { findSourceElement, type NormalizedController, type NormalizedProgram, type PlcDocument } from 'ladder-visualizer';
import { metadataLinkTitle, type MetadataTarget } from '../file/l5x/metadata-model';
import { programIdentity, findProgram } from '../file/l5x/program-identity';
import { generateTabId, type TabData } from '../file/l5x/useTabs';
import { ioNodes, logicalNodes, motionNodes } from './l5x-hierarchy';
import { DATA_TYPE_CATEGORIES, dataTypeCategory } from './data-type-category';

export interface OrganizerNode {
  key: string;
  label: string;
  accessibleLabel?: string;
  icon: 'folder' | 'controller' | 'task' | 'program' | 'aoi' | 'type' | 'module' | 'tags' | 'routine';
  data?: TabData;
  /** Exact originals. TabData keeps ordinary browsing conventions. */
  value?: object;
  owner?: object;
  children?: OrganizerNode[];
  defaultExpanded?: boolean;
  notice?: string;
  selectionId?: string;
  change?: { kind: 'added' | 'removed' | 'modified' | 'mixed' };
}

const metadata = (target: MetadataTarget): TabData => ({ type: 'metadata', target });
const entity = (label: string, icon: OrganizerNode['icon'], data: TabData, children?: OrganizerNode[], value?: object, owner?: object): OrganizerNode =>
  ({ key: generateTabId(data), label: typeof label === 'string' ? label : '', icon, data, children, value, owner });
const folder = (key: string, label: string, children: OrganizerNode[], defaultExpanded = true): OrganizerNode =>
  ({ key, label, icon: 'folder', children, defaultExpanded });

/** Build the existing organizer hierarchy from public normalized data. */
export function buildOrganizerTree(controller: NormalizedController, ambiguousProgramUids?: ReadonlySet<string>, document?: PlcDocument,
  { focusTargets = true }: { focusTargets?: boolean } = {}): OrganizerNode[] {
  const programNodes = controller.programs.map((program, programIndex) => {
    const identity = programIdentity(controller.programs, program, ambiguousProgramUids);
    return entity(program.name, 'program', metadata({ kind: 'program', ...identity }), [
      entity('Parameters and Local Tags', 'tags', { type: 'program-declarations', programIndex, programName: program.name, programUid: identity.uid, programUidAmbiguous: identity.ambiguousUid }, undefined, program, controller),
      ...program.routines.map((routine, routineIndex) => entity(routine.name, 'routine', {
        type: 'routine', programIndex, programName: program.name, programUid: identity.uid, programUidAmbiguous: identity.ambiguousUid, routineIndex, routineName: routine.name,
      }, undefined, routine, program)).sort((left, right) => left.label.localeCompare(right.label)),
    ], program, controller);
  });
  const scheduled = new Set<number>();
  const tasks = (controller.tasks ?? []).map(task => {
    const unresolved: OrganizerNode[] = [];
    const programIndices = [...new Set(task.scheduledProgramNames.flatMap((name, occurrence) => {
      const matches = controller.programs.flatMap((program, index) => program.name === name ? [index] : []);
      if (matches.length === 1) return matches;
      unresolved.push({ key: `scheduled:${occurrence}`, label: name, icon: 'program', notice: 'The scheduled program is missing or ambiguous. Inspect the task original.' });
      return [];
    }))];
    programIndices.forEach(index => scheduled.add(index));
    return { ...entity(task.name, 'task', metadata({ kind: 'task', name: task.name }),
      [...programIndices.map(index => programNodes[index]), ...unresolved], task, controller), defaultExpanded: true };
  });
  // Catalog provenance can copy a declared definition. Keep its original source object selectable.
  const declaredNames = new Set(controller.dataTypes.map(type => type.name));
  const types = [...controller.dataTypes, ...(controller.dataTypeCatalog ?? []).filter(type => !declaredNames.has(type.name))];
  const tree = [
    { ...entity(`Controller ${controller.name}`, 'controller', metadata({ kind: 'controller' }),
      [entity('Controller Tags', 'tags', { type: 'controller-tags' }, controller.tags.map(tag => entity(tag.name, 'tags', { type: 'tag', name: tag.name }, undefined, tag, controller)), controller),
        entity('Quick Watch Lists', 'tags', { type: 'watch-lists' }, undefined, controller)], controller), defaultExpanded: true },
    folder('tasks', 'Tasks', [...tasks,
      folder('unscheduled', 'Unscheduled', programNodes.filter((_, index) => !scheduled.has(index)))]),
    folder('motion-groups', 'Motion Groups', motionNodes(controller.tags)),
    folder('assets', 'Assets', [
    folder('aois', 'Add-On Instructions', controller.aois.map(aoi => entity(aoi.name, 'aoi',
      metadata({ kind: 'aoi', name: aoi.name }), [
        entity('Parameters', 'tags', { type: 'aoi-parameters', aoiName: aoi.name }, undefined, aoi, controller),
        entity('Local Tags', 'tags', { type: 'aoi-local-tags', aoiName: aoi.name }, undefined, aoi, controller),
        folder(`aoi-routines:${aoi.name}`, 'Routines', aoi.routines.map((routine, routineIndex) =>
          entity(routine.name, 'routine', { type: 'aoi-routine', aoiName: aoi.name, routineIndex, routineName: routine.name }, undefined, routine, aoi))
          .sort((left, right) => left.label.localeCompare(right.label)), false),
      ], aoi, controller))),
    folder('data-types', 'Data Types', DATA_TYPE_CATEGORIES.map(([category, label]) => folder(`types:${category}`, label,
      types.filter(type => dataTypeCategory(type) === category).map(type => entity(type.name, 'type',
        { type: 'data-type', dataTypeName: type.name }, undefined, type, controller)), false))),
    folder('trends', 'Trends', (controller.trends ?? []).map(trend => entity(trend.name ?? 'Unnamed trend', 'tags',
      { type: 'trend', name: trend.name ?? '', uid: trend.uid }, undefined, trend, controller)), false),
    ]),
    folder('logical-model', 'Logical Model', logicalNodes(controller, programNodes), false),
    folder('io', 'I/O Configuration', ioNodes(controller)),
  ];
  const collections: Record<string, string> = { tasks: 'Tasks', aois: 'AddOnInstructionDefinitions', 'data-types': 'DataTypes', trends: 'Trends', io: 'Modules', 'motion-groups': 'Tags', 'logical-model': 'Programs' };
  const controllerPath = document?.resources.find(resource => resource.kind === 'controller')?.sourcePath;
  const annotate = (node: OrganizerNode): OrganizerNode => {
    const sourcePath = !node.label?.trim() && node.value ? findSourceElement(document, node.value)?.sourcePath : undefined;
    return { ...node, label: node.label?.trim() ? node.label : `Unnamed entry${sourcePath ? ` · ${sourcePath}` : ''}`,
      notice: node.notice ?? (document?.sourceElements && controllerPath && collections[node.key]
      && !document.sourceElements.some(element => element.parentPath === controllerPath && element.name === collections[node.key])
      ? 'Not included in this export.' : !node.data && !node.children?.length ? 'No entries in this export.' : undefined),
      children: node.children?.map(annotate) };
  };
  const peers = new Map<string, object[]>();
  const collect = (nodes: OrganizerNode[]) => nodes.forEach(node => {
    if (node.value) {
      const values = peers.get(node.key) ?? [];
      if (!values.includes(node.value)) values.push(node.value);
      peers.set(node.key, values);
    }
    if (node.children) collect(node.children);
  });
  collect(tree);
  const occurrences = (node: OrganizerNode): OrganizerNode => {
    const values = peers.get(node.key);
    return { ...node, key: node.value && values && values.length > 1 ? `${node.key}:occurrence:${values.indexOf(node.value)}` : node.key,
      children: node.children?.map(occurrences) };
  };
  const annotated = tree.map(annotate).map(occurrences);
  if (!focusTargets || !document || document.source.targetType === 'Controller') return annotated;
  const targets = document.resources.filter(resource => resource.role === 'target');
  const isTarget = (node: OrganizerNode): boolean => {
    const data = node.data;
    if (!data) return false;
    return targets.some(target => {
      if (data.type === 'metadata') return target.kind === data.target.kind
        && ('name' in data.target ? data.target.name === ('name' in target.data ? target.data.name : undefined) : true);
      if (data.type === 'data-type') return target.kind === 'dataType' && target.data.name === data.dataTypeName;
      if (data.type === 'routine') return (target.kind === 'routine' && target.data === controller.programs[data.programIndex]?.routines[data.routineIndex])
        || (target.kind === 'rung' && controller.programs[data.programIndex]?.routines[data.routineIndex]?.rungs.includes(target.data));
      if (data.type === 'aoi-routine') {
        const owners = controller.aois.filter(aoi => aoi.name === data.aoiName);
        const routine = owners.length === 1 ? owners[0].routines[data.routineIndex] : undefined;
        return (target.kind === 'routine' && target.data === routine)
          || (target.kind === 'rung' && !!routine?.rungs.includes(target.data));
      }
      if (data.type === 'controller-tags' || data.type === 'tag') return target.kind === 'tag' && controller.tags.includes(target.data);
      if (data.type === 'program-declarations') return target.kind === 'tag' && controller.programs[data.programIndex]?.tags.includes(target.data);
      return false;
    });
  };
  const focus = (nodes: OrganizerNode[]): OrganizerNode[] => nodes.flatMap(node => {
    if (isTarget(node)) return [node];
    const children = focus(node.children ?? []);
    return children.length ? [{ ...node, children }] : [];
  });
  return focus(annotated);
}

export function organizerTabTitle(data: TabData): string {
  return data.type === 'metadata' && data.target.kind === 'tag' ? `${data.target.name} Properties` : data.type === 'metadata' ? `${data.target.kind === 'controller' ? 'Controller' : data.target.name} Metadata`
    : metadataLinkTitle(data);
}

/** Resolve old tab descriptors against refreshed owners before highlighting a row. */
export function organizerSelectionId(controller: NormalizedController, data?: TabData | null, ambiguousProgramUids?: ReadonlySet<string>): string | undefined {
  if (!data) return undefined;
  const programData = (program: NormalizedProgram) => {
    const identity = programIdentity(controller.programs, program, ambiguousProgramUids);
    return { programIndex: controller.programs.indexOf(program), programName: program.name, programUid: identity.uid, programUidAmbiguous: identity.ambiguousUid };
  };
  if (data.type === 'metadata' && data.target.kind === 'tag' && data.target.programName !== undefined) {
    const program = findProgram(controller.programs, { name: data.target.programName, uid: data.target.programUid,
      ambiguousUid: data.target.ambiguousUid }, ambiguousProgramUids);
    if (!program) return undefined;
    const identity = programIdentity(controller.programs, program, ambiguousProgramUids);
    return generateTabId(metadata({ ...data.target, programName: program.name, programUid: identity.uid, ambiguousUid: identity.ambiguousUid }));
  }
  if (data.type === 'metadata' && data.target.kind === 'program') {
    const program = findProgram(controller.programs, data.target, ambiguousProgramUids);
    return program ? generateTabId(metadata({ kind: 'program', ...programIdentity(controller.programs, program, ambiguousProgramUids) })) : undefined;
  }
  if (data.type === 'routine' || data.type === 'program-tags' || data.type === 'program-local-tags' || data.type === 'program-parameters' || data.type === 'program-declarations') {
    const program = findProgram(controller.programs, { uid: data.programUid, name: data.programName, index: data.programIndex, ambiguousUid: data.programUidAmbiguous }, ambiguousProgramUids);
    if (!program) return undefined;
    if (data.type !== 'routine') return generateTabId({ ...data, ...programData(program) });
    const routine = data.routineName !== undefined ? program.routines.find(candidate => candidate.name === data.routineName)
      : program.routines[data.routineIndex];
    return routine ? generateTabId({ ...data, ...programData(program), routineName: routine.name }) : undefined;
  }
  if (data.type === 'controller-info') return generateTabId(metadata({ kind: 'controller' }));
  if (data.type === 'data-type') return generateTabId(data);
  if (data.type === 'module') return generateTabId(metadata({ kind: 'module', name: data.moduleName }));
  return generateTabId(data);
}
