import type { NormalizedController, NormalizedDataType, NormalizedTagData } from 'ladder-visualizer';
import type { TabData } from './useTabs';
import { findReferencedDataType, nameKey } from './data-type-reference';
import { findProgram, programIdentity, programIdentityKey } from './program-identity';

export type MetadataTarget =
  | { kind: 'controller' }
  | { kind: 'tag'; name: string; programName?: string; programUid?: string; ambiguousUid?: boolean }
  | { kind: 'program'; name: string; uid?: string; ambiguousUid?: boolean }
  | { kind: 'task' | 'aoi' | 'data-type'; name: string } | { kind: 'module'; name: string; moduleId?: number };

export interface MetadataField {
  label: string;
  value: unknown;
  link?: TabData;
}
export interface MetadataModel { value: object; configurationData?: NormalizedTagData[]; catalogType?: NormalizedDataType; title: string; links: MetadataField[] }

/** Names and source UIDs survive reordering. Document-local module indexes do not. */
export function metadataTargetId(target: MetadataTarget): string {
  return JSON.stringify(['metadata', target.kind, target.kind === 'controller' ? '' :
    target.kind === 'tag' ? [target.programName === undefined ? 'controller' : programIdentityKey({ name: target.programName, uid: target.programUid, ambiguousUid: target.ambiguousUid }), target.name]
      : target.kind === 'program' ? programIdentityKey(target) : ['name', target.name]]);
}

