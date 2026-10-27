import type { NormalizedController, NormalizedProgram } from 'ladder-visualizer';
import { metadataLinkTitle, type MetadataTarget } from '../file/l5x/metadata-model';
import { programIdentity, findProgram } from '../file/l5x/program-identity';
import { generateTabId, type TabData } from '../file/l5x/useTabs';

export interface OrganizerNode {
  key: string;
  label: string;
  icon: 'folder' | 'controller' | 'task' | 'program' | 'aoi' | 'type' | 'module' | 'tags' | 'routine';
  data?: TabData;
  children?: OrganizerNode[];
  defaultExpanded?: boolean;
}

const metadata = (target: MetadataTarget): TabData => ({ type: 'metadata', target });
const entity = (label: string, icon: OrganizerNode['icon'], data: TabData, children?: OrganizerNode[]): OrganizerNode =>
  ({ key: generateTabId(data), label, icon, data, children });
const folder = (key: string, label: string, children: OrganizerNode[], defaultExpanded = true): OrganizerNode =>
  ({ key, label, icon: 'folder', children, defaultExpanded });

/** Build the existing organizer hierarchy from public normalized data. */
export function buildOrganizerTree(controller: NormalizedController, ambiguousProgramUids?: ReadonlySet<string>): OrganizerNode[] {
  const programNodes = controller.programs.map((program, programIndex) => {
    const identity = programIdentity(controller.programs, program, ambiguousProgramUids);
    return entity(program.name, 'program', metadata({ kind: 'program', ...identity }), [
      entity('Program Tags', 'tags', { type: 'program-tags', programIndex, programName: program.name, programUid: identity.uid, programUidAmbiguous: identity.ambiguousUid }),
      entity('Local Tags', 'tags', { type: 'program-local-tags', programIndex, programName: program.name, programUid: identity.uid, programUidAmbiguous: identity.ambiguousUid }),
      entity('Parameters', 'tags', { type: 'program-parameters', programIndex, programName: program.name, programUid: identity.uid, programUidAmbiguous: identity.ambiguousUid }),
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
  const motionTags = controller.tags.filter(tag => /^(MOTION_GROUP$|AXIS_|COORDINATE_SYSTEM$)/i.test(tag.dataType ?? ''));
  const groups = motionTags.filter(tag => tag.dataType?.toUpperCase() === 'MOTION_GROUP');
  const members = new Map(groups.map(group => [group, [] as OrganizerNode[]]));
  const unresolved: OrganizerNode[] = [];
  const motionNode = (tag: typeof controller.tags[number]) => entity(tag.name, 'tags', metadata({ kind: 'tag', name: tag.name }));
  for (const tag of motionTags.filter(tag => !groups.includes(tag))) {
    const references = new Set((tag.data ?? []).flatMap(data => data.values).flatMap(value => {
      if (value.kind !== 'configuration') return [];
      const reference = value.elementName === 'AxisParameters' ? value.attributes.MotionGroup
        : value.elementName === 'CoordinateSystemParameters' ? value.attributes.MotionGroupInstance : undefined;
      return reference === undefined ? [] : [reference.trim().toLowerCase()];
    }));
    const matches = references.size === 1 ? groups.filter(group => references.has(group.name.toLowerCase())) : [];
    (matches.length === 1 ? members.get(matches[0])! : unresolved).push(motionNode(tag));
  }
  return [
    { ...entity(`Controller ${controller.name}`, 'controller', metadata({ kind: 'controller' }),
      [entity('Controller Tags', 'tags', { type: 'controller-tags' }),
        entity('Trends', 'tags', { type: 'trends' }),
        entity('Quick Watch Lists', 'tags', { type: 'watch-lists' })]), defaultExpanded: true },
    folder('tasks', 'Tasks', [...tasks,
      folder('unscheduled', 'Unscheduled', programNodes.filter((_, index) => !scheduled.has(index)))]),
    folder('motion-groups', 'Motion Groups', [
      ...groups.map(group => ({ ...motionNode(group), children: members.get(group) })),
      ...(unresolved.length ? [folder('unresolved-motion', 'Unresolved references', unresolved)] : []),
    ]),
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
    folder('io', 'I/O Configuration', controller.modules.map(module => entity(
      module.catalogNumber ? `${module.name} (${module.catalogNumber})` : module.name, 'module',
      metadata({ kind: 'module', name: module.name })))),
  ];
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
  if (data.type === 'routine' || data.type === 'program-tags' || data.type === 'program-local-tags' || data.type === 'program-parameters') {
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
