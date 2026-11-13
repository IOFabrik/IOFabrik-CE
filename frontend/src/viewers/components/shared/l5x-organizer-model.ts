import type { NormalizedController, NormalizedProgram, PlcDocument } from 'ladder-visualizer';
import { metadataLinkTitle, type MetadataTarget } from '../file/l5x/metadata-model';
import { programIdentity, findProgram } from '../file/l5x/program-identity';
import { generateTabId, type TabData } from '../file/l5x/useTabs';
import { ioNodes, logicalNodes, motionNodes } from './l5x-hierarchy';

export interface OrganizerNode {
  key: string;
  label: string;
  accessibleLabel?: string;
  icon: 'folder' | 'controller' | 'task' | 'program' | 'aoi' | 'type' | 'module' | 'tags' | 'routine';
  data?: TabData;
  children?: OrganizerNode[];
  defaultExpanded?: boolean;
  notice?: string;
  /** Optional visible state, independent of the PLC change badge. */
  statusLabel?: string;
  selectionId?: string;
  change?: { kind: 'added' | 'removed' | 'modified' | 'mixed'; count: number };
}

const metadata = (target: MetadataTarget): TabData => ({ type: 'metadata', target });
const entity = (label: string, icon: OrganizerNode['icon'], data: TabData, children?: OrganizerNode[]): OrganizerNode =>
  ({ key: generateTabId(data), label, icon, data, children });
const folder = (key: string, label: string, children: OrganizerNode[], defaultExpanded = true): OrganizerNode =>
  ({ key, label, icon: 'folder', children, defaultExpanded });

/** Build the existing organizer hierarchy from public normalized data. */
export function buildOrganizerTree(controller: NormalizedController, ambiguousProgramUids?: ReadonlySet<string>, document?: PlcDocument,
  { focusTargets = true }: { focusTargets?: boolean } = {}): OrganizerNode[] {
  const programNodes = controller.programs.map((program, programIndex) => {
    const identity = programIdentity(controller.programs, program, ambiguousProgramUids);
    return entity(program.name, 'program', metadata({ kind: 'program', ...identity }), [
      entity('Parameters and Local Tags', 'tags', { type: 'program-declarations', programIndex, programName: program.name, programUid: identity.uid, programUidAmbiguous: identity.ambiguousUid }),
      ...program.routines.map((routine, routineIndex) => entity(routine.name, 'routine', {
        type: 'routine', programIndex, programName: program.name, programUid: identity.uid, programUidAmbiguous: identity.ambiguousUid, routineIndex, routineName: routine.name,
      })).sort((left, right) => left.label.localeCompare(right.label)),
    ]);
  });
  const indices = new Map(controller.programs.map((program, index) => [program.name, index]));
  const scheduled = new Set<number>();
  const tasks = (controller.tasks ?? []).map(task => {
    const programIndices = [...new Set(task.scheduledProgramNames.map(name => indices.get(name))
      .filter((index): index is number => index !== undefined))];
    programIndices.forEach(index => scheduled.add(index));
    return { ...entity(task.name, 'task', metadata({ kind: 'task', name: task.name }),
      programIndices.map(index => programNodes[index])), defaultExpanded: true };
  });
  const typeCategories = [
    ['UserDefined', 'User Defined'], ['String', 'Strings'], ['AddOnDefined', 'Add-On Defined'],
    ['Predefined', 'Predefined'], ['ModuleDefined', 'Module Defined'],
  ];
  const types = controller.dataTypeCatalog ?? controller.dataTypes;
  const typeCategory = (type: typeof types[number]) => type.category ?? (type.family === 'StringFamily' ? 'String'
    : type.class === 'AddOnDefined' ? 'AddOnDefined' : type.class === 'ModuleDefined' ? 'ModuleDefined'
      : type.class === 'User' ? 'UserDefined' : 'Predefined');
  const tree = [
    { ...entity(`Controller ${controller.name}`, 'controller', metadata({ kind: 'controller' }),
      [entity('Controller Tags', 'tags', { type: 'controller-tags' }),
        entity('Quick Watch Lists', 'tags', { type: 'watch-lists' })]), defaultExpanded: true },
    folder('tasks', 'Tasks', [...tasks,
      folder('unscheduled', 'Unscheduled', programNodes.filter((_, index) => !scheduled.has(index)))]),
    folder('motion-groups', 'Motion Groups', motionNodes(controller.tags)),
    folder('assets', 'Assets', [
    folder('aois', 'Add-On Instructions', controller.aois.map(aoi => entity(aoi.name, 'aoi',
      metadata({ kind: 'aoi', name: aoi.name }), [
        entity('Parameters', 'tags', { type: 'aoi-parameters', aoiName: aoi.name }),
        entity('Local Tags', 'tags', { type: 'aoi-local-tags', aoiName: aoi.name }),
        folder(`aoi-routines:${aoi.name}`, 'Routines', aoi.routines.map((routine, routineIndex) =>
          entity(routine.name, 'routine', { type: 'aoi-routine', aoiName: aoi.name, routineIndex, routineName: routine.name }))
          .sort((left, right) => left.label.localeCompare(right.label)), false),
      ]))),
    folder('data-types', 'Data Types', typeCategories.map(([category, label]) => folder(`types:${category}`, label,
      types.filter(type => typeCategory(type) === category).map(type => entity(type.name, 'type',
        { type: 'data-type', dataTypeName: type.name })), false))),
    folder('trends', 'Trends', (controller.trends ?? []).map(trend => entity(trend.name ?? 'Unnamed trend', 'tags',
      { type: 'trend', name: trend.name ?? '', uid: trend.uid })), false),
    ]),
    folder('logical-model', 'Logical Model', logicalNodes(controller, programNodes), false),
    folder('io', 'I/O Configuration', ioNodes(controller)),
  ];
  const collections: Record<string, string> = { tasks: 'Tasks', aois: 'AddOnInstructionDefinitions', 'data-types': 'DataTypes', trends: 'Trends', io: 'Modules', 'motion-groups': 'Tags', 'logical-model': 'Programs' };
  const controllerPath = document?.resources.find(resource => resource.kind === 'controller')?.sourcePath;
  const annotate = (node: OrganizerNode): OrganizerNode => ({ ...node,
    notice: node.notice ?? (document?.sourceElements && controllerPath && collections[node.key]
      && !document.sourceElements.some(element => element.parentPath === controllerPath && element.name === collections[node.key])
      ? 'Not included in this export.' : !node.data && !node.children?.length ? 'No entries in this export.' : undefined),
    children: node.children?.map(annotate) });
  const annotated = tree.map(annotate);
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