/** Shared by file inspectors and future comparison inspectors. No units are inferred. */
export function formatMetadataValue(value: unknown): string {
  if (value === undefined || value === null) return 'Not supplied';
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? 'Invalid date' : value.toISOString();
  if (typeof value === 'string') return value === '' ? 'Empty string' : value;
  if (Array.isArray(value) && value.every(item => typeof item === 'string')) return value.length ? value.join('\n') : 'None';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export function formatMetadataDimensions(dimensions?: number[], dimension?: number): string {
  if (dimensions !== undefined) return dimensions.length ? dimensions.map(size => `[${size}]`).join('') : 'Scalar';
  if (dimension !== undefined) return dimension === 0 ? 'Scalar' : `[${dimension}]`;
  return 'Not supplied';
}

export function metadataLinkTitle(data: TabData): string {
  switch (data.type) {
    case 'metadata': return `${data.target.kind === 'controller' ? 'Controller' : data.target.name} Metadata`;
    case 'routine': return data.routineName ?? 'Routine';
    case 'aoi-routine': return `${data.aoiName}:${data.routineName ?? 'Routine'}`;
    case 'controller-tags': return 'Controller Tags';
    case 'program-tags': return `${data.programName} Tags`;
    case 'program-local-tags': return `${data.programName} Local Tags`;
    case 'program-parameters': return `${data.programName} Parameters`;
    case 'program-declarations': return `${data.programName} Parameters and Local Tags`;
    case 'tag': return `${data.name} Properties`;
    case 'trend': return data.name;
    case 'trends': return 'Trends';
    case 'watch-lists': return 'Quick Watch Lists';
    case 'aoi-parameters': return `${data.aoiName} Parameters`;
    case 'aoi-local-tags': return `${data.aoiName} Local Tags`;
    case 'data-type': return data.dataTypeName;
    case 'module': return data.moduleName;
    case 'controller-info': return 'Controller Info';
    case 'document': return 'Document';
  }
}

/** Resolve the original source object and related views; attribute rendering belongs to the package. */
export function resolveMetadataTarget(controller: NormalizedController, target: MetadataTarget, ambiguousProgramUids?: ReadonlySet<string>): MetadataModel | null {
  const catalog = controller.dataTypeCatalog ?? controller.dataTypes;
  const typeLink = (name?: string): TabData | undefined => {
    const type = findReferencedDataType(catalog, name);
    return type && { type: 'data-type', dataTypeName: type.name };
  };
  const programLink = (name: string): TabData | undefined => {
    const program = findProgram(controller.programs, { name }, ambiguousProgramUids);
    return program ? { type: 'metadata', target: { kind: 'program', ...programIdentity(controller.programs, program, ambiguousProgramUids) } } : undefined;
  };
  switch (target.kind) {
    case 'tag': {
      const tags = target.programName === undefined ? controller.tags
        : findProgram(controller.programs, { name: target.programName, uid: target.programUid, ambiguousUid: target.ambiguousUid }, ambiguousProgramUids)?.tags;
      const matches = tags?.filter(tag => tag.name === target.name);
      if (matches?.length !== 1) return null;
      const tag = matches[0];
      return { value: tag, configurationData: tag.data, title: `${tag.name} Properties`, links: [
        { label: 'Data type', value: tag.dataType, link: typeLink(tag.dataType) },
      ] };
    }
    case 'controller': return { value: controller, title: `${controller.name} Metadata`, links: [
      { label: 'Controller tags', value: controller.tags.length, link: { type: 'controller-tags' } },
      { label: 'Trends', value: controller.trends?.length ?? 0 },
      { label: 'Quick-watch lists', value: controller.quickWatchLists?.length ?? 0, link: { type: 'watch-lists' } },
    ] };
    case 'program': {
      const program = findProgram(controller.programs, target, ambiguousProgramUids);
      if (!program) return null;
      const identity = programIdentity(controller.programs, program, ambiguousProgramUids);
      const owner = { programIndex: controller.programs.indexOf(program), programName: program.name,
        programUid: identity.uid, programUidAmbiguous: identity.ambiguousUid };
      const parent = program.parentUid ? findProgram(controller.programs, { uid: program.parentUid }, ambiguousProgramUids) : undefined;
      const links: MetadataField[] = [
        ...([['Main routine', program.mainRoutineName], ['Pre-state routine', program.preStateRoutineName],
          ['Fault routine', program.faultRoutineName]] as const).filter(([, name]) => name !== undefined).map(([label, name]) => {
          const routineIndex = program.routines.findIndex(routine => routine.name === name);
          return { label, value: name, link: routineIndex < 0 ? undefined : { type: 'routine' as const, ...owner, routineIndex, routineName: name } };
        }),
        ...(program.executingTaskName === undefined ? [] : [{ label: 'Executing task', value: program.executingTaskName,
          link: controller.tasks?.some(task => task.name === program.executingTaskName)
            ? { type: 'metadata' as const, target: { kind: 'task' as const, name: program.executingTaskName } } : undefined }]),
        ...(program.parentUid === undefined ? [] : [{ label: 'Parent UID', value: program.parentUid,
          link: parent ? { type: 'metadata' as const, target: { kind: 'program' as const, ...programIdentity(controller.programs, parent, ambiguousProgramUids) } } : undefined }]),
        { label: 'Program tags', value: program.tags.length, link: { type: 'program-declarations', ...owner } },
        { label: 'Local tags', value: program.localTags.length, link: { type: 'program-declarations', ...owner } },
        { label: 'Parameters', value: program.parameters.length, link: { type: 'program-declarations', ...owner } },
      ];
      return { value: program, title: `${program.name} Metadata`, links };
    }
    case 'task': {
      const task = controller.tasks?.find(candidate => candidate.name === target.name);
      return task ? { value: task, title: `${task.name} Metadata`, links: task.scheduledProgramNames.map((name, index) =>
        ({ label: `Program ${index + 1}`, value: name, link: programLink(name) })) } : null;
    }
    case 'aoi': {
      const aoi = controller.aois.find(candidate => candidate.name === target.name);
      return aoi ? { value: aoi, title: `${aoi.name} Metadata`, links: [
        { label: 'Parameters', value: aoi.parameters.length, link: { type: 'aoi-parameters', aoiName: aoi.name } },
        { label: 'Local tags', value: aoi.localTags.length, link: { type: 'aoi-local-tags', aoiName: aoi.name } },
        ...aoi.routines.map((routine, routineIndex) => ({ label: `Routine ${routineIndex + 1}`, value: routine.name,
          link: { type: 'aoi-routine' as const, aoiName: aoi.name, routineIndex, routineName: routine.name } })),
      ] } : null;
    }
    case 'data-type': {
      const type = catalog.find(candidate => candidate.name === target.name);
      return type ? { value: type, catalogType: type, title: `${type.name} Metadata`, links: [
        { label: 'Member structure', value: type.members.length, link: { type: 'data-type', dataTypeName: type.name, view: 'table' } },
      ] } : null;
    }
    case 'module': {
      const matches = controller.modules.filter(candidate => target.name || target.moduleId === undefined
        ? candidate.name === target.name : candidate.id === target.moduleId);
      const module = matches.length === 1 ? matches[0] : undefined;
      if (!module) return null;
      const { parentModuleName } = module;
      const parent = parentModuleName !== undefined
        ? controller.modules.find(candidate => nameKey(candidate.name) === nameKey(parentModuleName)) : undefined;
      return { value: module, title: `${module.name} Metadata`, links: [
        ...(parent ? [{ label: 'Parent module', value: parent.name,
          link: { type: 'metadata' as const, target: { kind: 'module' as const, name: parent.name } } }] : []),
        { label: 'Module configuration', value: module.name, link: { type: 'module', moduleId: module.id, moduleName: module.name } },
        ...module.connections.flatMap(connection => [connection.inputDataType, connection.outputDataType])
          .filter((name): name is string => name !== undefined).map(name => ({ label: 'Data type', value: name, link: typeLink(name) })),
      ] };
    }
  }
}
